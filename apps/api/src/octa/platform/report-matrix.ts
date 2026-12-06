/**
 * Owner request 2026-12-05: every report shows totals, and a report with Department and Doctor reads as
 * a matrix: each department once, on its total row, with its doctors beneath it, then a grand total.
 * The Reports page draws the same rows (octa-app.js reportMatrix), so the file matches the screen.
 *
 * A total is worked out again from the rows, never averaged: a count is a sum, a rate is the
 * denominator-weighted mean of the rows' rates (so admitted ÷ advised over the department), and a
 * column no sum can rebuild (an LMTD rate, a month-on-month change, a remark) is left blank.
 */
export type MatrixCell = string | number | null | undefined;

/** Each rate column and the column it divides by, in both report grids (Flash and MoM). */
const RATE_OVER: Record<string, string> = {
  "Conv% Adv (MTD)": "Adm Advised",
  "OP→IP% MTD": "OPD Billed",
  "Lost%": "Adm Advised",
  "Compliance %": "OPD Billed",
  "Advised %": "OPD Captured",
  "OP To IP Conv %": "OPD Billed",
  "Pipeline %": "Advised from Captured",
  "Lost %": "Advised from Captured",
};
/** Counts: every row must have one, or the total is unknown. */
const COUNTS = new Set([
  "OPD Billed",
  "Adm Advised",
  "Adm from Advised",
  "Pipeline",
  "Lost",
  "OPD Captured",
  "Advised from Captured",
  "Admitted from Advised",
  "Admitted (HIS)",
  "Lost Leads",
]);
/** Values that only priced rows carry (K16): the total is what is known. */
const PRICED = new Set([
  "Pipeline Value ₹L",
  "Pipeline Value (Lacs)",
  "Revenue",
]);
const isPair = (header: string) => /Adv-Adm/.test(header);

const round2 = (v: number) => Math.round(v * 100) / 100;

function total(
  header: string,
  i: number,
  rows: MatrixCell[][],
  at: (name: string) => number,
): MatrixCell {
  const values = rows.map((r) => r[i] ?? null);
  if (COUNTS.has(header))
    return values.every((v) => typeof v === "number")
      ? (values as number[]).reduce((a, b) => a + b, 0)
      : null;
  if (PRICED.has(header)) {
    const known = values.filter((v): v is number => typeof v === "number");
    return known.length ? round2(known.reduce((a, b) => a + b, 0)) : null;
  }
  if (isPair(header)) {
    let adv = 0,
      adm = 0;
    for (const v of values) {
      const m = typeof v === "string" ? /^(\d+)-(\d+)$/.exec(v) : null;
      if (!m) return null;
      adv += Number(m[1]);
      adm += Number(m[2]);
    }
    return `${adv}-${adm}`;
  }
  const over = RATE_OVER[header];
  const d = over === undefined ? -1 : at(over);
  if (d < 0) return null;
  let weighted = 0,
    weight = 0;
  for (const r of rows) {
    const w = r[d];
    if (typeof w !== "number") return null;
    if (w === 0) continue;
    const v = r[i];
    if (typeof v !== "number") return null;
    weighted += v * w;
    weight += w;
  }
  return weight ? weighted / weight : null;
}

function totalRow(
  headers: string[],
  rows: MatrixCell[][],
  first: string,
  second: string,
): MatrixCell[] {
  const at = (name: string) => headers.indexOf(name);
  return headers.map((h, i) =>
    i === 0 ? first : i === 1 ? second : total(h, i, rows, at),
  );
}

/**
 * Department total rows ("<department>", "Total") with their doctors beneath ("", doctor), departments
 * in the order they first come, then the grand total ("Total", "") when more than one department shows.
 * A grid whose first two columns are not Department and Doctor is returned as it came.
 */
export function reportMatrix(
  headers: string[],
  rows: MatrixCell[][],
): MatrixCell[][] {
  if (headers[0] !== "Department" || headers[1] !== "Doctor" || !rows.length)
    return rows;
  const byDept = new Map<string, MatrixCell[][]>();
  for (const r of rows) {
    const dept = String(r[0] ?? "");
    byDept.set(dept, [...(byDept.get(dept) ?? []), r]);
  }
  const out: MatrixCell[][] = [];
  for (const [dept, doctors] of byDept) {
    out.push(totalRow(headers, doctors, dept, "Total"));
    for (const r of doctors) out.push(["", ...r.slice(1)]);
  }
  if (byDept.size > 1) out.push(totalRow(headers, rows, "Total", ""));
  return out;
}
