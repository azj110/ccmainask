/**
 * REST routes for the Actions workspace (lane am-ledger-tools): exactly the answers
 * apps/web/public/octa/ws-api.js (window.OCTA_WS_API) gives its pages, from the same handlers as the
 * MCP tools. Session and CSRF follow octa/platform-routes.ts; the caller's Principal is resolved on
 * the server and never taken from the request. A refusal the page shows is a 200 with ok:false; a
 * malformed request is 400, no Command Center record or no units 403, no session 401.
 */
import express from "express";
import { z } from "zod";
import type { Principal } from "./contracts.js";
import type { ToolsDeps } from "./tools/deps.js";
import {
  baselineFor,
  changes,
  getAction,
  listActions,
  me,
  myDay,
  people,
  preferences,
  reviewPack,
  savedViews,
  tree,
  units,
  viewsPk,
} from "./tools/reads.js";
import { payorArgsSchema, payorSplit } from "./tools/payor.js";
import {
  compareSettings,
  settingsView,
  simulate,
} from "./tools/settings-ops.js";
import {
  TRANSITION_OPS,
  commentNow,
  confirm,
  previewEdit,
  previewRaise,
  previewRollback,
  previewSetting,
  previewTransition,
  rollbackNow,
  transitionArgsSchema,
  transitionNow,
} from "./tools/writes.js";
import { settingNumber } from "./tools/settings-read.js";
// --- am-actions-ux ---
import { digestChannels } from "./tools/reads.js";
import { savePreferences } from "./profiles.js";
import { readEvidenceFile, uploadEvidenceFile } from "./files.js";
// --- end am-actions-ux ---
import { TOOL_KEYS } from "./tools/settings-defs.js";
// --- am-worklist --- my worklist and the unit worklist (Phase 2 Goal 10)
import { myWorklist, unitWorklist } from "./worklist/read.js";
// --- end am-worklist ---
// --- am-worklist-ui --- the my-worklist page's history and replies; the unit page's send (confirm: POST /confirm)
import { myWorklistHistory } from "./worklist/read.js";
import {
  previewWorklistSend,
  replyBodySchema,
  replyNow,
} from "./worklist/ops.js";
// --- end am-worklist-ui ---
// --- am-audit-rules --- CARE's rules (US-4.20, 4.21), process admins only
import {
  listRules,
  previewRule,
  ruleDetail,
  simulateRule,
} from "./audit/rules-ops.js";
// --- end am-audit-rules ---
// --- am-crm-adapter --- the changes page: CRM previews, status, the digest's untouched leads, transfers
import { crmFor } from "./crm/tools.js";
import { LEAD_CHANGE_TYPES } from "./crm/adapter.js";
// --- end am-crm-adapter ---
// --- am-journey-engine --- the journey pages: list, detail (flow, status per patient), results, conversation
import { journeyRoutes } from "./journeys/engine/routes.js";
// --- end am-journey-engine ---
// --- am-admin-gaps --- the Changes page, the built-in detection rules and Run detection now
import {
  CHANGE_ROUTES,
  CHANGE_STATUSES,
  changeDetail,
  changesList,
  previewCancel,
  previewRetry,
  transfersList,
} from "./admin/crm-admin.js";
import { builtinRules } from "./admin/rules-admin.js";
import { detectRuns, previewDetectRun } from "./admin/detect-run.js";
import { CRM_CHANGE_TYPES } from "./contracts.js";
// --- end am-admin-gaps ---

export type ActionRoutesOptions = {
  /** Any throw becomes 503 (ctx.guarded). */
  guarded: (handler: express.RequestHandler) => express.RequestHandler;
  /** The caller's Principal, or null after writing 401 (no session) or 403 (no Command Center record). */
  principal: (
    req: express.Request,
    res: express.Response,
  ) => Promise<Principal | null>;
  /** Origin + CSRF header check on every mutation (ctx.protectedMutation). */
  protectedMutation: (req: express.Request) => boolean;
  deps: () => Promise<ToolsDeps>;
};

