import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { DrillFilter } from "../data/drill-filter.js";
import {
  ageSubsetSchema,
  departmentSchema,
  mailNarrowingFields,
  narrowingFits,
  narrowingOf,
} from "../data/drill-filter.js";
import { payloadPages } from "../data/projection.js";
import type { OctaPrincipal } from "../context.js";
import {
  resolveEffectiveConfiguration,
  type OctaProfile,
} from "../platform-routes.js";
import { UNIT_BY_KEY } from "../units.js";
import { SPECIALTIES } from "../data/specialty.js";
import {
  DATASET_KEYS,
  DATASETS,
  DatasetFailure,
  exportMeta,
  loadDatasetTable,
  patientTable,
  readPatientRows,
  selectColumns,
  type DatasetKey,
  type PatientRead,
  type Table,
} from "./datasets.js";
import {
  configuredTemplate,
  DRAFT_TEMPLATES,
  fillTemplate,
  loadSlmRouting,
  slmLabel,
  SlmUnmapped,
  type MissingRecipient,
} from "./mail-config.js";
import { deps, emailLink, istDate } from "./store.js";
import {
  listUsers,
  onApprovedDomain,
  TYPED_DOMAIN_REFUSED,
  TYPED_DOMAINS_EMPTY,
  typedEmailDomains,
  userUnits,
  type OctaUser,
} from "./users.js";

/** A selection the caller may not use. Maps to a 4xx and always precedes any send. */
export class SelectionRefused extends Error {
  constructor(
    readonly code: string,
    readonly status = 403,
  ) {
    super(code);
  }
}

const date = z.iso.date();
export const selectionFiltersSchema = z
  .object({
    from: date.optional(),
    to: date.optional(),
    payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
    casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
    base: z.enum(["op", "advised"]).default("op"),
    specialty: z.enum(SPECIALTIES).optional(),
    doctor: z.string().trim().min(1).max(200).optional(),
    department: departmentSchema.optional(),
    ageSubset: ageSubsetSchema.optional(),
    ...mailNarrowingFields,
    /** Only rows whose department the Settings mapping routes to the To recipient. */
    ownItems: z.literal(true).optional(),
    /** Ticked departments (Work now). Only narrows the re-query. */
    departments: z.array(departmentSchema).min(1).max(200).optional(),
    /** Ticked rows. Only narrows the re-query; never grants or adds a row. */
    uhids: z.array(z.string().min(1).max(64)).min(1).max(10000).optional(),
    /** Rows unticked after Select All. Only narrows the re-query. */
    exceptUhids: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(10000)
      .optional(),
    columns: z.array(z.string().min(1).max(100)).min(1).max(64).optional(),
  })
  .strict();
export const selectionSchema = z
  .object({
    kind: z.enum(DATASET_KEYS),
    filters: selectionFiltersSchema,
  })
  .strict();
export type Selection = z.infer<typeof selectionSchema>;
type SelectionInput = { kind: string; filters: Record<string, unknown> };

export type StaffUser = OctaUser & { userId: string };
/** Per request: users, and source reads shared across a personalised multi-send. */
export type ActionCache = {
  users?: Promise<StaffUser[]>;
  reads: Map<string, Promise<PatientRead>>;
};
export const newActionCache = (): ActionCache => ({ reads: new Map() });
const allUsers = (cache: ActionCache) =>
  (cache.users ??= listUsers().then((users) => users as StaffUser[]));

const parseSelection = (input: SelectionInput): Selection => {
  const parsed = selectionSchema.safeParse(input);
  if (!parsed.success) throw new SelectionRefused("invalid_selection", 400);
  const { kind, filters } = parsed.data;
  const patient = DATASETS[kind].shape === "patient";
  if (
    // The Pipeline page's list is a download only: a mail selection carries no focus to narrow it.
    kind === "pipelineFocus" ||
    (filters.ageSubset !== undefined && kind !== "pipeline") ||
    !narrowingFits(kind, filters) ||
    (filters.department !== undefined &&
      !["pipeline", "olderOpen", "lost"].includes(kind)) ||
    (!patient &&
      (filters.ownItems !== undefined ||
        filters.uhids !== undefined ||
        filters.exceptUhids !== undefined))
  )
    throw new SelectionRefused("invalid_selection", 400);
  return parsed.data;
};

