import { mountOctaExport } from "./platform/export.js";
import {
  configurationKeys,
  validTargets,
  normalizeConfiguration,
  type EffectiveConfiguration,
} from "./platform/configuration.js";
import { MailUnavailableError } from "./platform/smtp.js";
import { randomBytes } from "node:crypto";
import express from "express";
import { z } from "zod";
import type { OctaContext, OctaPrincipal } from "./context.js";
import { CLUSTERS, UNITS, UNIT_BY_KEY } from "./units.js";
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
  authorizedRecipients,
  userUnits,
  createOctaUser,
  listUsers,
  OctaUserSchema,
  userIdSchema,
  userSk,
  USERS_PK,
  type OctaUser,
} from "./platform/users.js";
import {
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
  /** Per-page restrictions; consumers must enforce these as well as unit/doctor scope. */
  pages?: string[];
};

const ALL = UNITS.map((u) => u.key);
const LEADERSHIP = ["cxo", "cluster-head", "unit-head"];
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
  if (!record) {
    // Pre-OCTA admin accounts (e.g. shubham) keep full access.
    const exists = await deps.db.get(
      deps.tables.config,
      USERS_PK,
      userSk(principal.userId),
    );
    return !exists && principal.scope.admin
      ? {
          role: "admin",
          unitKeys: ALL,
          patientDetail: true,
          exportAndEmail: true,
          admin: true,
        }
      : none;
  }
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
  };
}

