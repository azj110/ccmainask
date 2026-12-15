/**
 * The measure catalogue (lane am-detection): the measures detection proposes on and verification checks.
 * Each one is a Command Center rule, copied from the connector's own queries (talk/connector-data.ts
 * kpiSummarySql and followupSql) and the Insights page (octa/data/insights.ts). A measure with no
 * Command Center rule is left out, not guessed.
 *
 * Everything is read as counts by unit, department and doctor label: never a UHID, name or phone.
 * A count the data cannot give is null, and a rate over it is null with a reason, never 0.
 */
import { COMPLIANCE_CUTOVER } from "../../octa/data/capture-keys.js";

/** Counts for one unit, department label and doctor label over a date range. null = not in the data. */
export interface CountRow {
  unitKey: string;
  department: string;
  doctor: string;
  /** OPD billed visits (opd_visit.counts_as_billed). */
  opdBilled: number | null;
  /** Captured prescriptions, with the 1 Dec 2026 compliance cut-over (kpi_summary). */
  captured: number | null;
  /** Advised admission leads, duplicates out. */
  advised: number | null;
  /** Advised leads OCTA marked converted. */
  converted: number | null;
  /** Surgical case mix (Surgery + Day care) advised and converted: the Insights Admission tab's base. */
  surgicalAdvised: number | null;
  surgicalConverted: number | null;
  /** Advised leads with at least one call logged (lead_followup.calls_total > 0). */
  called: number | null;
  /** Advised leads in lead_followup (the base for called). */
  followupLeads: number | null;
  /** K21 headline billed and admitted (OP to IP without ER). */
  headlineBilled: number | null;
  headlineAdmitted: number | null;
}

export type CountField = Exclude<
  keyof CountRow,
  "unitKey" | "department" | "doctor"
>;

export const COUNT_FIELDS: readonly CountField[] = [
  "opdBilled",
  "captured",
  "advised",
  "converted",
  "surgicalAdvised",
  "surgicalConverted",
  "called",
  "followupLeads",
  "headlineBilled",
  "headlineAdmitted",
];

export interface Measure {
  id: string;
  label: string;
  /** "up": higher is better. Every catalogue measure is up today. */
  direction: "up" | "down";
  numerator: CountField;
  denominator: CountField;
  /**
   * true: a conversion measure. Its value for a cohort is final only once the conversion window
   * (setting verification.window_days, 90 by default) has passed after the cohort's last day (US-1.13).
   */
  matures: boolean;
  /** Leading indicator for a conversion measure while its window matures (playbook C8). */
  leading?: string;
  /** Where the rule comes from. */
  rule: string;
}

export const MEASURES: readonly Measure[] = [
  {
    id: "compliance_pct",
    label: "Compliance %",
    direction: "up",
    numerator: "captured",
    denominator: "opdBilled",
    matures: false,
    rule: "kpi_summary compliance_pct: captures before 1 Dec 2026, matched billed visits from then, over OPD billed",
  },
  {
    id: "advice_pct",
    label: "Advise %",
    direction: "up",
    numerator: "advised",
    denominator: "captured",
    matures: false,
    rule: "kpi_summary advice_pct: advised over captured (Advised base)",
  },
  {
    id: "advised_to_ip_pct",
    label: "Advised-to-IP %",
    direction: "up",
    numerator: "converted",
    denominator: "advised",
    matures: true,
    leading: "lead_contact_rate",
    rule: "kpi_summary advised_conversion_pct: advised leads OCTA marked converted over advised leads",
  },
  {
    id: "surgical_advised_to_ip_pct",
    label: "Surgical advised-to-IP %",
    direction: "up",
    numerator: "surgicalConverted",
    denominator: "surgicalAdvised",
    matures: true,
    leading: "lead_contact_rate",
    rule: "Insights Admission tab: surgical (Surgery + Day care) advised leads converted",
  },
  {
    id: "op_to_ip_pct",
    label: "OP to IP % (K21)",
    direction: "up",
    numerator: "headlineAdmitted",
    denominator: "headlineBilled",
    matures: false,
    rule: "op_to_ip / kpi_summary op_to_ip_pct: headline admitted over headline billed",
  },
  {
    id: "lead_contact_rate",
    label: "Leads called %",
    direction: "up",
    numerator: "called",
    denominator: "followupLeads",
    matures: false,
    rule: "slm_performance followup: advised leads with a call logged over advised leads",
  },
];

export const measureById = (id: string) => MEASURES.find((m) => m.id === id);

export type Totals = Record<CountField, number | null>;

/** Sums rows; a field is null when any row lacks it (unknown stays unknown). Empty input sums to 0. */
export function sumRows(rows: readonly CountRow[]): Totals {
  const out = Object.fromEntries(COUNT_FIELDS.map((f) => [f, 0])) as Totals;
  for (const r of rows)
    for (const f of COUNT_FIELDS) {
      const v = r[f];
      out[f] = v === null || out[f] === null ? null : out[f]! + v;
    }
  return out;
}

export type MeasureValue =
  | { value: number; numerator: number; denominator: number }
  | { value: null; reason: string };

const round1 = (n: number) => Math.round(n * 10) / 10;

/** A measure over summed counts: a per cent with one decimal, or null with the reason. */
export function measureValue(m: Measure, t: Totals): MeasureValue {
  const n = t[m.numerator];
  const d = t[m.denominator];
  if (n === null || d === null)
    return {
      value: null,
      reason: `${m.label} is not in the data for this selection`,
    };
  if (d === 0)
    return {
      value: null,
      reason: `no ${m.denominator} in the window, so ${m.label} has no base`,
    };
  return { value: round1((100 * n) / d), numerator: n, denominator: d };
}