export const WS_BASE = "/api/octa/ws";

const filterSchema = z
  .object({
    unit: z.string().max(64).optional(),
    owner: z.string().max(200).optional(),
    type: z.string().max(20).optional(),
    status: z.string().max(20).optional(),
    mine: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => v === "true"),
    due: z.enum(["overdue", "week", "month"]).optional(),
    q: z.string().max(200).optional(),
    // --- am-actions-ux ---
    who: z.enum(["owned", "raised", "verify"]).optional(),
    deleted: z
      .enum(["true", "false", "1"])
      .optional()
      .transform((v) => v === "true" || v === "1"),
    sort: z.enum(["due", "updated", "created", "status"]).optional(),
    // --- end am-actions-ux ---
  })
  .strip();

const settingKey = z.string().min(1).max(120);
const unitKey = z.string().min(1).max(64).nullable().optional();

export function mountActionRoutes(
  app: express.Express,
  o: ActionRoutesOptions,
): void {
  const body = [
    express.json({ limit: "64kb" }),
    ((_e, _req, res, next) => {
      void next;
      res.status(400).json({ error: "invalid_request" });
    }) as express.ErrorRequestHandler,
  ];
  type Handler = (
    d: ToolsDeps,
    p: Principal,
    req: express.Request,
    res: express.Response,
  ) => Promise<unknown>;
  const bad = (res: express.Response) =>
    void res.status(400).json({ error: "invalid_request" });

  const run =
    (mutation: boolean, h: Handler): express.RequestHandler =>
    async (req, res) => {
      if (mutation && !o.protectedMutation(req))
        return void res.status(403).json({ error: "forbidden" });
      const p = await o.principal(req, res);
      if (!p) return;
      if (!p.unitKeys.length)
        return void res.status(403).json({ error: "no_units" });
      const out = await h(await o.deps(), p, req, res);
      if (!res.headersSent) res.json(out);
    };
  const get = (path: string, h: Handler) =>
    app.get(WS_BASE + path, o.guarded(run(false, h)));
  const post = (path: string, h: Handler) =>
    app.post(WS_BASE + path, ...body, o.guarded(run(true, h)));
  const del = (path: string, h: Handler) =>
    app.delete(WS_BASE + path, o.guarded(run(true, h)));
  /** Parses or answers 400; undefined means the answer is written. */
  const parse = <T>(
    schema: z.ZodType<T>,
    value: unknown,
    res: express.Response,
  ): T | undefined => {
    const r = schema.safeParse(value ?? {});
    if (r.success) return r.data;
    bad(res);
    return undefined;
  };
  const param = (req: express.Request, name: string) =>
    String(req.params[name] ?? "").slice(0, 80);

  // ---------------------------------------------------------------- reads
  get("/me", (d, p) => me(d, p));
  get("/my-day", async (d, p) => ({
    ...(await myDay(d, p)),
    me: await me(d, p),
    // --- am-actions-ux --- where the digest really goes (none when no channel is on)
    digest: await digestChannels(
      d,
      (d.profiles ? await d.profiles.get(p.userId) : null)?.channel ??
        p.channel,
    ),
    // --- end am-actions-ux ---
  }));
  get("/actions", async (d, p, req, res) => {
    const f = parse(filterSchema, req.query, res);
    return f && listActions(d, p, f);
  });
  get("/actions/:id", (d, p, req) => getAction(d, p, param(req, "id")));
  get("/tree", (d, p) => tree(d, p));
  get("/units", async (d, p) => units(d, p));
  get("/targets", (d, p) => d.targets(p));
  get("/people", async (d, p, req, res) => {
    const q = parse(
      z.object({ unit: z.string().max(64).optional() }).strict(),
      req.query,
      res,
    );
    return q && people(d, p, q.unit);
  });
  get("/baseline", async (d, p, req, res) => {
    const q = parse(
      z
        .object({
          measure: z.string().max(80),
          unit: z.string().max(64),
          target: z.string().max(200).default(""),
        })
        .strict(),
      req.query,
      res,
    );
    return q && baselineFor(d, p, q.measure, q.unit, q.target);
  });
  get("/review-pack", (d, p) => reviewPack(d, p));
  get("/preferences", (d, p) => preferences(d, p));
  get("/changes", async (d, p, req, res) => {
    const q = parse(
      z.object({ since: z.coerce.number().min(0).default(0) }).strict(),
      req.query,
      res,
    );
    return q && changes(d, p, q.since);
  });
  get("/payor-split", async (d, p, req, res) => {
    const q = parse(
      z
        .object({
          from: z.string(),
          to: z.string(),
          units: z.string().max(400).optional(),
        })
        .strict(),
      req.query,
      res,
    );
    if (!q) return undefined;
    const args = parse(
      payorArgsSchema,
      {
        from: q.from,
        to: q.to,
        ...(q.units ? { units: q.units.split(",") } : {}),
      },
      res,
    );
    if (!args) return undefined;
    const asked = args.units ?? [...p.unitKeys];
    if (asked.some((u) => !p.unitKeys.includes(u)))
      return {
        status: "unavailable",
        reason: "Some of those units are outside your units.",
      };
    return payorSplit(d, p, asked, args);
  });

  // --- am-worklist --- GET /worklist?day= (own list), GET /worklist/unit?unit=&day= (Unit Head and above)
  const worklistDay = z.string().max(10).optional();
  get("/worklist", async (d, p, req, res) => {
    const q = parse(z.object({ day: worklistDay }).strict(), req.query, res);
    return q && myWorklist(d, p, q.day);
  });
  get("/worklist/unit", async (d, p, req, res) => {
    const q = parse(
      z.object({ unit: z.string().min(1).max(64), day: worklistDay }).strict(),
      req.query,
      res,
    );
    return q && unitWorklist(d, p, q.unit, q.day);
  });
  // --- end am-worklist ---
  // --- am-worklist-ui --- GET /worklist/history?days=, POST /worklist/reply, POST /worklist/send/preview
  get("/worklist/history", async (d, p, req, res) => {
    const q = parse(
      z
        .object({ days: z.coerce.number().int().min(1).max(60).default(14) })
        .strict(),
      req.query,
      res,
    );
    return q && myWorklistHistory(d, p, q.days);
  });
  post("/worklist/reply", async (d, p, req, res) => {
    const b = parse(replyBodySchema, req.body, res);
    return b && replyNow(d, p, b);
  });
  post("/worklist/send/preview", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          slm: z.string().min(1).max(120),
          unit: z.string().min(1).max(64).optional(),
        })
        .strict(),
      req.body,
      res,
    );
    return b && previewWorklistSend(d, p, b);
  });
  // --- end am-worklist-ui ---
  // --- am-audit-rules --- GET /rules, GET /rules/:id, POST /rules/simulate, POST /rules/preview (confirm: POST /confirm)
  get("/rules", (d, p) => listRules(d, p));
  get("/rules/:id", (d, p, req) => ruleDetail(d, p, param(req, "id")));
  post("/rules/simulate", async (d, p, req, res) => {
    const b = parse(
      z.object({ rule: z.record(z.string(), z.unknown()) }).strict(),
      req.body,
      res,
    );
    return b && simulateRule(d, p, b.rule);
  });
  post("/rules/preview", async (d, p, req, res) => {
    const id = z
      .string()
      .regex(/^[a-z0-9-]{3,40}$/)
      .optional();
    const note = z.string().max(300).optional();
    const b = parse(
      z.discriminatedUnion("op", [
        z
          .object({
            op: z.literal("define"),
            ruleId: id,
            definition: z.record(z.string(), z.unknown()),
            note,
          })
          .strict(),
        z
          .object({
            op: z.literal("apply"),
            ruleId: z.string().regex(/^[a-z0-9-]{3,40}$/),
            version: z.number().int().min(1).optional(),
            note,
          })
          .strict(),
        z
          .object({
            op: z.literal("retire"),
            ruleId: z.string().regex(/^[a-z0-9-]{3,40}$/),
            note,
          })
          .strict(),
      ]),
      req.body,
      res,
    );
    return b && previewRule(d, p, JSON.parse(JSON.stringify(b)));
  });
  // --- end am-audit-rules ---
  // --- am-crm-adapter --- GET /crm/changes?unit=, GET /crm/changes/:id, POST /crm/preview, GET /crm/untouched?unit=,
  // POST /crm/transfer/preview, GET /crm/transfer/:id, POST /crm/transfer/:id/resume; confirm is POST /confirm
  const crmUnit = z.object({ unit: z.string().min(1).max(64) }).strict();
  get("/crm/changes", async (d, p, req, res) => {
    const q = parse(crmUnit, req.query, res);
    return q && (await crmFor(d)).adapter.changes(p, q.unit);
  });
  get("/crm/changes/:id", async (d, p, req) =>
    (await crmFor(d)).adapter.status(p, param(req, "id")),
  );
  get("/crm/untouched", async (d, p, req, res) => {
    const q = parse(crmUnit, req.query, res);
    return q && (await crmFor(d)).adapter.untouched(p, q.unit);
  });
  post("/crm/preview", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          type: z.enum(LEAD_CHANGE_TYPES),
          unitKey: z.string().min(1).max(64),
          crmLeadId: z.string().min(1).max(80),
          toSlm: z.string().max(80).optional(),
          followUpOn: z.string().max(10).optional(),
          note: z.string().max(1000).optional(),
          outcome: z.string().max(60).optional(),
          due: z.string().max(10).optional(),
        })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const { type, unitKey, crmLeadId, ...rest } = b;
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest))
      if (v !== undefined) fields[k] = v;
    return (await crmFor(d)).adapter.previewFor(p, {
      type,
      unitKey,
      crmLeadId,
      fields,
    });
  });
  post("/crm/transfer/preview", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          unitKey: z.string().min(1).max(64),
          fromSlm: z.string().min(1).max(120),
          toSlm: z.string().min(1).max(80),
        })
        .strict(),
      req.body,
      res,
    );
    return b && (await crmFor(d)).transfers.preview(p, b);
  });
  get("/crm/transfer/:id", async (d, p, req) =>
    (await crmFor(d)).transfers.progress(p, param(req, "id")),
  );
  post("/crm/transfer/:id/resume", async (d, p, req) =>
    (await crmFor(d)).transfers.resume(p, param(req, "id")),
  );
  // --- end am-crm-adapter ---
  // --- am-admin-gaps --- GET /crm/list?unit=&type=&route=&status=, GET /crm/change/:id (with its ticket),
  // POST /crm/change/:id/retry (preview), GET /crm/transfers?unit=, POST /crm/transfer/:id/cancel (preview),
  // GET /detection/rules, GET /detection/runs?unit=, POST /detection/run (preview); confirm is POST /confirm
  const optUnit = z.string().min(1).max(64).optional();
  get("/crm/list", async (d, p, req, res) => {
    const q = parse(
      z
        .object({
          unit: optUnit,
          type: z.enum(CRM_CHANGE_TYPES).optional(),
          route: z.enum(CHANGE_ROUTES).optional(),
          status: z.enum(CHANGE_STATUSES).optional(),
        })
        .strict(),
      req.query,
      res,
    );
    return q && changesList(d, p, q);
  });
  get("/crm/change/:id", (d, p, req) => changeDetail(d, p, param(req, "id")));
  post("/crm/change/:id/retry", (d, p, req) =>
    previewRetry(d, p, param(req, "id")),
  );
  get("/crm/transfers", async (d, p, req, res) => {
    const q = parse(z.object({ unit: optUnit }).strict(), req.query, res);
    return q && transfersList(d, p, q.unit);
  });
  post("/crm/transfer/:id/cancel", (d, p, req) =>
    previewCancel(d, p, param(req, "id")),
  );
  get("/detection/rules", (d, p) => builtinRules(d, p));
  get("/detection/runs", async (d, p, req, res) => {
    const q = parse(
      z.object({ unit: z.string().min(1).max(64) }).strict(),
      req.query,
      res,
    );
    return q && detectRuns(d, p, q.unit);
  });
  post("/detection/run", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          unitKey: z.string().min(1).max(64),
          day: z.string().max(10).optional(),
        })
        .strict(),
      req.body,
      res,
    );
    return b && previewDetectRun(d, p, b);
  });
  // --- end am-admin-gaps ---
  // --- am-journey-engine --- GET /journeys, GET /journeys/:id, GET /journeys/:id/results,
  // GET /journeys/conversation/:ref, POST /journeys (draft), POST /journeys/:id/preview; confirm is POST /confirm
  journeyRoutes({ get, post, parse, param });
  // --- end am-journey-engine ---
  // ---------------------------------------------------------------- writes on actions
  post("/actions/:id/transition", async (d, p, req, res) => {
    const b = parse(
      transitionArgsSchema
        .omit({ actionId: true })
        .extend({
          op: z.enum(TRANSITION_OPS),
          expectedVersion: z.number().int().min(1).optional(),
        })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const { op, ...rest } = b;
    return transitionNow(d, p, param(req, "id"), op, rest);
  });
  post("/actions/:id/comments", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          text: z.string().max(4000),
          mentions: z.array(z.string().max(200)).max(20).default([]),
        })
        .strict(),
      req.body,
      res,
    );
    return b && commentNow(d, p, param(req, "id"), b.text, b.mentions);
  });
  post("/preview/raise", async (d, p, req, res) => {
    const b = parse(z.record(z.string(), z.unknown()), req.body, res);
    return b && previewRaise(d, p, b);
  });
  post("/preview/edit/:id", async (d, p, req, res) => {
    const b = parse(z.record(z.string(), z.unknown()), req.body, res);
    return b && previewEdit(d, p, param(req, "id"), b);
  });
  post("/preview/transition/:id", async (d, p, req, res) => {
    const b = parse(
      transitionArgsSchema
        .omit({ actionId: true })
        .extend({ op: z.enum(TRANSITION_OPS) })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const { op, ...rest } = b;
    return previewTransition(d, p, op, { ...rest, actionId: param(req, "id") });
  });
  post("/confirm", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          token: z.string().max(200),
          idempotencyKey: z.string().max(100),
        })
        .strict(),
      req.body,
      res,
    );
    return b && confirm(d, p, b, "website");
  });

  // --- am-actions-ux --- own preferences; evidence files (upload, then the evidence step; download)
  post("/preferences", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          channel: z.enum(["whatsapp", "email", "both"]),
          expectedVersion: z.number().int().min(0),
        })
        .strict(),
      req.body,
      res,
    );
    return b && savePreferences(d, p.userId, b);
  });
  app.post(
    WS_BASE + "/actions/:id/files",
    express.json({ limit: "8mb" }),
    ((_e, _req, res, next) => {
      void next;
      res.status(413).json({
        ok: false,
        reason: "refused",
        code: "file_too_large",
        message: "That file is too large.",
      });
    }) as express.ErrorRequestHandler,
    o.guarded(
      run(true, async (d, p, req, res) => {
        const b = parse(
          z
            .object({
              contentType: z.string().max(60),
              data: z.string().max(8_000_000),
            })
            .strict(),
          req.body,
          res,
        );
        return b && uploadEvidenceFile(d, p, param(req, "id"), b);
      }),
    ),
  );
  get("/actions/:id/files/:fileId", async (d, p, req, res) => {
    const f = await readEvidenceFile(
      d,
      p,
      param(req, "id"),
      String(req.params.fileId ?? "").slice(0, 60),
    );
    if (!f) return void res.status(404).json({ error: "not_found" });
    res.status(200);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${f.name}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.end(Buffer.from(f.body));
    return undefined;
  });
  // --- end am-actions-ux ---

  // ---------------------------------------------------------------- settings
  get("/settings", async (d, p, req, res) => {
    const q = parse(
      z.object({ unit: z.string().max(64).optional() }).strict(),
      req.query,
      res,
    );
    return q && settingsView(d, p, q.unit ?? null);
  });
  get("/settings/compare", async (d, p, req, res) => {
    const q = parse(
      z.object({ unit: z.string().max(64).optional() }).strict(),
      req.query,
      res,
    );
    return q && compareSettings(d, p, q.unit ?? null);
  });
  post("/settings/simulate", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          key: settingKey,
          unitKey,
          value: z.union([z.number(), z.string().max(2000)]),
        })
        .strict(),
      req.body,
      res,
    );
    return b && simulate(d, p, b.key, b.unitKey ?? null, b.value);
  });
  post("/preview/setting", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          key: settingKey,
          unitKey,
          value: z.union([z.number(), z.string().max(2000)]),
          startsOn: z.string().max(10),
          note: z.string().max(500).nullable().optional(),
        })
        .strict(),
      req.body,
      res,
    );
    return (
      b &&
      previewSetting(d, p, {
        key: b.key,
        unitKey: b.unitKey ?? null,
        value: b.value,
        startsOn: b.startsOn,
        ...(b.note ? { note: b.note } : {}),
      })
    );
  });
  post("/preview/rollback", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          key: settingKey,
          unitKey,
          note: z.string().max(500).optional(),
        })
        .strict(),
      req.body,
      res,
    );
    return (
      b &&
      previewRollback(d, p, {
        key: b.key,
        unitKey: b.unitKey ?? null,
        ...(b.note ? { note: b.note } : {}),
      })
    );
  });
  post("/settings/rollback", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          key: settingKey,
          unitKey,
          toVersion: z.number().int().min(0),
        })
        .strict(),
      req.body,
      res,
    );
    return b && rollbackNow(d, p, b.key, b.unitKey ?? null, b.toVersion);
  });

  // ---------------------------------------------------------------- saved views
  get("/views", (d, p) => savedViews(d, p));
  post("/views", async (d, p, req, res) => {
    const b = parse(
      z
        .object({
          name: z.string().max(200),
          filter: z
            .record(
              z.string().max(20),
              z.union([z.string().max(200), z.boolean()]),
            )
            .default({}),
        })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const name = b.name.trim().slice(0, 60);
    if (!name)
      return { ok: false, reason: "refused", message: "Name the view." };
    const own = (await savedViews(d, p)).filter((v) => !v.builtIn);
    const max = await settingNumber(d, TOOL_KEYS.savedViewsMax);
    const same = own.find((v) => v.name === name);
    const drop = [
      ...(same ? [same] : []),
      ...own
        .filter((v) => v !== same)
        .slice(0, Math.max(0, own.length - (same ? 0 : 1) - max + 1)),
    ];
    const view = {
      id: `v-${d.now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name,
      filter: b.filter,
    };
    await d.db.transact([
      ...drop.map((v) => ({
        table: d.table,
        item: { pk: viewsPk(p.userId), sk: `V#${v.id}` },
        remove: true,
      })),
      {
        table: d.table,
        item: {
          pk: viewsPk(p.userId),
          sk: `V#${view.id}`,
          entity: "saved_view",
          view,
        },
        ifNew: true,
      },
    ]);
    return { ok: true, result: view, auditId: `view#${view.id}` };
  });
  del("/views/:id", async (d, p, req) => {
    const id = param(req, "id");
    await d.db.delete(d.table, viewsPk(p.userId), `V#${id}`);
    return { ok: true, result: true, auditId: `view#${id}` };
  });
}
