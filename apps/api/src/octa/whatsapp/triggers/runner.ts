import { checkRequest } from "@aster/runtime";
import { deps, queryAll, type Item } from "../../platform/store.js";
import { readDataRefresh, type DataRefresh } from "./engine-refresh.js";
import { evaluateWith, newContext, type EvalContext } from "./engine.js";
import { trgHooks } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import { addDays, istDay, isoWeekday, monthEnd } from "./periods.js";
import type { BacktestResult } from "./hooks.js";
import {
  DEFAULTS,
  type ScopeVerdict,
  type TriggerVersion,
  type When,
} from "./schema.js";

/**
 * Lane trg-engine: WHEN (PRD T2). The scheduled Lambda calls runTick every 15 minutes (job "triggers").
 * For each active trigger it decides whether a check is due — time schedules in IST, once per new data
 * stamp, or system events every tick — claims that due time once (a conditional write, so two runs can
 * never check the same due time twice), evaluates with state committed, then hands the run to the
 * actions lane, which alone decides what is sent. It stops cleanly with a minute of Lambda time left.
 */

const TICK_MS = DEFAULTS.tickMinutes * 60_000;
/** A due time missed by more than this (Lambda busy or down) is skipped, never sent late. */
export const CATCH_UP_MS = 90 * 60_000;
const STOP_BEFORE_END_MS = 60_000;
const PRIORITY = { high: 0, normal: 1, low: 2 } as const;

const istAt = (day: string, hhmm: string) =>
  new Date(`${day}T${hhmm}:00+05:30`);
const firstWorkingDay = (day: string) => {
  let d = `${day.slice(0, 8)}01`;
  while (isoWeekday(d) > 5) d = addDays(d, 1);
  return d;
};
/** Does a calendar schedule run on this IST day? */
function runsOn(when: When, day: string): boolean {
  if (when.kind === "daily") return true;
  if (when.kind === "weekly") return when.days.includes(isoWeekday(day));
  if (when.kind === "monthly")
    return when.day === "last_day"
      ? day === monthEnd(day)
      : when.day === "first_working_day"
        ? day === firstWorkingDay(day)
        : Number(day.slice(8)) === when.day;
  return false;
}

/** The latest time a time-based WHEN was due at or before `now`; null for event-based kinds. */
export function latestOccurrence(
  when: When,
  now: Date,
): { key: string; at: Date } | null {
  const today = istDay(now);
  if (when.kind === "once") {
    const at = new Date(when.at);
    return at <= now ? { key: `once:${at.toISOString()}`, at } : null;
  }
  if (when.kind === "every_hours") {
    for (const day of [today, addDays(today, -1)])
      for (let h = 23; h >= 0; h--) {
        if (h % when.hours) continue;
        const at = istAt(day, `${String(h).padStart(2, "0")}:00`);
        if (at <= now) return { key: `hours:${at.toISOString()}`, at };
      }
    return null;
  }
  if (
    when.kind === "daily" ||
    when.kind === "weekly" ||
    when.kind === "monthly"
  )
    for (let back = 0; back <= 40; back++) {
      const day = addDays(today, -back);
      if (!runsOn(when, day)) continue;
      const at = istAt(day, when.time);
      if (at <= now) return { key: `${when.kind}:${at.toISOString()}`, at };
    }
  return null;
}

export type ScheduleRecord = {
  version: number;
  lastDue?: string;
  lastDueAt?: string;
  lastStamp?: string;
  lastRunAt?: string;
  lastRunId?: string;
};
export type Due = { key: string; cause: string; stamp?: string };

