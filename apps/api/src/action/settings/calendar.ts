/**
 * Working-day calendar for the Action MCP. Days are IST calendar days (YYYY-MM-DD).
 * Sunday is off; holidays come from the `calendar.holidays` setting.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_MS = 330 * 60_000;

export const isDay = (s: string): boolean =>
  DAY_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** The IST calendar day of an instant. */
export const istDay = (at: Date): string =>
  new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export const addDays = (day: string, n: number): string => {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

/** 0 = Sunday. */
export const weekday = (day: string): number =>
  new Date(`${day}T00:00:00Z`).getUTCDay();

/** Parse the holidays setting: comma or space separated days; anything that is not a day is ignored. */
export const parseHolidays = (value: string | number | null | undefined) =>
  new Set(
    String(value ?? "")
      .split(/[\s,]+/)
      .filter((d) => isDay(d)),
  );

export const isWorkingDay = (
  day: string,
  holidays: ReadonlySet<string> = new Set(),
): boolean => weekday(day) !== 0 && !holidays.has(day);

/** The working day `n` working days after `day` (n = 0: `day` itself if working, else the next one). */
export const addWorkingDays = (
  day: string,
  n: number,
  holidays: ReadonlySet<string> = new Set(),
): string => {
  let d = day;
  while (!isWorkingDay(d, holidays)) d = addDays(d, 1);
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    if (isWorkingDay(d, holidays)) left -= 1;
  }
  return d;
};

/** Working days strictly after `from` up to and including `to`; 0 when `to` is not after `from`. */
export const workingDaysBetween = (
  from: string,
  to: string,
  holidays: ReadonlySet<string> = new Set(),
): number => {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1))
    if (isWorkingDay(d, holidays)) n += 1;
  return n;
};
