import { snapshotAt } from "./snapshot.js";

/**
 * Owner decision 2026-12-07: admissions (care.admission_report) and revenue (care.master, the billing
 * report) count up to yesterday, D-1; everything else is as of the update shown. "Yesterday" is the
 * day before the standing update's day (snapshot.ts), so it moves with the update, never mid-way.
 * Applied to every statement the app sends (redshift-source.ts), after the dialysis rule, the same way.
 */
export function d1Day(now = Date.now()): string {
  const ist = new Date(snapshotAt(now).getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 10);
}
const AFTER = String.raw`(\s+(?:WHERE|GROUP|JOIN|LEFT|INNER|UNION|ORDER)\b|\s*\))?`;
const TABLES: {
  table: RegExp;
  alias: string;
  base: (day: string) => string;
}[] = [
  {
    table: new RegExp(
      String.raw`care\.admission_report\b(?!\.)(?!\s+d1a\b)` + AFTER,
      "gi",
    ),
    alias: "d1a_",
    base: (day) =>
      `(SELECT * FROM care.admission_report d1a WHERE d1a.admissiondate::date<'${day}')`,
  },
  {
    table: new RegExp(
      String.raw`care\.master\b(?!\.)(?!\s+d1m\b)` + AFTER,
      "gi",
    ),
    alias: "d1m_",
    base: (day) =>
      `(SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<'${day}')`,
  },
];
/**
 * The table name, unless already narrowed here or used as a qualifier. A keyword, a closing bracket or
 * the end right after it means the statement gave it no alias: the narrowed table then needs one.
 */
export function upToYesterday(sql: string, day = d1Day()): string {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("bad D-1 day");
  let out = sql;
  for (const { table, alias, base } of TABLES)
    out = out.replace(
      table,
      (all: string, next: string | undefined, at: number, whole: string) =>
        next !== undefined
          ? `${base(day)} ${alias}${next}`
          : whole.slice(at + all.length).trim() === ""
            ? `${base(day)} ${alias}`
            : base(day),
    );
  return out;
}