const drillFilter = (unitKey: string, selection: Selection): DrillFilter => {
  const f = selection.filters;
  const today = istDate(deps.now());
  const from = f.from ?? `${today.slice(0, 8)}01`;
  const to = f.to ?? today;
  if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000)
    throw new SelectionRefused("invalid_selection", 400);
  return {
    from,
    to,
    unitKeys: [unitKey],
    payor: f.payor,
    casemix: f.casemix,
    base: f.base,
    ...(f.specialty && f.specialty !== "All" ? { specialty: f.specialty } : {}),
    ...(f.doctor ? { doctor: f.doctor } : {}),
    ...(f.department !== undefined ? { department: f.department } : {}),
    ...(f.ageSubset ? { ageSubset: f.ageSubset } : {}),
    ...narrowingOf(f),
  };
};

const recipientPages = (user: StaffUser) =>
  payloadPages({
    role: user.role,
    unitKeys: [],
    patientDetail: true,
    exportAndEmail: user.role !== "doctor",
    admin: user.role === "admin",
    ...(user.pages ? { pages: user.pages } : {}),
  });

/**
 * Both scopes, before any source read: the sender may open the dataset's page in this
 * unit, every recipient may too, and own-items rows only go to an SLM the mapping names.
 */
export async function authorizeSelection(input: {
  profile: OctaProfile;
  unitKey: string;
  recipients: string[];
  selection: SelectionInput;
  cache: ActionCache;
}): Promise<Selection> {
  const selection = parseSelection(input.selection);
  const page = DATASETS[selection.kind].page;
  if (
    !input.profile.exportAndEmail ||
    input.profile.role === "doctor" ||
    !input.profile.unitKeys.includes(input.unitKey) ||
    !payloadPages(input.profile).includes(page)
  )
    throw new SelectionRefused("selection_scope_denied");
  const users = await allUsers(input.cache);
  const byEmail = (email: string) =>
    users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  for (const email of input.recipients) {
    const user = byEmail(email);
    if (
      !user ||
      user.disabled ||
      user.role === "doctor" ||
      !(await userUnits(user)).includes(input.unitKey) ||
      !recipientPages(user).includes(page)
    )
      throw new SelectionRefused("recipient_scope_denied");
  }
  if (selection.filters.ownItems) {
    const to = input.recipients[0]?.toLowerCase();
    const routing = await loadSlmRouting(input.unitKey);
    const contacts = await slmContacts(input.unitKey, input.cache);
    if (
      !to ||
      (![...routing.values()].includes(to) &&
        ![...contacts.values()].includes(to))
    )
      throw new SelectionRefused("selection_recipient_mismatch");
  }
  return selection;
}

/** All actions attach unmasked rows: the sender and every recipient passed authorizeSelection. */
async function readCached(
  unitKey: string,
  selection: Selection,
  cache: ActionCache,
): Promise<PatientRead> {
  const filter = drillFilter(unitKey, selection);
  const key = JSON.stringify([selection.kind, filter]);
  let read = cache.reads.get(key);
  if (!read) {
    read = readPatientRows(selection.kind, filter, true);
    cache.reads.set(key, read);
  }
  return read;
}

const narrow = (read: PatientRead, selection: Selection): PatientRead => {
  const { uhids, exceptUhids, departments } = selection.filters;
  if (!uhids && !exceptUhids && !departments) return read;
  const ticked = uhids && new Set(uhids);
  const unticked = exceptUhids && new Set(exceptUhids);
  return {
    ...read,
    rows: read.rows.filter(
      (row) =>
        (!ticked || ticked.has(String(row.uhid))) &&
        (!unticked || !unticked.has(String(row.uhid))) &&
        (!departments || departments.includes(String(row.department))),
    ),
  };
};

