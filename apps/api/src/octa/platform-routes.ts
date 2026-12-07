import { checkRequest } from "@aster/runtime";
import { mountOctaExport } from "./platform/export.js";
import {
  configurationKeys,
  validTargets,
  normalizeConfiguration,
  type EffectiveConfiguration,
} from "./platform/configuration.js";
import {
  authorizeSelection,
  composeDraft,
  composeSchema,
  newActionCache,
  resolveSelection,
  SelectionRefused,
  type ActionCache,
} from "./platform/actions.js";
import { ownerSchema } from "./platform/configuration.js";
import { DatasetFailure } from "./platform/datasets.js";
import { slmRoutingSchema, SlmUnmapped } from "./platform/mail-config.js";
import { ReportDefinitionSchema } from "./platform/report-render.js";
import {
  MailUnavailableError,
  MAIL_FROM_ADDRESS,
  type Mail,
} from "./platform/smtp.js";
import { buildXlsx, XLSX_CONTENT_TYPE } from "./platform/xlsx.js";
import { mountOctaAccounts } from "./platform/accounts.js";
import { mountWhatsApp } from "./whatsapp/routes.js";
import { mountActionRoutes } from "../action/routes.js"; // am-ledger-tools
import { randomBytes } from "node:crypto";
import express from "express";
import { z } from "zod";
import type { OctaContext, OctaPrincipal } from "./context.js";
import {
  CLUSTERS,
  UNITS,
  UNIT_BY_KEY,
  UNIT_GROUPS,
  canonicalCluster,
} from "./units.js";
import { FILTER_NOTES } from "./data/filter-notes.js";
import { SLM_OWN_PAGES } from "./data/projection.js";
import { SPECIALTIES } from "./data/specialty.js";
import {
  deps,
  escapeHtml,
  istDate,
  queryAll,
  type Item,
  type Put,
} from "./platform/store.js";
import {
  clusterAssignments,
  contactConflict,
  authorizedRecipients,
  NO_CLUSTER,
  typedAddressRefusal,
  typedRecipientsAllowed,
  userUnits,
  createOctaUser,
  listUsers,
  OctaUserSchema,
  actionFieldsProblem, // am-actions-ux
  userIdSchema,
  userSk,
  USERS_PK,
  type OctaUser,
} from "./platform/users.js";
import {
  automaticEmailsOn,
  FOLLOWUPS_PK,
  REPORTS_PK,
  ScheduleSchema,
  type FollowUp,
  type Report,
} from "./platform/scheduler.js";

/** Resolved OCTA access for a signed-in user. Data lane consumes; platform lane implements. */
export type OctaProfile = {
  /** PRD role key: cxo | cluster-head | unit-head | unit-user | admin | doctor | ... */
  role: string;
  /** Unit keys from UNITS this user may see. */
  unitKeys: string[];
  /** May see patient-level rows (UHID, name). */
  patientDetail: boolean;
  /** May download / email. */
  exportAndEmail: boolean;
  /** Settings/config page. */
  admin: boolean;
  /** Doctor persona: own doctor name only. */
  doctorName?: string;
  /** SLM persona: the opd_captured.assigned name whose leads this user may see. */
  slmName?: string;
  /**
   * SLM persona: the admin's slmAccess setting. Off (default): own-lead pages only. On: also the
   * unit-wide Compliance, Conversion, Reports and Doctor pages; lists and SLM tables stay own-lead.
   */
  slmUnitTotals?: boolean;
  /** Per-page restrictions; consumers must enforce these as well as unit/doctor scope. */
  pages?: string[];
};

const ALL = UNITS.map((u) => u.key);
// The operations manager runs a unit day to day: the unit head's Command Center (review 2026-11-25).
const LEADERSHIP = ["cxo", "cluster-head", "unit-head", "ops-head"];
const CORE = [
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
];

async function octaUser(
  userId: string,
): Promise<{ user: OctaUser; item: Item } | null> {
  const item = await deps.db.get(deps.tables.config, USERS_PK, userSk(userId));
  const parsed = OctaUserSchema.safeParse(item?.user);
  return item && parsed.success ? { user: parsed.data, item } : null;
}

/** Role -> capabilities per PRD "Data access by role". Unknown/disabled users get no access. */
export async function octaProfile(
  principal: OctaPrincipal,
): Promise<OctaProfile> {
  const record = await octaUser(principal.userId);
  const none: OctaProfile = {
    role: "none",
    unitKeys: [],
    patientDetail: false,
    exportAndEmail: false,
    admin: false,
  };
  if (!record) return none;
  const u = record.user;
  if (u.disabled || (u.role === "admin" && !principal.scope.admin)) return none;
  const unitKeys = await userUnits(u);
  return {
    role: u.role,
    ...(u.pages ? { pages: u.pages } : {}),
    unitKeys,
    patientDetail: true, // doctor: own patients only, enforced by data lane via doctorName
    exportAndEmail: u.role !== "doctor",
    admin: u.role === "admin" && principal.scope.admin,
    ...(u.role === "doctor" ? { doctorName: u.doctorName } : {}),
    ...(u.role === "slm"
      ? {
          ...(u.slmName ? { slmName: u.slmName } : {}),
          slmUnitTotals: await slmUnitTotalsOn(),
        }
      : {}),
  };
}

/** Admin setting slmAccess.unitTotals; a missing or malformed value is off (own leads only). */
export const slmUnitTotalsOn = async (): Promise<boolean> => {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#slmAccess",
    "CURRENT",
  );
  return (
    (item?.value as { unitTotals?: unknown } | undefined)?.unitTotals === true
  );
};

/** PRD "Navigation by role"; per-user ticks only narrow. */
function navigation(profile: OctaProfile, ticks?: string[]) {
  const r = profile.role;
  const [landing, pages] =
    r === "none"
      ? ["no-access", []]
      : r === "doctor"
        ? ["doctor", ["doctor"]]
        : r === "admin"
          ? [
              "command-center",
              ["command-center", ...CORE, "doctor", "settings"],
            ]
          : LEADERSHIP.includes(r)
            ? ["command-center", ["command-center", ...CORE, "doctor"]]
            : r === "slm" && !profile.slmUnitTotals
              ? ["slm", SLM_OWN_PAGES]
              : ["compliance", [...CORE, "doctor"]];
  const allowed = ticks ? pages.filter((p) => ticks.includes(p)) : pages;
  return {
    landing: allowed.includes(landing as string)
      ? landing
      : (allowed[0] ?? "no-access"),
    pages: allowed,
    // Leadership keeps the tab row too (Cluster Head feedback): drilling alone hid the pages.
    tabRow: r !== "doctor",
  };
}

/** Append-only audit event (config table, partition per IST day). Throws on failure so callers fail closed. */
type AuditEvent = {
  actor: string;
  action: string;
  detail: Record<string, unknown>;
};
function auditWrite(event: AuditEvent): Put {
  const now = deps.now();
  const at = now.toISOString();
  return {
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istDate(now)}`,
      sk: `${at}#${randomBytes(12).toString("hex")}`,
      at,
      ...event,
    },
    ifNew: true,
  };
}
export async function audit(event: AuditEvent): Promise<void> {
  if (!(await deps.db.transact([auditWrite(event)])))
    throw new Error("audit collision");
}

