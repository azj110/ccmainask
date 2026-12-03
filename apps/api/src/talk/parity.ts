import { metricsRead, type DataFilter } from "../octa/data/engine.js";
import { warmSource } from "../octa/data/figure-warm.js";
import { UNITS } from "../octa/units.js";
import { ccAiConfig, redshiftData, type Runner } from "./cc-ai.js";
import { kpiSummarySql } from "./connector-data.js";

/**
 * Nightly parity: the connector's cc_ai figures against Command Center's own engine (the same code
 * the dashboard runs) for last month, per unit. A gap or a stale D-1 refresh logs
 * cc_ai_parity_mismatch, which the stack turns into a CloudWatch alarm. Read-only on both sides.
 */
export type ParityRow = {
  unit: string;
  field: string;
  connector: number | null;
  dashboard: number | null;
};

const FIELDS: [
  string,
  (
    m: Record<
      string,
      { value: unknown; numerator?: number; denominator?: number }
    >,
  ) => number | null,
][] = [
  ["opd_billed", (m) => num(m.U4?.denominator)],
  ["captured", (m) => num(m.U4?.numerator)],
  ["advised", (m) => num(m.U5?.numerator)],
  ["admissions", (m) => num(m.U2?.value)],
];
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** Last full calendar month in IST. */
export function lastMonth(now = new Date()): { from: string; to: string } {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const first = new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1),
  );
  const last = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 0));
  const d = (x: Date) => x.toISOString().slice(0, 10);
  return { from: d(first), to: d(last) };
}

/** Compares and returns the rows that differ by more than the tolerance (0.5% or 2, whichever is larger). */
export function differences(rows: ParityRow[]): ParityRow[] {
  return rows.filter((r) => {
    if (r.connector === null || r.dashboard === null)
      return r.connector !== r.dashboard;
    const gap = Math.abs(r.connector - r.dashboard);
    return gap > Math.max(2, Math.abs(r.dashboard) * 0.005);
  });
}

export async function runParity(
  env: NodeJS.ProcessEnv,
  deps: {
    run?: Runner;
    dashboard?: (
      filter: DataFilter,
    ) => Promise<
      Record<
        string,
        Record<
          string,
          { value: unknown; numerator?: number; denominator?: number }
        >
      >
    >;
    now?: Date;
    units?: string[];
  } = {},
) {
  const config = ccAiConfig(env);
  if (!config && !deps.run) throw new Error("cc_ai is not configured");
  const run = deps.run ?? redshiftData(config!, undefined, 600_000).run;
  const { from, to } = lastMonth(deps.now);
  const keys = deps.units ?? UNITS.map((u) => u.key);

  // Connector side: one statement for every unit, and the D-1 refresh date.
  const kpi = await run(kpiSummarySql({ units: keys, from, to }));
  const col = (name: string) => kpi.columns.indexOf(name);
  const connector = new Map(kpi.rows.map((r) => [String(r[0]), r]));
  const fresh = await run(
    "SELECT TRUNC(refreshed_at) AS d FROM cc_ai.refresh_log",
  );
  const refreshed = String(fresh.rows[0]?.[0] ?? "").slice(0, 10);

  // Dashboard side: the engine, one unit at a time, as the dashboard reads it.
  const dashboard =
    deps.dashboard ??
    (async (filter: DataFilter) => {
      const result = await warmSource.connect(
        metricsRead(filter, false, undefined, undefined),
        { budgetMs: 240_000, statementMs: 120_000 },
      );
      return Object.fromEntries(result.units.map((u) => [u.key, u.metrics]));
    });
  // One engine read for every unit (the warm-up reads units the same way), then compare.
  const all = await dashboard({
    from,
    to,
    unitKeys: keys,
    payor: "All",
    casemix: "All",
    base: "op",
  });
  // The engine reports a unit that rolls into another (COPC into Banjara) inside that unit, so the
  // connector's figures are added up the same way before comparing.
  const rolled = new Map(
    UNITS.filter((u) => u.conversionInto && keys.includes(u.key)).map((u) => [
      u.key,
      u.conversionInto!,
    ]),
  );
  for (const [from, into] of rolled) {
    const a = connector.get(from);
    const b = connector.get(into);
    if (a && b)
      connector.set(
        into,
        b.map((v, i) =>
          ["opd_billed", "captured", "advised", "admissions"].includes(
            kpi.columns[i]!,
          )
            ? Number(v) + Number(a[i])
            : v,
        ),
      );
  }
  const rows: ParityRow[] = [];
  for (const key of keys.filter((k) => !rolled.has(k))) {
    const metrics = all[key];
    const mine = connector.get(key);
    for (const [field, pick] of FIELDS)
      rows.push({
        unit: key,
        field,
        connector: mine ? num(Number(mine[col(field)])) : null,
        dashboard: metrics ? pick(metrics) : null,
      });
  }
  const gaps = differences(rows);
  const today = new Date((deps.now ?? new Date()).getTime() + 330 * 60_000)
    .toISOString()
    .slice(0, 10);
  const stale = refreshed !== today;
  const summary = {
    event: "cc_ai_parity",
    from,
    to,
    checked: rows.length,
    gaps: gaps.length,
    refreshed,
    stale,
  };
  console.log(JSON.stringify(summary));
  for (const g of gaps)
    console.log(
      JSON.stringify({ event: "cc_ai_parity_mismatch", ...g, from, to }),
    );
  if (stale)
    console.log(
      JSON.stringify({
        event: "cc_ai_parity_mismatch",
        field: "refresh",
        refreshed,
        expected: today,
      }),
    );
  return { ...summary, rows, differences: gaps };
}