/** Whether `trigger` is due at `now`, given its schedule record and the latest data refresh. */
export function dueFor(
  trigger: TriggerVersion,
  now: Date,
  sched: ScheduleRecord | undefined,
  refresh: DataRefresh | null,
): Due | null {
  const today = istDay(now);
  const { activeFrom, activeTo } = trigger.limits;
  if ((activeFrom && today < activeFrom) || (activeTo && today > activeTo))
    return null;
  const when = trigger.when;
  if (when.kind === "data_refreshed")
    return refresh && refresh.stamp !== sched?.lastStamp
      ? {
          key: `refresh:${refresh.stamp}`,
          cause: "data_refreshed",
          stamp: refresh.stamp,
        }
      : null;
  if (when.kind === "system") {
    const key = `tick:${Math.floor(now.getTime() / TICK_MS)}`;
    return sched?.lastDue === key
      ? null
      : { key, cause: `system:${when.event}` };
  }
  const occ = latestOccurrence(when, now);
  if (!occ || now.getTime() - occ.at.getTime() > CATCH_UP_MS) return null;
  if (sched?.lastDue === occ.key) return null;
  if (sched?.lastDueAt && Date.parse(sched.lastDueAt) >= occ.at.getTime())
    return null;
  return { key: occ.key, cause: "schedule" };
}

const scheduleOf = (item: Item | undefined): ScheduleRecord | undefined =>
  item
    ? {
        version: Number(item.version ?? 0),
        ...(typeof item.lastDue === "string" ? { lastDue: item.lastDue } : {}),
        ...(typeof item.lastDueAt === "string"
          ? { lastDueAt: item.lastDueAt }
          : {}),
        ...(typeof item.lastStamp === "string"
          ? { lastStamp: item.lastStamp }
          : {}),
      }
    : undefined;

/** Claims one due time for one trigger: false when another run already has it. */
async function claim(
  trigger: TriggerVersion,
  prev: ScheduleRecord | undefined,
  due: Due,
  now: Date,
): Promise<boolean> {
  const version = prev?.version ?? 0;
  return deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: TRG_KEYS.schedule,
        sk: trigger.triggerId,
        version: version + 1,
        triggerVersion: trigger.version,
        lastDue: due.key,
        lastDueAt: now.toISOString(),
        lastStamp: due.stamp ?? prev?.lastStamp,
        lastRunAt: now.toISOString(),
      },
      ifVersion: version,
    },
  ]);
}

const timeLeft = () => {
  try {
    return checkRequest();
  } catch {
    return 0;
  }
};

export type TickResult = {
  job: "triggers";
  at: string;
  active: number;
  due: number;
  ran: number;
  fired: number;
  notChecked: number;
  failed: number;
  stopped: "finished" | "time";
  /** Held messages released, escalations and digests sent (actions lane). */
  actions?: { released: number; escalated: number; digests: number };
  backtests?: number;
};

/** A backtest needs room: the warm Lambda runs up to 15 minutes; leave the tail for the rest. */
const BACKTEST_NEEDS_MS = 5 * 60_000;
/** DynamoDB items stop at 400 KB: keep a backtest result comfortably below. */
const RESULT_MAX_BYTES = 300_000;

/** Drops condition detail from scopes that stayed clear, then from not-checked ones, if too big. */
export function trimBacktestResult(result: BacktestResult): BacktestResult & {
  trimmed?: boolean;
} {
  const size = (r: unknown) => Buffer.byteLength(JSON.stringify(r));
  if (size(result) <= RESULT_MAX_BYTES) return result;
  const strip = (keep: (v: ScopeVerdict) => boolean) => ({
    ...result,
    trimmed: true,
    points: result.points.map((p) => ({
      ...p,
      run: {
        ...p.run,
        verdicts: p.run.verdicts.map((v) =>
          keep(v) ? v : { ...v, conditions: [] },
        ),
      },
    })),
  });
  const lighter = strip((v) => v.verdict !== "clear");
  if (size(lighter) <= RESULT_MAX_BYTES) return lighter;
  const fired = strip((v) => v.verdict === "fired");
  if (size(fired) <= RESULT_MAX_BYTES) return fired;
  return {
    ...fired,
    points: fired.points.map((p) => ({
      ...p,
      run: {
        ...p.run,
        verdicts: p.run.verdicts.filter((v) => v.verdict === "fired"),
      },
    })),
  };
}

/**
 * Runs backtests queued by POST /triggers/:id/backtest on AWS (lifecycle lane). The queue row is
 * removed before the run, so a crash never loops; GET /backtests reports a lost job as timed out.
 */
