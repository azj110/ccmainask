import { deps } from "../../platform/store.js";
import {
  evaluateWith,
  memoryState,
  newContext,
  type EvalContext,
} from "./engine.js";
import { trgHooks, type BacktestPoint, type BacktestResult } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import { addDays, istDay, isoWeekday, monthEnd } from "./periods.js";
import { DEFAULTS, type TriggerVersion } from "./schema.js";

/**
 * Lane trg-engine: backtest (PRD T7.2). Runs the trigger as it would have run on each past day, with
 * per-scope state carried from day to day in memory only, so persistence and crossings behave as live.
 * Nothing is sent and no stored state changes; the actions lane says how many messages each person would
 * have had (wouldSend). Doctor triggers use monthly points only, at most six months (PRD gap 6).
 */

/** A day's run time: the trigger's own time when it has one, else 09:00 IST. Null: it would not run. */
export function runTimeOn(trigger: TriggerVersion, day: string): Date | null {
  const w = trigger.when;
  const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+05:30`);
  switch (w.kind) {
    case "daily":
      return at(w.time);
    case "weekly":
      return w.days.includes(isoWeekday(day)) ? at(w.time) : null;
    case "monthly": {
      if (w.day === "last_day")
        return day === monthEnd(day) ? at(w.time) : null;
      if (w.day === "first_working_day") {
        let first = `${day.slice(0, 8)}01`;
        while (isoWeekday(first) > 5) first = addDays(first, 1);
        return day === first ? at(w.time) : null;
      }
      return Number(day.slice(8)) === w.day ? at(w.time) : null;
    }
    case "once":
      return istDay(new Date(w.at)) === day ? new Date(w.at) : null;
    case "every_hours":
    case "data_refreshed":
      return at("09:00");
    case "system":
      return null;
  }
}

export async function runBacktest(
  trigger: TriggerVersion,
  days: number,
  opts: {
    now?: Date;
    onProgress?: (progress: number) => void | Promise<void>;
    ctx?: EvalContext;
  } = {},
): Promise<BacktestResult> {
  const doctor = trigger.scope.level === "doctor";
  const cap = doctor
    ? DEFAULTS.doctorBacktestMaxDays
    : DEFAULTS.backtestMaxDays;
  const span = Math.max(1, Math.min(Math.floor(days), cap));
  const today = istDay(opts.now ?? deps.now());
  const from = addDays(today, -span);
  const to = addDays(today, -1);
  const plan: { day: string; at: Date }[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    if (doctor && day.slice(8) !== "01") continue;
    const at = runTimeOn(trigger, day);
    if (at) plan.push({ day, at });
  }
  // Its own state, never the live one; reads shared across days (a closed month is read once).
  const ctx = opts.ctx ?? newContext({ state: memoryState(), dataStamp: null });
  const points: BacktestPoint[] = [];
  for (const [i, p] of plan.entries()) {
    points.push({
      day: p.day,
      run: await evaluateWith(
        trigger,
        { cause: "backtest", asOf: p.at, commit: true },
        ctx,
      ),
    });
    await opts.onProgress?.((i + 1) / plan.length);
  }
  if (!plan.length) await opts.onProgress?.(1);
  const runs = points.map((p) => p.run);
  return {
    from,
    to,
    points,
    messagesByUser: runs.length
      ? await trgHooks.actions.wouldSend(trigger, runs)
      : {},
    firings: runs.reduce(
      (n, r) => n + r.verdicts.filter((v) => v.verdict === "fired").length,
      0,
    ),
  };
}

// ---------- background job record (TRG_KEYS.backtest, engine lane) ----------

export type BacktestJob = {
  status: "running" | "done" | "failed";
  progress: number;
  result?: BacktestResult;
};
const JOB_TTL_S = 7 * 86_400;

async function writeJob(jobId: string, job: BacktestJob, version: number) {
  return deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: TRG_KEYS.backtest(jobId),
        sk: "CURRENT",
        version: version + 1,
        ...job,
        updatedAt: deps.now().toISOString(),
        ttl: Math.floor(deps.now().getTime() / 1000) + JOB_TTL_S,
      },
      ifVersion: version,
    },
  ]);
}

/**
 * Runs a backtest and keeps its progress and result under TRG_KEYS.backtest(jobId), for
 * GET /backtests/:jobId (lifecycle lane). Progress is written about every 10%.
 */
export async function runBacktestJob(
  jobId: string,
  trigger: TriggerVersion,
  days: number,
  opts: { now?: Date; ctx?: EvalContext } = {},
): Promise<BacktestJob> {
  let version = 0;
  await writeJob(jobId, { status: "running", progress: 0 }, version++);
  let shown = 0;
  try {
    const result = await runBacktest(trigger, days, {
      ...opts,
      onProgress: async (p) => {
        if (p - shown < 0.1 || p >= 1) return;
        shown = p;
        await writeJob(jobId, { status: "running", progress: p }, version++);
      },
    });
    const done: BacktestJob = { status: "done", progress: 1, result };
    await writeJob(jobId, done, version++);
    return done;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "octa_trigger_backtest_failed",
        triggerId: trigger.triggerId,
        message: String((error as Error)?.message ?? error).slice(0, 160),
      }),
    );
    const failed: BacktestJob = { status: "failed", progress: shown };
    await writeJob(jobId, failed, version++).catch(() => false);
    return failed;
  }
}

export async function readBacktestJob(
  jobId: string,
): Promise<BacktestJob | null> {
  const item = await deps.db.get(
    deps.tables.config,
    TRG_KEYS.backtest(jobId),
    "CURRENT",
  );
  if (!item) return null;
  return {
    status: item.status as BacktestJob["status"],
    progress: Number(item.progress ?? 0),
    ...(item.result ? { result: item.result as BacktestResult } : {}),
  };
}
