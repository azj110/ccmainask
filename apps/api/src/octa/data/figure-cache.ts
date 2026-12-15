import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";
import type { AggregateSource } from "./engine.js";
import { LEAD_SOURCE_EXISTS_SQL } from "./lead-source.js";
import { SNAPSHOT_MAX_MS, snapshotAt } from "./snapshot.js";

/**
 * Server-side cache of statement results: the rows one aggregate SQL statement returned, under a hash
 * of the data stamp, the SQL and its bound values.
 *
 * Why statements, not finished answers. Everything above the rows re-runs on every request: the metric
 * formulas, role projection, COPC masking, targets, the doctor filter. So a hit cannot change a number,
 * since the same code reads the same rows, and cannot cross a scope, since authorization and masking
 * sit above it and always run. Every filter, unit list, window and saved Settings value is in the SQL or
 * its binds, so none can be left out of the key, and changing a formula invalidates by itself. Figures
 * are served whole from one stamp, never a mix (readFigures). Only aggregates pass through here: the
 * drill and export have no path to it.
 */
const SCHEMA = "v1";
/**
 * Entries are keyed by the update they belong to (snapshot.ts), so one stays good for as long as its
 * update stands: the longest, 19:30 to 06:30, plus a margin.
 */
export const FRESH_MS = SNAPSHOT_MAX_MS + 3600 * 1000;
/** Older than FRESH_MS is shown only if the source failed, and says so. Older than this, never. */
export const STALE_LIMIT_MS = 24 * 3600 * 1000;
const TTL_S = (STALE_LIMIT_MS + 3600 * 1000) / 1000;
const POINTER = `POINTER#${SCHEMA}`;
const STAMPS_KEPT = 6;
const STAMP_MEMO_MS = 60_000;
/** Below DynamoDB's 400 KB item limit with room for the other attributes. */
export const CHUNK_BYTES = 350 * 1024;

export type StoreItem = {
  pk: string;
  ttl: number;
  data?: Uint8Array;
  readAt?: number;
  parts?: number;
  stamps?: string;
  /** HOT_LISTS only: the list summaries people asked for lately, as JSON. */
  lists?: string;
};
export type FigureStore = {
  get(pk: string): Promise<StoreItem | undefined>;
  put(item: StoreItem): Promise<void>;
};
export type Figures = {
  /** When the oldest figure in this answer was read from the source. */
  asOf: string;
  from: "cache" | "source";
  /** Older than FRESH_MS, or from an earlier load of the data, because the source failed. */
  stale: boolean;
  /** Plain words for the screen when stale. */
  note?: string;
};
type StampEntry = { stamp: string; at: number };

export class FigureCacheMiss extends Error {
  override name = "FigureCacheMiss";
  constructor() {
    super("Figure cache miss");
  }
}

const STORE_WAIT_MS = 1000;
function dynamoStore(table: string): FigureStore {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return {
    async get(pk) {
      const r = await client.send(
        new GetCommand({ TableName: table, Key: { pk } }),
        { abortSignal: AbortSignal.timeout(STORE_WAIT_MS) },
      );
      return r.Item as StoreItem | undefined;
    },
    async put(item) {
      await client.send(new PutCommand({ TableName: table, Item: item }), {
        abortSignal: AbortSignal.timeout(STORE_WAIT_MS),
      });
    },
  };
}
let built: { table: string; store: FigureStore } | undefined;
/** Swapped by tests. Null: no table configured, so reads go straight to the source as before. */
export const figureCache: {
  store: () => FigureStore | null;
} = {
  store: () => {
    const table = process.env.ASTER_OCTA_FIGURE_CACHE_TABLE;
    if (!table) return null;
    if (built?.table !== table) built = { table, store: dynamoStore(table) };
    return built.store;
  },
};

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export const statementKey = (stamp: string, sql: string, values: unknown[]) =>
  `S#${sha(JSON.stringify([SCHEMA, stamp, sql, values]))}`;

/** Never stored, whatever a statement returns. Aggregates carry none of these columns. */
const PATIENT_COLUMN =
  /^(uhid|registrationno|registration_no|registration no|r|patient|patient_?name|name|mobile|phone|address|email)$/i;