export async function runQueuedBacktests(left: () => number): Promise<number> {
  const table = deps.tables.config;
  let ran = 0;
  for (const row of await queryAll(TRG_KEYS.backtestQueue, "")) {
    if (left() < BACKTEST_NEEDS_MS) break;
    await deps.db.delete(table, TRG_KEYS.backtestQueue, row.sk);
    const jobId = String(row.jobId ?? "");
    const job = await deps.db.get(table, TRG_KEYS.backtest(jobId), "CURRENT");
    if (!job || job.status !== "running") continue;
    const version = Number(job.version ?? 0);
    const finish = (patch: Record<string, unknown>) =>
      deps.db.transact([
        {
          table,
          item: {
            ...job,
            ...patch,
            finishedAt: deps.now().toISOString(),
            version: version + 1,
          },
          ifVersion: version,
        },
      ]);
    const trigger = await trgHooks.triggers.get(
      String(job.triggerId),
      Number(job.triggerVersion),
    );
    if (!trigger) {
      await finish({ status: "failed", progress: 1, error: "trigger_missing" });
      continue;
    }
    try {
      const result = trimBacktestResult(
        await trgHooks.engine.backtest(trigger, Number(job.days)),
      );
      await finish({ status: "done", progress: 1, result });
    } catch {
      await finish({ status: "failed", progress: 1, error: "backtest_failed" });
    }
    ran++;
  }
  return ran;
}

export async function runTick(
  now: Date = deps.now(),
  opts: { timeLeft?: () => number; ctx?: EvalContext } = {},
): Promise<TickResult> {
  const left = opts.timeLeft ?? timeLeft;
  const result: TickResult = {
    job: "triggers",
    at: now.toISOString(),
    active: 0,
    due: 0,
    ran: 0,
    fired: 0,
    notChecked: 0,
    failed: 0,
    stopped: "finished",
  };
  const triggers = (await trgHooks.triggers.active()).sort(
    (a, b) => PRIORITY[a.priority] - PRIORITY[b.priority],
  );
  result.active = triggers.length;
  if (triggers.length) {
    const refresh = await readDataRefresh();
    const schedules = new Map(
      (await queryAll(TRG_KEYS.schedule, "")).map((i) => [i.sk, i]),
    );
    // One context for the tick: every trigger shares its reads (PRD gap 3).
    const ctx = opts.ctx ?? newContext({ dataStamp: refresh?.stamp ?? null });
    for (const trigger of triggers) {
      if (left() < STOP_BEFORE_END_MS) {
        result.stopped = "time";
        break;
      }
      const prev = scheduleOf(schedules.get(trigger.triggerId));
      const due = dueFor(trigger, now, prev, refresh);
      if (!due) continue;
      result.due++;
      if (!(await claim(trigger, prev, due, now))) continue;
      try {
        const run = await evaluateWith(
          trigger,
          { cause: due.cause, asOf: now, commit: true },
          ctx,
        );
        result.ran++;
        result.fired += run.verdicts.filter(
          (v) => v.verdict === "fired",
        ).length;
        result.notChecked += run.verdicts.filter(
          (v) => v.verdict === "not_checked",
        ).length;
        await trgHooks.actions.act(trigger, run, {});
      } catch (error) {
        // The due time stays claimed: a broken trigger is logged, never retried into a double send.
        result.failed++;
        console.error(
          JSON.stringify({
            event: "octa_trigger_run_failed",
            triggerId: trigger.triggerId,
            version: trigger.version,
            message: String((error as Error)?.message ?? error).slice(0, 160),
          }),
        );
      }
    }
  }
  // Then the actions lane's tick: held messages, escalations, digests.
  if (left() >= STOP_BEFORE_END_MS)
    try {
      result.actions = await trgHooks.actions.tick(now);
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "octa_trigger_actions_tick_failed",
          message: String((error as Error)?.message ?? error).slice(0, 160),
        }),
      );
    }
  result.backtests = await runQueuedBacktests(left);
  console.log(JSON.stringify({ event: "octa_trigger_tick", ...result }));
  return result;
}
