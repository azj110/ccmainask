import { checkRequest } from "@aster/runtime";
import {
  clientPool,
  withRedshift,
  type ClientPool,
} from "../../redshift-source.js";
import { UNITS, UNIT_GROUPS } from "../units.js";
import {
  logDocConflicts,
  metricsCredentials,
  metricsRead,
  type AggregateSource,
  type DataFilter,
  type MetricsPart,
  type PeriodRead,
  validate as validateFilter,
} from "./engine.js";
import type { BackfillTask } from "./backfill.js";
import {
  figureCache,
  newTally,
  publishStamp,
  readDataStamp,
  stampFor,
  isPastRange,
  freshFor,
  readFeeds,
  type FeedRow,
  readFromStamp,
  readHotLists,
  type HotList,
  readThrough,
  statementKey,
  type Tally,
} from "./figure-cache.js";
import { lateRequests } from "./late.js";
import { listSummaryRead, replayHotList } from "./list-summary.js";
import type { DrillFilter } from "./drill-filter.js";
import {
  LIST_LEADS_EXISTS_SQL,
  lastListLeadsSlot,
  LIST_LEADS_PROCEDURE_SQL,
  LIST_LEADS_REFRESH_SQL,
  CENSUS_PAYOR_EXISTS_SQL,
  CENSUS_PAYOR_PROCEDURE_SQL,
  CENSUS_PAYOR_REFRESH_SQL,
  COMPANY_TYPE_EXISTS_SQL,
  COMPANY_TYPE_PROCEDURE_SQL,
  COMPANY_TYPE_UPTO_SQL,
  companyTypeRefreshSql,
  CONSULT_FEE_EXISTS_SQL,
  CONSULT_FEE_PROCEDURE_SQL,
  CONSULT_FEE_REFRESH_SQL,
  LIST_LEADS_SQL,
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
} from "./lead-source.js";
import {
  CAPTURE_KEYS_EXISTS_SQL,
  CAPTURE_KEYS_PROCEDURE_SQL,
  CAPTURE_KEYS_REFRESH_SQL,
  CAPTURE_KEYS_STAMP_SQL,
} from "./capture-keys.js";
import { SLM_OWN_PAGES } from "./projection.js";
import { d1Day } from "./d1.js";
import { canonicalUnits, savedInputs } from "./saved-inputs.js";
import { listUsers, userUnits } from "../platform/users.js";
import { sectionRead, SECTION_PAGES, type SectionPage } from "./sections.js";
// WhatsApp phase 2 (lane trg-engine): "data refreshed" record for triggers. Best effort, never throws.
import { noteDataRefresh } from "../whatsapp/triggers/engine-refresh.js";