/** A value JSON cannot carry exactly (a Date, NaN) would read differently from the source's, so stays out. */
const exactInJson = (v: unknown) =>
  v === null ||
  typeof v === "string" ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v));
export const storable = (rows: Record<string, unknown>[]) =>
  Array.isArray(rows) &&
  rows.every((row) =>
    Object.entries(row).every(
      ([k, v]) => !PATIENT_COLUMN.test(k) && exactInJson(v),
    ),
  );

function logStoreProblem(error: unknown) {
  console.error(
    JSON.stringify({
      event: "octa_figure_cache_store_failed",
      errorClass: error instanceof Error ? error.name : typeof error,
    }),
  );
}

type Entry = { rows: Record<string, unknown>[]; readAt: number };
async function readEntry(
  store: FigureStore,
  key: string,
): Promise<Entry | undefined> {
  const head = await store.get(key);
  if (!head?.data || typeof head.readAt !== "number") return undefined;
  const chunks = [Buffer.from(head.data)];
  for (let part = 1; part < (head.parts ?? 1); part++) {
    const next = await store.get(`${key}#${part}`);
    if (!next?.data) return undefined;
    chunks.push(Buffer.from(next.data));
  }
  return {
    rows: JSON.parse(gunzipSync(Buffer.concat(chunks)).toString("utf8")),
    readAt: head.readAt,
  };
}
async function writeEntry(
  store: FigureStore,
  key: string,
  rows: Record<string, unknown>[],
  readAt: number,
): Promise<void> {
  const zipped = gzipSync(JSON.stringify(rows));
  const ttl = Math.floor(readAt / 1000) + TTL_S;
  const parts = Math.max(1, Math.ceil(zipped.length / CHUNK_BYTES));
  // Head last: its presence promises the rest.
  for (let part = parts - 1; part >= 0; part--) {
    const data = zipped.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES);
    await store.put(
      part
        ? { pk: `${key}#${part}`, ttl, data }
        : { pk: key, ttl, data, readAt, parts },
    );
  }
}

async function readStamps(store: FigureStore): Promise<StampEntry[]> {
  const item = await store.get(POINTER);
  if (!item?.stamps) return [];
  const list = JSON.parse(item.stamps) as StampEntry[];
  return Array.isArray(list) ? list : [];
}
/** Newest first. Two writers can race and lose an entry; the cost is one extra read of the source. */
export async function publishStamp(
  store: FigureStore,
  stamp: string,
  now: number,
): Promise<void> {
  const known = await readStamps(store);
  if (known.some((s) => s.stamp === stamp)) return;
  const stamps = [{ stamp, at: now }, ...known]
    .filter((s) => now - s.at <= STALE_LIMIT_MS)
    .slice(0, STAMPS_KEPT);
  await store.put({
    pk: POINTER,
    ttl: Math.floor(now / 1000) + TTL_S,
    stamps: JSON.stringify(stamps),
  });
}

/** The feeds' own dates and row counts near the present: a load that replaces today's rows moves them. */
export const FEED_STAMP_SQL = `SELECT 'op' feed,TO_CHAR(MAX(date),'YYYY-MM-DD') last_day,COUNT(*) n FROM care.opvisit WHERE date>=current_date-3 UNION ALL SELECT 'admission',TO_CHAR(MAX(admissiondate),'YYYY-MM-DD'),COUNT(*) FROM care.admission_report WHERE admissiondate>=current_date-3 UNION ALL SELECT 'billing',TO_CHAR(MAX("invoice date"),'YYYY-MM-DD'),COUNT(*) FROM care.master WHERE "invoice date">=current_date-40 UNION ALL SELECT 'calls',TO_CHAR(MAX(date::date),'YYYY-MM-DD'),COUNT(*) FROM care.call_center_data WHERE date::date>=current_date-3 ORDER BY 1`;

/**
 * Summary refresh time, feed freshness and the source's date (pipeline ages count from current_date).
 * Null without a summary table: the live view has no refresh time, so nothing can be keyed to one.
 */