const SETTING_KEYS = [
  "octaConvViews",
  "octaExceptions",
  "octaMetricOwners",
  "octaStatusBands",
  "octaDiagCfg",
  "targets",
  "users",
  "clusters",
  "capabilities",
  "serviceWindows",
  "arpd",
  "caseMix",
  "recipientGroups",
  "emailTemplates",
  "slmRouting",
  "automaticEmails",
  "typedEmailDomains",
  "slmAccess",
] as const;
const PER_USER = new Set(["octaConvViews"]);
const PREVIEW_READ_RESERVE_MS = 3000;
const json = z
  .json()
  .refine(
    (v) => Buffer.byteLength(JSON.stringify(v)) <= 100_000,
    "value too large",
  );
const settingValue: Record<string, z.ZodType> = {
  targets: z.record(
    z.string().min(1).max(64),
    z.union([
      z.number().nonnegative(),
      z.record(z.string().min(1).max(64), z.number().nonnegative()),
    ]),
  ),
  octaDiagCfg: z.record(z.string().min(1).max(64), z.number().nonnegative()),
  octaStatusBands: z.record(z.string().min(1).max(64), json),
  octaExceptions: z.union([
    z.array(json).max(100),
    z.record(z.string().max(64), json),
  ]),
  // Per unit, per metric; a flat metric entry is the group default (older saves).
  octaMetricOwners: z.record(
    z.string().max(64),
    z.union([ownerSchema, z.record(z.string().max(64), ownerSchema)]),
  ),
  // The column-layout UI saves { name: hiddenColumns }; older callers sent a list.
  octaConvViews: z.union([
    z.array(json).max(100),
    z.record(z.string().max(64), json),
  ]),
  capabilities: z.record(
    z.string().max(64),
    z
      .object({
        pet: z.boolean().optional(),
        linac: z.boolean().optional(),
        oppServiceIds: z.array(z.string().max(64)).max(1000).optional(),
      })
      .strict(),
  ),
  serviceWindows: z.record(
    z.string().max(64),
    z.record(z.string().max(64), z.number().int().min(1).max(365)),
  ),
  arpd: z.record(
    z.string().max(64),
    z.record(z.string().max(128), z.number().nonnegative()),
  ),
  caseMix: z.record(
    z.string().max(64),
    z.record(z.string().max(128), z.enum(["medical", "surgical"])),
  ),
  recipientGroups: z.record(
    z.string().max(64),
    z.array(z.string().email().max(254)).max(50),
  ),
  slmRouting: slmRoutingSchema,
  automaticEmails: z.object({ enabled: z.boolean() }).strict(),
  slmAccess: z.object({ unitTotals: z.boolean() }).strict(),
  typedEmailDomains: z
    .object({
      domains: z
        .array(
          z
            .string()
            .trim()
            .max(253)
            .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i),
        )
        .max(100),
    })
    .strict(),
  emailTemplates: z.record(
    z.string().max(64),
    z
      .object({ subject: z.string().max(250), body: z.string().max(10000) })
      .strict(),
  ),
  clusters: z.partialRecord(
    z.enum(ALL as [string, ...string[]]),
    z.preprocess(
      canonicalCluster,
      z.enum([
        ...CLUSTERS.map((c) => c.key as string),
        NO_CLUSTER,
      ] as unknown as [string, ...string[]]),
    ),
  ),
};
const putSettingSchema = z
  .object({ value: json, expectedVersion: z.number().int().nonnegative() })
  .strict();
const email = z.string().trim().toLowerCase().email().max(254);

const messageSchema = z
  .object({
    unitKey: z.enum(ALL as [string, ...string[]]),
    page: z
      .enum([
        "command-center",
        "compliance",
        "conversion",
        "advised",
        "pipeline",
        "slm",
        "reports",
        "doctor",
      ])
      .default("pipeline"),
    /** Exactly one of to or toUserId. toUserId names a person with no address on file. */
    to: z.array(email).min(1).max(1).optional(),
    toUserId: userIdSchema.optional(),
    /**
     * The sender typed this address, because no contact is configured yet. Only without a patient
     * list: a selection always keeps its recipients to authorized staff. Audited as typed.
     */
    typedRecipient: z.literal(true).optional(),
    cc: z.array(email).max(50).default([]),
    bcc: z.array(email).max(50).default([]),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(250)
      .regex(/^[^\r\n]+$/),
    body: z.string().min(1).max(100_000),
    /** Native Excel attachment, re-queried server-side. Client rows are never accepted. */
    selection: z
      .object({
        kind: z.string().min(1).max(64),
        filters: z.record(z.string().max(64), json),
      })
      .strict()
      .optional(),
    filename: z
      .string()
      .regex(/^[A-Za-z0-9 ._-]{1,100}$/)
      .optional(),
  })
  .strict();
const emailSchema = z.union([
  z.object({ messages: z.array(messageSchema).min(1).max(50) }).strict(),
  messageSchema,
]);
const followupSchema = messageSchema
  .omit({ typedRecipient: true })
  .extend({
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    slmHeadEmails: z.array(email).max(10).default([]),
  })
  .strict();
const reportSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9-]{8,40}$/)
      .optional(),
    name: z.string().trim().min(1).max(120),
    unitKey: z.string(),
    shared: z.boolean().default(false),
    definition: json,
    schedule: ScheduleSchema.nullable().optional(),
  })
  .strict();
const createUserSchema = z
  .object({
    userId: userIdSchema,
    password: z.string().min(12).max(1024),
    user: OctaUserSchema,
  })
  .strict();

/** Re-queries selected rows under BOTH actor and recipient scope. Client rows are never accepted. */
export const actionData: {
  resolve: (input: {
    actor: string;
    unitKey: string;
    page: string;
    recipients: string[];
    selection: NonNullable<z.infer<typeof messageSchema>["selection"]>;
    profile?: OctaProfile;
    cache?: ActionCache;
  }) => Promise<{
    rows: Record<string, unknown>[];
    header: string[];
    columns?: string[];
    departments?: string[];
    leadKeys?: string[];
  }>;
} = {
  resolve: (input) => resolveSelection(input),
};

type Message = Omit<z.infer<typeof messageSchema>, "to"> & { to: string[] };
type AttachmentAudit = {
  kind: string;
  rowCount: number;
  patientDetail: true;
};

async function toMail(
  m: Message,
  actor: string,
  displayName: string,
  profile: OctaProfile,
  cache: ActionCache,
): Promise<{
  mail: Mail;
  attachment?: AttachmentAudit;
  departments?: string[];
  leadKeys?: string[];
}> {
  const data = m.selection
    ? await actionData.resolve({
        actor,
        unitKey: m.unitKey,
        page: m.page,
        recipients: [...m.to, ...m.cc, ...m.bcc],
        selection: m.selection,
        profile,
        cache,
      })
    : undefined;
  const sender = `${displayName} via Command Center`;
  const replyTo = (await octaUser(actor))?.user.email;
  const columns = data
    ? (data.columns ?? [...new Set(data.rows.flatMap((r) => Object.keys(r)))])
    : [];
  return {
    mail: {
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      subject: m.subject,
      fromName: sender,
      ...(replyTo ? { replyTo } : {}),
      html: `<p>${escapeHtml(sender)}</p><p>${escapeHtml(m.body).replace(/\n/g, "<br>")}</p>`,
      ...(data
        ? {
            attachments: [
              {
                filename: `${m.filename ?? "octa-export"}.xlsx`,
                contentType: XLSX_CONTENT_TYPE,
                content: buildXlsx({
                  sheetName: m.selection!.kind,
                  meta: data.header,
                  columns,
                  rows: data.rows.map((row) =>
                    columns.map((c) => row[c] as string | number | null),
                  ),
                }),
              },
            ],
          }
        : {}),
    },
    ...(data
      ? {
          attachment: {
            kind: m.selection!.kind,
            rowCount: data.rows.length,
            patientDetail: true as const,
          },
          ...(data.departments ? { departments: data.departments } : {}),
          ...(data.leadKeys ? { leadKeys: data.leadKeys } : {}),
        }
      : {}),
  };
}

