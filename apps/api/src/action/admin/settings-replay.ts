/**
 * The settings simulation's replay (lane am-admin-gaps, US-1.18). `SettingsService.simulate` asks it what the
 * last 30 days would have looked like under the current and the proposed value. It answers only where that is
 * cheap and meaningful, from what the server already has:
 *
 * - detection numbers and rule switches (detection.min_base, top_per_rule, target.*, window_days, rule.*):
 *   the detection rules run again on check days `settings.simulate_step_days` apart over the window, on the
 *   same counts the job reads (one warehouse read per check day and window), under both values. A finding
 *   raised on several check days counts once; duplicates, the open cap and rejections are not replayed.
 * - the worklist's daily cap (worklist.daily_cap): each stored daily list kept how many leads qualified
 *   before the cap, so the items each value would have sent are counted exactly.
 * - the feed floor % and minimum rows (feed.floor_pct.*, feed.min_rows): the feed gate judges the checked
 *   days (14, the gate's own window) again, so the unit-days each value marks incomplete are counted.
 *
 * Every other setting answers "not available" with the reason, never 0. Counts and codes only: no patient
 * data, no names; nothing is written.
 */
import { FEEDS, type Feed } from "../contracts.js";
import type { Db } from "../../octa/platform/store.js";
import type { CountRow, CountSource } from "../detection/measures.js";
import { RULES } from "../detection/rules/index.js";
import type { RuleSettings } from "../detection/rules/types.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import {
  evaluate,
  type FeedGateSettings,
  type FeedSnapshot,
} from "../feed-gate.js";
import { addDays, istDay } from "../settings/calendar.js";
import type { ReplayDetail, SimulationReplay } from "../settings/service.js";
import { unitPk } from "../worklist/keys.js";
import { WORKLIST_KEYS } from "../worklist/settings-defs.js";
import type { ListSummary } from "../worklist/store.js";
import { ADMIN_KEYS } from "./settings-defs.js";

export type ReplayDeps = {
  settings: SettingsReader;
  /** The detection job's counts (absent: detection settings answer "not available"). */
  counts?: CountSource | null;
  /** The feed gate's table (absent: feed settings answer "not available"). */
  feedSnapshot?: (() => Promise<FeedSnapshot>) | null;
  db: Db;
  table: string;
  /** Units a group-level change covers (production: every Command Center unit). */
  unitKeys: readonly string[];
  now: () => Date;
};

type Value = number | string;
type Outcome = Awaited<ReturnType<SimulationReplay>>;
const ZERO = { proposals: 0, escalations: 0, reminders: 0 };
const unavailable = (code: string, message: string): Outcome => ({
  current: ZERO,
  proposed: ZERO,
  unavailable: { code, message },
});

const DETECTION_NUMBERS = new Set([
  "detection.min_base",
  "detection.top_per_rule",
  "detection.target.compliance_pct",
  "detection.target.advised_to_ip_pct",
  "detection.window_days",
]);
const isDetectionKey = (key: string) =>
  DETECTION_NUMBERS.has(key) || RULES.some((r) => r.setting === key);
const FEED_FLOOR = (f: Feed) => `feed.floor_pct.${f}`;
const isFeedKey = (key: string) =>
  key === "feed.min_rows" || FEEDS.some((f) => FEED_FLOOR(f) === key);

/** Which settings the replay can judge, for the page to say before anyone presses Simulate. */
export function replayable(key: string): boolean {
  return isDetectionKey(key) || isFeedKey(key) || key === WORKLIST_KEYS.cap;
}

/** Why a setting cannot be replayed: what it changes is not stored day by day. */
export function notReplayableReason(key: string): string {
  if (key === "unit.open_performance_cap")
    return "The cap decides which proposals wait in the backlog, and past backlogs are not kept day by day, so the replay cannot count what it would have changed.";
  if (key.startsWith("detection."))
    return `${key} changes when actions are raised or checked, not which findings the rules make, so a replay of the rules cannot show its effect.`;
  return `${key} changes how or when people are told or reminded, and what would have been sent under another value is not stored, so its effect over past days cannot be counted.`;
}