export type FeedRow = { feed: string; last_day: string | null; n: number };
/** The feeds' latest day and recent row count, as FEED_STAMP_SQL returns them. */
export const readFeeds = async (query: AggregateSource): Promise<FeedRow[]> =>
  (await query(FEED_STAMP_SQL, [])).map((row) => ({
    feed: String(row.feed),
    last_day: row.last_day == null ? null : String(row.last_day),
    n: Number(row.n),
  }));
/**
 * The doctor list's fingerprint: billed, captured and every specialty rule read care.doc, which no
 * feed load touches. Without it an added or corrected doctor waited for the next OP load to show.
 * A 28-bit slice of each row's MD5, summed, so the total cannot overflow; any edit to a column the
 * app reads moves it.
 */
export const DOC_STAMP_SQL = `SELECT COUNT(*) n,SUM(STRTOL(LEFT(MD5(COALESCE(unit,'')||'|'||COALESCE(op_doc,'')||'|'||COALESCE(octa_doc,'')||'|'||COALESCE(bi_doc,'')||'|'||COALESCE(department_bi,'')||'|'||COALESCE(octa_dep,'')||'|'||COALESCE(op_dep,'')),7),16)) h FROM care.doc`;
/**
 * The key every figure is stored under: the update it belongs to (owner decision 2026-12-07), so every
 * page shows the same moment and nothing moves between updates, whatever loads in between. Null
 * without a summary table, as before: nothing is cached then.
 */
export const snapshotStamp = (now = Date.now()) =>
  sha(
    JSON.stringify([SCHEMA, "snapshot", snapshotAt(now).toISOString()]),
  ).slice(0, 32);
/**
 * Owner decision 2026-12-07: dates that end before this month (last month, or any earlier range) are
 * read once a day, not at every update. Their figures are keyed by the update day (06:30 to the next
 * 06:30), so a range wholly in the past is read at most once a day; this month's still moves with
 * every update. The month and day are the standing update's, as the D-1 rule's (d1.ts).
 */
const updateDay = (now: number) =>
  new Date(snapshotAt(now).getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const isPastRange = (to?: string | null, now = Date.now()) =>
  !!to &&
  /^\d{4}-\d\d-\d\d$/.test(to) &&
  to < updateDay(now).slice(0, 8) + "01";
export const stampFor = (to?: string | null, now = Date.now()) =>
  isPastRange(to, now)
    ? sha(JSON.stringify([SCHEMA, "day", updateDay(now)])).slice(0, 32)
    : snapshotStamp(now);
/** A day's entries stand the whole day; an update's, its update. */
export const DAY_FRESH_MS = STALE_LIMIT_MS;
export const freshFor = (to?: string | null, now = Date.now()) =>
  isPastRange(to, now) ? DAY_FRESH_MS : FRESH_MS;
export async function readDataStamp(
  query: AggregateSource,
  to?: string | null,
): Promise<string | null> {
  try {
    if (!(await query(LEAD_SOURCE_EXISTS_SQL, []))[0]) return null;
    return stampFor(to);
  } catch {
    return null;
  }
}
// A page sends several reads in a row, usually to one instance.
let stampMemo: { stamp: string | null; at: number } | undefined;
export const forgetStamp = () => {
  stampMemo = undefined;
};
async function currentStamp(query: AggregateSource, to?: string | null) {
  // The memo holds only that the summary is there: the stamp follows the clock, so a read just past
  // an update time is never stored under the update before.
  if (stampMemo && Date.now() - stampMemo.at < STAMP_MEMO_MS)
    return stampMemo.stamp && stampFor(to);
  const stamp = await readDataStamp(query, to);
  if (stamp) stampMemo = { stamp, at: Date.now() };
  return stamp;
}

export type Tally = {
  hits: number;
  reads: number;
  failures: number;
  oldest: number;
};
export const newTally = (): Tally => ({
  hits: 0,
  reads: 0,
  failures: 0,
  oldest: Infinity,
});

/** Answers only from one stamp's entries, younger than maxAge. The first miss ends the whole read. */
function hitsOnly(
  store: FigureStore,
  stamp: string,
  maxAge: number,
  tally: Tally,
): { source: AggregateSource; missed: () => boolean } {
  let missed = false;
  return {
    missed: () => missed,
    source: async (sql, values) => {
      if (!missed) {
        const hit = await readEntry(store, statementKey(stamp, sql, values));
        if (hit && Date.now() - hit.readAt <= maxAge) {
          tally.hits++;
          tally.oldest = Math.min(tally.oldest, hit.readAt);
          return hit.rows;
        }
        missed = true;
      }
      throw new FigureCacheMiss();
    },
  };
}
/** Reuses this stamp's entries; anything else reads the source and, if whole, is stored. */
export function readThrough(
  store: FigureStore | null,
  stamp: string | null,
  query: AggregateSource,
  tally: Tally,
  maxAge = FRESH_MS,
): AggregateSource {
  return async (sql, values) => {
    const key = stamp ? statementKey(stamp, sql, values) : null;
    if (store && key)
      try {
        const hit = await readEntry(store, key);
        if (hit && Date.now() - hit.readAt <= maxAge) {
          tally.hits++;
          tally.oldest = Math.min(tally.oldest, hit.readAt);
          return hit.rows;
        }
      } catch (error) {
        logStoreProblem(error);
      }
    let rows: Record<string, unknown>[];
    try {
      rows = await query(sql, values);
    } catch (error) {
      // A failed statement stores nothing.
      tally.failures++;
      throw error;
    }
    const readAt = Date.now();
    tally.reads++;
    tally.oldest = Math.min(tally.oldest, readAt);
    if (store && key && storable(rows))
      try {
        await writeEntry(store, key, rows, readAt);
      } catch (error) {
        logStoreProblem(error);
      }
    return rows;
  };
}

/** One whole read from entries alone, or undefined. Never touches the source. */
export async function readFromStamp<T>(
  store: FigureStore,
  stamp: string,
  maxAge: number,
  run: (query: AggregateSource) => Promise<T>,
): Promise<{ value: T; oldest: number } | undefined> {
  const tally = newTally();
  const read = hitsOnly(store, stamp, maxAge, tally);
  let value: T;
  try {
    value = await run(read.source);
  } catch (error) {
    if (!read.missed()) logStoreProblem(error);
    return undefined;
  }
  return read.missed() ? undefined : { value, oldest: tally.oldest };
}

const IST_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const IST_DAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
});
const whenText = (at: Date, now: Date) =>
  IST_DAY.format(at) === IST_DAY.format(now)
    ? IST_TIME.format(at)
    : `${IST_DAY.format(at)}, ${IST_TIME.format(at)}`;
