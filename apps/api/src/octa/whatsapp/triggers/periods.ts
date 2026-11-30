import type { Compare, Period } from "./schema.js";

/**
 * Lane trg-engine: every trigger period as IST dates (docs/whatsapp/PRD-phase2.md T3.1, T3.1a).
 *
 * - Days are IST calendar days, "YYYY-MM-DD", both ends included.
 * - A period still running ("so far") ends yesterday, the last complete day: today's OP visits are final
 *   only at 06:00 tomorrow (data/freshness.ts), so today is never part of a trigger figure. On the first
 *   day of a week, month or quarter the running period has no complete day yet: `empty` is true and the
 *   engine says "not checked", never a figure of zero.
 * - Quarters are Indian financial-year quarters, Q1 = Apr–Jun … Q4 = Jan–Mar (owner, 2026-11-30).
 * - Weeks start on Monday (ISO).
 */

export type Window = {
  from: string;
  to: string;
  /** Plain words: "this month so far", "same days last month", "last quarter" … */
  label: string;
  /** "1 Nov – 30 Nov 2026". */
  range: string;
  days: number;
  /** Still running: a fair comparison trims its partner to the same number of days. */
  running: boolean;
  /** No complete day yet (first day of a running period). */
  empty: boolean;
};

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** The IST calendar day of an instant. */
export const istDay = (at: Date): string =>
  new Date(at.getTime() + IST_MS).toISOString().slice(0, 10);

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const fromNumber = (n: number) =>
  new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string =>
  fromNumber(dayNumber(day) + n);
/** Days from `from` to `to`, both included (0 when `to` is before `from`). */
export const daysIn = (from: string, to: string): number =>
  Math.max(0, dayNumber(to) - dayNumber(from) + 1);

const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
export const monthEnd = (day: string): string => {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return `${day.slice(0, 8)}${String(daysInMonth(y, m)).padStart(2, "0")}`;
};
const isMonthEnd = (day: string) => monthEnd(day) === day;

/**
 * Calendar months later (negative: earlier). The day is clamped to the target month (31 Mar − 1 month =
 * 28 Feb); with `keepEnd`, a month's last day stays the last day (28 Feb 2025 − 12 months = 29 Feb 2024).
 */
