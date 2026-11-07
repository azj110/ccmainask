import type { BillingCoverage } from "./engine.js";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
// Built by hand: Intl's short months differ by runtime ("Sep" or "Sept").
const dateText = (date: string) =>
  `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const unitsText = (n: number) => `${n} unit${n === 1 ? "" : "s"}`;

/** No summary table to read yet, so this comes from the billing dates the core read already holds. */
export function billingLine(billing: (BillingCoverage | undefined)[]): string {
  if (billing.length === 1) {
    const only = billing[0];
    if (only?.state === "none") return "No billing source for this unit.";
    return only?.state === "read" && only.last
      ? `Billing last landed ${dateText(only.last)}.`
      : "Billing last landed: not available.";
  }
  const byDate = new Map<string, number>();
  let none = 0;
  let unknown = 0;
  for (const unit of billing) {
    if (unit?.state === "none") none++;
    else if (unit?.state === "read" && unit.last)
      byDate.set(unit.last, (byDate.get(unit.last) ?? 0) + 1);
    else unknown++;
  }
  const dates = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([date, n]) => `${dateText(date)} for ${unitsText(n)}`);
  const rest = [
    ...(none ? [`${unitsText(none)} with no billing source`] : []),
    ...(unknown ? [`${unitsText(unknown)} not available`] : []),
  ];
  return dates.length
    ? `Billing last landed ${dates.join(", ")}${rest.length ? `; ${rest.join(", ")}` : ""}.`
    : "Billing last landed: not available.";
}

/** OP visits load at these IST hours on the day, each replacing that day's rows. */
const OPD_LOADS = [12, 14, 16, 19];

/**
 * A clock rule, not a read: OP visits are final at 06:00 the next day and admissions at 03:00. Nothing
 * here says a load has run, only when one is due.
 */
export function loadingLines(now = new Date()): string[] {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Kolkata",
    }).format(now),
  );
  const next = OPD_LOADS.find((load) => load > hour);
  return [
    ...(hour < 6 ? ["Yesterday's OP visits become final at 06:00 today."] : []),
    `Today's OP visits are not final: ${next ? `next load ${next}:00` : "no more loads today"}, final at 06:00 tomorrow.`,
    ...(hour < 3
      ? ["Yesterday's admissions become final at 03:00 today."]
      : []),
    "Today's admissions become final at 03:00 tomorrow.",
  ];
}