const departmentsOf = (rows: Record<string, unknown>[]) => [
  ...new Set(rows.map((row) => String(row.department ?? "")).filter(Boolean)),
];

const slmKey = (name: unknown) =>
  typeof name === "string" ? name.trim().toLowerCase() : "";
/** Staff SLMs of a unit by their SLM name, for addressing a lead to the SLM on its record. */
async function slmContacts(
  unitKey: string,
  cache: ActionCache,
): Promise<Map<string, string>> {
  const contacts = new Map<string, string>();
  for (const user of await allUsers(cache))
    if (
      !user.disabled &&
      user.role === "slm" &&
      user.email &&
      slmKey(user.slmName) &&
      (await userUnits(user)).includes(unitKey)
    )
      contacts.set(slmKey(user.slmName), user.email.toLowerCase());
  return contacts;
}
/**
 * Who a lead's follow-up goes to: the SLM assigned on the lead, when a staff SLM of that name has an
 * address; otherwise the Settings department mapping. Undefined: nobody, which blocks the send.
 */
const leadOwner = (
  row: Record<string, unknown>,
  contacts: Map<string, string>,
  routing: Map<string, string>,
): string | undefined =>
  contacts.get(slmKey(row.slm)) ??
  (typeof row.department === "string"
    ? routing.get(row.department)
    : undefined);
/** Rows for one SLM, by leadOwner. A lead nobody can be addressed for blocks the send. */
const ownRows = (
  read: PatientRead,
  routing: Map<string, string>,
  contacts: Map<string, string>,
  to: string,
): PatientRead => {
  const missing: MissingRecipient[] = [];
  for (const row of read.rows)
    if (!leadOwner(row, contacts, routing)) {
      const name = slmLabel(row.department);
      if (!missing.some((m) => m.name === name))
        missing.push({ name, reason: "slm_not_mapped" });
    }
  if (missing.length) throw new SlmUnmapped(missing);
  return {
    ...read,
    rows: read.rows.filter(
      (row) => leadOwner(row, contacts, routing) === to.toLowerCase(),
    ),
  };
};

export async function selectionTable(
  unitKey: string,
  selection: Selection,
  profile: OctaProfile,
  cache: ActionCache,
  ownFor?: string,
): Promise<{ table: Table; read?: PatientRead }> {
  if (DATASETS[selection.kind].shape !== "patient")
    return {
      table: await loadDatasetTable({
        dataset: selection.kind,
        filter: drillFilter(unitKey, selection),
        patientDetail: true,
        profile,
        ...(selection.filters.columns
          ? { columns: selection.filters.columns }
          : {}),
      }),
    };
  let read = narrow(await readCached(unitKey, selection, cache), selection);
  if (selection.filters.ownItems && ownFor)
    read = ownRows(
      read,
      await loadSlmRouting(unitKey),
      await slmContacts(unitKey, cache),
      ownFor,
    );
  return {
    read,
    table: selectColumns(patientTable(read, true), selection.filters.columns),
  };
}

export const selectionMeta = (
  unitKey: string,
  selection: Selection,
  table: Table,
) =>
  exportMeta({
    title: DATASETS[selection.kind].label,
    dataset: selection.kind,
    filter: drillFilter(unitKey, selection),
    status: table.status,
    reason: table.reason,
  });

/** The default actionData.resolve: re-query under both scopes; rows come only from the source. */
/**
 * One-way keys for the leads a follow-up covered, so its nudge can tell whether any is still open
 * without the follow-up record ever holding a patient identifier.
 */
export const leadKey = (unitKey: string, uhid: unknown) =>
  createHash("sha256")
    .update(`${unitKey}|${String(uhid)}`)
    .digest("hex")
    .slice(0, 32);
/**
 * How many of a follow-up's leads are still in its list (open, for the pipeline), read again under
 * the same selection and the same recipient's own rows. Null: not read, so the caller decides.
 */
