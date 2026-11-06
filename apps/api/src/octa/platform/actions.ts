import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { DrillFilter } from "../data/drill-filter.js";
import { ageSubsetSchema, departmentSchema } from "../data/drill-filter.js";
import { payloadPages } from "../data/projection.js";
import type { OctaPrincipal } from "../context.js";
import {
  resolveEffectiveConfiguration,
  type OctaProfile,
} from "../platform-routes.js";
import { UNIT_BY_KEY } from "../units.js";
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
import { deps, istDate } from "./store.js";
import { listUsers, userUnits, type OctaUser } from "./users.js";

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
    doctor: z.string().trim().min(1).max(200).optional(),
    department: departmentSchema.optional(),
    ageSubset: ageSubsetSchema.optional(),
    /** One SLM's own rows (personalised multi-send). Checked against the To recipient. */
    slm: z.string().min(1).max(200).optional(),
    /** Ticked rows. Only narrows the re-query; never grants or adds a row. */
    uhids: z.array(z.string().min(1).max(64)).min(1).max(10000).optional(),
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
    (filters.ageSubset !== undefined && kind !== "pipeline") ||
    (filters.department !== undefined &&
      !["pipeline", "olderOpen", "lost"].includes(kind)) ||
    (!patient && (filters.slm !== undefined || filters.uhids !== undefined))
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
    ...(f.doctor ? { doctor: f.doctor } : {}),
    ...(f.department !== undefined ? { department: f.department } : {}),
    ...(f.ageSubset ? { ageSubset: f.ageSubset } : {}),
  };
};

const sameName = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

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
 * unit, every recipient may too, and an SLM-narrowed list only goes to that SLM.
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
  const slm = selection.filters.slm;
  if (slm !== undefined) {
    const to = input.recipients[0];
    const user = to ? byEmail(to) : undefined;
    if (!sameName(user?.displayName, slm))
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
  const { slm, uhids } = selection.filters;
  if (slm === undefined && !uhids) return read;
  const ticked = uhids ? new Set(uhids) : undefined;
  return {
    ...read,
    rows: read.rows.filter(
      (row) =>
        (slm === undefined || sameName(row.slm, slm)) &&
        (!ticked || ticked.has(String(row.uhid))),
    ),
  };
};

export async function selectionTable(
  unitKey: string,
  selection: Selection,
  profile: OctaProfile,
  cache: ActionCache,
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
  const read = narrow(await readCached(unitKey, selection, cache), selection);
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
  const { table } = await selectionTable(
    input.unitKey,
    selection,
    input.profile,
    cache,
  );
  if (!table.rows.length) throw new SelectionRefused("selection_empty");
  return {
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
    /** Named people from a row or ticked rows, looked up in the unit staff list. */
    recipients: z
      .array(z.string().trim().min(1).max(200))
      .min(1)
      .max(50)
      .optional(),
    metric: z.string().min(1).max(64).optional(),
  })
  .strict();

/**
 * Default wording is taken from the v21 prototype's mail actions with unbacked figures
 * removed. Follow-up wording is PRD OPEN-6 and metric, department and coordinator alerts
 * need figures this server does not hold, so those start blank for an admin template.
 */
const DEFAULT_TEMPLATES: Partial<
  Record<ComposeAction, { subject: string; body: string }>
> = {
  sendLeads: {
    subject: "Pipeline leads — {segment} ({count} open)",
    body: "Hi Ops Head,\n\nPlease action the {count} open {segment} leads for {unit}. Assign SLM follow-up on the never-called and stale items first, and confirm coverage by EOD.\n\n{summary}\n\n— OCTA Command Center",
  },
  workNow: {
    subject: "Work now — stale pipeline ({unit})",
    body: "Hi {recipient},\n\nThese leads have been stale for more than 14 days and need to be worked on priority today. Please call the leads, log an estimate and update the challenge status by EOD:\n\n{summary}\n\n— OCTA Command Center",
  },
  lostList: {
    subject: "Lost leads to recover — {unit} ({count} leads)",
    body: "The following advised leads were lost and are worth a recovery attempt.\n\n{summary}\n\n— OCTA Command Center",
  },
  reconList: {
    subject: "Admitted without OPD advice — {unit} ({count} cases)",
    body: "These HIS admissions have no matching OPD advice in OCTA. Please investigate how these admissions are occurring without an advice being logged.\n\n{summary}\n\n— OCTA Command Center",
  },
  hco: {
    subject: "Performance gaps — {unit}",
    body: "Hi {recipient},\n\nPlease review your unit's OCTA performance: capture, advisory marking, OP to IP and stale pipeline. Recovery plans requested by EOD.\n\n— OCTA Command Center",
  },
  metricOwner: {
    subject: "[OCTA] Action needed — {metric} metric",
    body: "Hi {recipient},\n\n— OCTA Command Center",
  },
};

