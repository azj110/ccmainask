import { withRequestWork } from "@aster/runtime";
import { exportWork } from "../context.js";
import { withSplit } from "./split.js";
import {
  createListSummaryLoader,
  drillSource,
  LIST_READ_MS,
  LIST_SOURCES,
  listRedshift,
  UNVERIFIED,
  type DrillResult,
} from "./drill.js";
import { listRequest, type DrillFilter } from "./drill-filter.js";
import { resolveDoctor, type AggregateSource } from "./engine.js";
import {
  figureCache,
  readFigures,
  rememberHotList,
  type HotList,
} from "./figure-cache.js";
import { withLeadSource } from "./lead-source.js";
import { withSpecialty, withReportedRules } from "./specialty.js";

/*
 * List summaries (a list's count, tiles and value) through the figure cache. Aggregates only: the
 * patient rows of a list never come here, and drill.ts, which reads them, has no path to the cache.
 */
/**
 * A list's summary (its count, tiles and value) as one read, on any source. Aggregates only: the
 * rows behind them are never part of it. The warm job runs this same read with the same filter, so
 * its statements, and so its cache entries, are the ones a request makes.
 */
export const listSummaryRead =
  (kind: string, filter: DrillFilter, patientDetail: boolean) =>
  async (query: AggregateSource): Promise<DrillResult> => {
    const list = withLeadSource(query, { needsListColumns: true });
    const named = filter.doctor ? await resolveDoctor(query, filter) : null;
    const result = await createListSummaryLoader(
      withSpecialty(
        withReportedRules(withSplit(list.query, filter)),
        filter.specialty,
      ),
    )(named?.filter ?? filter, kind, patientDetail);
    return {
      ...result,
      leadSource: list.info,
      ...(named?.matched ? { doctorSpellings: named.spellings } : {}),
    };
  };

const istDay = (ms: number) =>
  new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
type HotRequest = {
  kind: string;
  patientDetail: boolean;
  /** mtd: this month to today. upToToday: the same number of days ending today. fixed: as asked. */
  window: "mtd" | "upToToday" | "fixed";
  days: number;
  filter: DrillFilter;
};
/** A list summary request as the warm job will replay it: a window ending today keeps ending today. */
export function hotListOf(
  kind: string,
  filter: DrillFilter,
  patientDetail: boolean,
  now: number,
): HotList {
  const today = istDay(now);
  const window: HotRequest["window"] =
    filter.to !== today
      ? "fixed"
      : filter.from === `${today.slice(0, 8)}01`
        ? "mtd"
        : "upToToday";
  // The sort is not part of a list's identity.
  const rest: DrillFilter & { sortBy?: unknown; sortDir?: unknown } = {
    ...filter,
  };
  delete rest.sortBy;
  delete rest.sortDir;
  const request: HotRequest = {
    kind,
    patientDetail,
    window,
    days: Math.round((dayMs(filter.to) - dayMs(filter.from)) / 86_400_000),
    filter:
      window === "fixed"
        ? rest
        : ({ ...rest, from: "", to: "" } as DrillFilter),
  };
  return { key: JSON.stringify(request), request, at: now };
}
/** The filter a remembered request reads today. */
export function replayHotList(
  entry: HotList,
  now: number,
): { kind: string; filter: DrillFilter; patientDetail: boolean } {
  const r = entry.request as HotRequest;
  const today = istDay(now);
  const from =
    r.window === "fixed"
      ? r.filter.from
      : r.window === "mtd"
        ? `${today.slice(0, 8)}01`
        : istDay(dayMs(today) - r.days * 86_400_000 - 330 * 60_000);
  return {
    kind: r.kind,
    patientDetail: r.patientDetail,
    filter: {
      ...r.filter,
      from,
      to: r.window === "fixed" ? r.filter.to : today,
    },
  };
}
/** One write per request shape per instance every few minutes: the item is shared by everyone. */
const REMEMBER_EVERY_MS = 10 * 60_000;
const remembered = new Map<string, number>();
async function rememberListSummary(
  kind: string,
  filter: DrillFilter,
  patientDetail: boolean,
): Promise<void> {
  const store = figureCache.store();
  if (!store) return;
  const now = Date.now();
  const entry = hotListOf(kind, filter, patientDetail, now);
  if (now - (remembered.get(entry.key) ?? 0) < REMEMBER_EVERY_MS) return;
  remembered.set(entry.key, now);
  try {
    await rememberHotList(store, entry);
  } catch {
    // Costs a cold read later, never this request.
  }
}

/**
 * List summaries read through the figure cache, as the pages' tables do: warmed entries answer at
 * once, a busy cluster falls back to the last good answer (and says how old), and a cold one reads
 * Redshift inside the request's deadline as before.
 */
export async function loadListSummary(
  kind: string,
  filter: DrillFilter,
  patientDetail: boolean,
): Promise<DrillResult> {
  // The list route's additions, as loadDrill applies them. They only narrow.
  filter = { ...filter, ...listRequest.getStore()?.narrowing };
  await rememberListSummary(kind, filter, patientDetail);
  if (UNVERIFIED[kind] && !LIST_SOURCES[kind])
    return createListSummaryLoader(drillSource)(filter, kind, patientDetail);
  const work = exportWork.getStore();
  try {
    const { value, figures } = await readFigures(
      listSummaryRead(kind, filter, patientDetail),
      {
        connect: (read) =>
          withRequestWork(
            work?.deadline ?? Date.now() + LIST_READ_MS,
            () => listRedshift(read),
            work?.signal,
          ),
      },
    );
    return figures ? ({ ...value, figures } as DrillResult) : value;
  } catch {
    return {
      rows: [],
      status: "unavailable",
      reason: "Drill source unavailable",
    } as unknown as DrillResult;
  }
}