export async function stillOpen(input: {
  unitKey: string;
  selection: SelectionInput;
  recipient: string;
  leadKeys: string[];
}): Promise<number | null> {
  try {
    const cache = newActionCache();
    const selection = parseSelection(input.selection);
    let read = narrow(
      await readCached(input.unitKey, selection, cache),
      selection,
    );
    if (selection.filters.ownItems)
      read = ownRows(
        read,
        await loadSlmRouting(input.unitKey),
        await slmContacts(input.unitKey, cache),
        input.recipient,
      );
    const keys = new Set(input.leadKeys);
    return read.rows.filter((row) => keys.has(leadKey(input.unitKey, row.uhid)))
      .length;
  } catch {
    return null;
  }
}

export async function resolveSelection(input: {
  actor: string;
  unitKey: string;
  page: string;
  recipients: string[];
  selection: SelectionInput;
  profile?: OctaProfile;
  cache?: ActionCache;
}): Promise<{
  rows: Record<string, unknown>[];
  header: string[];
  columns: string[];
  departments?: string[];
  leadKeys?: string[];
}> {
  if (!input.profile) throw new SelectionRefused("selection_scope_denied");
  const cache = input.cache ?? newActionCache();
  const selection = await authorizeSelection({
    profile: input.profile,
    unitKey: input.unitKey,
    recipients: input.recipients,
    selection: input.selection,
    cache,
  });
  const { table, read } = await selectionTable(
    input.unitKey,
    selection,
    input.profile,
    cache,
    input.recipients[0],
  );
  if (!table.rows.length) throw new SelectionRefused("selection_empty");
  return {
    ...(read
      ? {
          departments: departmentsOf(read.rows),
          leadKeys: read.rows.map((row) => leadKey(input.unitKey, row.uhid)),
        }
      : {}),
    columns: table.columns,
    header: selectionMeta(input.unitKey, selection, table),
    rows: table.rows.map((row) =>
      Object.fromEntries(table.columns.map((c, i) => [c, row[i]])),
    ),
  };
}

export const COMPOSE_ACTIONS = [
  "sendLeads",
  "alertDepartment",
  "alertCoordinator",
  "rowEmail",
  "followup",
  "workNow",
  "lostList",
  "reconList",
  "hco",
  "metricOwner",
] as const;
export type ComposeAction = (typeof COMPOSE_ACTIONS)[number];
export const composeSchema = z
  .object({
    action: z.enum(COMPOSE_ACTIONS),
    unitKey: z.string().min(1).max(64),
    page: z.string().min(1).max(64),
    selection: z
      .object({
        kind: z.string().min(1).max(64),
        filters: z.record(z.string().max(64), z.json()),
      })
      .strict()
      .optional(),
    /** People chosen from the staff picker. Identified by id, never by name. */
    recipientUserIds: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(50)
      .optional(),
    /** Ticked departments for alertDepartment, routed through the Settings mapping. */
    departments: z.array(z.string().max(200)).min(1).max(200).optional(),
    /** Work now: the ticked SLMs. Only their own leads are drafted, one message each. */
    slms: z.array(z.string().trim().min(1).max(128)).min(1).max(200).optional(),
    /**
     * Ticked rows or the row the ✉ sits on. Names and on-screen aggregates only: the line goes in
     * the draft for the sender to read, and no patient value is accepted here.
     */
    items: z
      .array(
        z
          .object({
            department: z.string().max(200).optional(),
            line: z
              .string()
              .max(400)
              .regex(/^[^\r\n]*$/),
          })
          .strict(),
      )
      .min(1)
      .max(200)
      .optional(),
    /** Whose row the ✉ sits on: "SLM for X" routes through the mapping; others are typed. */
    rowRecipient: z.string().min(1).max(200).optional(),
    metric: z.string().min(1).max(64).optional(),
  })
  .strict();