export function createSettingsReplay(d: ReplayDeps): SimulationReplay {
  return async ({ change, currentValue, from, to }) => {
    if (isDetectionKey(change.key))
      return detectionReplay(
        d,
        change.key,
        currentValue,
        change.value,
        from,
        to,
      );
    if (change.key === WORKLIST_KEYS.cap)
      return worklistReplay(
        d,
        change.unitKey,
        currentValue,
        change.value,
        from,
        to,
      );
    if (isFeedKey(change.key))
      return feedReplay(d, change.key, currentValue, change.value);
    return unavailable("not_replayable", notReplayableReason(change.key));
  };
}

// ---------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------

type DetectionValues = {
  windowDays: number;
  rule: RuleSettings;
  switches: Record<string, boolean>;
};

async function detectionValues(
  d: ReplayDeps,
  day: string,
  key: string,
  value: Value,
): Promise<DetectionValues> {
  const raw = async (k: string) =>
    k === key ? value : (await d.settings.get(k, null, day))?.value;
  const num = async (k: string) => Number(await raw(k));
  const switches: Record<string, boolean> = {};
  for (const r of RULES) switches[r.name] = (await raw(r.setting)) === "on";
  return {
    windowDays: await num("detection.window_days"),
    rule: {
      minBase: await num("detection.min_base"),
      top: await num("detection.top_per_rule"),
      targets: {
        compliance: (await num("detection.target.compliance_pct")) / 100,
        advisedToIp: (await num("detection.target.advised_to_ip_pct")) / 100,
      },
    },
    switches,
  };
}

async function detectionReplay(
  d: ReplayDeps,
  key: string,
  current: Value,
  proposed: Value,
  from: string,
  to: string,
): Promise<Outcome> {
  if (!d.counts)
    return unavailable(
      "no_counts",
      "Simulation is not available: the counts of past days are not connected on this server.",
    );
  const today = istDay(d.now());
  const step = Number(
    (await d.settings.get(ADMIN_KEYS.simulateStepDays, null, today))?.value ??
      7,
  );
  const last = addDays(to, -1);
  const checkDays: string[] = [];
  for (let c = last; c >= from; c = addDays(c, -Math.max(1, step)))
    checkDays.push(c);
  const units = [...d.unitKeys];
  const cache = new Map<string, Promise<CountRow[]>>();
  const read = (dayTo: string, windowDays: number) => {
    const span = { from: addDays(dayTo, 1 - windowDays), to: dayTo };
    const k = `${span.from}|${span.to}`;
    let p = cache.get(k);
    if (!p) {
      p = d.counts!.counts({ unitKeys: units, ...span });
      cache.set(k, p);
    }
    return p.then((rows) => ({ rows, span }));
  };
  const findings = async (v: DetectionValues) => {
    const seen = new Set<string>();
    for (const day of checkDays) {
      const { rows, span } = await read(day, v.windowDays);
      for (const unitKey of units)
        for (const r of RULES) {
          if (!v.switches[r.name]) continue;
          for (const f of r.run({
            unitKey,
            day,
            window: span,
            rows,
            settings: v.rule,
          }))
            seen.add(`${unitKey}|${f.rule}|${f.measure}|${f.department}`);
        }
    }
    return seen.size;
  };
  let a: number;
  let b: number;
  try {
    a = await findings(await detectionValues(d, today, key, current));
    b = await findings(await detectionValues(d, today, key, proposed));
  } catch {
    // Codes only: the error could carry SQL or connection detail.
    return unavailable(
      "counts_unreadable",
      "Simulation is not available: the counts could not be read.",
    );
  }
  const details: ReplayDetail[] = [
    {
      label:
        "Findings the detection rules would have raised (each counted once)",
      current: a,
      proposed: b,
    },
  ];
  return {
    current: { proposals: a, escalations: 0, reminders: 0 },
    proposed: { proposals: b, escalations: 0, reminders: 0 },
    details,
    note:
      `The detection rules ran again on ${checkDays.length} check days, ${step} days apart (${checkDays.at(-1)} to ${checkDays[0]}), ` +
      `for ${units.length} units, on the same counts the daily job reads. A finding raised on several check days counts once; ` +
      "near-duplicates, the open-action cap and rejected findings are not replayed, so proposals are an upper bound. " +
      "Escalations and reminders do not depend on this setting. CARE's own rules are simulated on the Rules page.",
  };
}

// ---------------------------------------------------------------------------------------------
// Worklist cap
// ---------------------------------------------------------------------------------------------

