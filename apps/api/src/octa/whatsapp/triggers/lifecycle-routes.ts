import { randomBytes } from "node:crypto";
import type express from "express";
import { z } from "zod";
import { deps, queryAll } from "../../platform/store.js";
import { waHooks } from "../hooks.js";
import type { WaTools } from "../tools.js";
import { trgHooks } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import { validateTrigger, zodFields } from "./lifecycle-check.js";
import { summariseTrigger } from "./lifecycle-summary.js";
import {
  activateTrigger,
  activeVersions,
  auditPut,
  createTrigger,
  decideTrigger,
  getVersion,
  isTriggerId,
  listTriggers,
  loadTrigger,
  newVersion,
  pauseResume,
  retireTrigger,
  submitTrigger,
  testableVersion,
  triggerView,
  updateTrigger,
  useAuditor,
  type Outcome,
} from "./lifecycle.js";
import {
  DEFAULTS,
  TRIGGER_STATUSES,
  TriggerBody,
  type TriggerVersion,
} from "./schema.js";

// Other lanes reach triggers only through trgHooks.triggers, installed when this file loads.
trgHooks.triggers = { active: activeVersions, get: getVersion };

const version = z.number().int().min(1);
const versionBody = z.object({ expectedVersion: version }).strict();
const decideBody = z
  .object({
    expectedVersion: version,
    comment: z.string().max(2000).optional(),
  })
  .strict();
const putBody = z
  .object({ body: z.unknown(), expectedVersion: version })
  .strict();
const backtestBody = z.object({ days: z.number().int() }).strict();
const emptyBody = z.object({}).strict();
const listQuery = z
  .object({ status: z.enum(TRIGGER_STATUSES).optional() })
  .strict();

const JOB_RE = /^b_[0-9a-f]{16}$/;
/** A job still "running" after this long was lost (the Lambda ended): report it failed. */
const JOB_STALE_MS = 60 * 60_000;
/** One backtest per trigger at a time: sk <triggerId> {jobId}. */
const BACKTEST_LOCK = "OCTA#WA#BACKTESTLOCK";
/** Backtests waiting for the tick, at most. */
const BACKTEST_QUEUE_MAX = 10;

type Job = {
  status: "running" | "done" | "failed";
  progress: number;
  result?: unknown;
  error?: string;
};

/**
 * Lane trg-lifecycle (docs/whatsapp/TRIGGERS-API.md "Triggers"): CRUD, validation, maker-checker,
 * states, versions, list, Test now and Backtest. Installs trgHooks.triggers. `router` is behind
 * the admin gate at /api/octa/whatsapp. (WhatsApp groups and limits settings are the trg-actions
 * lane's, per TRIGGERS-API.md.)
 */
