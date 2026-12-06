/** Helpers shared by the detection rules: grouping counts the way the Insights page does. */
import type { InsightCount } from "../../../octa/data/insights.js";
import type { CountField, CountRow } from "../measures.js";
import type { RuleInput } from "./types.js";

/** The unit's counts as Insights rows (one per department and doctor), base and out from two fields. */
export function insightRows(
  rows: readonly CountRow[],
  unitKey: string,
  base: CountField,
  out: CountField,
): InsightCount[] {
  return rows
    .filter((r) => r.unitKey === unitKey && r[base] !== null && r[out] !== null)
    .map((r) => ({
      dept: r.department,
      doctor: r.doctor,
      base: r[base]!,
      out: r[out]!,
    }));
}

/** Departments whose total base reaches the minimum (small bases are never singled out). */
export function bigEnough(
  rows: InsightCount[],
  minBase: number,
): InsightCount[] {
  const total = new Map<string, number>();
  for (const r of rows) total.set(r.dept, (total.get(r.dept) ?? 0) + r.base);
  return rows.filter((r) => (total.get(r.dept) ?? 0) >= minBase);
}

/** A rate in per cent over rows matching `pick`, or null with no base. */
export function rate(
  rows: readonly CountRow[],
  pick: (r: CountRow) => boolean,
  num: CountField,
  den: CountField,
): number | null {
  let n = 0;
  let d = 0;
  for (const r of rows) {
    if (!pick(r)) continue;
    if (r[num] === null || r[den] === null) return null;
    n += r[num]!;
    d += r[den]!;
  }
  return d ? Math.round((1000 * n) / d) / 10 : null;
}

export const pct = (v: number | null) =>
  v === null ? "not available" : `${v}%`;

export const windowText = (i: RuleInput) =>
  `${i.window.from} to ${i.window.to}`;

/** The two doctors Insights names for a department, as evidence. */
export const doctorEvidence = (
  docs: { name: string; val: number | null; base: number; gapN: number }[],
  unit: string,
) =>
  docs.map((d) => ({
    label: `Doctor ${d.name}`,
    value: `${d.val === null ? "not available" : `${Math.round(d.val * 10) / 10}%`} of ${d.base} ${unit}, ${d.gapN} short`,
  }));