/** Exactly one addressing form; toUserId resolves to the address on file, or is named as missing. */
async function resolveAddressees(
  messages: z.infer<typeof messageSchema>[],
): Promise<
  | { ok: Message[] }
  | { invalid: true }
  | { missing: { userId: string; name: string; reason: string }[] }
> {
  if (messages.some((m) => !m.to === !m.toUserId)) return { invalid: true };
  if (messages.every((m) => m.to)) return { ok: messages as Message[] };
  const users = await listUsers();
  const missing: { userId: string; name: string; reason: string }[] = [];
  const ok: Message[] = [];
  for (const m of messages) {
    if (m.to) {
      ok.push(m as Message);
      continue;
    }
    const user = users.find((u) => u.userId === m.toUserId && !u.disabled);
    if (!user?.email) {
      const entry = {
        userId: m.toUserId!,
        name: user?.displayName ?? m.toUserId!,
        reason: user ? "no_email" : "no_staff_record",
      };
      if (!missing.some((x) => x.userId === entry.userId)) missing.push(entry);
      continue;
    }
    ok.push({ ...m, to: [user.email.toLowerCase()] });
  }
  return missing.length ? { missing } : { ok };
}

const mailFailure = (res: express.Response, error: unknown) => {
  if (error instanceof SlmUnmapped)
    return void res
      .status(422)
      .json({ error: "recipient_missing", missing: error.missing });
  if (error instanceof SelectionRefused)
    return void res.status(error.status).json({ error: error.code });
  res.status(503).json({
    error: "attachment_unavailable",
    ...(error instanceof DatasetFailure && error.reason
      ? { reason: error.reason }
      : {}),
  });
};

/** Per-user hourly send budget (config table counter, TTL-expired). */
async function allowSends(userId: string, n: number) {
  const hour = Math.floor(deps.now().getTime() / 3_600_000);
  return deps.db.bump(
    deps.tables.config,
    `OCTA#RATE#EMAIL#${userId}`,
    String(hour),
    n,
    200,
    (hour + 2) * 3600,
  );
}

async function notifyTargetChange(
  actor: string,
  before: unknown,
  after: unknown,
) {
  const changed = [
    ...new Set([
      ...Object.keys((before as object) ?? {}),
      ...Object.keys((after as object) ?? {}),
    ]),
  ].filter(
    (k) =>
      JSON.stringify((before as Record<string, unknown>)?.[k]) !==
      JSON.stringify((after as Record<string, unknown>)?.[k]),
  );
  if (!changed.length) return "not_required" as const;
  if (!(await automaticEmailsOn())) {
    await audit({
      actor,
      action: "email.target_change_held",
      detail: { metrics: changed, reason: "automatic_emails_off" },
    });
    return "switched_off" as const;
  }
  const ceos = (await listUsers())
    .filter((u) => u.role === "cxo" && u.email && !u.disabled)
    .map((u) => u.email!);
  if (!ceos.length) throw new Error("CEO recipient not configured");
  const rows = changed
    .map(
      (k) =>
        `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(JSON.stringify((before as Record<string, unknown>)?.[k] ?? null))}</td><td>${escapeHtml(JSON.stringify((after as Record<string, unknown>)?.[k] ?? null))}</td></tr>`,
    )
    .join("");
  await audit({
    actor,
    action: "email.target_change_attempt",
    detail: { to: ceos, metrics: changed },
  });
  await deps.sendMail({
    to: ceos,
    fromName: "Command Center",
    subject: "CarePro target change notice",
    html: `<p>${escapeHtml(actor)} changed CarePro KPI targets at ${escapeHtml(deps.now().toISOString())}.</p><table border="1" cellpadding="4"><tr><th>Metric</th><th>Before</th><th>After</th></tr>${rows}</table>`,
  });
  await audit({
    actor,
    action: "email.target_change_notice",
    detail: { to: ceos, metrics: changed },
  });
  return "sent" as const;
}

/** Only trusted restored principals may call this; never pass client-selected roles/scopes. */
export async function resolveEffectiveConfiguration(
  input: { actor: OctaPrincipal; unitKey: string; page: string },
  // Owned by one payload request only. Never cache profiles or projected scopes.
  recordsRead = new Map<string, Item | undefined>(),
): Promise<EffectiveConfiguration> {
  const profile = await octaProfile(input.actor);
  if (
    !UNIT_BY_KEY.has(input.unitKey) ||
    !profile.unitKeys.includes(input.unitKey) ||
    !navigation(profile, profile.pages).pages.includes(input.page)
  )
    throw new ConfigurationForbiddenError();
  const records: Record<string, Item | undefined> = {};
  for (const key of configurationKeys(input.page)) {
    const pk = `OCTA#SETTING#${key}`;
    const readKey = JSON.stringify([deps.tables.config, pk, "CURRENT"]);
    const record = recordsRead.has(readKey)
      ? recordsRead.get(readKey)
      : await deps.db.get(deps.tables.config, pk, "CURRENT");
    if (
      record !== undefined &&
      (record === null ||
        record.pk !== pk ||
        record.sk !== "CURRENT" ||
        !z.number().int().positive().safeParse(record.version).success ||
        !z.string().min(1).safeParse(record.updatedBy).success ||
        !z.iso.datetime().safeParse(record.updatedAt).success ||
        !settingValue[key]!.safeParse(record.value).success)
    )
      throw new Error("invalid effective configuration");
    recordsRead.set(readKey, record);
    records[key] = record;
  }
  return normalizeConfiguration(records, {
    page: input.page,
    unitKey: input.unitKey,
    clusterKey: canonicalCluster(
      (records.clusters?.value as Record<string, string> | undefined)?.[
        input.unitKey
      ] ?? UNIT_BY_KEY.get(input.unitKey)!.cluster,
    ),
  });
}
export class ConfigurationForbiddenError extends Error {}

