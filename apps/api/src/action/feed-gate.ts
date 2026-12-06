/**
 * Action MCP feed gate (lane am-feedgate; US-0.4, US-0.5, US-0.6).
 *
 * Reads cc_ai.feed_status (built by data/cc_ai/feed_status.sql inside refresh_daily) and judges each unit and
 * IST day complete or not. Later phases call `isActionable` before acting on a unit and day. Never guesses:
 * a day that was not checked, a read that failed, or a day the morning refresh should have covered but did
 * not, is NOT actionable. Unknown is null plus a reason, never 0. Counts only: no patient data anywhere here.
 */
import { z } from "zod";
import {
  FEEDS,
  type Feed,
  type IsActionable,
  type Principal,
  type ScopeCheck,
  type SettingDefinition,
  type UnitDayStatus,
} from "./contracts.js";
import { UNITS, UNIT_BY_KEY } from "../octa/units.js";

// ---------------------------------------------------------------------------------------------
// Settings: the floor % per feed and the alarm recipients (owner sets them; proposed defaults ship)
// ---------------------------------------------------------------------------------------------

export const FEED_LABEL: Record<Feed, string> = {
  opd: "OPD",
  admission: "admission",
  advice: "advice",
  crm: "CRM (OCTA)",
};

/** Proposed rule (PRD Phase 0 open question): under half the 4-week same-weekday average is incomplete. */
export const DEFAULT_FLOOR_PCT = 50;
/** Days the table covers, ending yesterday (IST). Older days are not checked. */
export const CHECKED_DAYS = 14;

export const feedGateSettingsSchema = z.object({
  floorPct: z.object(
    Object.fromEntries(
      FEEDS.map((f) => [f, z.number().int().min(0).max(100)]),
    ) as Record<Feed, z.ZodNumber>,
  ),
  /** Plain addresses only. Empty by default: the alarm job logs the gap instead of sending. */
  alarmRecipients: z.array(z.string().email().max(254)).max(20),
  // --- am-detection --- fewest rows a feed needs (setting feed.min_rows); absent = 1, a feed with no rows
  minRows: z.number().int().min(1).optional(),
  // --- end am-detection ---
});
export type FeedGateSettings = z.infer<typeof feedGateSettingsSchema>;

export const DEFAULT_FEED_GATE_SETTINGS: FeedGateSettings = {
  floorPct: { opd: 50, admission: 50, advice: 50, crm: 50 },
  alarmRecipients: [],
};

/** The threshold settings in the contracts' shape, for the settings lane to register. */
export const FEED_GATE_SETTING_DEFINITIONS: SettingDefinition[] = FEEDS.map(
  (f) => ({
    key: `feed.floor_pct.${f}`,
    level: "group",
    description: `A unit-day's ${FEED_LABEL[f]} feed is incomplete below this % of its 4-week average for that weekday.`,
    allowed: { kind: "int", min: 0, max: 100 },
    bestPractice: DEFAULT_FLOOR_PCT,
  }),
);

// ---------------------------------------------------------------------------------------------
// Snapshot and evaluation
// ---------------------------------------------------------------------------------------------

export type FeedRow = {
  unitKey: string;
  day: string;
  feed: Feed;
  rows: number;
  /** 4-week same-weekday average; null when there is no baseline yet. */
  baselineAvg: number | null;
};

export type FeedSnapshot = {
  /** refresh_log.refreshed_at, ISO; null when the log is empty. */
  refreshedAt: string | null;
  /** When feed_status was built (its checked_at), ISO; null when the table is empty. */
  checkedAt: string | null;
  rows: FeedRow[];
};

export const istDay = (d: Date) =>
  new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

