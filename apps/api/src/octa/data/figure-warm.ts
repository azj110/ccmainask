import { checkRequest } from "@aster/runtime";
import { withRedshift } from "../../redshift-source.js";
import { UNITS } from "../units.js";
import {
  logDocConflicts,
  metricsCredentials,
  metricsRead,
  type AggregateSource,
  type DataFilter,
  type MetricsPart,
  type PeriodRead,
} from "./engine.js";
import {
  FRESH_MS,
  figureCache,
  newTally,
  publishStamp,
  readDataStamp,
  readFromStamp,
  readThrough,
  type Tally,
} from "./figure-cache.js";
import { lateRequests } from "./late.js";
import { savedInputs } from "./saved-inputs.js";
import { sectionRead, SECTION_PAGES, type SectionPage } from "./sections.js";

/** One read as a browser would ask for it: the same statements land under the same keys. */
export type WarmTask = {
  name: string;
  filter: DataFilter;
  /** Absent: a section. */
  metrics?: { periods: PeriodRead; part: MetricsPart };
  section?: SectionPage;
};

const ALL_BASES = ["advised", "op"] as const;
// Every target set, so the statements that only run with a target are warmed as well.
const ANY_TARGETS = { compliance: 0.5, advised: 0.5, advisedToIp: 0.5 };
/** Off the request path: one slow statement may wait its turn, but not hold the run. */
const STATEMENT_MS = 60_000;
const TASK_BUDGET_MS = 120_000;
/** Below this a task could not finish, so it is left for the next run. */
const STOP_BEFORE_END_MS = 20_000;
/** In a row. The cluster is busy and adding to it helps nobody: the next run tries again. */
const BUSY_AFTER_FAILED_TASKS = 3;
/**
 * The refresh swaps its finished table in by drop and rename, so the summary can be missing for a
 * moment. Worth a short wait, not a lost hour.
 */
const STAMP_ATTEMPTS = 3;
export const warmTiming = { stampRetryMs: 15_000 };
/** How often a run checks the refresh has not landed under it. */
const STAMP_CHECK_EVERY_TASKS = 10;

const timeLeft = () => {
  try {
    return checkRequest();
  } catch {
    return 0;
  }
};
const istToday = (now: Date) =>
  new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

function lastCompletedMonth(today: string) {
  const first = new Date(`${today.slice(0, 8)}01T00:00:00Z`);
  const to = new Date(first.getTime() - 86_400_000);
  return {
    from: `${to.toISOString().slice(0, 8)}01`,
    to: to.toISOString().slice(0, 10),
  };
}

/** The unit lists a request reads: all units, then each unit. Banjara always brings COPC. */
function selections(): string[][] {
  const all = UNITS.map((u) => u.key);
  return [
    all,
    ...all.map((key) =>
      UNITS.some((u) => u.conversionInto === key)
        ? [
            key,
            ...UNITS.filter((u) => u.conversionInto === key).map((u) => u.key),
          ]
        : [key],
    ),
  ];
}

function tasksFor(
  unitKeys: string[],
  window: { from: string; to: string },
): WarmTask[] {
  const tag = `${unitKeys.length > 2 ? "all" : unitKeys[0]} ${window.from}`;
  const filter = (base: "op" | "advised"): DataFilter => ({
    ...window,
    unitKeys,
    payor: "All",
    casemix: "All",
    base,
  });
  const tasks: WarmTask[] = [];
  for (const base of ALL_BASES) {
    tasks.push({
      name: `${tag} ${base} core`,
      filter: filter(base),
      metrics: { periods: false, part: "core" },
    });
    // A non-doctor page's own list of later reads, so this cannot drift from what the browser asks.
    for (const late of lateRequests(base, "unit-head")) {
      const part = late.part ?? "service";
      tasks.push({
        name: `${tag} ${base} ${late.detail} ${part}`,
        filter: filter(base),
        metrics: {
          periods:
            late.detail === "service"
              ? false
              : part === "mom"
                ? true
                : "history",
          part,
        },
      });
    }
  }
  // Sections' statements do not read the base.
  for (const section of SECTION_PAGES)
    tasks.push({
      name: `${tag} ${section}`,
      filter: filter("advised"),
      section,
    });
  return tasks;
}

/**
 * Current month first, whole, as that is what people open: about 11 of the 15 minutes, measured quiet.
 * The last completed month follows, starting a third of the way further round the list each hour, so
 * runs that stop at their time limit still reach every unit in turn, about once in three hours.
 */
export function warmPlan(now: Date): WarmTask[] {
  const today = istToday(now);
  const lists = selections();
  const current = { from: `${today.slice(0, 8)}01`, to: today };
  const last = lastCompletedMonth(today);
  const turn =
    (Math.floor(now.getTime() / 3_600_000) % 3) *
    Math.floor(lists.length / 3);
  const lastLists = [...lists.slice(turn), ...lists.slice(0, turn)];
  // Compliance reads OPD by doctor for the units actually held, so a Banjara-only user has its own.
  const banjaraOnly = (window: { from: string; to: string }): WarmTask => ({
    name: `banjara-own ${window.from} compliance`,
    filter: {
      ...window,
      unitKeys: ["banjara"],
      payor: "All",
      casemix: "All",
      base: "advised",
    },
    section: "compliance",
  });
  return [
    ...lists.flatMap((list) => tasksFor(list, current)),
    banjaraOnly(current),
    ...lastLists.flatMap((list) => tasksFor(list, last)),
    banjaraOnly(last),
  ];
}