export function addMonths(day: string, n: number, keepEnd = false): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + n;
  const year = y + Math.floor(m / 12);
  const month = (((m % 12) + 12) % 12) + 1;
  const last = daysInMonth(year, month);
  const d =
    keepEnd && isMonthEnd(day) ? last : Math.min(Number(day.slice(8)), last);
  return `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** First day of the financial-year quarter holding `day` (Apr, Jul, Oct, Jan). */
export function quarterStart(day: string): string {
  const m = Number(day.slice(5, 7));
  const first = m >= 4 ? 4 + Math.floor((m - 4) / 3) * 3 : 1;
  return `${day.slice(0, 4)}-${String(first).padStart(2, "0")}-01`;
}
const quarterEnd = (start: string) => monthEnd(addMonths(start, 2));
/** "Q3 FY2026-27" for a quarter starting 1 Oct 2026. */
export function quarterName(start: string): string {
  const y = Number(start.slice(0, 4));
  const m = Number(start.slice(5, 7));
  const q = m >= 4 ? (m - 4) / 3 + 1 : 4;
  const fy = m >= 4 ? y : y - 1;
  return `Q${q} FY${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
export const isoWeekday = (day: string): number =>
  ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const weekStart = (day: string) => addDays(day, 1 - isoWeekday(day));

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const dayText = (day: string, year: boolean) =>
  `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}${year ? ` ${day.slice(0, 4)}` : ""}`;
export function rangeText(from: string, to: string): string {
  if (from === to) return dayText(from, true);
  return `${dayText(from, from.slice(0, 4) !== to.slice(0, 4))} – ${dayText(to, true)}`;
}

const window = (
  from: string,
  to: string,
  label: string,
  running = false,
): Window => ({
  from,
  to,
  label,
  range: to < from ? "no complete day yet" : rangeText(from, to),
  days: daysIn(from, to),
  running,
  empty: to < from,
});

/** The condition's own period, as of `asOf` (the run time). */
export function resolvePeriod(period: Period, asOf: Date): Window {
  const today = istDay(asOf);
  const yesterday = addDays(today, -1);
  switch (period.kind) {
    case "yesterday":
      return window(yesterday, yesterday, "yesterday");
    case "week_to_date":
      return window(weekStart(today), yesterday, "this week so far", true);
    case "last_week": {
      const start = addDays(weekStart(today), -7);
      return window(start, addDays(start, 6), "last week");
    }
    case "month_to_date":
      return window(monthStart(today), yesterday, "this month so far", true);
    case "last_month": {
      const start = addMonths(monthStart(today), -1);
      return window(start, monthEnd(start), "last month");
    }
    case "quarter_to_date":
      return window(
        quarterStart(today),
        yesterday,
        "this quarter so far",
        true,
      );
    case "last_quarter": {
      const start = quarterStart(addDays(quarterStart(today), -1));
      return window(start, quarterEnd(start), "last quarter");
    }
    case "rolling":
      return window(
        addDays(yesterday, 1 - period.days),
        yesterday,
        `last ${period.days} day${period.days === 1 ? "" : "s"}`,
      );
    case "custom": {
      // A custom range reaching today or later stops at yesterday, like every running period.
      const to = period.to > yesterday ? yesterday : period.to;
      return window(period.from, to, "the chosen dates", to !== period.to);
    }
  }
}

/** Trims a partner to `days` days from its start, never past its own end. */
const trimmed = (from: string, end: string, days: number) => {
  const to = addDays(from, Math.max(days, 1) - 1);
  return to > end ? end : to;
};

/**
 * The period just before (`previous`): month so far vs last month, last month vs the month before,
 * quarter so far vs last quarter … With `likeForLike` a running period is compared with the same number
 * of days from the start of its partner (1–30 Mar vs 1–28 Feb: February has no more days).
 */
export function previousPeriod(
  period: Period,
  asOf: Date,
  likeForLike = true,
): Window {
  const cur = resolvePeriod(period, asOf);
  const lfl = likeForLike && cur.running;
  switch (period.kind) {
    case "yesterday":
      return window(
        addDays(cur.from, -1),
        addDays(cur.from, -1),
        "the day before",
      );
    case "week_to_date":
    case "last_week": {
      const start = addDays(cur.from, -7);
      const end = addDays(start, 6);
      return lfl
        ? window(start, trimmed(start, end, cur.days), "same days last week")
        : window(
            start,
            end,
            period.kind === "last_week" ? "the week before" : "last week",
          );
    }
    case "month_to_date":
    case "last_month": {
      const start = addMonths(cur.from, -1);
      const end = monthEnd(start);
      return lfl
        ? window(start, trimmed(start, end, cur.days), "same days last month")
        : window(
            start,
            end,
            period.kind === "last_month" ? "the month before" : "last month",
          );
    }
    case "quarter_to_date":
    case "last_quarter": {
      const start = addMonths(cur.from, -3);
      const end = quarterEnd(start);
      return lfl
        ? window(start, trimmed(start, end, cur.days), "same days last quarter")
        : window(
            start,
            end,
            period.kind === "last_quarter"
              ? "the quarter before"
              : "last quarter",
          );
    }
    case "rolling":
    case "custom": {
      const days = Math.max(cur.days, 1);
      return window(
        addDays(cur.from, -days),
        addDays(cur.from, -1),
        `the ${days} day${days === 1 ? "" : "s"} before`,
      );
    }
  }
}

/**
 * The same dates a year earlier. A whole month or quarter stays whole (Feb 2025 vs Feb 2024 ends on the
 * 29th). A running period like for like keeps its number of days; without it, the whole period last year.
 */
export function sameLastYear(
  period: Period,
  asOf: Date,
  likeForLike = true,
): Window {
  const cur = resolvePeriod(period, asOf);
  const from = addMonths(cur.from, -12);
  if (cur.running && likeForLike)
    return window(
      from,
      addDays(from, Math.max(cur.days, 1) - 1),
      "same days last year",
    );
  if (cur.running) {
    const whole =
      period.kind === "week_to_date"
        ? addDays(from, 6)
        : period.kind === "month_to_date"
          ? monthEnd(from)
          : period.kind === "quarter_to_date"
            ? quarterEnd(from)
            : addMonths(cur.to, -12);
    return window(from, whole, "same period last year");
  }
  const whole = cur.from === monthStart(cur.from) && isMonthEnd(cur.to);
  return window(
    from,
    addMonths(cur.to, -12, whole),
    period.kind === "yesterday"
      ? "same day last year"
      : "same period last year",
  );
}

/** What a condition's figure is compared with, when that is another period; else null. */
export function comparedWindow(
  period: Period,
  compare: Compare,
  asOf: Date,
): Window | null {
  if (compare.kind === "period")
    return compare.which === "previous"
      ? previousPeriod(period, asOf, compare.likeForLike)
      : sameLastYear(period, asOf, compare.likeForLike);
  if (compare.kind === "custom_period")
    return window(compare.from, compare.to, "the chosen comparison dates");
  return null;
}

/** "this quarter so far (1 Oct – 30 Nov 2026)". */
export const windowText = (w: Window): string => `${w.label} (${w.range})`;