// ---------------------------------------------------------------------------------------------
// Reading the counts: one SQL over cc_ai, or any other source with the same shape (tests)
// ---------------------------------------------------------------------------------------------

export interface CountQuery {
  unitKeys: readonly string[];
  from: string;
  to: string;
}
export interface CountSource {
  counts(q: CountQuery): Promise<CountRow[]>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UNIT = /^[a-z0-9-]{1,40}$/;

/**
 * Counts by unit, department and doctor label for visit, consult and admission days in [from, to].
 * Copies kpiSummarySql (compliance cut-over, duplicates out, octa_converted) and followupSql (calls).
 * Selects no patient column.
 */
export function countsSql(q: CountQuery): string {
  if (!DAY.test(q.from) || !DAY.test(q.to) || q.to < q.from)
    throw new Error("from and to must be days, from first");
  if (!q.unitKeys.length || !q.unitKeys.every((u) => UNIT.test(u)))
    throw new Error("unit keys must be known keys");
  const units = q.unitKeys.map((u) => `'${u}'`).join(",");
  const span = (col: string) =>
    `unit_key IN (${units}) AND ${col} BETWEEN '${q.from}' AND '${q.to}'`;
  const key = "unit_key u, department_label dept, doctor_label doc";
  return `WITH o AS (SELECT ${key}, SUM(counts_as_billed) opd_billed, SUM(CASE WHEN counts_as_billed=1 AND visit_date >= '${COMPLIANCE_CUTOVER}' THEN is_captured ELSE 0 END) matched, SUM(headline_eligible) headline_billed FROM cc_ai.opd_visit WHERE ${span("visit_date")} GROUP BY 1, 2, 3),
a AS (SELECT ${key}, SUM(CASE WHEN consult_date < '${COMPLIANCE_CUTOVER}' THEN counts_as_capture ELSE 0 END) captured_pre, SUM(admission_advised) advised, SUM(CASE WHEN admission_advised=1 AND octa_converted=1 THEN 1 ELSE 0 END) converted,
  SUM(CASE WHEN admission_advised=1 AND case_mix='Surgical' THEN 1 ELSE 0 END) surgical_advised, SUM(CASE WHEN admission_advised=1 AND case_mix='Surgical' AND octa_converted=1 THEN 1 ELSE 0 END) surgical_converted
  FROM cc_ai.advice WHERE is_duplicate=0 AND ${span("consult_date")} GROUP BY 1, 2, 3),
f AS (SELECT ${key}, COUNT(*) followup_leads, SUM(CASE WHEN calls_total > 0 THEN 1 ELSE 0 END) called FROM cc_ai.lead_followup WHERE ${span("consult_date")} GROUP BY 1, 2, 3),
ad AS (SELECT ${key}, SUM(headline_eligible) headline_admitted FROM cc_ai.admission WHERE ${span("admission_date")} GROUP BY 1, 2, 3),
k AS (SELECT u, dept, doc FROM o UNION SELECT u, dept, doc FROM a UNION SELECT u, dept, doc FROM f UNION SELECT u, dept, doc FROM ad)
SELECT k.u AS unit_key, k.dept AS department, k.doc AS doctor, COALESCE(o.opd_billed, 0) AS opd_billed, COALESCE(o.matched, 0) + COALESCE(a.captured_pre, 0) AS captured,
  COALESCE(a.advised, 0) AS advised, COALESCE(a.converted, 0) AS converted, COALESCE(a.surgical_advised, 0) AS surgical_advised, COALESCE(a.surgical_converted, 0) AS surgical_converted,
  COALESCE(f.called, 0) AS called, COALESCE(f.followup_leads, 0) AS followup_leads, COALESCE(o.headline_billed, 0) AS headline_billed, COALESCE(ad.headline_admitted, 0) AS headline_admitted
FROM k LEFT JOIN o ON o.u=k.u AND o.dept=k.dept AND o.doc=k.doc LEFT JOIN a ON a.u=k.u AND a.dept=k.dept AND a.doc=k.doc
LEFT JOIN f ON f.u=k.u AND f.dept=k.dept AND f.doc=k.doc LEFT JOIN ad ON ad.u=k.u AND ad.dept=k.dept AND ad.doc=k.doc ORDER BY 1, 2, 3`;
}

export type Table = { columns: string[]; rows: unknown[][] };
export type Runner = (sql: string) => Promise<Table>;

const COLUMN: Record<CountField, string> = {
  opdBilled: "opd_billed",
  captured: "captured",
  advised: "advised",
  converted: "converted",
  surgicalAdvised: "surgical_advised",
  surgicalConverted: "surgical_converted",
  called: "called",
  followupLeads: "followup_leads",
  headlineBilled: "headline_billed",
  headlineAdmitted: "headline_admitted",
};

const numOrNull = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseCounts(t: Table): CountRow[] {
  const at = (c: string) => t.columns.indexOf(c);
  const [u, d, doc] = [at("unit_key"), at("department"), at("doctor")];
  return t.rows.map((r) => {
    const row: CountRow = {
      unitKey: String(r[u]),
      department: String(r[d] ?? "(unmapped)"),
      doctor: String(r[doc] ?? "(unmapped)"),
    } as CountRow;
    for (const f of COUNT_FIELDS) {
      const i = at(COLUMN[f]);
      row[f] = i < 0 ? null : numOrNull(r[i]);
    }
    return row;
  });
}

/** The production source: counts through the connector's Redshift runner (read-only, aggregates). */
export const sqlCountSource = (run: Runner): CountSource => ({
  async counts(q) {
    return parseCounts(await run(countsSql(q)));
  },
});
