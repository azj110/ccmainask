/** Synthetic feed_status fixtures for the am-feedgate tests: counts only, no patient data. */
import { FEEDS, type Feed } from "../src/action/contracts.js";
import { addDays, type Runner } from "../src/action/feed-gate.js";

/** 2026-12-07 10:00 IST: the refresh ran at 09:47 IST, so yesterday is 2026-12-06. */
export const NOW = new Date("2026-12-07T04:30:00Z");
export const REFRESHED = "2026-12-07 04:17:00";
export const YESTERDAY = "2026-12-06";

export type FixtureRow = {
  unit: string;
  day: string;
  feed: Feed;
  rows: number;
  baseline: number | null;
};

/** Every unit x the 14 checked days x the four feeds at 100 rows against a 100 baseline. */
export function fullRows(units: string[], today = "2026-12-07"): FixtureRow[] {
  const out: FixtureRow[] = [];
  for (let n = 14; n >= 1; n--)
    for (const unit of units)
      for (const feed of FEEDS)
        out.push({
          unit,
          day: addDays(today, -n),
          feed,
          rows: 100,
          baseline: 100,
        });
  return out;
}

export function setRow(
  rows: FixtureRow[],
  unit: string,
  day: string,
  feed: Feed,
  n: number,
) {
  for (const r of rows)
    if (r.unit === unit && r.day === day && r.feed === feed) r.rows = n;
  return rows;
}

/** A runner that answers the gate's two SELECTs from the fixture; records every SQL it saw. */
export function fakeRunner(state: {
  rows: FixtureRow[];
  refreshedAt: string | null;
  fail?: boolean;
}) {
  const seen: string[] = [];
  const run: Runner = async (sql) => {
    seen.push(sql);
    if (state.fail) throw new Error("connection refused at host 10.0.0.1");
    if (/FROM cc_ai(_m)?\.refresh_log/.test(sql))
      return {
        columns: ["refreshed_at"],
        rows: state.refreshedAt ? [[state.refreshedAt]] : [],
      };
    if (/FROM cc_ai(_m)?\.feed_status/.test(sql))
      return {
        columns: [
          "unit_key",
          "status_day",
          "feed",
          "row_count",
          "baseline_avg",
          "checked_at",
        ],
        rows: state.rows.map((r) => [
          r.unit,
          r.day,
          r.feed,
          String(r.rows),
          r.baseline === null ? null : String(r.baseline),
          state.refreshedAt,
        ]),
      };
    throw new Error(`unexpected SQL ${sql}`);
  };
  return { run, seen };
}