/**
 * Default wording is taken from the v21 prototype's mail actions with unbacked figures
 * removed. Follow-up wording is an owner-review draft. Alerts carry the on-screen figures of the
 * ticked rows through {context}, so a draft never states a figure this server did not get shown.
 */
const DEFAULT_TEMPLATES: Partial<
  Record<ComposeAction, { subject: string; body: string }>
> = {
  followup: DRAFT_TEMPLATES.followup,
  sendLeads: {
    subject: "Pipeline leads — {segment} ({count} open)",
    body: "Hi Ops Head,\n\nPlease action the {count} open {segment} leads for {unit}. Assign SLM follow-up on the never-called and stale items first, and confirm coverage by EOD.\n\n{summary}\n\n— CarePro Command Center",
  },
  workNow: {
    subject: "Work now — stale pipeline ({unit})",
    body: "Hi {recipient},\n\nThese leads have been stale for more than 14 days and need to be worked on priority today. Please call the leads, log an estimate and update the challenge status by EOD:\n\n{summary}\n\n— CarePro Command Center",
  },
  lostList: {
    subject: "Lost leads to recover — {unit} ({count} leads)",
    body: "The following advised leads were lost and are worth a recovery attempt.\n\n{summary}\n\n— CarePro Command Center",
  },
  reconList: {
    subject: "Admitted without OPD advice — {unit} ({count} cases)",
    body: "These HIS admissions have no matching OPD advice in CarePro. Please investigate how these admissions are occurring without an advice being logged.\n\n{summary}\n\n— CarePro Command Center",
  },
  alertDepartment: {
    subject: "Compliance action — {department}",
    body: "Hi {recipient},\n\nCarePro shows capture compliance at {unit}:\n\n{context}\n\nPlease ensure a coordinator covers every OPD session and that prescriptions are digitised on CarePro at the point of consult. Share a recovery plan by EOD.\n\n— CarePro Command Center",
  },
  alertCoordinator: {
    subject: "Compliance action — coordinators, {department}",
    body: "Hi {recipient},\n\nCarePro shows these coordinators' capture at {unit}:\n\n{context}\n\nPlease review the desk workflow and lift capture to target. Confirm by EOD.\n\n— CarePro Command Center",
  },
  rowEmail: {
    subject: "CarePro action — {unit}",
    body: "Hi {recipient},\n\n{context}\n\nPlease review and confirm by EOD.\n\n— CarePro Command Center",
  },
  hco: {
    subject: "Performance gaps — {unit}",
    body: "Hi {recipient},\n\nPlease review your unit's CarePro performance: capture, advisory marking, OP to IP and stale pipeline. Recovery plans requested by EOD.\n\n{context}\n\n— CarePro Command Center",
  },
  metricOwner: {
    subject: "[CarePro] Action needed — {metric} metric",
    body: "Hi {recipient},\n\n— CarePro Command Center",
  },
};

const FOLLOWUP_ACTIONS: readonly ComposeAction[] = ["followup", "workNow"];
const ROUTED_BY_DEPARTMENT: readonly ComposeAction[] = ["followup", "workNow"];

const countLine = (n: number) =>
  `${n} ${n === 1 ? "record" : "records"}. Full list attached as Excel.`;
const summaryOf = (rows: Record<string, unknown>[]) => {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const department = String(row.department ?? "Unspecified");
    counts.set(department, (counts.get(department) ?? 0) + 1);
  }
  return [
    countLine(rows.length),
    ...[...counts.entries()].map(([name, n]) => `${name}: ${n}`),
  ].join("\n");
};

const requestId = () => randomBytes(16).toString("hex");