export const figuresLine = (figures: Figures, now = new Date()) =>
  `Figures as of ${whenText(new Date(figures.asOf), now)}${figures.stale ? ": older than usual, because the source is busy. Reload to try again." : "."}`;

function figuresFrom(oldest: number, from: Figures["from"], stale: boolean) {
  const figures: Figures = {
    // An answer from the update now standing is as of that update (owner decision 2026-12-07).
    asOf: stale
      ? new Date(Number.isFinite(oldest) ? oldest : Date.now()).toISOString()
      : snapshotAt().toISOString(),
    from,
    stale,
  };
  if (stale) figures.note = figuresLine(figures);
  return figures;
}

/**
 * The read path. run() builds an answer from a source, so it can run more than once and always
 * applies today's code to whichever rows it is given.
 *
 * 1. Newest stamp to oldest, entries younger than FRESH_MS: the first stamp that answers the whole read
 *    wins, with no source access at all, so a busy cluster costs nothing here.
 * 2. Otherwise read as today, inside the budget, after reading the actual data stamp, so every entry
 *    stored or reused is under the stamp its data had. That never mixes rows from before and after a load.
 * 3. If a statement failed or timed out there, the newest stamp that answers the whole read up to
 *    STALE_LIMIT_MS replaces the partial answer, and says how old it is. Failing that, the honest
 *    partial or the failure itself, exactly as without a cache.
 */