const FOLLOWUP_ACTIONS: readonly ComposeAction[] = ["followup", "workNow"];
const GROUPED_BY_SLM: readonly ComposeAction[] = ["followup", "workNow"];
const fill = (text: string, tokens: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => tokens[name] ?? whole);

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

export type Missing = { name: string; reason: string };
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
  if (GROUPED_BY_SLM.includes(input.action) && !selection)
    throw new SelectionRefused("invalid_selection", 400);

  const staff: StaffUser[] = [];
  for (const user of await allUsers(cache))
    if (
      !user.disabled &&
      user.role !== "doctor" &&
      (await userUnits(user)).includes(input.unitKey)
    )
      staff.push(user);

  const setting = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#emailTemplates",
    "CURRENT",
  );
  const configured = (
    setting?.value as
      | Record<string, { subject?: unknown; body?: unknown }>
      | undefined
  )?.[input.action];
  const template =
    typeof configured?.subject === "string" &&
    typeof configured.body === "string"
      ? {
          subject: configured.subject,
          body: configured.body,
          source: "settings",
        }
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
    rowCount = loaded.table.rows.length;
  }

  const missing: Missing[] = [];
  const addMissing = (name: string, reason: string) => {
    if (!missing.some((m) => m.name === name)) missing.push({ name, reason });
  };
  const byName = (name: string) => {
    const found = staff.filter((u) => sameName(u.displayName, name));
    if (found.length !== 1) {
      addMissing(
        name,
        found.length ? "ambiguous_staff_record" : "no_staff_record",
      );
      return undefined;
    }
    if (!found[0]!.email) {
      addMissing(name, "no_email");
      return undefined;
    }
    return found[0]!;
  };

  /** One target per message; slm marks personalised rows. */
  const targets: { user: StaffUser; slm?: string; count: number | null }[] = [];
  if (GROUPED_BY_SLM.includes(input.action) && read) {
    const groups = new Map<string, number>();
    for (const row of narrow(read, selection!).rows) {
      const name =
        typeof row.slm === "string" && row.slm.trim() ? row.slm : "Unassigned";
      groups.set(name, (groups.get(name) ?? 0) + 1);
    }
    for (const [name, count] of groups) {
      const user = name === "Unassigned" ? undefined : byName(name);
      if (name === "Unassigned") addMissing(name, "no_staff_record");
      if (user) targets.push({ user, slm: name, count });
    }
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
    else addMissing(metric, "owner_not_configured");
  } else
    for (const name of input.recipients ?? []) {
      const user = byName(name);
      if (user) targets.push({ user, count: rowCount });
    }
  // HCO, department and coordinator SLMs have no source mapping: the caller names them.
  if (
    ["hco", "alertDepartment", "alertCoordinator"].includes(input.action) &&
    !input.recipients?.length
  )
    addMissing(input.action === "hco" ? "HCO" : "Recipient", "not_configured");

  const unit = UNIT_BY_KEY.get(input.unitKey)!.label;
  const narrowedRows = read && selection ? narrow(read, selection).rows : [];
  const draftFor = (recipient: string, rows: Record<string, unknown>[]) => {
    // Aggregate datasets have a table but no patient rows to group.
    const count = read ? rows.length : (rowCount ?? 0);
    const summary = !selection ? "" : read ? summaryOf(rows) : countLine(count);
    const tokens = {
      unit,
      count: selection ? String(count) : "",
      segment: selection?.filters.casemix ?? "",
      sender: who.displayName,
      summary,
      recipient,
      metric: input.metric ?? "",
    };
    const body = fill(template.body, tokens);
    return {
      subject: fill(template.subject, tokens),
      // PRD: a summary in the body, even when an administered template omits it.
      body:
        summary && !body.includes(summary)
          ? `${body}${body ? "\n\n" : ""}${summary}`
          : body,
    };
  };

  const followup = FOLLOWUP_ACTIONS.includes(input.action);
  const filename = `octa-${selection?.kind ?? input.action}-${input.unitKey}`;
  const messages = targets.map((target) => {
    const own = target.slm
      ? narrowedRows.filter((row) => sameName(row.slm, target.slm))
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
        ...draftFor(target.user.displayName, own),
        ...(selection
          ? {
              filename,
              selection: {
                kind: selection.kind,
                filters: {
                  ...input.selection!.filters,
                  ...(target.slm ? { slm: target.slm } : {}),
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
    blocked: missing.length > 0,
    missing,
    messages,
    /** For list actions the sender picks To from the staff list, then sends this draft. */
    draft: {
      unitKey: input.unitKey,
      page: input.page,
      ...draftFor("", narrowedRows),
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