export type Evaluation = {
  /** Today in IST; the refresh is expected to have run on this date. */
  today: string;
  /** Yesterday in IST: the day the morning refresh must cover. */
  expectedDay: string;
  /** False when the refresh did not run today (or never). */
  refreshRanToday: boolean;
  refreshedAt: string | null;
  checkedAt: string | null;
  /** One per unit and day the table covers, plus every unit on expectedDay when the refresh did not run. */
  statuses: UnitDayStatus[];
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Judges one unit-day from its four feed rows. A missing feed row counts as no rows. */
export function judgeUnitDay(
  unitKey: string,
  day: string,
  rows: FeedRow[],
  settings: FeedGateSettings,
  checkedAt: string,
): UnitDayStatus {
  const feeds = {} as UnitDayStatus["feeds"];
  const problems: string[] = [];
  for (const f of FEEDS) {
    const row = rows.find((r) => r.feed === f);
    const seen = row?.rows ?? 0;
    const floor =
      row?.baselineAvg == null
        ? null
        : round1((row.baselineAvg * settings.floorPct[f]) / 100);
    // --- am-detection --- minimum rows from the feed.min_rows setting
    const minRows = settings.minRows ?? 1;
    const ok = seen >= minRows && (floor === null || seen >= floor);
    feeds[f] = { rows: seen, floor, ok };
    if (seen === 0) problems.push(`${FEED_LABEL[f]} feed has no rows`);
    else if (seen < minRows)
      problems.push(
        `${FEED_LABEL[f]} feed below its minimum (${seen} rows, minimum ${minRows})`,
      );
    // --- end am-detection ---
    else if (!ok)
      problems.push(
        `${FEED_LABEL[f]} feed below its floor (${seen} rows, floor ${floor})`,
      );
  }
  return {
    unitKey,
    day,
    complete: problems.length === 0,
    feeds,
    ...(problems.length ? { reason: problems.join("; ") } : {}),
    checkedAt,
  };
}

const emptyFeeds = (): UnitDayStatus["feeds"] =>
  Object.fromEntries(
    FEEDS.map((f) => [f, { rows: 0, floor: null, ok: false }]),
  ) as UnitDayStatus["feeds"];

export function evaluate(
  snapshot: FeedSnapshot,
  settings: FeedGateSettings,
  now: Date,
  unitKeys: readonly string[] = UNITS.map((u) => u.key),
): Evaluation {
  const today = istDay(now);
  const expectedDay = addDays(today, -1);
  const refreshRanToday =
    snapshot.refreshedAt !== null &&
    istDay(new Date(snapshot.refreshedAt)) === today;
  const checkedAt = snapshot.checkedAt ?? now.toISOString();
  const byUnitDay = new Map<string, FeedRow[]>();
  for (const r of snapshot.rows) {
    const k = `${r.unitKey}|${r.day}`;
    byUnitDay.set(k, [...(byUnitDay.get(k) ?? []), r]);
  }
  const statuses: UnitDayStatus[] = [];
  for (const [k, rows] of byUnitDay) {
    const [unitKey, day] = k.split("|") as [string, string];
    if (!refreshRanToday && day === expectedDay) continue; // replaced below
    statuses.push(judgeUnitDay(unitKey, day, rows, settings, checkedAt));
  }
  // A refresh that did not run marks every unit: the day it should have covered was not checked.
  if (!refreshRanToday)
    for (const unitKey of unitKeys)
      statuses.push({
        unitKey,
        day: expectedDay,
        complete: false,
        feeds: emptyFeeds(),
        reason: `the morning refresh did not run on ${today}, so ${expectedDay} was not checked`,
        checkedAt: now.toISOString(),
      });
  statuses.sort((a, b) =>
    a.day === b.day
      ? a.unitKey.localeCompare(b.unitKey)
      : a.day.localeCompare(b.day),
  );
  return {
    today,
    expectedDay,
    refreshRanToday,
    refreshedAt: snapshot.refreshedAt,
    checkedAt: snapshot.checkedAt,
    statuses,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading the table (Redshift through the connector's runner; tests pass a fake runner)
// ---------------------------------------------------------------------------------------------

export type Table = { columns: string[]; rows: unknown[][] };
export type Runner = (sql: string) => Promise<Table>;

const isFeed = (v: string): v is Feed =>
  (FEEDS as readonly string[]).includes(v);
const numOrNull = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const isoOrNull = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const t = Date.parse(
    String(v)
      .replace(" ", "T")
      .replace(/(T[\d:.]+)$/, "$1Z"),
  );
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** SQL the gate runs; schema is cc_ai or cc_ai_m (both hold feed_status). */
export const feedStatusSelect = (schema: "cc_ai" | "cc_ai_m") =>
  `SELECT unit_key, status_day, feed, row_count, baseline_avg, checked_at FROM ${schema}.feed_status ORDER BY status_day, unit_key, feed`;
export const refreshLogSelect = (schema: "cc_ai" | "cc_ai_m") =>
  `SELECT refreshed_at FROM ${schema}.refresh_log`;

export async function readFeedSnapshot(
  run: Runner,
  schema: "cc_ai" | "cc_ai_m" = "cc_ai_m",
): Promise<FeedSnapshot> {
  const log = await run(refreshLogSelect(schema));
  const table = await run(feedStatusSelect(schema));
  const col = (n: string) => table.columns.indexOf(n);
  const [u, d, f, c, b, at] = [
    "unit_key",
    "status_day",
    "feed",
    "row_count",
    "baseline_avg",
    "checked_at",
  ].map(col) as [number, number, number, number, number, number];
  const rows: FeedRow[] = [];
  let checkedAt: string | null = null;
  for (const r of table.rows) {
    const feed = String(r[f] ?? "");
    const rowsSeen = numOrNull(r[c]);
    if (!isFeed(feed) || rowsSeen === null) continue;
    rows.push({
      unitKey: String(r[u]),
      day: String(r[d]).slice(0, 10),
      feed,
      rows: rowsSeen,
      baselineAvg: numOrNull(r[b]),
    });
    checkedAt ??= isoOrNull(r[at]);
  }
  return { refreshedAt: isoOrNull(log.rows[0]?.[0]), checkedAt, rows };
}

// ---------------------------------------------------------------------------------------------
// The gate: one cached read, the IsActionable contract, range lookups for the warning line
// ---------------------------------------------------------------------------------------------

export type GateRead =
  | { ok: true; evaluation: Evaluation }
  | { ok: false; reason: string };

export type FeedGate = {
  read(): Promise<GateRead>;
  isActionable: IsActionable;
  /** Known-incomplete unit-days for these units between from and to (inclusive). */
  incomplete(
    unitKeys: readonly string[],
    from: string,
    to: string,
  ): Promise<
    { ok: true; statuses: UnitDayStatus[] } | { ok: false; reason: string }
  >;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createFeedGate(options: {
  load: () => Promise<FeedSnapshot>;
  settings?: () => Promise<FeedGateSettings>;
  now?: () => Date;
  /** How long one read is reused. Late data clears a mark on the first read after this. */
  ttlMs?: number;
}): FeedGate {
  const now = options.now ?? (() => new Date());
  const ttl = options.ttlMs ?? 5 * 60_000;
  let cached: { at: number; value: GateRead } | null = null;
  const read = async (): Promise<GateRead> => {
    const t = now().getTime();
    if (cached && t - cached.at < ttl) return cached.value;
    let value: GateRead;
    try {
      const [snapshot, settings] = await Promise.all([
        options.load(),
        options.settings
          ? options.settings()
          : Promise.resolve(DEFAULT_FEED_GATE_SETTINGS),
      ]);
      value = { ok: true, evaluation: evaluate(snapshot, settings, now()) };
    } catch {
      // Reason codes only: the error text could carry SQL or connection detail.
      value = { ok: false, reason: "data status could not be read" };
    }
    cached = { at: t, value };
    return value;
  };
  return {
    read,
    async isActionable(unitKey, day) {
      if (!DAY.test(day) || !UNIT_BY_KEY.has(unitKey))
        return { actionable: false, reason: "unknown unit or day" };
      const r = await read();
      if (!r.ok) return { actionable: false, reason: r.reason };
      const s = r.evaluation.statuses.find(
        (x) => x.unitKey === unitKey && x.day === day,
      );
      if (!s)
        return {
          actionable: false,
          reason: `${day} has not been checked for this unit (only the ${CHECKED_DAYS} days before today are)`,
        };
      return s.complete
        ? { actionable: true }
        : { actionable: false, reason: s.reason ?? "incomplete data" };
    },
    async incomplete(unitKeys, from, to) {
      const r = await read();
      if (!r.ok) return { ok: false, reason: r.reason };
      return {
        ok: true,
        statuses: r.evaluation.statuses.filter(
          (s) =>
            !s.complete &&
            unitKeys.includes(s.unitKey) &&
            s.day >= from &&
            s.day <= to,
        ),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// US-0.5: the one warning line every tool answer carries when its dates cover an incomplete unit-day
// ---------------------------------------------------------------------------------------------

const unitLabel = (key: string) => UNIT_BY_KEY.get(key)?.label ?? key;
const MAX_NAMED = 6;

/** One line naming each incomplete unit and day, or null when there is none. */
export function feedWarningLine(
  statuses: readonly UnitDayStatus[],
): string | null {
  if (!statuses.length) return null;
  const byUnit = new Map<string, string[]>();
  for (const s of statuses)
    byUnit.set(s.unitKey, [...(byUnit.get(s.unitKey) ?? []), s.day]);
  const parts = [...byUnit].map(
    ([u, days]) => `${unitLabel(u)} on ${[...new Set(days)].sort().join(", ")}`,
  );
  const named = parts.slice(0, MAX_NAMED).join("; ");
  const more =
    parts.length > MAX_NAMED
      ? `; and ${parts.length - MAX_NAMED} more units`
      : "";
  return `Data warning: incomplete data for ${named}${more}. Figures covering these days may be low; call data_status for detail.`;
}

/** The line when completeness could not be read for dates the gate covers. */
export const UNCHECKED_WARNING =
  "Data warning: data completeness could not be checked for these dates.";

/** The date range a tool's arguments cover: from/to days, from_month/to_month, base_/compare_ months. */
export function argsRange(
  args: Record<string, unknown>,
  now: Date,
): { from: string; to: string } | null {
  const days: string[] = [];
  const s = (k: string) =>
    typeof args[k] === "string" ? (args[k] as string) : null;
  for (const k of ["from", "to"]) {
    const v = s(k);
    if (v && DAY.test(v)) days.push(v);
  }
  for (const k of [
    "from_month",
    "to_month",
    "base_from",
    "base_to",
    "compare_from",
    "compare_to",
  ]) {
    const v = s(k);
    if (!v || !/^\d{4}-\d{2}$/.test(v)) continue;
    days.push(`${v}-01`);
    const [y, m] = v.split("-").map(Number) as [number, number];
    days.push(new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10));
  }
  if (!days.length) {
    // Dashboard tools default to the 1st of this month to today.
    if ("from" in args || "to" in args) return null;
    const today = istDay(now);
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  days.sort();
  return { from: days[0]!, to: days[days.length - 1]! };
}

/** Units a tool's arguments name (unit, units: keys, cluster labels or "all"); null = the caller's scope. */
export function argsUnits(args: Record<string, unknown>): string[] | null {
  const raw = [
    ...(typeof args.unit === "string" ? [args.unit] : []),
    ...(Array.isArray(args.units)
      ? args.units.filter((u) => typeof u === "string")
      : []),
  ] as string[];
  if (!raw.length) return null;
  const out = new Set<string>();
  for (const v of raw) {
    const k = v.trim().toLowerCase();
    if (k === "all") return null;
    const unit = UNITS.find((u) => u.key === k || u.label.toLowerCase() === k);
    if (unit) {
      out.add(unit.key);
      // A site counted inside another unit (COPC in Banjara) is covered by that unit's answers.
      for (const child of UNITS.filter((c) => c.conversionInto === unit.key))
        out.add(child.key);
      continue;
    }
    const cluster = UNITS.filter(
      (u) => u.cluster === k || u.cluster.replace(/-/g, " ") === k,
    );
    if (cluster.length) cluster.forEach((u) => out.add(u.key));
    else return null; // unknown name: fall back to the caller's whole scope
  }
  return [...out];
}

// ---------------------------------------------------------------------------------------------
// Scope: a stub ScopeCheck until am-scope merges (same contract, so am-scope swaps it in place)
// ---------------------------------------------------------------------------------------------

export const stubScopeCheck: ScopeCheck = (principal, requested) => {
  if (requested === "all") return { ok: true, unitKeys: principal.unitKeys };
  const outside = requested.filter((u) => !principal.unitKeys.includes(u));
  return outside.length
    ? { ok: false, reason: "out_of_scope", allowed: principal.unitKeys }
    : { ok: true, unitKeys: requested };
};

/** A least-privilege principal from the dashboard's own scope read, for the stub. */
export function stubPrincipal(
  userId: string,
  unitKeys: readonly string[],
): Principal {
  return {
    userId,
    role: "slm",
    unitKeys: unitKeys.filter((u) => UNIT_BY_KEY.has(u)),
    seesRealPatientIds: false,
    channel: "email",
  };
}

// ---------------------------------------------------------------------------------------------
// One gate per runner for the server (cached read shared across tool calls)
// ---------------------------------------------------------------------------------------------

const gates = new WeakMap<Runner, FeedGate>();
export function gateFor(
  run: Runner,
  schema: "cc_ai" | "cc_ai_m",
  settings?: () => Promise<FeedGateSettings>,
): FeedGate {
  let g = gates.get(run);
  if (!g) {
    g = createFeedGate({ load: () => readFeedSnapshot(run, schema), settings });
    gates.set(run, g);
  }
  return g;
}
