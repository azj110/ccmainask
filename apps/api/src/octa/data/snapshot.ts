/**
 * Owner decision 2026-12-07: every KPI updates at the same moments, half an hour after each OPD bill
 * load (care.opvisit loads at 06:00, 12:00, 14:00, 16:00 and 19:00 IST, captures at :15), and holds
 * still in between. Owner decision 2026-12-08: one more update at 08:30 for every KPI; admissions and
 * revenue stay D-1, so it leaves them as they were at 06:30. Before 06:30 the evening's 19:30 figures stand. Admissions and revenue are up to
 * yesterday (no-dialysis.ts and the D-1 rule beside it).
 */
export const UPDATE_TIMES: readonly [number, number][] = [
  [6, 30],
  [8, 30],
  [12, 30],
  [14, 30],
  [16, 30],
  [19, 30],
];
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** The IST day's midnight, as a UTC instant, for the instant given. */
const istMidnight = (at: number) =>
  Math.floor((at + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
const slotOn = (midnight: number, [h, m]: [number, number]) =>
  midnight + (h * 60 + m) * 60_000;

/** The update the figures shown now belong to: the latest update time at or before now. */
export function snapshotAt(now = Date.now()): Date {
  const today = istMidnight(now);
  for (let i = UPDATE_TIMES.length - 1; i >= 0; i--) {
    const at = slotOn(today, UPDATE_TIMES[i]!);
    if (at <= now) return new Date(at);
  }
  return new Date(slotOn(today - DAY_MS, UPDATE_TIMES.at(-1)!));
}
/** The next update after now. */
export function nextSnapshotAt(now = Date.now()): Date {
  const today = istMidnight(now);
  for (const time of UPDATE_TIMES) {
    const at = slotOn(today, time);
    if (at > now) return new Date(at);
  }
  return new Date(slotOn(today + DAY_MS, UPDATE_TIMES[0]!));
}
/** The longest any update stands: 19:30 to 06:30. */
export const SNAPSHOT_MAX_MS = 11 * 3600 * 1000;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "12:30 PM, 7 Dec" in IST, built by hand so every runtime writes it alike. */
export function istText(at: Date): string {
  const t = new Date(at.getTime() + IST_MS);
  const h = t.getUTCHours();
  const m = String(t.getUTCMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}, ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
}
/** The line at the top of every page. */
export function updateLine(now = Date.now()) {
  return {
    updatedAt: snapshotAt(now).toISOString(),
    nextAt: nextSnapshotAt(now).toISOString(),
    text: `Data last updated ${istText(snapshotAt(now))} · next update ${istText(nextSnapshotAt(now))}`,
    d1: "Admissions and revenue are up to yesterday (D-1).",
  };
}