export function mountOctaPlatform(
  app: express.Express,
  ctx: OctaContext,
): void {
  mountOctaExport(app, ctx);
  const invalidJson: express.ErrorRequestHandler = (_e, _req, res, next) => {
    void next;
    res.status(400).json({ error: "invalid_request" });
  };
  const body = [express.json({ limit: "2mb" }), invalidJson];
  const bad = (res: express.Response, error = "invalid_request") =>
    void res.status(400).json({ error });
  const forbid = (res: express.Response) =>
    void res.status(403).json({ error: "forbidden" });
  /** session -> (csrf) -> profile -> capability gate. Writes the error response and returns null on refusal. */
  const who = async (
    req: express.Request,
    res: express.Response,
    need: {
      mutation?: boolean;
      admin?: boolean;
      export?: boolean;
      page?: string;
    } = {},
  ) => {
    const s = await ctx.session(req, res);
    if (!s) return null;
    if (need.mutation && !ctx.protectedMutation(req))
      return (forbid(res), null);
    const profile = await octaProfile(s.principal);
    if (
      profile.role === "none" ||
      (need.admin && !profile.admin) ||
      (need.export && !profile.exportAndEmail)
    )
      return (forbid(res), null);
    if (
      need.page &&
      !navigation(profile, profile.pages).pages.includes(need.page)
    )
      return (forbid(res), null);
    return { principal: s.principal, profile, userId: s.principal.userId };
  };
  const parse = <T>(
    schema: z.ZodType<T>,
    value: unknown,
    res: express.Response,
  ): T | null => {
    const r = schema.safeParse(value);
    return r.success ? r.data : (bad(res), null);
  };
  // WhatsApp (docs/whatsapp/PRD.md): its own admin gate, plus Meta's public webhook.
  mountWhatsApp(app, { ctx, who, body, parse, auditWrite });
  // Integrator: staff WhatsApp replies and the staff share guard (am-staff-wa) joined to am-worklist.
  void import("../action/wiring.js")
    .then((m) => m.wireActionChannels())
    .catch((e: unknown) =>
      console.error(
        JSON.stringify({
          event: "action_wiring_failed",
          error: e instanceof Error ? e.name : "unknown",
        }),
      ),
    );

  app.get(
    "/api/octa/configuration",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      const q = parse(
        z
          .object({
            unitKey: z.string().min(1).max(64),
            page: z.string().min(1).max(64),
          })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      try {
        res.json(
          await resolveEffectiveConfiguration({
            actor: session.principal,
            ...q,
          }),
        );
      } catch (error) {
        if (error instanceof ConfigurationForbiddenError) return forbid(res);
        throw error;
      }
    }),
  );

  app.get(
    "/api/octa/me",
    ctx.guarded(async (req, res) => {
      const s = await ctx.session(req, res);
      if (!s) return;
      const profile = await octaProfile(s.principal);
      const record = await octaUser(s.principal.userId);
      const assign = await clusterAssignments();
      const units = UNITS.filter((u) => profile.unitKeys.includes(u.key)).map(
        (u) => ({ key: u.key, label: u.label, cluster: assign[u.key] }),
      );
      res.status(200).json({
        userId: s.principal.userId,
        displayName: record?.user.displayName ?? s.principal.displayName,
        email: record?.user.email ?? null,
        profile,
        ...navigation(profile, record?.user.pages),
        units,
        // Combined units (owner decision 2026-12-03): only pairs this user holds whole.
        unitGroups: UNIT_GROUPS.filter((g) =>
          g.members.every((m) => profile.unitKeys.includes(m.key)),
        ),
        clusters: CLUSTERS.filter((c) =>
          units.some((u) => u.cluster === c.key),
        ),
        // The line under the filters for a Payor or Specialty choice (owner, 2026-12-05).
        filterNotes: FILTER_NOTES,
      });
    }),
  );

  app.get(
    "/api/octa/recipients",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { export: true });
      if (!w) return;
      const q = parse(
        z
          .object({
            unitKey: z.enum(ALL as [string, ...string[]]),
            /** Staff picker search box: name or role, case-insensitive. */
            q: z.string().trim().max(100).optional(),
          })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      if (!w.profile.unitKeys.includes(q.unitKey)) return forbid(res);
      const recipients = [];
      const search = q.q?.toLowerCase();
      for (const u of await listUsers()) {
        if (
          !u.disabled &&
          u.role !== "doctor" &&
          (await userUnits(u)).includes(q.unitKey) &&
          (!search ||
            u.displayName.toLowerCase().includes(search) ||
            u.role.includes(search))
        )
          recipients.push({
            userId: u.userId,
            displayName: u.displayName,
            email: u.email ?? null,
            role: u.role,
          });
      }
      res.json({ recipients });
    }),
  );

  app.get(
    "/api/octa/audit",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { admin: true });
      if (!w) return;
      const q = parse(
        z
          .object({
            date: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .optional(),
            cursor: z.string().max(80).optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      const date = q.date ?? istDate(deps.now());
      const page = await deps.db.query(
        deps.tables.config,
        `OCTA#AUDIT#${date}`,
        {
          desc: true,
          limit: q.limit,
          ...(q.cursor ? { cursor: q.cursor } : {}),
        },
      );
      res.status(200).json({
        date,
        events: page.items.map(({ pk, ...e }) => {
          void pk;
          return e;
        }),
        nextCursor: page.cursor ?? null,
      });
    }),
  );

  const settingPk = (key: string, userId: string) =>
    PER_USER.has(key)
      ? `OCTA#SETTING#${key}#USER#${userId}`
      : `OCTA#SETTING#${key}`;
  const settingWho = (
    req: express.Request,
    res: express.Response,
    key: string,
    mutation = false,
  ) =>
    who(req, res, {
      mutation,
      admin: !PER_USER.has(key),
      page: PER_USER.has(key) ? undefined : "settings",
    });
  app.get(
    "/api/octa/settings/:key",
    ctx.guarded(async (req, res) => {
      const key = String(req.params.key);
      if (!(SETTING_KEYS as readonly string[]).includes(key))
        return void res.status(404).json({ error: "not_found" });
      const w = await settingWho(req, res, key);
      if (!w) return;
      if (key === "users")
        return void res
          .status(200)
          .json({ key, version: null, value: await listUsers() });
      const item = await deps.db.get(
        deps.tables.config,
        settingPk(key, w.userId),
        "CURRENT",
      );
      res.status(200).json({
        key,
        version: Number(item?.version ?? 0),
        value: item?.value ?? null,
        updatedBy: item?.updatedBy ?? null,
        updatedAt: item?.updatedAt ?? null,
        approval: item?.approval ?? null,
      });
    }),
  );
  // Settings' Test button. Reads and tells; sends nothing and stores no verdict (alerts.ts previewAlert).
  app.get(
    "/api/octa/alerts/preview",
    ctx.guarded(async (req, res) => {
      res.set("Cache-Control", "private, no-store");
      const w = await who(req, res, { admin: true, page: "settings" });
      if (!w) return;
      const { ALERT_RULES, previewAlert } = await import(
        "./platform/alerts.js"
      );
      const q = parse(
        z
          .object({ rule: z.enum(ALERT_RULES as [string, ...string[]]) })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      await audit({
        actor: w.userId,
        action: "octa.alerts.preview",
        detail: { rule: q.rule },
      });
      // One more week fits only with room for its read, which has a 12 s budget of its own.
      const hasTime = () => {
        try {
          return checkRequest() > PREVIEW_READ_RESERVE_MS;
        } catch {
          return false;
        }
      };
      res.json(await previewAlert(q.rule, deps.now(), hasTime));
    }),
  );
  // A user's own saved views. Conversion: a named set of departments, so a view the user keeps (say,
  // without the eleven specialties) is one pick. Every page with filters (review 2026-11-25): all its
  // filters under one name. Labels only, no patient data; another user never reads or changes them.
  const myViewsPk = (userId: string) => `OCTA#MYVIEWS#${userId}`;
  // Each page, and the permission it needs.
  const MY_VIEW_PAGES = {
    conversion: "conversion",
    command: "command-center",
    insights: "command-center",
    compliance: "compliance",
    advised: "advised",
    pipeline: "pipeline",
    slm: "slm",
    reports: "reports",
  } as const;
  // No "#": it separates the key's parts, so a name can never reach another view's key.
  const myViewName = z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((x) => !x.includes("#"));
  const myViewPage = z.enum(
    Object.keys(MY_VIEW_PAGES) as [keyof typeof MY_VIEW_PAGES],
  );
  const myViewKind = z.enum(["departments", "filters"]).default("departments");
  // Departments keep their original key (page#name); a filter view sits apart (page#flt#name).
  const myViewSk = (page: string, kind: string, name: string) =>
    kind === "filters" ? `${page}#flt#${name}` : `${page}#${name}`;
  const isFilters = (i: Item) => !!i.filters && typeof i.filters === "object";
  // A page's filters as the user set them: the same choices the page offers. No dates (every page
  // opens on this month) and no patient data.
  const viewFilters = z
    .object({
      payor: z.enum(["All", "CTI", "Non-CTI"]).optional(),
      base: z.enum(["op", "adv"]).optional(),
      casemix: z.enum(["All", "Medical", "Surgical"]).optional(),
      specialty: z.enum(SPECIALTIES).optional(),
      period: z.enum(["MoM", "QoQ", "YoY"]).optional(),
      departments: z
        .array(z.string().trim().min(1).max(200))
        .max(100)
        .optional(),
      // The Compliance page's Doctor multi-select, as its departments.
      doctors: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
      selects: z
        .record(z.string().regex(/^[a-z0-9-]{1,40}$/), z.string().max(200))
        .optional(),
    })
    .strict();
  app.get(
    "/api/octa/my-views",
    ctx.guarded(async (req, res) => {
      const q = parse(
        z.object({ page: myViewPage, kind: myViewKind }).strict(),
        req.query,
        res,
      );
      if (!q) return;
      const w = await who(req, res, { page: MY_VIEW_PAGES[q.page] });
      if (!w) return;
      const items = await queryAll(myViewsPk(w.userId), `${q.page}#`);
      res.status(200).json({
        views: items
          .filter(
            (i) => !i.deletedAt && isFilters(i) === (q.kind === "filters"),
          )
          .map((i) =>
            q.kind === "filters"
              ? { name: i.name, filters: i.filters ?? {} }
              : { name: i.name, departments: i.departments ?? [] },
          )
          .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      });
    }),
  );
  app.put(
    "/api/octa/my-views",
    body,
    ctx.guarded(async (req, res) => {
      const input = parse(
        z.union([
          z
            .object({
              page: myViewPage,
              name: myViewName,
              departments: z
                .array(z.string().trim().min(1).max(200))
                .min(1)
                .max(100),
            })
            .strict(),
          z
            .object({
              page: myViewPage,
              kind: z.literal("filters"),
              name: myViewName,
              filters: viewFilters,
            })
            .strict(),
        ]),
        req.body,
        res,
      );
      if (!input) return;
      const w = await who(req, res, {
        mutation: true,
        page: MY_VIEW_PAGES[input.page],
      });
      if (!w) return;
      const kind = "filters" in input ? "filters" : "departments";
      const existing = await queryAll(myViewsPk(w.userId), `${input.page}#`);
      if (
        existing.filter(
          (i) =>
            !i.deletedAt &&
            isFilters(i) === (kind === "filters") &&
            i.name !== input.name,
        ).length >= 50
      )
        return void res.status(422).json({ error: "too_many_views" });
      await deps.db.transact([
        {
          table: deps.tables.config,
          item: {
            pk: myViewsPk(w.userId),
            sk: myViewSk(input.page, kind, input.name),
            name: input.name,
            ...("filters" in input
              ? { filters: input.filters }
              : { departments: [...new Set(input.departments)] }),
            at: deps.now().toISOString(),
          },
        },
      ]);
      await audit({
        actor: w.userId,
        action: "my_view.save",
        detail: { page: input.page, name: input.name },
      });
      res.status(204).send();
    }),
  );
  app.delete(
    "/api/octa/my-views",
    ctx.guarded(async (req, res) => {
      const q = parse(
        z
          .object({ page: myViewPage, kind: myViewKind, name: myViewName })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      const w = await who(req, res, {
        mutation: true,
        page: MY_VIEW_PAGES[q.page],
      });
      if (!w) return;
      await deps.db.delete(
        deps.tables.config,
        myViewsPk(w.userId),
        myViewSk(q.page, q.kind, q.name),
      );
      await audit({
        actor: w.userId,
        action: "my_view.delete",
        detail: { page: q.page, name: q.name },
      });
      res.status(204).send();
    }),
  );
  // D-41: a saved Conversion view can be shared with its unit. Column choices only, no patient data.
  const sharedViewsPk = (unitKey: string) => `OCTA#CONVVIEWS#${unitKey}`;
  const sharedViewSchema = z
    .object({
      unitKey: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(80),
      hidden: z.array(z.string().min(1).max(100)).max(64),
    })
    .strict();
  app.get(
    "/api/octa/shared-conv-views",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { page: "conversion" });
      if (!w) return;
      const q = parse(
        z.object({ unitKey: z.string().min(1).max(64) }).strict(),
        req.query,
        res,
      );
      if (!q) return;
      if (!w.profile.unitKeys.includes(q.unitKey)) return forbid(res);
      const items = await queryAll(sharedViewsPk(q.unitKey), "VIEW#");
      res.status(200).json({
        views: items
          .filter((i) => !i.deletedAt)
          .map((i) => ({
            name: i.name,
            hidden: i.hidden,
            by: i.by,
            mine: i.by === w.userId,
          })),
      });
    }),
  );
  app.put(
    "/api/octa/shared-conv-views",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, page: "conversion" });
      if (!w) return;
      const input = parse(sharedViewSchema, req.body, res);
      if (!input) return;
      if (!w.profile.unitKeys.includes(input.unitKey)) return forbid(res);
      const sk = `VIEW#${input.name}`;
      const prior = await deps.db.get(
        deps.tables.config,
        sharedViewsPk(input.unitKey),
        sk,
      );
      // Someone else's shared view is theirs to change; an Admin may replace it.
      if (
        prior &&
        !prior.deletedAt &&
        prior.by !== w.userId &&
        !w.profile.admin
      )
        return forbid(res);
      await deps.db.transact([
        {
          table: deps.tables.config,
          item: {
            pk: sharedViewsPk(input.unitKey),
            sk,
            name: input.name,
            hidden: input.hidden,
            by: w.userId,
            at: deps.now().toISOString(),
          },
        },
      ]);
      await audit({
        actor: w.userId,
        action: "conversion_view.share",
        detail: { unitKey: input.unitKey, name: input.name },
      });
      res.status(204).send();
    }),
  );
  app.delete(
    "/api/octa/shared-conv-views",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, page: "conversion" });
      if (!w) return;
      const q = parse(
        z
          .object({
            unitKey: z.string().min(1).max(64),
            name: z.string().trim().min(1).max(80),
          })
          .strict(),
        req.query,
        res,
      );
      if (!q) return;
      if (!w.profile.unitKeys.includes(q.unitKey)) return forbid(res);
      const sk = `VIEW#${q.name}`;
      const prior = await deps.db.get(
        deps.tables.config,
        sharedViewsPk(q.unitKey),
        sk,
      );
      if (prior && prior.by !== w.userId && !w.profile.admin)
        return forbid(res);
      await deps.db.delete(deps.tables.config, sharedViewsPk(q.unitKey), sk);
      await audit({
        actor: w.userId,
        action: "conversion_view.unshare",
        detail: { unitKey: q.unitKey, name: q.name },
      });
      res.status(204).send();
    }),
  );
  app.get(
    "/api/octa/settings/:key/history",
    ctx.guarded(async (req, res) => {
      const key = String(req.params.key);
      if (!(SETTING_KEYS as readonly string[]).includes(key) || key === "users")
        return void res.status(404).json({ error: "not_found" });
      const w = await settingWho(req, res, key);
      if (!w) return;
      const q = parse(
        z.object({ cursor: z.string().max(80).optional() }).strict(),
        req.query,
        res,
      );
      if (!q) return;
      const page = await deps.db.query(
        deps.tables.config,
        settingPk(key, w.userId),
        {
          prefix: "V#",
          desc: true,
          limit: 50,
          ...(q.cursor ? { cursor: q.cursor } : {}),
        },
      );
      res.status(200).json({
        key,
        nextCursor: page.cursor ?? null,
        versions: page.items.map(({ pk, sk, ...v }) => {
          void pk;
          void sk;
          return v;
        }),
      });
    }),
  );
  app.put(
    "/api/octa/settings/:key",
    body,
    ctx.guarded(async (req, res) => {
      const key = String(req.params.key);
      if (!(SETTING_KEYS as readonly string[]).includes(key))
        return void res.status(404).json({ error: "not_found" });
      if (key === "users") return bad(res, "use_users_endpoint");
      const w = await settingWho(req, res, key, true);
      if (!w) return;
      const input = parse(putSettingSchema, req.body, res);
      if (!input) return;
      if (
        settingValue[key] &&
        !settingValue[key].safeParse(input.value).success
      )
        return bad(res);
      if (key === "targets" && !validTargets(input.value)) return bad(res);
      const pk = settingPk(key, w.userId);
      const prev = await deps.db.get(deps.tables.config, pk, "CURRENT");
      const version = input.expectedVersion + 1;
      const at = deps.now().toISOString();
      const approval =
        key === "targets"
          ? { state: "approved", version, actor: w.userId, at }
          : undefined;
      // The moment automatic emails came on: anything due earlier is skipped, never sent. Saving
      // "on" again keeps the moment; off and on again starts from the newest one.
      const value =
        key === "automaticEmails" &&
        (input.value as { enabled: boolean }).enabled
          ? {
              enabled: true,
              since:
                (prev?.value as { enabled?: unknown; since?: unknown })
                  ?.enabled === true
                  ? ((prev?.value as { since?: unknown }).since ??
                    prev?.updatedAt ??
                    at)
                  : at,
            }
          : input.value;
      const record = {
        ...(approval ? { approval } : {}),
        value,
        version,
        updatedBy: w.userId,
        updatedAt: at,
      };
      const ok = await deps.db.transact([
        auditWrite({
          actor: w.userId,
          action: "settings.update",
          detail: {
            key,
            version,
            before: prev?.value ?? null,
            after: value,
            ...(approval
              ? { approval, previousApproval: prev?.approval ?? null }
              : {}),
          },
        }),
        {
          table: deps.tables.config,
          item: { pk, sk: "CURRENT", ...record },
          ifVersion: input.expectedVersion,
        },
        {
          table: deps.tables.config,
          item: { pk, sk: `V#${String(version).padStart(10, "0")}`, ...record },
          ifNew: true,
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      let notification: "sent" | "failed" | "not_required" | "switched_off" =
        "not_required";
      if (key === "targets") {
        try {
          notification = await notifyTargetChange(
            w.userId,
            prev?.value,
            input.value,
          );
        } catch {
          notification = "failed";
          await audit({
            actor: w.userId,
            action: "email.target_change_notice_failed",
            detail: { version },
          });
        }
      }
      res.status(200).json({ key, ...record, notification });
    }),
  );

  app.get(
    "/api/octa/users",
    ctx.guarded(async (req, res) => {
      if (!(await who(req, res, { admin: true, page: "settings" }))) return;
      res.status(200).json({ users: await listUsers() });
    }),
  );
  app.post(
    "/api/octa/users",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, {
        mutation: true,
        admin: true,
        page: "settings",
      });
      if (!w) return;
      const input = parse(createUserSchema, req.body, res);
      if (!input) return;
      const clash = await contactConflict(input.user);
      if (clash) return void res.status(409).json({ error: clash });
      // --- am-actions-ux --- reporting line and channel make sense
      const actionProblem = actionFieldsProblem(
        input.userId,
        input.user,
        await listUsers(),
      );
      if (actionProblem) return bad(res, actionProblem);
      // --- end am-actions-ux ---
      if (
        !(await createOctaUser(
          input,
          auditWrite({
            actor: w.userId,
            action: "user.create",
            detail: { userId: input.userId, user: input.user },
          }),
        ))
      )
        return void res.status(409).json({ error: "user_exists" });
      res.status(201).json({ userId: input.userId, user: input.user });
    }),
  );
  app.put(
    "/api/octa/users/:userId",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, {
        mutation: true,
        admin: true,
        page: "settings",
      });
      if (!w) return;
      if (
        !z
          .object({
            user: OctaUserSchema,
            expectedVersion: z.number().int().positive(),
          })
          .strict()
          .safeParse(req.body).success
      )
        return bad(res);
      const userId = userIdSchema.safeParse(req.params.userId);
      const user = OctaUserSchema.safeParse(req.body?.user);
      const expectedVersion = z
        .number()
        .int()
        .positive()
        .safeParse(req.body?.expectedVersion);
      if (!userId.success || !user.success || !expectedVersion.success)
        return bad(res);
      const existing = await octaUser(userId.data);
      if (!existing) return void res.status(404).json({ error: "not_found" });
      // Auth-layer roleId is fixed at creation; crossing the admin boundary needs re-creation.
      if ((existing.user.role === "admin") !== (user.data.role === "admin"))
        return bad(res, "admin_role_change_requires_recreate");
      const clash = await contactConflict(user.data, userId.data);
      if (clash) return void res.status(409).json({ error: clash });
      // --- am-actions-ux --- reporting line and channel make sense
      const actionProblem = actionFieldsProblem(
        userId.data,
        user.data,
        await listUsers(),
      );
      if (actionProblem) return bad(res, actionProblem);
      // --- end am-actions-ux ---
      const ok = await deps.db.transact([
        auditWrite({
          actor: w.userId,
          action: "user.update",
          detail: {
            userId: userId.data,
            before: existing.user,
            after: user.data,
          },
        }),
        {
          table: deps.tables.config,
          item: {
            ...existing.item,
            user: user.data,
            version: expectedVersion.data + 1,
            updatedAt: deps.now().toISOString(),
          },
          ifVersion: expectedVersion.data,
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.status(200).json({
        userId: userId.data,
        user: user.data,
        version: expectedVersion.data + 1,
      });
    }),
  );

  mountOctaAccounts(app, ctx, { who, body, auditWrite });
  // --- am-ledger-tools --- the Actions workspace routes (/api/octa/ws/*), same handlers as the MCP tools
  mountActionRoutes(app, {
    guarded: ctx.guarded,
    protectedMutation: ctx.protectedMutation,
    async principal(req, res) {
      const s = await ctx.session(req, res);
      if (!s) return null;
      const { productionPrincipal } = await import(
        "../action/tools/runtime.js"
      );
      const p = await productionPrincipal(s.principal.userId, {
        sessionAdmin: !!s.principal.scope.admin,
        analyst: false,
      });
      if (!p) res.status(403).json({ error: "forbidden" });
      return p;
    },
    deps: async () =>
      (await import("../action/tools/runtime.js")).productionToolsDeps(),
  });
  // --- end am-ledger-tools ---

  app.post(
    "/api/octa/actions/email",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, export: true });
      if (!w) return;
      const input = parse(emailSchema, req.body, res);
      if (!input) return;
      const addressed = await resolveAddressees(
        "messages" in input ? input.messages : [input],
      );
      if ("invalid" in addressed) return bad(res);
      if ("missing" in addressed)
        return void res
          .status(422)
          .json({ error: "recipient_missing", missing: addressed.missing });
      const messages = addressed.ok;
      const cache = newActionCache();
      for (const m of messages) {
        if (m.typedRecipient && m.selection) return bad(res);
        const everyone = [...m.to, ...m.cc, ...m.bcc];
        const copies = [...m.cc, ...m.bcc];
        // A patient list stays with authorized staff, every line of it.
        const staffOnly = !!m.selection;
        if (
          !w.profile.unitKeys.includes(m.unitKey) ||
          !navigation(w.profile, w.profile.pages).pages.includes(m.page) ||
          !(staffOnly
            ? await authorizedRecipients(m.unitKey, everyone)
            : (await typedRecipientsAllowed(m.unitKey, everyone)) &&
              (m.typedRecipient ||
                (await authorizedRecipients(m.unitKey, m.to))))
        )
          return forbid(res);
        const refusal = staffOnly
          ? null
          : await typedAddressRefusal(
              m.unitKey,
              m.typedRecipient ? m.to : [],
              copies,
            );
        if (refusal)
          return void res
            .status(403)
            .json({ error: "domain_not_approved", message: refusal });
        if (m.selection)
          try {
            await authorizeSelection({
              profile: w.profile,
              unitKey: m.unitKey,
              recipients: [...m.to, ...m.cc, ...m.bcc],
              selection: m.selection,
              cache,
            });
          } catch (error) {
            return mailFailure(res, error);
          }
      }
      if (
        !(await allowSends(
          w.userId,
          messages.reduce(
            (n, m) => n + m.to.length + m.cc.length + m.bcc.length,
            0,
          ),
        ))
      )
        return void res.status(429).json({ error: "rate_limited" });
      // Build every attachment first: if any cannot be built, nothing goes to anyone.
      const prepared: Awaited<ReturnType<typeof toMail>>[] = [];
      try {
        for (const m of messages)
          prepared.push(
            await toMail(
              m,
              w.userId,
              w.principal.displayName,
              w.profile,
              cache,
            ),
          );
      } catch (error) {
        return mailFailure(res, error);
      }
      // Personalised multi-send: one email per message, each with only its own rows.
      let unavailable = false;
      const results: {
        to: string[];
        status: "sent" | "failed" | "uncertain";
      }[] = [];
      for (const [index, m] of messages.entries()) {
        const { mail, attachment } = prepared[index]!;
        const scope = {
          unitKey: m.unitKey,
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          ...(m.typedRecipient ? { typedRecipient: true } : {}),
          ...(attachment ? { attachment } : {}),
        };
        try {
          await audit({
            actor: w.userId,
            action: "email.attempt",
            detail: scope,
          });
          await deps.sendMail(mail);
          results.push({ to: m.to, status: "sent" });
        } catch (error) {
          // Only a definite refusal is "failed". Anything else may have been delivered.
          const definite = error instanceof MailUnavailableError;
          unavailable ||= definite;
          results.push({ to: m.to, status: definite ? "failed" : "uncertain" });
        }
        await audit({
          actor: w.userId,
          action: "email.send",
          detail: { ...scope, status: results.at(-1)!.status },
        });
      }
      res
        .status(
          unavailable
            ? 503
            : results.every((r) => r.status === "sent")
              ? 200
              : 502,
        )
        .json({
          results,
          ...(unavailable ? { error: "email_transport_unavailable" } : {}),
        });
    }),
  );
  /** Draft only: template, staff To, summary, attachment facts. Never sends, never returns rows. */
  app.post(
    "/api/octa/actions/compose",
    body,
    ctx.guarded(async (req, res) => {
      const raw = composeSchema.safeParse(req.body);
      const w = await who(req, res, {
        mutation: true,
        export: true,
        ...(raw.success ? { page: raw.data.page } : {}),
      });
      if (!w) return;
      if (!raw.success) return bad(res);
      if (
        !UNIT_BY_KEY.has(raw.data.unitKey) ||
        !w.profile.unitKeys.includes(raw.data.unitKey)
      )
        return forbid(res);
      try {
        const { audit: detail, ...draft } = await composeDraft(raw.data, {
          userId: w.userId,
          displayName: w.principal.displayName,
          profile: w.profile,
          principal: w.principal,
        });
        await audit({ actor: w.userId, action: "email.compose", detail });
        res.json({ ...draft, sender: MAIL_FROM_ADDRESS });
      } catch (error) {
        if (error instanceof SelectionRefused)
          return void res.status(error.status).json({ error: error.code });
        if (error instanceof DatasetFailure)
          return void res.status(error.status).json({
            error: error.code,
            ...(error.reason ? { reason: error.reason } : {}),
          });
        throw error;
      }
    }),
  );
  app.get(
    "/api/octa/followups",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { export: true });
      if (!w) return;
      const followups = (await queryAll(FOLLOWUPS_PK, "FU#"))
        .map((i) => i.followup as FollowUp)
        .filter(
          (f) =>
            w.profile.unitKeys.includes(f.unitKey) &&
            navigation(w.profile, w.profile.pages).pages.includes(
              f.page ?? "pipeline",
            ) &&
            (f.requesterUserId === w.userId || w.profile.admin),
        );
      res.json({ followups });
    }),
  );

  app.post(
    "/api/octa/actions/followup",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, export: true });
      if (!w) return;
      const parsed = parse(followupSchema, req.body, res);
      if (!parsed) return;
      const addressed = await resolveAddressees([parsed]);
      if ("invalid" in addressed) return bad(res);
      if ("missing" in addressed)
        return void res
          .status(422)
          .json({ error: "recipient_missing", missing: addressed.missing });
      const input = {
        ...parsed,
        to: addressed.ok[0]!.to,
      };
      // Follow-up rows reach only the SLM the Settings mapping names.
      const filters = input.selection?.filters as
        | { ownItems?: unknown }
        | undefined;
      if (input.selection && filters?.ownItems !== true)
        return bad(res, "followup_requires_mapped_slm");
      const cache = newActionCache();
      if (
        !w.profile.unitKeys.includes(input.unitKey) ||
        !navigation(w.profile, w.profile.pages).pages.includes(input.page) ||
        !(await authorizedRecipients(input.unitKey, [
          ...input.to,
          ...input.cc,
          ...input.bcc,
          ...input.slmHeadEmails,
        ]))
      )
        return forbid(res);
      if (input.selection)
        try {
          await authorizeSelection({
            profile: w.profile,
            unitKey: input.unitKey,
            recipients: [...input.to, ...input.cc, ...input.bcc],
            selection: input.selection,
            cache,
          });
        } catch (error) {
          return mailFailure(res, error);
        }
      const id = `${w.userId}-${input.requestId}`;
      const existing = await deps.db.get(
        deps.tables.config,
        FOLLOWUPS_PK,
        `FU#${id}`,
      );
      if (existing) {
        const prior = existing.followup as FollowUp;
        if (
          !w.profile.unitKeys.includes(prior.unitKey) ||
          !navigation(w.profile, w.profile.pages).pages.includes(
            prior.page ?? "pipeline",
          )
        )
          return forbid(res);
        // A replay never resends; it reports what is on record, including "uncertain".
        return void res.status(409).json({
          error: "request_already_recorded",
          id,
          deliveryStatus: prior.deliveryStatus,
        });
      }
      const requesterEmail = (await octaUser(w.userId))?.user.email;
      if (!requesterEmail) return bad(res, "requester_email_missing");
      if (
        !(await allowSends(
          w.userId,
          input.to.length + input.cc.length + input.bcc.length,
        ))
      )
        return void res.status(429).json({ error: "rate_limited" });
      // Before the durable record: a build failure sent nothing, so the requestId stays usable.
      let prepared: Awaited<ReturnType<typeof toMail>>;
      try {
        prepared = await toMail(
          input,
          w.userId,
          w.principal.displayName,
          w.profile,
          cache,
        );
      } catch (error) {
        return mailFailure(res, error);
      }
      const followup: FollowUp = {
        id,
        requesterUserId: w.userId,
        requesterEmail,
        to: input.to,
        slmHeadEmails: input.slmHeadEmails,
        unitKey: input.unitKey,
        subject: input.subject,
        page: input.page,
        ...(prepared.departments ? { departments: prepared.departments } : {}),
        ...(prepared.attachment ? { count: prepared.attachment.rowCount } : {}),
        // For the nudge's check that a lead is still open: filters and one-way keys, no identifiers.
        ...(input.selection && prepared.leadKeys?.length
          ? {
              selection: {
                kind: input.selection.kind,
                filters: Object.fromEntries(
                  Object.entries(input.selection.filters).filter(
                    ([k]) => k !== "uhids" && k !== "exceptUhids",
                  ),
                ),
              },
              leadKeys: prepared.leadKeys,
            }
          : {}),
        createdAt: deps.now().toISOString(),
        deliveryStatus: "pending",
      };
      const item = { pk: FOLLOWUPS_PK, sk: `FU#${id}`, followup, version: 1 };
      if (
        !(await deps.db.transact([
          { table: deps.tables.config, item, ifNew: true },
          auditWrite({
            actor: w.userId,
            action: "followup.attempt",
            detail: {
              id,
              unitKey: input.unitKey,
              to: input.to,
              ...(prepared.attachment
                ? { attachment: prepared.attachment }
                : {}),
            },
          }),
        ]))
      )
        return void res
          .status(409)
          .json({ error: "request_already_recorded", id });
      let deliveryStatus: "sent" | "failed" | "uncertain" = "uncertain";
      try {
        await deps.sendMail(prepared.mail);
        deliveryStatus = "sent";
      } catch (error) {
        if (error instanceof MailUnavailableError) deliveryStatus = "failed";
        /* Never retry an uncertain delivery automatically. */
      }
      if (
        !(await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              ...item,
              followup: { ...followup, deliveryStatus },
              version: 2,
            },
            ifVersion: 1,
          },
          auditWrite({
            actor: w.userId,
            action: "followup.request",
            detail: {
              id,
              unitKey: input.unitKey,
              to: input.to,
              deliveryStatus,
            },
          }),
        ]))
      )
        throw new Error("follow-up outcome requires reconciliation");
      res
        .status(
          deliveryStatus === "sent"
            ? 201
            : deliveryStatus === "failed"
              ? 503
              : 502,
        )
        .json({
          id,
          deliveryStatus,
          ...(deliveryStatus === "failed"
            ? { error: "email_transport_unavailable" }
            : {}),
        });
    }),
  );
  app.post(
    "/api/octa/actions/followup/:id/close",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true });
      if (!w) return;
      const item = await deps.db.get(
        deps.tables.config,
        FOLLOWUPS_PK,
        `FU#${String(req.params.id)}`,
      );
      const f = item?.followup as FollowUp | undefined;
      if (!item || !f) return void res.status(404).json({ error: "not_found" });
      if (
        !w.profile.exportAndEmail ||
        !w.profile.unitKeys.includes(f.unitKey) ||
        !navigation(w.profile, w.profile.pages).pages.includes(
          f.page ?? "pipeline",
        ) ||
        (f.requesterUserId !== w.userId && !w.profile.admin)
      )
        return forbid(res);
      const version = Number(item.version ?? 0);
      if (
        !(await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              ...item,
              followup: { ...f, closedAt: deps.now().toISOString() },
              version: version + 1,
            },
            ifVersion: version,
          },
          auditWrite({
            actor: w.userId,
            action: "followup.close",
            detail: { id: f.id },
          }),
        ]))
      )
        return void res.status(409).json({ error: "version_conflict" });
      res.status(204).send();
    }),
  );

  const visible = (r: Report, w: { userId: string; profile: OctaProfile }) =>
    w.profile.unitKeys.includes(r.unitKey) &&
    (r.ownerUserId === w.userId || w.profile.admin || r.shared);
  app.get(
    "/api/octa/reports",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { export: true, page: "reports" });
      if (!w) return;
      const items = await queryAll(REPORTS_PK, "REPORT#");
      res.status(200).json({
        // Schedules only send while the admin switch is on; the form says so when it is off.
        automaticEmails: await automaticEmailsOn(),
        reports: items
          .filter((i) => !i.deletedAt)
          .map((i) => i.report as Report)
          .filter((r) => visible(r, w)),
      });
    }),
  );
  app.post(
    "/api/octa/reports",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, {
        mutation: true,
        export: true,
        page: "reports",
      });
      if (!w) return;
      const input = parse(reportSchema, req.body, res);
      if (!input) return;
      if (
        !UNIT_BY_KEY.has(input.unitKey) ||
        !w.profile.unitKeys.includes(input.unitKey)
      )
        return forbid(res);
      if (!w.profile.exportAndEmail) return forbid(res);
      // A schedule runs unattended, so its scope must be runnable now, not fail on first send.
      if (
        input.schedule &&
        !ReportDefinitionSchema.safeParse(input.definition).success
      )
        return bad(res, "invalid_report_definition");
      if (
        input.schedule &&
        !(await authorizedRecipients(input.unitKey, input.schedule.recipients))
      )
        return forbid(res);
      const id = input.id ?? randomBytes(9).toString("hex");
      const existing = await deps.db.get(
        deps.tables.config,
        REPORTS_PK,
        `REPORT#${id}`,
      );
      const prior = existing?.report as Report | undefined;
      if (existing?.deletedAt)
        return void res.status(404).json({ error: "not_found" });
      if (prior && !w.profile.unitKeys.includes(prior.unitKey))
        return forbid(res);
      if (prior && prior.ownerUserId !== w.userId && !w.profile.admin)
        return forbid(res);
      if (!prior && input.id)
        return void res.status(404).json({ error: "not_found" });
      // A saved report keeps its unit: an edit from another unit's page must not move its emails.
      if (prior && input.unitKey !== prior.unitKey)
        return bad(res, "report_unit_fixed");
      const report: Report = {
        id,
        ownerUserId: prior?.ownerUserId ?? w.userId,
        name: input.name,
        unitKey: input.unitKey,
        shared: input.shared,
        definition: input.definition,
        ...(input.schedule ? { schedule: input.schedule } : {}),
        ...(prior?.lastSentDate ? { lastSentDate: prior.lastSentDate } : {}),
      };
      const version = Number(existing?.version ?? 0);
      if (
        !(await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              pk: REPORTS_PK,
              sk: `REPORT#${id}`,
              report,
              version: version + 1,
            },
            ifVersion: version,
          },
          auditWrite({
            actor: w.userId,
            action: prior ? "report.update" : "report.create",
            detail: {
              id,
              name: report.name,
              unitKey: report.unitKey,
              schedule: report.schedule ?? null,
            },
          }),
        ]))
      )
        return void res.status(409).json({ error: "version_conflict" });
      res.status(prior ? 200 : 201).json({ report });
    }),
  );
  app.delete(
    "/api/octa/reports/:id",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, {
        mutation: true,
        export: true,
        page: "reports",
      });
      if (!w) return;
      const sk = `REPORT#${String(req.params.id)}`;
      const item = await deps.db.get(deps.tables.config, REPORTS_PK, sk);
      const r = item?.report as Report | undefined;
      if (!r || !item || item.deletedAt)
        return void res.status(404).json({ error: "not_found" });
      if (!w.profile.unitKeys.includes(r.unitKey)) return forbid(res);
      if (r.ownerUserId !== w.userId && !w.profile.admin) return forbid(res);
      if (
        !(await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              ...item,
              deletedAt: deps.now().toISOString(),
              version: Number(item.version) + 1,
            },
            ifVersion: Number(item.version),
          },
          auditWrite({
            actor: w.userId,
            action: "report.delete",
            detail: { id: r.id, name: r.name },
          }),
        ]))
      )
        return void res.status(409).json({ error: "version_conflict" });
      res.status(204).send();
    }),
  );
}