/** PRD "Navigation by role"; per-user ticks only narrow. */
function navigation(profile: OctaProfile, ticks?: string[]) {
  const r = profile.role;
  const [landing, pages] =
    r === "none"
      ? ["no-access", []]
      : r === "doctor"
        ? ["doctor", ["doctor"]]
        : r === "admin"
          ? ["settings", ["command-center", ...CORE, "doctor", "settings"]]
          : LEADERSHIP.includes(r)
            ? ["command-center", ["command-center", ...CORE, "doctor"]]
            : ["compliance", [...CORE, "doctor"]];
  const allowed = ticks ? pages.filter((p) => ticks.includes(p)) : pages;
  return {
    landing: allowed.includes(landing as string)
      ? landing
      : (allowed[0] ?? "no-access"),
    pages: allowed,
    tabRow: !LEADERSHIP.includes(r) && r !== "doctor",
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
] as const;
const PER_USER = new Set(["octaConvViews"]);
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
  octaMetricOwners: z.record(z.string().max(64), json),
  octaConvViews: z.array(json).max(100),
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
  emailTemplates: z.record(
    z.string().max(64),
    z
      .object({ subject: z.string().max(250), body: z.string().max(10000) })
      .strict(),
  ),
  clusters: z.partialRecord(
    z.enum(ALL as [string, ...string[]]),
    z.enum(CLUSTERS.map((c) => c.key) as [string, ...string[]]),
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
    to: z.array(email).min(1).max(1),
    cc: z.array(email).max(50).default([]),
    bcc: z.array(email).max(50).default([]),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(250)
      .regex(/^[^\r\n]+$/),
    body: z.string().min(1).max(100_000),
    /** Excel attachment (CSV). header = internal header lines: unit, period, filters (PRD exports). */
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
const exportAuditSchema = z
  .object({
    kind: z.enum(["excel", "pdf", "csv"]),
    filename: z.string().max(200),
    page: z.string().max(64),
    unitKey: z.string().max(64).optional(),
    filters: z.record(z.string().max(64), json).default({}),
    rowCount: z.number().int().nonnegative().max(1_000_000),
  })
  .strict();
const followupSchema = messageSchema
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

function csv(header: string[] | undefined, rows: Record<string, unknown>[]) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  // Leading =+-@ neutralised against spreadsheet formula injection.
  const q = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return `"${(/^\s*[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  return [
    ...(header ?? []).map((h) => q(h)),
    cols.map(q).join(","),
    ...rows.map((r) => cols.map((c) => q(r[c])).join(",")),
  ].join("\r\n");
}

/** Inject a data-lane resolver that re-queries selected rows under BOTH actor and recipient scope.
 * Client rows are never accepted. Without a resolver, data attachments are unavailable.
 */
export const actionData: {
  resolve: (input: {
    actor: string;
    unitKey: string;
    page: string;
    recipients: string[];
    selection: NonNullable<z.infer<typeof messageSchema>["selection"]>;
  }) => Promise<{ rows: Record<string, unknown>[]; header: string[] }>;
} = {
  resolve: async () => {
    throw new Error("scoped action data unavailable");
  },
};

async function toMail(
  m: z.infer<typeof messageSchema>,
  actor: string,
  displayName: string,
) {
  const data = m.selection
    ? await actionData.resolve({
        actor,
        unitKey: m.unitKey,
        page: m.page,
        recipients: [...m.to, ...m.cc, ...m.bcc],
        selection: m.selection,
      })
    : undefined;
  return {
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    html: `<p>${escapeHtml(displayName)} via Command Center</p><p>${escapeHtml(m.body).replace(/\n/g, "<br>")}</p>`,
    ...(data
      ? {
          attachments: [
            {
              filename: `${m.filename ?? "octa-export"}.csv`,
              contentType: "text/csv; charset=utf-8",
              content: `\uFEFF${csv(data.header, data.rows)}`,
            },
          ],
        }
      : {}),
  };
}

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
    subject: "OCTA target change notice",
    html: `<p>${escapeHtml(actor)} changed OCTA KPI targets at ${escapeHtml(deps.now().toISOString())}.</p><table border="1" cellpadding="4"><tr><th>Metric</th><th>Before</th><th>After</th></tr>${rows}</table>`,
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
    clusterKey:
      (records.clusters?.value as Record<string, string> | undefined)?.[
        input.unitKey
      ] ?? UNIT_BY_KEY.get(input.unitKey)!.cluster,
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
        clusters: CLUSTERS.filter((c) =>
          units.some((u) => u.cluster === c.key),
        ),
      });
    }),
  );

  app.get(
    "/api/octa/recipients",
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { export: true });
      if (!w) return;
      const q = parse(
        z.object({ unitKey: z.enum(ALL as [string, ...string[]]) }).strict(),
        req.query,
        res,
      );
      if (!q) return;
      if (!w.profile.unitKeys.includes(q.unitKey)) return forbid(res);
      const recipients = [];
      for (const u of await listUsers()) {
        if (
          !u.disabled &&
          u.role !== "doctor" &&
          (await userUnits(u)).includes(q.unitKey)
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
      const record = {
        ...(approval ? { approval } : {}),
        value: input.value,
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
            after: input.value,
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
      let notification: "sent" | "failed" | "not_required" = "not_required";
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

  app.post(
    "/api/octa/actions/email",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, export: true });
      if (!w) return;
      const input = parse(emailSchema, req.body, res);
      if (!input) return;
      const messages = "messages" in input ? input.messages : [input];
      for (const m of messages) {
        if (
          !w.profile.unitKeys.includes(m.unitKey) ||
          !navigation(w.profile, w.profile.pages).pages.includes(m.page) ||
          !(await authorizedRecipients(m.unitKey, [...m.to, ...m.cc, ...m.bcc]))
        )
          return forbid(res);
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
      // Personalised multi-send: one email per message, each with only its own rows.
      let unavailable = false;
      const results: { to: string[]; status: "sent" | "failed" }[] = [];
      for (const m of messages) {
        try {
          await audit({
            actor: w.userId,
            action: "email.attempt",
            detail: { unitKey: m.unitKey, to: m.to, cc: m.cc, bcc: m.bcc },
          });
          await deps.sendMail(
            await toMail(m, w.userId, w.principal.displayName),
          );
          results.push({ to: m.to, status: "sent" });
        } catch (error) {
          unavailable ||= error instanceof MailUnavailableError;
          results.push({ to: m.to, status: "failed" });
        }
        await audit({
          actor: w.userId,
          action: "email.send",
          detail: {
            to: m.to,
            cc: m.cc,
            bcc: m.bcc,
            unitKey: m.unitKey,
            status: results.at(-1)!.status,
          },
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
  app.post(
    "/api/octa/actions/export-audit",
    body,
    ctx.guarded(async (req, res) => {
      const w = await who(req, res, { mutation: true, export: true });
      if (!w) return;
      const input = parse(exportAuditSchema, req.body, res);
      if (!input) return;
      if (
        !input.unitKey ||
        !w.profile.unitKeys.includes(input.unitKey) ||
        !navigation(w.profile, w.profile.pages).pages.includes(input.page)
      )
        return forbid(res);
      await audit({ actor: w.userId, action: "export", detail: input });
      res.status(204).send();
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
      const input = parse(followupSchema, req.body, res);
      if (!input) return;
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
        return void res
          .status(409)
          .json({ error: "request_already_recorded", id });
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
      const followup: FollowUp = {
        id,
        requesterUserId: w.userId,
        requesterEmail,
        to: input.to,
        slmHeadEmails: input.slmHeadEmails,
        unitKey: input.unitKey,
        subject: input.subject,
        page: input.page,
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
            detail: { id, unitKey: input.unitKey, to: input.to },
          }),
        ]))
      )
        return void res
          .status(409)
          .json({ error: "request_already_recorded", id });
      let deliveryStatus: "sent" | "failed" | "uncertain" = "failed";
      try {
        const mail = await toMail(input, w.userId, w.principal.displayName);
        deliveryStatus = "uncertain";
        await deps.sendMail(mail);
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
        .status(deliveryStatus === "sent" ? 201 : 502)
        .json({ id, deliveryStatus });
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