export type WarmResult = {
  job: "warm";
  tasks: number;
  warmed: number;
  alreadyWarm: number;
  failed: number;
  notReached: number;
  statements: { read: number; reused: number; failed: number };
  /** data_moved: a new load landed during the run. What was read stays under the old stamp's limits. */
  stopped:
    | "finished"
    | "time"
    | "busy"
    | "no_stamp"
    | "no_table"
    | "data_moved";
  ms: number;
};

/** Source access for a run, so tests can drive it without a connection. */
export const warmSource = {
  connect: <R>(
    work: (query: AggregateSource) => Promise<R>,
    options?: { budgetMs: number; statementMs: number },
  ): Promise<R> =>
    withRedshift(work, metricsCredentials, {
      reserveMs: 1000,
      budgetMs: options?.budgetMs ?? 30_000,
      statementMs: options?.statementMs ?? 30_000,
    }),
};

/**
 * One pass over the plan, one read at a time. What is already stored under the current stamp is skipped,
 * so a run that follows a partial one carries on. Failed statements store nothing. Counts only in the log.
 */
export async function runWarm(now = new Date()): Promise<WarmResult> {
  const started = Date.now();
  const result: WarmResult = {
    job: "warm",
    tasks: 0,
    warmed: 0,
    alreadyWarm: 0,
    failed: 0,
    notReached: 0,
    statements: { read: 0, reused: 0, failed: 0 },
    stopped: "finished",
    ms: 0,
  };
  const finish = () => {
    result.ms = Date.now() - started;
    console.log(JSON.stringify({ event: "octa_warm_finished", ...result }));
    return result;
  };
  const store = figureCache.store();
  if (!store) {
    result.stopped = "no_table";
    return finish();
  }
  const readStamp = () =>
    warmSource
      .connect(readDataStamp, {
        budgetMs: TASK_BUDGET_MS,
        statementMs: STATEMENT_MS,
      })
      .catch(() => null);
  let stamp: string | null = null;
  for (let attempt = 1; attempt <= STAMP_ATTEMPTS && !stamp; attempt++) {
    stamp = await readStamp();
    if (!stamp && attempt < STAMP_ATTEMPTS)
      await new Promise((resolve) =>
        setTimeout(resolve, warmTiming.stampRetryMs),
      );
  }
  if (!stamp) {
    result.stopped = "no_stamp";
    return finish();
  }
  // Published first: a read that this run completes is served at once, and any other from the older
  // stamp whole, so nobody sees a half-warmed mix.
  await publishStamp(store, stamp, Date.now());
  const plan = warmPlan(now);
  result.tasks = plan.length;
  let failedInARow = 0;
  let index = 0;
  for (; index < plan.length; index++) {
    if (timeLeft() < STOP_BEFORE_END_MS) {
      result.stopped = "time";
      break;
    }
    // Reads under a stamp must be that stamp's data. An unchanged stamp simply finds its reads done.
    if (index && index % STAMP_CHECK_EVERY_TASKS === 0) {
      const latest = await readStamp();
      if (latest && latest !== stamp) {
        result.stopped = "data_moved";
        break;
      }
    }
    const task = plan[index]!;
    const inputs = await savedInputs(task.filter.unitKeys);
    const run: (query: AggregateSource) => Promise<unknown> = task.section
      ? sectionRead(task.section, task.filter, {
          inputs,
          targets: ANY_TARGETS,
        })
      : metricsRead(
          task.filter,
          task.metrics!.periods,
          task.metrics!.part,
          inputs,
        );
    if (await readFromStamp(store, stamp, FRESH_MS, run)) {
      result.alreadyWarm++;
      continue;
    }
    const tally: Tally = newTally();
    try {
      await warmSource.connect(
        async (query) => {
          await run(readThrough(store, stamp, query, tally));
          // A data-quality log line once a run, not once per unit.
          if (index === 0) await logDocConflicts(query, task.filter);
        },
        { budgetMs: TASK_BUDGET_MS, statementMs: STATEMENT_MS },
      );
    } catch {
      tally.failures++;
    }
    result.statements.read += tally.reads;
    result.statements.reused += tally.hits;
    result.statements.failed += tally.failures;
    if (tally.failures) {
      result.failed++;
      failedInARow++;
      if (failedInARow >= BUSY_AFTER_FAILED_TASKS) {
        result.stopped = "busy";
        index++;
        break;
      }
    } else {
      result.warmed++;
      failedInARow = 0;
    }
  }
  result.notReached = plan.length - index;
  return finish();
}