export async function composeDraft(
  input: z.infer<typeof composeSchema>,
  who: {
    userId: string;
    displayName: string;
    profile: OctaProfile;
    principal: OctaPrincipal;
  },
) {
  // Work now: the ticked SLMs' departments narrow the draft and each attachment.
  if (input.action === "workNow" && input.departments && input.selection)
    input = {
      ...input,
      selection: {
        ...input.selection,
        filters: { ...input.selection.filters, departments: input.departments },
      },
    };
  const cache = newActionCache();
  const selection = input.selection
    ? await authorizeSelection({
        profile: who.profile,
        unitKey: input.unitKey,
        recipients: [],
        selection: input.selection,
        cache,
      })
    : undefined;
  if (ROUTED_BY_DEPARTMENT.includes(input.action) && !selection)
    throw new SelectionRefused("invalid_selection", 400);

  const staff: StaffUser[] = [];
  for (const user of await allUsers(cache))
    if (
      !user.disabled &&
      user.role !== "doctor" &&
      (await userUnits(user)).includes(input.unitKey)
    )
      staff.push(user);

  const configured = await configuredTemplate(input.action);
  const template = configured
    ? { ...configured, source: "settings" }
    : DEFAULT_TEMPLATES[input.action]
      ? { ...DEFAULT_TEMPLATES[input.action]!, source: "default" }
      : { subject: "", body: "", source: "none" };

  let read: PatientRead | undefined;
  let rowCount: number | null = null;
  if (selection) {
    const loaded = await selectionTable(
      input.unitKey,
      selection,
      who.profile,
      cache,
    );
    read = loaded.read;
    // Work now: the ticked SLMs' own leads only, never others' in the same departments.
    if (input.action === "workNow" && input.slms && read) {
      const ticked = new Set(input.slms.map(slmKey));
      read = {
        ...read,
        rows: read.rows.filter((row) => ticked.has(slmKey(row.slm))),
      };
    }
    rowCount =
      input.action === "workNow" && input.slms && read
        ? read.rows.length
        : loaded.table.rows.length;
  }

  const missing: MissingRecipient[] = [];
  const addMissing = (name: string, reason: string) => {
    if (!missing.some((m) => m.name === name)) missing.push({ name, reason });
  };

  /** No configured contact yet: a draft the sender addresses by typing, never sent on its own. */
  const typed: {
    label: string;
    to?: string;
    note?: string;
    departments: string[];
  }[] = [];
  const domains = await typedEmailDomains();
  const typeFor = (label: string, departments: string[] = [], to?: string) => {
    if (typed.some((t) => t.label === label)) return;
    // An address already on file gets the same check as one typed: it is only offered if approved.
    const offered = to && onApprovedDomain(to, domains);
    typed.push({
      label,
      departments,
      ...(offered ? { to } : {}),
      ...(to && !offered && domains.size ? { note: TYPED_DOMAIN_REFUSED } : {}),
    });
  };
  /** One target per message. departments marks rows routed through the Settings mapping; uhids, a
   *  follow-up's own leads, fixed here so the send carries exactly the rows this draft showed. */
  const targets: {
    user: StaffUser;
    departments?: string[];
    uhids?: string[];
    count: number | null;
  }[] = [];
  const routedTo = new Map<StaffUser, Set<string>>();
  const routeDepartment = (
    routing: Map<string, string>,
    department: unknown,
  ): StaffUser | undefined => {
    const name = slmLabel(department);
    const email =
      typeof department === "string" ? routing.get(department) : undefined;
    if (!email) return void addMissing(name, "slm_not_mapped");
    const user = staff.find((u) => u.email?.toLowerCase() === email);
    if (!user) return void addMissing(name, "slm_not_staff");
    const owned = routedTo.get(user) ?? new Set<string>();
    owned.add(department as string);
    routedTo.set(user, owned);
    return user;
  };
  if (ROUTED_BY_DEPARTMENT.includes(input.action) && read) {
    // A lead goes to the SLM it is assigned to (the SLM on the record, a staff SLM of that name).
    // Only a lead with no such SLM falls back to the Settings department mapping.
    const routing = await loadSlmRouting(input.unitKey);
    const contacts = await slmContacts(input.unitKey, cache);
    const owned = new Map<StaffUser, string[]>();
    for (const row of read.rows) {
      const email = contacts.get(slmKey(row.slm));
      const user = email
        ? staff.find((u) => u.email?.toLowerCase() === email)
        : routeDepartment(routing, row.department);
      if (user) owned.set(user, [...(owned.get(user) ?? []), String(row.uhid)]);
    }
    for (const [user, uhids] of owned)
      targets.push({ user, uhids, count: uhids.length });
  } else if (
    ["alertDepartment", "alertCoordinator"].includes(input.action) &&
    (input.departments || input.items)
  ) {
    const routing = await loadSlmRouting(input.unitKey);
    const names = [
      ...(input.departments ?? []),
      ...(input.items ?? []).flatMap((item) =>
        item.department === undefined ? [] : [item.department],
      ),
    ];
    for (const department of new Set(names))
      if (!routeDepartment(routing, department))
        typeFor(slmLabel(department), [department]);
    for (const [user, owned] of routedTo)
      targets.push({ user, departments: [...owned], count: rowCount });
  } else if (input.action === "rowEmail" && input.rowRecipient) {
    // A row names its person. Only an SLM has a contact mapping; never match staff by a name.
    const department = input.items?.[0]?.department;
    const routing = await loadSlmRouting(input.unitKey);
    const user =
      input.rowRecipient === slmLabel(department) && department !== undefined
        ? routeDepartment(routing, department)
        : undefined;
    if (user)
      targets.push({ user, departments: [department!], count: rowCount });
    else typeFor(input.rowRecipient, department ? [department] : []);
  } else if (input.action === "hco" && !input.recipientUserIds?.length) {
    // The HCO is the unit's Unit Head on the staff list; until one has an email, the sender types it.
    const heads = staff.filter((u) => u.role === "unit-head" && u.email);
    for (const user of heads) targets.push({ user, count: rowCount });
    if (!heads.length) typeFor("HCO");
  } else if (input.action === "sendLeads") {
    const heads = staff.filter((u) => u.role === "ops-head");
    if (!heads.length) addMissing("Operations Head", "not_configured");
    for (const user of heads) {
      if (user.email) targets.push({ user, count: rowCount });
      else addMissing(user.displayName, "no_email");
    }
  } else if (input.action === "metricOwner") {
    const metric = input.metric ?? "metric";
    let owner: { name?: string; email?: string } | null | undefined;
    if (input.metric) {
      const configuration = await resolveEffectiveConfiguration({
        actor: who.principal,
        unitKey: input.unitKey,
        page: "command-center",
      });
      owner = (
        configuration.owners as Record<
          string,
          { value: { name?: string; email?: string } | null } | undefined
        >
      )[input.metric]?.value;
    }
    const user = owner?.email
      ? staff.find(
          (u) => u.email?.toLowerCase() === owner!.email!.toLowerCase(),
        )
      : undefined;
    if (user) targets.push({ user, count: null });
    else if (owner?.email) typeFor(owner.name || metric, [], owner.email);
    else addMissing(metric, "owner_not_configured");
  } else
    for (const id of input.recipientUserIds ?? []) {
      const user = staff.find((u) => u.userId === id);
      if (!user) addMissing(id, "no_staff_record");
      else if (!user.email) addMissing(user.displayName, "no_email");
      else targets.push({ user, count: rowCount });
    }
  // An alert with nothing ticked has nobody to go to; the sender types one rather than being blocked.
  if (
    ["alertDepartment", "alertCoordinator"].includes(input.action) &&
    !input.departments?.length &&
    !input.items?.length &&
    !input.recipientUserIds?.length
  )
    typeFor("Recipient");

  const unit = UNIT_BY_KEY.get(input.unitKey)!.label;
  const narrowedRows = read?.rows ?? [];
  const draftFor = (
    recipient: string,
    rows: Record<string, unknown>[],
    departments: string[],
  ) => {
    // Aggregate datasets have a table but no patient rows to group.
    const count = read ? rows.length : (rowCount ?? 0);
    const summary = !selection ? "" : read ? summaryOf(rows) : countLine(count);
    const lines = (input.items ?? [])
      .filter(
        (item) =>
          !departments.length ||
          item.department === undefined ||
          departments.includes(item.department),
      )
      .map((item) => item.line);
    const tokens = {
      context: lines.join("\n"),
      unit,
      count: selection ? String(count) : "",
      segment: selection?.filters.casemix ?? "",
      sender: who.displayName,
      summary,
      recipient,
      metric: input.metric ?? "",
      department: departments.join(", "),
      link: emailLink(),
    };
    const body = fillTemplate(template.body, tokens);
    return {
      subject: fillTemplate(template.subject, tokens).slice(0, 250),
      // PRD: a summary in the body, even when an administered template omits it. The
      // follow-up request is the owner's wording, which already carries its count.
      body:
        summary && input.action !== "followup" && !body.includes(summary)
          ? `${body}${body ? "\n\n" : ""}${summary}`
          : body,
    };
  };

  const followup = FOLLOWUP_ACTIONS.includes(input.action);
  const filename = `octa-${selection?.kind ?? input.action}-${input.unitKey}`;
  const messages = targets.map((target) => {
    const own = target.uhids
      ? narrowedRows.filter((row) => target.uhids!.includes(String(row.uhid)))
      : target.departments
        ? narrowedRows.filter((row) =>
            target.departments!.includes(row.department as string),
          )
        : narrowedRows;
    return {
      recipient: {
        userId: target.user.userId,
        displayName: target.user.displayName,
        email: target.user.email,
      },
      rowCount: target.count,
      endpoint: followup
        ? "/api/octa/actions/followup"
        : "/api/octa/actions/email",
      send: {
        unitKey: input.unitKey,
        page: input.page,
        toUserId: target.user.userId,
        ...draftFor(
          target.user.displayName,
          own,
          target.departments ?? departmentsOf(own),
        ),
        ...(selection
          ? {
              filename,
              selection: {
                kind: selection.kind,
                filters: {
                  ...input.selection!.filters,
                  // The send re-reads its own rows by the same rule (ownRows): no patient id leaves.
                  ...(target.uhids || target.departments
                    ? { ownItems: true }
                    : {}),
                },
              },
            }
          : {}),
        // Keep across retries of this draft; press Send again only with a new draft.
        ...(followup ? { requestId: requestId() } : {}),
      },
    };
  });
  return {
    action: input.action,
    from: `${who.displayName} via Command Center`,
    template: { source: template.source },
    // A missing contact the sender can type does not block; one with no way to address it does.
    blocked: missing.some((m) => !typed.some((t) => t.label === m.name)),
    missing,
    messages,
    /** With no approved domain, typing is refused: the page says this instead of offering a box. */
    typedRefusal: domains.size ? null : TYPED_DOMAINS_EMPTY,
    /** No contact configured for these: the sender types To, then presses Send on each. */
    typed: typed.map((t) => ({
      label: t.label,
      ...(t.to ? { to: t.to } : {}),
      ...(t.note ? { note: t.note } : {}),
      send: {
        unitKey: input.unitKey,
        page: input.page,
        ...draftFor(
          t.departments.length ? `${t.departments[0]} SLM` : t.label,
          [],
          t.departments,
        ),
      },
    })),
    /** For list actions the sender picks To from the staff list, then sends this draft. */
    draft: {
      unitKey: input.unitKey,
      page: input.page,
      ...draftFor("", narrowedRows, departmentsOf(narrowedRows)),
      ...(selection ? { filename, selection: input.selection } : {}),
    },
    summary: selection
      ? { rowCount, ...(read?.status ? { status: read.status } : {}) }
      : null,
    attachment: selection ? { format: "xlsx", rowCount } : null,
    audit: {
      action: input.action,
      unitKey: input.unitKey,
      page: input.page,
      ...(selection ? { kind: selection.kind as DatasetKey } : {}),
      rowCount,
    },
  };
}

export { DatasetFailure };