async function worklistReplay(
  d: ReplayDeps,
  unitKey: string | null,
  current: Value,
  proposed: Value,
  from: string,
  to: string,
): Promise<Outcome> {
  const today = istDay(d.now());
  // A group change does not move a unit that has its own value.
  const units: string[] = [];
  for (const u of unitKey ? [unitKey] : d.unitKeys) {
    const r = await d.settings.get(WORKLIST_KEYS.cap, u, today);
    if (unitKey || r?.source !== "unit") units.push(u);
  }
  const months = new Set<string>();
  for (let day = from; day <= to; day = addDays(day, 1))
    months.add(day.slice(0, 7));
  let lists = 0;
  let a = 0;
  let b = 0;
  let carried = 0;
  for (const u of units)
    for (const m of months) {
      let cursor: string | undefined;
      do {
        const page = await d.db.query(d.table, unitPk(u), {
          prefix: `${m}-`,
          ...(cursor ? { cursor } : {}),
        });
        for (const i of page.items) {
          const s = i.summary as ListSummary | undefined;
          if (!s || s.day < from || s.day > to) continue;
          if (s.qualifying === null) {
            carried += 1;
            continue;
          }
          lists += 1;
          a += Math.min(s.qualifying, Number(current));
          b += Math.min(s.qualifying, Number(proposed));
        }
        cursor = page.cursor;
      } while (cursor);
    }
  if (!lists)
    return unavailable(
      "no_lists",
      "No worklist was built in the last 30 days for these units, so there is nothing to replay.",
    );
  return {
    current: { proposals: 0, escalations: null, reminders: null },
    proposed: { proposals: 0, escalations: null, reminders: null },
    details: [
      { label: "Worklist items sent to SLMs", current: a, proposed: b },
      { label: "Daily lists replayed", current: lists, proposed: lists },
    ],
    note:
      `Each of the ${lists} daily lists kept how many leads qualified before the cap, so the items each value would have sent are exact` +
      (carried
        ? `; ${carried} list${carried > 1 ? "s" : ""} carried from an earlier day had no new ranking and ${carried > 1 ? "are" : "is"} left out.`
        : ".") +
      " Proposals do not depend on the cap. The 48-hour lead escalations and the reminders would move with the listed leads and are not counted.",
  };
}

// ---------------------------------------------------------------------------------------------
// Feed floor
// ---------------------------------------------------------------------------------------------

async function feedSettings(
  d: ReplayDeps,
  day: string,
  key: string,
  value: Value,
): Promise<FeedGateSettings> {
  const raw = async (k: string) =>
    k === key ? value : (await d.settings.get(k, null, day))?.value;
  const floorPct = {} as Record<Feed, number>;
  for (const f of FEEDS) floorPct[f] = Number(await raw(FEED_FLOOR(f)));
  return {
    floorPct,
    alarmRecipients: [],
    minRows: Number(await raw("feed.min_rows")),
  };
}

async function feedReplay(
  d: ReplayDeps,
  key: string,
  current: Value,
  proposed: Value,
): Promise<Outcome> {
  if (!d.feedSnapshot)
    return unavailable(
      "no_feed_table",
      "Simulation is not available: the feed status table is not connected on this server.",
    );
  let snapshot: FeedSnapshot;
  try {
    snapshot = await d.feedSnapshot();
  } catch {
    return unavailable(
      "feed_table_unreadable",
      "Simulation is not available: the feed status table could not be read.",
    );
  }
  const now = d.now();
  const today = istDay(now);
  const count = async (v: Value) => {
    const e = evaluate(
      snapshot,
      await feedSettings(d, today, key, v),
      now,
      d.unitKeys,
    );
    // The day the refresh did not cover is incomplete under any value: left out of both.
    return e.statuses.filter(
      (s) => !s.complete && (e.refreshRanToday || s.day !== e.expectedDay),
    ).length;
  };
  const a = await count(current);
  const b = await count(proposed);
  const days = new Set(snapshot.rows.map((r) => r.day)).size;
  return {
    current: { proposals: null, escalations: null, reminders: null },
    proposed: { proposals: null, escalations: null, reminders: null },
    details: [
      {
        label: `Unit-days marked incomplete (the ${days} days the feed gate checks)`,
        current: a,
        proposed: b,
      },
    ],
    note:
      "The feed gate judged its checked days again under each value. An incomplete unit-day holds that day's detection, " +
      "escalation and verification for the unit; the next complete day reads the same window, so the proposals, " +
      "escalations and reminders it would have moved are not counted. Only the feed gate's own days are kept, not 30.",
  };
}