export async function readFigures<T>(
  run: (query: AggregateSource) => Promise<T>,
  options: {
    connect: <R>(work: (query: AggregateSource) => Promise<R>) => Promise<R>;
    /** Runs on the connection on a source read only. Its failure never counts. */
    after?: (query: AggregateSource) => Promise<unknown>;
    /** A source read came back short: hand it to the backfill (backfill.ts). Never throws. */
    short?: () => Promise<void>;
    /** The read's last date: a range ending before this month is keyed by day (stampFor). */
    to?: string;
  },
): Promise<{ value: T; figures?: Figures }> {
  const direct = () =>
    options.connect(async (query) => {
      const value = await run(query);
      await options.after?.(query);
      return { value };
    });
  const store = figureCache.store();
  if (!store) return direct();
  let stamps: StampEntry[] = [];
  try {
    stamps = await readStamps(store);
  } catch (error) {
    logStoreProblem(error);
    return direct();
  }
  const now = stampFor(options.to);
  const fresh_ms = freshFor(options.to);
  const fromCache = async (maxAge: number, only?: string) => {
    for (const { stamp } of only ? [{ stamp: only }] : stamps) {
      const found = await readFromStamp(store, stamp, maxAge, run).catch(
        () => undefined,
      );
      if (found) return { ...found, current: stamp === now };
    }
    return undefined;
  };
  // Only the update now standing answers at once: an earlier one's entries would show its moment.
  const fresh = await fromCache(fresh_ms, now);
  if (fresh)
    return {
      value: fresh.value,
      figures: figuresFrom(fresh.oldest, "cache", false),
    };

  const tally = newTally();
  let thrown: unknown;
  let live: T | undefined;
  let failedRead: boolean;
  // Handed to the backfill at the first failed statement, not after the last: a read that ran out of
  // time has little of the request left by then, too little to send it (overview drill, 2026-12-07).
  let handed: Promise<void> | undefined;
  const handOver = () =>
    (handed ??= Promise.resolve()
      .then(() => options.short?.())
      .catch(() => {}));
  try {
    live = await options.connect(async (query) => {
      const stamp = await currentStamp(query, options.to);
      if (stamp && !stamps.some((s) => s.stamp === stamp))
        await publishStamp(store, stamp, Date.now()).catch(logStoreProblem);
      const through = readThrough(store, stamp, query, tally, fresh_ms);
      const value = await run(async (sql, values) => {
        try {
          return await through(sql, values);
        } catch (error) {
          void handOver();
          throw error;
        }
      });
      await options.after?.(query);
      return value;
    });
    failedRead = tally.failures > 0;
  } catch (error) {
    thrown = error;
    failedRead = true;
  }
  if (failedRead) await handOver();
  if (!failedRead)
    return {
      value: live as T,
      figures: figuresFrom(
        tally.oldest,
        tally.reads ? "source" : "cache",
        false,
      ),
    };
  const older = await fromCache(STALE_LIMIT_MS);
  if (older) {
    return {
      value: older.value,
      figures: figuresFrom(older.oldest, "cache", !older.current),
    };
  }
  if (thrown !== undefined) throw thrown;
  return {
    value: live as T,
    figures: figuresFrom(tally.oldest, "source", false),
  };
}

/**
 * List summaries people actually opened, so the warm job can read the same ones before they are
 * opened again. Filters only, never patient data: units, dates, page filters and the list kind.
 * One item, newest first, as the stamp pointer: two writers can race and lose an entry, which costs
 * one cold read later. Entries older than HOT_LIST_MS drop off.
 */
const HOT_LISTS = `HOTLISTS#${SCHEMA}`;
export const HOT_LIST_MS = 7 * 86_400_000;
export const HOT_LISTS_KEPT = 120;
export type HotList = {
  /** Stable identity: the request as it would be replayed. */
  key: string;
  request: unknown;
  at: number;
};
export async function readHotLists(store: FigureStore): Promise<HotList[]> {
  const item = await store.get(HOT_LISTS);
  if (!item?.lists) return [];
  const list = JSON.parse(item.lists) as HotList[];
  return Array.isArray(list) ? list : [];
}
export async function rememberHotList(
  store: FigureStore,
  entry: HotList,
): Promise<void> {
  const known = await readHotLists(store);
  const lists = [entry, ...known.filter((k) => k.key !== entry.key)]
    .filter((k) => entry.at - k.at <= HOT_LIST_MS)
    .slice(0, HOT_LISTS_KEPT);
  await store.put({
    pk: HOT_LISTS,
    ttl: Math.floor(entry.at / 1000) + HOT_LIST_MS / 1000,
    lists: JSON.stringify(lists),
  });
}