export function lifecycleRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;
  useAuditor(tools.auditWrite);

  const notFound = (res: express.Response) =>
    void res
      .status(404)
      .json({ error: "not_found", message: "There is no such trigger." });
  /** zod with plain per-field messages (400 invalid), or null after answering. */
  const parse = <T>(
    schema: z.ZodType<T>,
    value: unknown,
    res: express.Response,
  ): T | null => {
    const r = schema.safeParse(value);
    if (r.success) return r.data;
    res.status(400).json({
      error: "invalid",
      message: "Some fields need fixing.",
      fields: zodFields(r.error, value),
    });
    return null;
  };
  const idOf = (req: express.Request, res: express.Response) => {
    const value = String(req.params.id ?? "");
    if (isTriggerId(value)) return value;
    notFound(res);
    return null;
  };
  const answer = async (
    res: express.Response,
    r: Outcome,
    userId: string,
    status = 200,
    wrap = false,
  ) => {
    if (!r.ok)
      return void res.status(r.status).json({
        error: r.error,
        message: r.message,
        ...(r.fields ? { fields: r.fields } : {}),
      });
    const cur = await loadTrigger(r.doc.id);
    if (!cur) return notFound(res);
    const view = await triggerView(cur, userId);
    res
      .status(status)
      .json(wrap ? { trigger: view, version: view.version } : view);
  };

  router.get(
    "/triggers",
    ctx.guarded(async (req, res) => {
      const q = parse(listQuery, req.query, res);
      if (!q) return;
      res.json({ triggers: await listTriggers(q.status) });
    }),
  );

  router.post(
    "/triggers/validate",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const v = await validateTrigger(req.body, deps.now());
      const templates: Record<string, string> = {};
      for (const a of v.body?.actions ?? [])
        if (a.kind === "whatsapp") {
          const t = await waHooks.templates.sendable(a.templateId);
          if (t) templates[a.templateId] = t.metaName;
        }
      res.json({
        ok: v.ok,
        fields: v.fields,
        summary: v.body ? summariseTrigger(v.body, { templates }) : [],
      });
    }),
  );

  router.post(
    "/triggers",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const body = parse(TriggerBody, req.body, res);
      if (!body) return;
      const { userId } = tools.caller(res);
      await answer(res, await createTrigger(userId, body), userId, 201, true);
    }),
  );

  router.get(
    "/triggers/:id",
    ctx.guarded(async (req, res) => {
      const id = idOf(req, res);
      if (!id) return;
      const cur = await loadTrigger(id);
      if (!cur) return notFound(res);
      res.json(await triggerView(cur, tools.caller(res).userId));
    }),
  );

  router.put(
    "/triggers/:id",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const id = idOf(req, res);
      if (!id) return;
      const input = parse(putBody, req.body, res);
      if (!input) return;
      const body = parse(TriggerBody, input.body, res);
      if (!body) return;
      const { userId } = tools.caller(res);
      await answer(
        res,
        await updateTrigger(userId, id, body, input.expectedVersion),
        userId,
      );
    }),
  );

  const versioned = (
    path: string,
    act: (
      userId: string,
      id: string,
      expectedVersion: number,
    ) => Promise<Outcome>,
  ) =>
    router.post(
      "/triggers/:id/" + path,
      ...tools.body,
      ctx.guarded(async (req, res) => {
        const id = idOf(req, res);
        if (!id) return;
        const input = parse(versionBody, req.body, res);
        if (!input) return;
        const { userId } = tools.caller(res);
        await answer(res, await act(userId, id, input.expectedVersion), userId);
      }),
    );
  versioned("submit", submitTrigger);
  versioned("versions", newVersion);
  versioned("activate", activateTrigger);
  versioned("pause", (u, id, v) => pauseResume(u, id, v, "paused"));
  versioned("resume", (u, id, v) => pauseResume(u, id, v, "active"));
  versioned("retire", retireTrigger);

  for (const decision of ["approve", "reject"] as const)
    router.post(
      "/triggers/:id/" + decision,
      ...tools.body,
      ctx.guarded(async (req, res) => {
        const id = idOf(req, res);
        if (!id) return;
        const input = parse(decideBody, req.body, res);
        if (!input) return;
        const { userId } = tools.caller(res);
        await answer(
          res,
          await decideTrigger(
            userId,
            id,
            input.expectedVersion,
            decision,
            input.comment,
          ),
          userId,
        );
      }),
    );

  /** The version Test now / Backtest use, or null after answering. */
  const testable = async (
    req: express.Request,
    res: express.Response,
  ): Promise<TriggerVersion | null> => {
    const id = idOf(req, res);
    if (!id) return null;
    const cur = await loadTrigger(id);
    if (!cur) return (notFound(res), null);
    const v = testableVersion(cur.doc);
    if (v) return v;
    res.status(409).json({
      error: "not_approved",
      message: "Test and backtest need a version an admin has approved.",
    });
    return null;
  };

  // T7.1: evaluates now without changing any state; sends only to the admin who pressed it.
  router.post(
    "/triggers/:id/test",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      if (!parse(emptyBody, req.body ?? {}, res)) return;
      const v = await testable(req, res);
      if (!v) return;
      const { userId } = tools.caller(res);
      const run = await trgHooks.engine.evaluate(v, {
        cause: "test",
        commit: false,
      });
      const sent = await trgHooks.actions.act(v, run, { testTo: userId });
      // Counts only: no scope names or values in the audit.
      await deps.db.transact([
        auditPut(userId, "test", {
          triggerId: v.triggerId,
          version: v.version,
          scopes: run.verdicts.length,
          fired: run.verdicts.filter((x) => x.verdict === "fired").length,
          messages: sent.messages,
          alerts: sent.alerts,
          held: sent.held,
        }),
      ]);
      res.json({ run, sent });
    }),
  );

  // T7.2: a background job; GET /backtests/:jobId reads it. Nothing is sent, no state changes.
  router.post(
    "/triggers/:id/backtest",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = parse(backtestBody, req.body, res);
      if (!input) return;
      const v = await testable(req, res);
      if (!v) return;
      const max =
        v.scope.level === "doctor"
          ? DEFAULTS.doctorBacktestMaxDays
          : DEFAULTS.backtestMaxDays;
      if (input.days < 7 || input.days > max)
        return void res.status(400).json({
          error: "invalid",
          message: "Some fields need fixing.",
          fields: { days: `Pick 7 to ${max} days.` },
        });
      const { userId } = tools.caller(res);
      const jobId = "b_" + randomBytes(8).toString("hex");
      const base = {
        pk: TRG_KEYS.backtest(jobId),
        sk: "CURRENT",
        triggerId: v.triggerId,
        triggerVersion: v.version,
        days: input.days,
        by: userId,
        startedAt: deps.now().toISOString(),
      };
      // The job writes to the table it started on, even if a test swaps deps meanwhile.
      const table = deps.tables.config;
      const db = deps.db;
      // On AWS the API Lambda stops once it answers, so a backtest is queued for the 15-minute
      // trigger tick (runner.ts), which has up to 15 minutes. Locally it runs straight away.
      const queued = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
      // One backtest at a time per trigger, and a short queue: each one is minutes of Redshift on
      // the single warm Lambda, so a burst must not hold up the data warm-up and the ticks.
      const lock = await db.get(table, BACKTEST_LOCK, v.triggerId);
      if (lock?.jobId) {
        const running = await db.get(
          table,
          TRG_KEYS.backtest(String(lock.jobId)),
          "CURRENT",
        );
        if (
          running?.status === "running" &&
          deps.now().getTime() - Date.parse(String(running.startedAt)) <
            JOB_STALE_MS
        )
          return void res.status(409).json({
            error: "backtest_running",
            message:
              "A backtest of this trigger is already running. Wait for it to finish.",
            jobId: String(lock.jobId),
          });
      }
      if (
        queued &&
        (await queryAll(TRG_KEYS.backtestQueue, "")).length >=
          BACKTEST_QUEUE_MAX
      )
        return void res.status(429).json({
          error: "backtest_queue_full",
          message: "Several backtests are waiting. Try again in 15 minutes.",
        });
      const lockVersion = Number(lock?.version ?? 0);
      const ok = await db.transact([
        {
          table,
          item: {
            pk: BACKTEST_LOCK,
            sk: v.triggerId,
            jobId,
            version: lockVersion + 1,
          },
          ifVersion: lockVersion,
        },
        ...(queued
          ? [
              {
                table,
                item: {
                  pk: TRG_KEYS.backtestQueue,
                  sk: `${base.startedAt}#${jobId}`,
                  jobId,
                },
                ifNew: true,
              },
            ]
          : []),
        auditPut(userId, "backtest", {
          triggerId: v.triggerId,
          version: v.version,
          days: input.days,
          jobId,
        }),
        {
          table,
          item: { ...base, status: "running", progress: 0, version: 1 },
          ifNew: true,
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.status(202).json({ jobId });
      if (queued) return;

      const finish = (job: Job) =>
        db.transact([
          {
            table,
            item: {
              ...base,
              ...job,
              finishedAt: deps.now().toISOString(),
              version: 2,
            },
            ifVersion: 1,
          },
        ]);
      void trgHooks.engine
        .backtest(v, input.days)
        .then(
          (result) => finish({ status: "done", progress: 1, result }),
          () =>
            finish({ status: "failed", progress: 1, error: "backtest_failed" }),
        )
        .catch(() => undefined);
    }),
  );

  router.get(
    "/backtests/:jobId",
    ctx.guarded(async (req, res) => {
      const jobId = String(req.params.jobId ?? "");
      if (!JOB_RE.test(jobId)) return notFound(res);
      const item = await deps.db.get(
        deps.tables.config,
        TRG_KEYS.backtest(jobId),
        "CURRENT",
      );
      if (!item) return notFound(res);
      const stale =
        item.status === "running" &&
        deps.now().getTime() - Date.parse(String(item.startedAt)) >
          JOB_STALE_MS;
      const job: Job = stale
        ? { status: "failed", progress: 1, error: "backtest_timed_out" }
        : {
            status: item.status as Job["status"],
            progress: Number(item.progress),
            ...(item.result !== undefined ? { result: item.result } : {}),
            ...(item.error ? { error: String(item.error) } : {}),
          };
      res.json(job);
    }),
  );
}