/** One read as a browser would ask for it: the same statements land under the same keys. */
export type WarmTask = {
  name: string;
  filter: DataFilter;
  /** Absent: a section. */
  metrics?: { periods: PeriodRead; part: MetricsPart };
  section?: SectionPage;
  /** A list summary someone opened lately, replayed with their filter (filter is its DrillFilter). */
  list?: { kind: string; patientDetail: boolean };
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
/**
 * Tasks read at once in a run, each on its own connection (lane-perf 2026-12-07). One at a time a run
 * reached 100 to 160 of its 1,100+ tasks in 15 minutes; the cluster's queue wait was near zero all day,
 * so the time is each statement's own run, and three readers get through about three times as much.
 * The busy rule still stops the run after failures in a row.
 */
export const WARM_WORKERS = 3;
export const warmTiming = { stampRetryMs: 15_000, workers: WARM_WORKERS };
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

/**
 * Owner 2026-12-08: Payor Wise Conversion and the Payor filter are hidden until management agrees the
 * payor logic (next release), so no page asks for CTI / Non-CTI or the page's section: the warm job
 * leaves those slow reads out. Back to true with the release.
 */
export const PAYOR_RELEASED = false;
/** No page reads Command's old section any more (review 2026-11-25): the next two replace it. */
const WARM_SECTIONS = SECTION_PAGES.filter((s) => s !== "command");
/** Read for this month; last month's are read when someone picks it. */
const THIS_MONTH_SECTIONS: readonly SectionPage[] = [
  "overview",
  "insights",
  "payorwise",
];
function tasksFor(
  unitKeys: string[],
  window: { from: string; to: string },
  sections: readonly SectionPage[] = WARM_SECTIONS,
  payor: DataFilter["payor"] = "All",
  split = false,
  specialty?: DataFilter["specialty"],
): WarmTask[] {
  const tag = `${unitKeys.length > 2 ? "all" : unitKeys.join("+")} ${window.from}${payor === "All" ? "" : " " + payor}${split ? " split" : ""}${specialty ? " " + specialty : ""}`;
  const filter = (base: "op" | "advised"): DataFilter => ({
    ...window,
    unitKeys,
    ...(split ? { split: true as const } : {}),
    payor,
    casemix: "All",
    base,
    ...(specialty ? { specialty } : {}),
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
  // Sections' statements do not read the base. Payor Wise Conversion reads every payor group at once,
  // and is warmed for its landing filters only (Specialty All).
  for (const section of sections)
    if (
      section !== "payorwise" ||
      (PAYOR_RELEASED && payor === "All" && !specialty)
    )
      tasks.push({
        name: `${tag} ${section}`,
        filter: filter("advised"),
        section,
      });
  return tasks;
}

/** A signed-in SLM's own-lead scope, as the data route builds it from their profile. */
export type SlmHolder = { slmName: string; unitKeys: string[] };
/**
 * An SLM's reads carry slmScope, so no whole-unit entry answers them. Their own pages for the current
 * month, the same reads the browser makes (payload, its later parts, and the own-lead sections), so a
 * busy cluster no longer leaves them blank. At most this many SLMs a run, in staff-list order.
 */
export const WARM_MAX_SLMS = 30;
function slmTasksFor(
  slm: SlmHolder,
  window: { from: string; to: string },
): WarmTask[] {
  const tag = `slm ${slm.unitKeys.join("+")} ${window.from}`;
  const filter = (base: "op" | "advised"): DataFilter => ({
    ...window,
    unitKeys: slm.unitKeys,
    payor: "All",
    casemix: "All",
    base,
    slmScope: slm.slmName,
  });
  const tasks: WarmTask[] = [];
  for (const base of ALL_BASES) {
    tasks.push({
      name: `${tag} ${base} core`,
      filter: filter(base),
      metrics: { periods: false, part: "core" },
    });
    for (const late of lateRequests(base, "slm")) {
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
  for (const section of SLM_OWN_PAGES as SectionPage[])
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
 *
 * Within that, what a page shows first goes first (lane-perf 2026-12-07): see firstLook. The same
 * tasks, only in another order.
 */
export function warmPlan(
  now: Date,
  userUnits: string[][] = [],
  slms: SlmHolder[] = [],
  hotLists: HotList[] = [],
): WarmTask[] {
  const plan = warmPlanByScope(now, userUnits, slms, hotLists);
  const from = `${istToday(now).slice(0, 8)}01`;
  const rank = (task: WarmTask) => firstLook(task, from);
  // A stable sort: within a rank, the order above stands.
  return plan
    .map((task, at) => ({ task, at, rank: rank(task) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((entry) => entry.task);
}

/** The page each role opens on (platform-routes.ts navigation): Command Center, Compliance, SLM. */
const LANDING_SECTIONS: readonly SectionPage[] = [
  "overview",
  "compliance",
  "slm",
];
/**
 * 0: a landing page's own reads, this month, as it opens on its default filters (the Advised base, all
 * payors): the hero cards (core) and the landing section, for every unit list in the plan. 1: the later
 * parts that same page asks for next (services and trends), and the all-hospitals landing page with
 * CTI or Non-CTI picked. 2: everything else. A run that stops at its
 * time limit, or a busy hour, then still leaves every hospital's first screen read.
 */
export function firstLook(task: WarmTask, currentFrom: string): 0 | 1 | 2 {
  const f = task.filter;
  if (
    task.list ||
    f.from !== currentFrom ||
    f.specialty ||
    f.split ||
    f.base !== "advised"
  )
    return 2;
  // The SLM page is a landing page only for an SLM's own reads; for a unit it is a tab.
  const landing = task.section
    ? LANDING_SECTIONS.includes(task.section) &&
      (task.section !== "slm" || !!f.slmScope)
    : task.metrics?.part === "core";
  // CTI and Non-CTI on the group's landing page (coordinator, 2026-12-07: Command Center stayed blank
  // with CTI, its company-type statements too slow to read inside a request). Each hospital's stay later.
  if (f.payor !== "All") return landing && f.unitKeys.length > 2 ? 1 : 2;
  if (landing) return 0;
  // Payor Wise Conversion (owner 2026-12-07): its CTI / Non-CTI statement is slow until the company
  // type table is installed, so this month's read for each unit list follows the landing reads.
  if (task.section === "payorwise") return 1;
  return task.metrics ? 1 : 2;
}

/** The plan by scope and month, before landing pages are put first (warmPlan). */
export function warmPlanByScope(
  now: Date,
  userUnits: string[][],
  slms: SlmHolder[],
  hotLists: HotList[],
): WarmTask[] {
  const today = istToday(now);
  const lists = selections();
  const current = { from: `${today.slice(0, 8)}01`, to: today };
  const last = lastCompletedMonth(today);
  const turn =
    (Math.floor(now.getTime() / 3_600_000) % 3) * Math.floor(lists.length / 3);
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
  // After every whole-unit read of this month, in turn with last month's: the time limit ends a run
  // wherever it reaches, so neither can starve the other, and the current month is never at risk.
  const seen = new Set(lists.map((list) => list.join()));
  const shared = distinctUnitSets(userUnits).filter(
    (list) => !seen.has(list.join()),
  );
  const later: WarmTask[] = [];
  for (let i = 0; i < Math.max(shared.length, lastLists.length); i++) {
    if (shared[i]) later.push(...tasksFor(shared[i]!, current));
    if (lastLists[i])
      later.push(
        ...tasksFor(
          lastLists[i]!,
          last,
          WARM_SECTIONS.filter((x) => !THIS_MONTH_SECTIONS.includes(x)),
        ),
      );
  }
  // List summaries people opened this week, most recent first, replayed with today's window: after
  // the pages' own reads, as a list opens from a page.
  const listTasks: WarmTask[] = hotLists.map((entry) => {
    const { kind, filter, patientDetail } = replayHotList(entry, now.getTime());
    return {
      name: `list ${kind} ${filter.unitKeys.length > 2 ? "all" : filter.unitKeys.join("+")} ${filter.from}`,
      filter,
      list: { kind, patientDetail },
    };
  });
  return [
    ...lists.flatMap((list) => tasksFor(list, current)),
    ...listTasks,
    // SLMs open their own pages daily; each read is small next to a whole unit's.
    ...slms.slice(0, WARM_MAX_SLMS).flatMap((slm) => slmTasksFor(slm, current)),
    banjaraOnly(current),
    // Combined units (owner decision 2026-12-03): a pair read together, and a split pair's members
    // (data/split.ts), as their sub-filter asks for them (data-routes.ts).
    ...UNIT_GROUPS.flatMap((g) =>
      g.split
        ? g.members.flatMap((m) =>
            tasksFor([m.key], current, WARM_SECTIONS, "All", true),
          )
        : [
            tasksFor(
              g.members.map((m) => m.key),
              current,
            ),
          ].flat(),
    ),
    // CTI and Non-CTI are on every page (owner decision 2026-12-03): this month's for every hospital,
    // so the first payor view of the day is not a cold read. After every page's All.
    ...(lists[0] && PAYOR_RELEASED
      ? (["CTI", "Non-CTI"] as const).flatMap((payor) =>
          tasksFor(lists[0]!, current, WARM_SECTIONS, payor),
        )
      : []),
    ...later,
    // After every All read of both months: each hospital's CTI and Non-CTI, and Specialty CONGO for
    // every hospital and each one, this month. Cold, these reads ran past the page's time limit
    // (filter audit 2026-12-07). A run that stops at its limit leaves them to the next run.
    ...lists
      .slice(PAYOR_RELEASED ? 1 : lists.length)
      .flatMap((list) =>
        (["CTI", "Non-CTI"] as const).flatMap((payor) =>
          tasksFor(list, current, WARM_SECTIONS, payor),
        ),
      ),
    ...lists.flatMap((list) =>
      tasksFor(list, current, WARM_SECTIONS, "All", false, "CONGO"),
    ),
    banjaraOnly(last),
  ];
}

/**
 * A user's own unit list is its own statement, so a cluster head's page would miss every whole-unit
 * entry. Most held sets first, and at most this many: the run's time limit still ends it, and a set left
 * out reads the source as it does today. Banjara brings COPC, as it does on a request.
 */
export const WARM_MAX_USER_SETS = 8;
export function distinctUnitSets(userUnits: string[][]): string[][] {
  const counts = new Map<string, { units: string[]; users: number }>();
  for (const held of userUnits) {
    const family = [
      ...held,
      ...UNITS.filter(
        (u) => u.conversionInto && held.includes(u.conversionInto),
      ).map((u) => u.key),
    ];
    const units = canonicalUnits(family);
    if (units.length < 2) continue;
    const key = units.join();
    const entry = counts.get(key) ?? { units, users: 0 };
    entry.users++;
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort(
      (a, b) =>
        b.users - a.users || a.units.join().localeCompare(b.units.join()),
    )
    .slice(0, WARM_MAX_USER_SETS)
    .map((entry) => entry.units);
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

/**
 * One connection kept between tasks: a run connects once instead of once per task (about 0.7 s each
 * on the live cluster, 458 tasks). A task that fails drops it and the next task connects afresh.
 */
/** The extra readers' kept connections (warmTiming.workers), as the shared pool keeps the first's. */
const readerPools: (ClientPool | undefined)[] = [];
/** Undefined where the source is a stand-in without one (tests): that reader shares the module's. */
const readerPool = (): ClientPool | undefined => {
  try {
    return clientPool();
  } catch {
    return undefined;
  }
};
/** Source access for a run, so tests can drive it without a connection. */
export const warmSource = {
  connect: <R>(
    work: (query: AggregateSource) => Promise<R>,
    options?: {
      budgetMs: number;
      statementMs: number;
      /** A reader's own kept connection (runWarm's readers); the module's shared one otherwise. */
      pool?: ClientPool;
    },
  ): Promise<R> =>
    withRedshift(work, metricsCredentials, {
      reserveMs: 1000,
      budgetMs: options?.budgetMs ?? 30_000,
      statementMs: options?.statementMs ?? 30_000,
      pool: options?.pool ?? true,
    }),
};

const IST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
const daysBetween = (from: string, to: string) =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
/**
 * One log line a run with each feed's latest day, in CloudWatch's embedded metric format, so the age
 * of every feed is a metric (Aster/OCTA FeedAgeDays, by Feed) without a call or a permission. Billing
 * stopping at 31 Oct and OP visits not loading would both show here, not only to a reader of the page.
 */
export function feedAgeLine(feeds: FeedRow[], now = new Date()): string {
  const today = IST_DATE.format(now);
  const ages = feeds.map((f) => ({
    Feed: f.feed,
    FeedAgeDays: f.last_day ? daysBetween(f.last_day, today) : 999,
    lastDay: f.last_day,
    recentRows: f.n,
  }));
  return JSON.stringify({
    _aws: {
      Timestamp: now.getTime(),
      CloudWatchMetrics: [
        {
          Namespace: "Aster/OCTA",
          Dimensions: [["Feed"]],
          Metrics: [{ Name: "FeedAgeDays", Unit: "Count" }],
        },
      ],
    },
    event: "octa_feed_age",
    ...Object.fromEntries(ages.map((a) => [`age_${a.Feed}`, a.FeedAgeDays])),
    feeds: ages,
    // EMF reads the metric and dimension values from the top level, so the first feed's values sit
    // there; every feed is in the list above. One line per feed follows for the others.
    Feed: ages[0]?.Feed ?? "none",
    FeedAgeDays: ages[0]?.FeedAgeDays ?? 999,
  });
}
/**
 * Rebuilds the patient lists' own table (owner decisions 2026-11-11): the app's schedule calls this
 * with force at 9 am, noon, 3 pm, 6 pm and 9 pm IST, and each warm-up calls it without, which only
 * rebuilds a copy that is missing or older than the latest of those times (a missed or failed run).
 * Only when its procedure exists. The procedure builds a new table and swaps it in by rename, so a
 * list reads the old copy until then. A failure is logged and never stops the warm-up.
 */
/**
 * A copy that only reads ccmain's shared Redshift tables (the ccmainask connector stack: owner
 * decision 3 Dec 2026) never creates, alters or refreshes care.* procedures and tables.
 */
export const sharedTablesReadOnly = () =>
  process.env.ASTER_SHARED_TABLES_READ_ONLY === "1";

export async function refreshListLeads(
  now: Date,
  { force = false }: { force?: boolean } = {},
): Promise<"refreshed" | "fresh" | "absent" | "failed"> {
  if (sharedTablesReadOnly()) return "absent";
  const started = Date.now();
  try {
    const outcome = await warmSource.connect(
      async (query) => {
        if (!(await query(LIST_LEADS_PROCEDURE_SQL, []))[0]) return "absent";
        if (!force && (await query(LIST_LEADS_EXISTS_SQL, []))[0]) {
          const at = (await query(LIST_LEADS_SQL, []))[0]?.refreshed_at;
          const built = at ? Date.parse(String(at)) : NaN;
          if (built >= lastListLeadsSlot(now).getTime()) return "fresh";
        }
        await query(LIST_LEADS_REFRESH_SQL, []);
        return "refreshed";
      },
      { budgetMs: TASK_BUDGET_MS, statementMs: TASK_BUDGET_MS - 5_000 },
    );
    if (outcome === "refreshed")
      console.log(
        JSON.stringify({
          event: "octa_list_leads_refreshed",
          scheduled: force,
          ms: Date.now() - started,
        }),
      );
    // Only where the lists' copy is in use: without it, lists read live and the fees wait.
    if (outcome !== "absent") {
      await refreshConsultFee(outcome === "refreshed");
      await refreshCensusPayor(outcome === "refreshed");
      await refreshCompanyType(outcome === "refreshed");
    }
    return outcome;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "octa_list_leads_refresh_failed",
        message: String((error as Error)?.message ?? error).slice(0, 200),
      }),
    );
    return "failed";
  }
}

/**
 * A stored table rebuilt with each lists rebuild, or whenever it is missing. Its own connection and
 * budget: each rebuild reads months of billing (about a minute). A failure is logged and leaves the
 * last copy in place; it never fails the lists' rebuild.
 */
async function refreshStored(
  name: string,
  sql: {
    procedure: string;
    exists: string;
    refresh: string;
    /** A table built up to a day: also rebuilt when its upto (this read) is not that day. */
    upto?: { sql: string; day: string };
  },
  listsRebuilt: boolean,
): Promise<"refreshed" | "fresh" | "absent" | "failed"> {
  if (sharedTablesReadOnly()) return "absent";
  const started = Date.now();
  try {
    const outcome = await warmSource.connect(
      async (query) => {
        if (!(await query(sql.procedure, []))[0]) return "absent";
        if (
          !listsRebuilt &&
          (await query(sql.exists, []))[0] &&
          (!sql.upto ||
            String((await query(sql.upto.sql, []))[0]?.upto ?? "") ===
              sql.upto.day)
        )
          return "fresh";
        await query(sql.refresh, []);
        return "refreshed";
      },
      { budgetMs: TASK_BUDGET_MS, statementMs: TASK_BUDGET_MS - 5_000 },
    );
    if (outcome === "refreshed")
      console.log(
        JSON.stringify({
          event: `octa_${name}_refreshed`,
          ms: Date.now() - started,
        }),
      );
    return outcome;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: `octa_${name}_refresh_failed`,
        message: String((error as Error)?.message ?? error).slice(0, 200),
      }),
    );
    return "failed";
  }
}

/**
 * Compliance's stored capture keys (docs/sql/octa-capture-keys.sql): rebuilt each warm-up when missing
 * or older than the leads summary they are built from, before any figure is read, so the warm-up's own
 * statements read them. Only when the procedure exists; a failure is logged and statements build the
 * keys themselves.
 */
export async function refreshCaptureKeys(): Promise<
  "refreshed" | "fresh" | "absent" | "failed"
> {
  if (sharedTablesReadOnly()) return "absent";
  const started = Date.now();
  try {
    const outcome = await warmSource.connect(
      async (query) => {
        if (!(await query(CAPTURE_KEYS_PROCEDURE_SQL, []))[0]) return "absent";
        if ((await query(CAPTURE_KEYS_EXISTS_SQL, []))[0]) {
          const at = (await query(CAPTURE_KEYS_STAMP_SQL, []))[0]?.refreshed_at;
          const built = at ? Date.parse(String(at)) : NaN;
          const summary = (await query(LEAD_SOURCE_EXISTS_SQL, []))[0]
            ? (await query(LEAD_SOURCE_SQL, []))[0]?.refreshed_at
            : null;
          const source = summary ? Date.parse(String(summary)) : NaN;
          if (
            built >= source ||
            (Number.isNaN(source) && built > Date.now() - 3600_000)
          )
            return "fresh";
        }
        await query(CAPTURE_KEYS_REFRESH_SQL, []);
        return "refreshed";
      },
      { budgetMs: TASK_BUDGET_MS, statementMs: TASK_BUDGET_MS - 5_000 },
    );
    if (outcome === "refreshed")
      console.log(
        JSON.stringify({
          event: "octa_capture_keys_refreshed",
          ms: Date.now() - started,
        }),
      );
    return outcome;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "octa_capture_keys_refresh_failed",
        message: String((error as Error)?.message ?? error).slice(0, 200),
      }),
    );
    return "failed";
  }
}

/** K06's stored fees (docs/sql/octa-consult-fee.sql). */
export const refreshConsultFee = (listsRebuilt: boolean) =>
  refreshStored(
    "consult_fee",
    {
      procedure: CONSULT_FEE_PROCEDURE_SQL,
      exists: CONSULT_FEE_EXISTS_SQL,
      refresh: CONSULT_FEE_REFRESH_SQL,
    },
    listsRebuilt,
  );

/** The payor filter's census payor types (docs/sql/octa-census-payor.sql). */
export const refreshCensusPayor = (listsRebuilt: boolean) =>
  refreshStored(
    "census_payor",
    {
      procedure: CENSUS_PAYOR_PROCEDURE_SQL,
      exists: CENSUS_PAYOR_EXISTS_SQL,
      refresh: CENSUS_PAYOR_REFRESH_SQL,
    },
    listsRebuilt,
  );

/**
 * The admissions' company payor types (docs/sql/octa-company-type.sql), built up to the D-1 day every
 * statement's billing stops at (d1.ts), so statements may read it in place of COMPANY_TYPE.
 */
export const refreshCompanyType = (listsRebuilt: boolean) => {
  const day = d1Day();
  return refreshStored(
    "company_type",
    {
      procedure: COMPANY_TYPE_PROCEDURE_SQL,
      exists: COMPANY_TYPE_EXISTS_SQL,
      refresh: companyTypeRefreshSql(day),
      upto: { sql: COMPANY_TYPE_UPTO_SQL, day },
    },
    listsRebuilt,
  );
};

async function logFeedAges(now: Date) {
  try {
    const feeds = await warmSource.connect(readFeeds, {
      budgetMs: TASK_BUDGET_MS,
      statementMs: STATEMENT_MS,
    });
    // One EMF line per feed: a line carries one value of the Feed dimension.
    for (let i = 0; i < feeds.length; i++)
      console.log(
        feedAgeLine([feeds[i]!, ...feeds.filter((_, j) => j !== i)], now),
      );
  } catch {
    // A failed read here costs a metric point, never the run.
  }
}

/** Staff unit lists, read once a run. Without them the plan is the whole-unit one, never a failed run. */
export const heldUnitSets = async (): Promise<string[][]> => {
  try {
    const staff = (await listUsers()).filter((user) => !user.disabled);
    const sets: string[][] = [];
    for (const user of staff) sets.push(await userUnits(user));
    return sets.filter((units) => units.length > 1);
  } catch {
    return [];
  }
};

/** Active SLMs with a name set: an SLM without one reads nothing, so has nothing to warm. */
export const heldSlms = async (): Promise<SlmHolder[]> => {
  try {
    const staff = (await listUsers()).filter(
      (user) => !user.disabled && user.role === "slm" && !!user.slmName,
    );
    const holders: SlmHolder[] = [];
    for (const user of staff) {
      const unitKeys = await userUnits(user);
      if (unitKeys.length) holders.push({ slmName: user.slmName!, unitKeys });
    }
    return holders;
  } catch {
    return [];
  }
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
  // Lists read no cache, so their table is kept fresh whether or not the cache is on.
  await refreshListLeads(now);
  await refreshCaptureKeys();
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
  // Last month's day key (owner 2026-12-07): its reads are found done after the day's first run.
  const dayStamp = stampFor("0000-01-01");
  if (dayStamp && dayStamp !== stamp)
    await publishStamp(store, dayStamp, Date.now());
  await logFeedAges(now);
  const plan = warmPlan(
    now,
    await heldUnitSets(),
    await heldSlms(),
    await readHotLists(store).catch(() => []),
  );
  result.tasks = plan.length;
  let failedInARow = 0;
  // The plan is handed out in order to whichever reader is free (warmTiming.workers).
  let next = 0;
  let begun = 0;
  let stopped: WarmResult["stopped"] | null = null;
  const runStamp = stamp;
  // A statement two readers need at the same moment (the bases share most) is read once: the second
  // waits for the first's rows instead of sending the cluster the same statement again.
  const pending = new Map<string, Promise<Record<string, unknown>[]>>();
  const joined =
    (
      through: AggregateSource,
      tally: Tally,
      taskStamp: string,
    ): AggregateSource =>
    (sql, values) => {
      const key = statementKey(taskStamp, sql, values);
      const already = pending.get(key);
      if (already)
        return already.then(
          (rows) => {
            tally.hits++;
            return structuredClone(rows);
          },
          (error) => {
            tally.failures++;
            throw error;
          },
        );
      const read = through(sql, values).finally(() => pending.delete(key));
      pending.set(key, read);
      return read;
    };
  const runTask = async (index: number, pool: ClientPool | undefined) => {
    const task = plan[index]!;
    const inputs = await savedInputs(task.filter.unitKeys);
    const run: (query: AggregateSource) => Promise<unknown> = task.list
      ? listSummaryRead(
          task.list.kind,
          task.filter as DrillFilter,
          task.list.patientDetail,
        )
      : task.section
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
    // A range ending before this month is kept by day, the rest by update (figure-cache stampFor).
    const taskStamp = isPastRange(task.filter.to)
      ? stampFor(task.filter.to)
      : runStamp;
    const taskFresh = freshFor(task.filter.to);
    if (await readFromStamp(store, taskStamp, taskFresh, run)) {
      result.alreadyWarm++;
      return;
    }
    const tally: Tally = newTally();
    let failure: string | null = null;
    try {
      await warmSource.connect(
        async (query) => {
          const noted: AggregateSource = async (sql, values) => {
            try {
              return await query(sql, values);
            } catch (error) {
              failure = String((error as Error)?.message ?? error).slice(
                0,
                160,
              );
              throw error;
            }
          };
          await run(
            joined(
              readThrough(store, taskStamp, noted, tally, taskFresh),
              tally,
              taskStamp,
            ),
          );
          // A data-quality log line once a run, not once per unit.
          if (index === 0) await logDocConflicts(query, task.filter);
        },
        {
          budgetMs: TASK_BUDGET_MS,
          statementMs: STATEMENT_MS,
          ...(pool ? { pool } : {}),
        },
      );
    } catch (error) {
      tally.failures++;
      failure = String((error as Error)?.message ?? error).slice(0, 160);
    }
    if (tally.failures)
      // Which read failed, so a run that stops "busy" can be traced (no patient data: a plan entry).
      console.error(
        JSON.stringify({
          event: "octa_warm_task_failed",
          section: task.section ?? null,
          part: task.metrics?.part ?? null,
          units: task.filter.unitKeys,
          from: task.filter.from,
          to: task.filter.to,
          base: task.filter.base,
          message: failure,
        }),
      );
    result.statements.read += tally.reads;
    result.statements.reused += tally.hits;
    result.statements.failed += tally.failures;
    if (tally.failures) {
      result.failed++;
      failedInARow++;
      if (failedInARow >= BUSY_AFTER_FAILED_TASKS) stopped ??= "busy";
    } else {
      result.warmed++;
      failedInARow = 0;
    }
  };
  const reader = async (pool: ClientPool | undefined) => {
    while (!stopped && next < plan.length) {
      if (timeLeft() < STOP_BEFORE_END_MS) {
        stopped ??= "time";
        return;
      }
      const index = next++;
      // Reads under a stamp must be that stamp's data. An unchanged stamp simply finds its reads done.
      if (index && index % STAMP_CHECK_EVERY_TASKS === 0) {
        const latest = await readStamp();
        if (latest && latest !== runStamp) stopped ??= "data_moved";
        if (stopped) return;
      }
      begun++;
      await runTask(index, pool);
    }
  };
  const readers = Math.max(1, Math.min(warmTiming.workers, plan.length));
  // The first reader keeps the module's shared connection; each other its own, kept between runs.
  await Promise.all(
    Array.from({ length: readers }, (_, i) =>
      reader(i ? (readerPools[i - 1] ??= readerPool()) : undefined),
    ),
  );
  if (stopped) result.stopped = stopped;
  result.notReached = plan.length - begun;
  // WhatsApp phase 2 (lane trg-engine, PRD T2.2): a run that warmed this stamp's figures records
  // "data refreshed" once per new stamp, so triggers that wait for fresh data check it once. A run
  // that stopped busy or because new data landed under it leaves that to the next run.
  if (result.stopped === "finished" || result.stopped === "time")
    await noteDataRefresh(stamp, new Date());
  return finish();
}

/**
 * One read a page could not finish in its time (backfill.ts), read here with a warm task's time, so the
 * page's next ask finds it cached. Same stamp rules as the warm run; nothing else is read.
 */
export async function runBackfill(raw: unknown) {
  const started = Date.now();
  const task = raw as BackfillTask | null;
  const done = (outcome: string, extra: Record<string, unknown> = {}) => {
    const result = {
      job: "backfill" as const,
      outcome,
      section: task?.section ?? null,
      part: task?.metrics?.part ?? null,
      units: task?.filter?.unitKeys ?? null,
      from: task?.filter?.from ?? null,
      to: task?.filter?.to ?? null,
      ms: Date.now() - started,
      ...extra,
    };
    console.log(JSON.stringify({ event: "octa_backfill_finished", ...result }));
    return result;
  };
  if (
    !task ||
    typeof task !== "object" ||
    !task.filter ||
    (!task.section && !task.metrics) ||
    (task.section && !SECTION_PAGES.includes(task.section))
  )
    return done("refused");
  try {
    validateFilter(task.filter);
  } catch {
    return done("refused");
  }
  const store = figureCache.store();
  if (!store) return done("no_table");
  // The refresh swaps its tables in by drop and rename, so the stamp can be missing for a moment:
  // wait and ask again, as the warm run does (review 2026-12-03: two Banjara reads lost this way).
  let stamp: string | null = null;
  for (let attempt = 1; attempt <= STAMP_ATTEMPTS && !stamp; attempt++) {
    stamp = await warmSource
      .connect((query) => readDataStamp(query, task.filter.to), {
        budgetMs: TASK_BUDGET_MS,
        statementMs: STATEMENT_MS,
      })
      .catch(() => null);
    if (!stamp && attempt < STAMP_ATTEMPTS)
      await new Promise((resolve) =>
        setTimeout(resolve, warmTiming.stampRetryMs),
      );
  }
  if (!stamp) return done("no_stamp");
  await publishStamp(store, stamp, Date.now());
  const inputs = await savedInputs(task.filter.unitKeys);
  const run: (query: AggregateSource) => Promise<unknown> = task.section
    ? sectionRead(task.section, task.filter, {
        ...(task.options ?? {}),
        inputs,
      })
    : metricsRead(
        task.filter,
        task.metrics!.periods,
        task.metrics!.part,
        inputs,
      );
  const fresh = freshFor(task.filter.to);
  if (await readFromStamp(store, stamp, fresh, run))
    return done("already_warm");
  const tally: Tally = newTally();
  let failure: string | null = null;
  try {
    await warmSource.connect(
      (query) => run(readThrough(store, stamp, query, tally, fresh)),
      { budgetMs: TASK_BUDGET_MS, statementMs: STATEMENT_MS },
    );
  } catch (error) {
    tally.failures++;
    failure = String((error as Error)?.message ?? error).slice(0, 160);
  }
  return done(tally.failures ? "failed" : "warmed", {
    statements: {
      read: tally.reads,
      reused: tally.hits,
      failed: tally.failures,
    },
    ...(failure ? { message: failure } : {}),
  });
}
