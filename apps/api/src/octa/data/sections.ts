import {
  capturedBeforeCutover,
  matchedVisit,
  captureKeysCte,
  captureMatchJoin,
} from "./capture-keys.js";
import { withRedshift } from "../../redshift-source.js";
import { readFigures, type Figures } from "./figure-cache.js";
import { requestBackfill } from "./backfill.js";
import { withSplit } from "./split.js";
import {
  arpdCte,
  canonicalUnits,
  inputSources,
  savedInputs,
  type InputSource,
  type SavedInputs,
} from "./saved-inputs.js";
import { UNIT_BY_KEY, UNITS, groupOfUnit } from "../units.js";
import {
  capturedImport,
  COMPANY_TYPE,
  CONVERSION_BILLS,
  CONVERSION_SERVICES,
  emrCapture,
  HIS_DOCTOR,
  LEAD_LIFE_DAYS,
  withinLife,
  pipelineDoctorJoin,
  pipelineLead,
  leadChallenge,
  LINAC_DEPARTMENT_SELECT,
  lostLead,
  MAPPED_DOCTORS,
  countedDoctor,
  ADMITTED_PAYOR,
  BILL_PAYOR,
  CENSUS_PAYOR_JOIN,
  mappedLeadJoin,
  mappedVisitJoin,
  payorIs,
  VISIT_PAYOR,
  k21Admitting,
  ADMITTING_ADMISSION,
  headlineCtes,
} from "./cohort.js";
import { serviceCoverage } from "./saved-inputs.js";
import { LIST_LEADS, LIVE_LEADS, withLeadSource } from "./lead-source.js";
import { withSpecialty, withReportedRules } from "./specialty.js";
import {
  admissionInsight,
  adviceInsight,
  complianceInsight,
  INSIGHT_BENCHMARK,
  type InsightCount,
} from "./insights.js";
import {
  OVERVIEW_LINES,
  overviewLineOf,
  overviewPriorMonth,
  SHEET_NON_ADMITTING,
} from "./overview.js";
import {
  headlineDepartmentSql,
  shiftMonth,
  type AggregateSource,
  type DataFilter,
} from "./engine.js";
import type { PipelineFocus } from "./drill-filter.js";

/**
 * Page tables the engine has no aggregate for. Each statement groups every
 * selected unit in one query, so an All-units page costs a handful of statements
 * rather than a handful per unit. Pages load these on demand; a failed statement
 * leaves only its own tables unavailable.
 *
 * Definitions follow the Hitech PBIP (table:line in opd_captured.tmdl unless noted):
 * - Coordinator: "captured by", null -> EMR, the whole value 'dr' -> 'sadhwini', Text.Proper (:1106-1110)
 * - EMR share: captured rows whose "captured by" is null (:1106) or the source's 'EMR .' (cohort.ts emrCapture)
 * - Estimate given: estimate is not blank ('Estimate Status', :767)
 * - Department and doctor labels: doc physical bi_doc and department_bi (doc.tmdl:127-130)
 * Not implemented, no validated source: recon episodes, OPP, LINAC. Those stay in
 * meta.unavailable. SLM call coverage and organic/inorganic read care.call_center_data (2026-11-09).
 */
export const SECTION_PAGES = [
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
  "command",
  "overview",
  "insights",
  "payorwise",
] as const;
export type SectionPage = (typeof SECTION_PAGES)[number];
export type SectionResult = {
  schemaVersion: "v21.1";
  section: SectionPage;
  status: "available" | "partial" | "source_unavailable";
  patch: Record<string, unknown>;
  /** Tables that loaded, to clear from meta.unavailable. */
  available: string[];
  /** Tables that did not load, with the reason shown to the user. */
  unavailable: Record<string, string>;
  /** Set when the figure cache is on: how old these figures are. */
  figures?: Figures;
  /** On the tables that price leads: saved or database ARPD, per unit. */
  inputSources?: Record<string, InputSource>;
  /** With a page filter set: the page's tiles, counted here from the same rows as its tables. */
  cards?: Record<string, number | null>;
};
/** Page filters. These narrow rows already read, so they add no statement and share every cache entry. */
export type CardFilter = {
  department?: string;
  /** Several departments at once, from the Conversion page's saved views. */
  departments?: string[];
  doctor?: string;
  /** Several doctors at once (the Compliance page's multi-select): the row's doctor label is one of them. */
  doctors?: string[];
  coordinator?: string;
  slm?: string;
  /** The Pipeline page's Lead age and Challenge filters. */
  age?: string;
  challenge?: string;
};
/** The Pipeline page's age filter, in the bands the grouped read holds. */
// Owner-approved bands (90+ is Lost), from bands fine enough to also give stale (14 days or more).
export const PIPELINE_AGE_BANDS: Record<string, readonly string[]> = {
  "0–7 days": ["0-7"],
  "8–14 days": ["8-13", "14"],
  "15–30 days": ["15-30"],
  "31–60 days": ["31-60"],
  "61+ days": ["61-89"],
};
const round1 = (n: number | null) =>
  n === null ? null : Math.round(n * 10) / 10;
const matches = (row: Row, filter: CardFilter) =>
  (!filter.department || text(row, "department") === filter.department) &&
  (!filter.departments ||
    filter.departments.includes(text(row, "department") ?? "")) &&
  (!filter.doctor || text(row, "doctor") === filter.doctor) &&
  (!filter.doctors || filter.doctors.includes(text(row, "doctor"))) &&
  (!filter.coordinator || text(row, "coordinator") === filter.coordinator) &&
  (!filter.slm || text(row, "slm") === filter.slm) &&
  (!filter.age ||
    !!PIPELINE_AGE_BANDS[filter.age]?.includes(text(row, "band"))) &&
  (!filter.challenge || text(row, "challenge") === filter.challenge);
/** No rows match: a real zero for counts, nothing to divide for rates. */
const total = (rows: Row[], key: string): number | null =>
  rows.length ? sum(rows, key) : 0;
/**
 * KPI sheet K16, pipeline value = ARPD × open leads, totalled over the leads that have an ARPD (owner
 * decision 2026-11-19): a department with no ARPD no longer blanks every total, its leads are left out
 * and the gap is stated. No open leads is a real ₹0; open leads none of which is priced is no figure.
 */
export type PricedValue = {
  valueL: number | null;
  /** Open leads left out: their department has no ARPD (care.arpd or Settings). */
  unpriced: number;
  departments: string[];
  note: string | null;
};
export function pricedValue(
  rows: Row[],
  keys: { leads: string; value: string; unpriced: string } = {
    leads: "leads",
    value: "value_l",
    unpriced: "unpriced",
  },
): PricedValue {
  const leads = rows.reduce((n, r) => n + (num(r, keys.leads) ?? 0), 0);
  const values = rows
    .map((r) => num(r, keys.value))
    .filter((v): v is number => v !== null);
  const gaps = rows.filter((r) => (num(r, keys.unpriced) ?? 0) > 0);
  const unpriced = gaps.reduce((n, r) => n + num(r, keys.unpriced)!, 0);
  const departments = [...new Set(gaps.map((r) => text(r, "department")))]
    .filter((d) => d !== "(blank)")
    .sort();
  return {
    valueL: values.length
      ? values.reduce((a, b) => a + b, 0)
      : leads
        ? null
        : 0,
    unpriced,
    departments,
    note: unpricedNote(unpriced, departments),
  };
}
/** The pipeline-for-the-dates read's open and lost columns, for pricedValue. */
const PERIOD_OPEN = {
  leads: "open_leads",
  value: "open_value_l",
  unpriced: "open_unpriced",
};
const PERIOD_LOST = {
  leads: "lost_leads",
  value: "lost_value_l",
  unpriced: "lost_unpriced",
};
/** Rows of [department, doctor, payor group, open leads, their ₹ L, unpriced, lost, ₹ L, unpriced]. */
export const periodPipelinePatch = (period: Row[]) => ({
  rows: period.map((r) => [
    text(r, "department"),
    text(r, "doctor"),
    text(r, "payor_group"),
    num(r, "open_leads") ?? 0,
    num(r, "open_value_l"),
    num(r, "open_unpriced") ?? 0,
    num(r, "lost_leads") ?? 0,
    num(r, "lost_value_l"),
    num(r, "lost_unpriced") ?? 0,
  ]),
  leads: period.reduce((n, r) => n + (num(r, "open_leads") ?? 0), 0),
  value: pricedValue(period, PERIOD_OPEN).valueL,
  valueNote: pricedValue(period, PERIOD_OPEN).note,
  lostValue: pricedValue(period, PERIOD_LOST).valueL,
});
export const unpricedNote = (unpriced: number, departments: string[]) =>
  unpriced
    ? `Excludes ${unpriced} open lead${unpriced === 1 ? "" : "s"} in ${departments.length === 1 ? "a department" : "departments"} with no ARPD${departments.length ? ` (${departments.join(", ")})` : ""}`
    : null;
const pipelineCards = (cube: Row[] | null, filter: CardFilter) => {
  if (!cube)
    return { pipeline: null, pipelineValueL: null, valueUnpriced: null };
  const rows = cube.filter((r) => matches(r, filter));
  const value = pricedValue(rows);
  return {
    pipeline: total(rows, "leads"),
    pipelineValueL: value.valueL,
    valueUnpriced: value.unpriced,
  };
};

type Row = Record<string, unknown>;
const num = (row: Row, key: string): number | null => {
  const v = row[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = (row: Row, key: string) => String(row[key] ?? "(blank)");
const pct = (n: number | null, d: number | null) =>
  n === null || d === null || d === 0 ? null : (n / d) * 100;
const sum = (rows: Row[], key: string): number | null =>
  rows.length && rows.every((r) => num(r, key) !== null)
    ? rows.reduce((n, r) => n + num(r, key)!, 0)
    : null;

const FAILED = "Not available";
// Lost is the source's lost marks and the leads aged out at 90 days (cohort.lostLead, D-50/D-53);
// OPEN is what is left of the advised: neither won nor lost, under 90 days old.
const OPEN = `admission=1 AND "admission converted"=0 AND "admission lost"=0 AND ${withinLife("cons_date::date")} AND cons_date::date <= current_date`;
// The pipeline's open leads: OPEN, and the pipeline's one cohort rule (cohort.pipelineLead: every lead
// from PIPELINE_CUTOVER, the Pipeline page doctor rule before it). ld is that rule's doctor join.
const PIPELINE_DOCTOR_JOIN = pipelineDoctorJoin(
  "ld",
  "LOWER(TRIM(l.doc_unit))",
  "l.doctor",
);
const PIPELINE_LEAD = pipelineLead("l.cons_date", "ld");
const OPEN_PIPELINE = `SELECT l.* FROM leads l ${PIPELINE_DOCTOR_JOIN} WHERE ${OPEN} AND ${PIPELINE_LEAD}`;

/** COPC conversion rolls into Banjara, so neither half is a complete cohort alone. */
export function conversionGap(filter: DataFilter): string | null {
  // A split member is a whole cohort of its own (owner decision 2026-12-03).
  if (filter.split) return null;
  for (const key of filter.unitKeys) {
    const parent = UNIT_BY_KEY.get(key)?.conversionInto;
    if (parent && !filter.unitKeys.includes(parent))
      return "Conversion metrics rolled into Banjara; OPD volume remains separate";
    const child = UNITS.find((u) => u.conversionInto === key);
    if (child && !filter.unitKeys.includes(child.key))
      return "Banjara conversion requires COPC in the authorized selection";
  }
  return null;
}

/**
 * visitWindow: the consult dates the statement reads leads in, when every lead it reads is in them. The
 * payor visits are then read for those dates only. A visit's payor is grouped by patient and date, so
 * no lead in the dates gets another payor; leads outside them are not read.
 */
function scopeCtes(
  filter: DataFilter,
  values: unknown[],
  visitWindow?: { from: string; to: string },
) {
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  // fam: the unit a row's visits are matched under. COPC rolls into Banjara when both are selected,
  // as in the engine and the drill (visitPayorSelect keyed by unit_key), so every read splits alike.
  const scope = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      const parent = unit.conversionInto;
      const fam =
        parent && filter.unitKeys.includes(parent) ? parent : unit.key;
      return `SELECT ${bind(unit.opvisit)}::varchar op,${bind(unit.captured)}::varchar loc,${bind(unit.doc)}::varchar doc_unit,${bind(unit.arpd)}::varchar arpd_unit,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const mix = bind(filter.casemix);
  // Same resolution as the engine: the lead's admission payor, then its visit's type.
  const payor = filter.payor;
  const visitPayor =
    payor === "All"
      ? ""
      : `visit_payor AS (SELECT s.fam,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${VISIT_PAYOR})))=1 THEN MIN(${VISIT_PAYOR}) END t FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op)${visitWindow ? ` WHERE o.date::date BETWEEN ${bind(visitWindow.from)}::date AND ${bind(visitWindow.to)}::date` : ""} GROUP BY s.fam,TRIM(o.registrationno::varchar),o.date),`;
  const payorJoin =
    payor === "All"
      ? ""
      : `LEFT JOIN visit_payor vp ON vp.fam=s.fam AND vp.r=TRIM(c.uhid::varchar) AND vp.dt=c.cons_date ${CENSUS_PAYOR_JOIN}`;
  const payorWhere =
    payor === "All"
      ? ""
      : // Every page splits by Compliance's payor rule (owner decision 2026-12-03).
        ` AND ${payorIs(payor, BILL_PAYOR)}`;
  // An SLM's own leads only (DataFilter.slmScope, set from the profile by the data route).
  const slmWhere = filter.slmScope
    ? ` AND LOWER(TRIM(c.assigned))=LOWER(TRIM(${bind(filter.slmScope)}::varchar))`
    : "";
  const leads = `SELECT s.op,s.doc_unit,s.arpd_unit,c.* FROM care.opd_captured_ultimate c JOIN scope s ON LOWER(TRIM(c.location))=LOWER(s.loc) ${payorJoin} WHERE ${capturedImport("c.")}${payorWhere}${slmWhere} AND (${mix}::varchar='All' OR (${mix}='Medical' AND c.admissiontype='MM') OR (${mix}='Surgical' AND c.admissiontype IN ('Surgery','DC')))`;
  // A doctor without one single mapped value goes to the unmapped row, keeping totals additive.
  const single = (column: string, alias: string) =>
    `CASE WHEN COUNT(${column})=COUNT(*) AND COUNT(DISTINCT LOWER(${column}))=1 THEN MIN(INITCAP(${column})) END ${alias}`;
  const mapping = (key: string) =>
    `SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(${key}),' +',' ')) k,${single("bi_doc", "department")},${single("department_bi", "doctor")} FROM care.doc GROUP BY 1,2`;
  return {
    bind,
    ctes: `WITH scope AS (${scope}),
 lead_map AS (${mapping("octa_doc")}),
 visit_map AS (${mapping("op_doc")}),
 ${MAPPED_DOCTORS},
 ${visitPayor}leads AS (${leads})`,
  };
}
const DEPARTMENT = "COALESCE(m.department,'(unmapped)')";
const DOCTOR = "COALESCE(m.doctor,'(unmapped)')";
// Each join also tags the row with ml/mv: billed and captured count only doctors PBI's
// bi_Doc-not-blank filter keeps (see MAPPED_DOCTORS). Other columns keep every row.
const LEAD_JOIN = `LEFT JOIN lead_map m ON m.doc_unit=LOWER(TRIM(l.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(l.doctor),' +',' ')) ${mappedLeadJoin("LOWER(TRIM(l.doc_unit))", "l.doctor")}`;
const VISIT_JOIN = `LEFT JOIN visit_map m ON m.doc_unit=LOWER(TRIM(s.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(o.doctorname),' +',' ')) ${mappedVisitJoin("LOWER(TRIM(s.doc_unit))", "o.doctorname")}`;
const MAPPED_LEAD = countedDoctor("ml");
const MAPPED_VISIT = countedDoctor("mv");
/**
 * Compliance's numerator (owner decision 2026-12-01): a billed visit row (o, under scope s) that has
 * an OCTA capture on the recon key, so a table's matched never exceeds its billed. MATCH_KEYS is the
 * cap_keys CTE over the scope's locations from f to t; MATCH_JOIN joins a visit to it.
 */
const MATCH_KEYS = (f: string, t: string) =>
  captureKeysCte("SELECT LOWER(loc) FROM scope", `${f}::date`, `${t}::date`);
const MATCH_JOIN = captureMatchJoin("LOWER(TRIM(s.doc_unit))", "LOWER(s.loc)");

/**
 * HIS admissions by payor (overviewRatesSql's rule): an admission's type is its company name's in the
 * census (COMPANY_TYPE, read from its stored table when there, lead-source.ts); none under All.
 */
const companyCte = (payor: DataFilter["payor"]) =>
  payor === "All" ? "" : `\n ${COMPANY_TYPE},`;
const companyJoin = (payor: DataFilter["payor"]) =>
  payor === "All"
    ? ""
    : " LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname))";
const companyWhere = (payor: DataFilter["payor"]) =>
  payor === "All" ? "" : ` AND ${payorIs(payor, "ct.t")}`;

/**
 * The department and doctor table: OPD billed (HIS visits), the window's leads, and (owner request
 * 2026-11-19) each row's HIS admissions and converted-lead revenue, so Admitted (HIS), OP to IP and
 * Revenue fill per department, as their cards do. HIS admissions follow KPI sheet K19 (dialysis
 * excluded) and map to a department through the admitting doctor's HIS name (care.doc op_doc), as
 * billed visits do; an admission whose doctor does not map is counted on the unmapped row. A case
 * mix filter has no admission field to narrow by, so admissions are left blank under one.
 */
function matrixSql(filter: DataFilter, from: string, to: string) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, { from, to });
  const f = bind(from),
    t = bind(to);
  const hospitals = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT ${bind(unit.doc)}::varchar doc_unit,${bind(unit.admission)}::varchar adm`;
    })
    .join(" UNION ALL ");
  const admissions = filter.casemix === "All";
  return {
    values,
    sql: `${ctes},
 ${MATCH_KEYS(f, t)},
 b AS (SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND ${matchedVisit()} THEN o.registrationno END) "matched" FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) ${VISIT_JOIN} ${MATCH_JOIN} WHERE o.date::date BETWEEN ${f}::date AND ${t}::date${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`} GROUP BY 1,2),
 c AS (SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COUNT(CASE WHEN ${MAPPED_LEAD} AND ${capturedBeforeCutover("l.cons_date")} THEN l.uhid END) pre_matched,SUM(CASE WHEN ${emrCapture("l.")} AND ${MAPPED_LEAD} THEN 1 ELSE 0 END) emr,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted,SUM(CASE WHEN ${lostLead("l.")} THEN 1 ELSE 0 END) lost,SUM(CASE WHEN l.admission=1 AND l."admission converted"=1 THEN l.admission_rev::float END)/1e5 revenue_l,SUM(CASE WHEN l.admission=1 AND l."admission converted"=1 AND l.admission_rev IS NOT NULL THEN 1 ELSE 0 END) revenue_known FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2),
 hospital AS (${hospitals}),${companyCte(filter.payor)}
 a AS (${
   admissions
     ? `SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(*) his_adm FROM care.admission_report x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) LEFT JOIN visit_map m ON m.doc_unit=LOWER(TRIM(h.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' '))${companyJoin(filter.payor)} WHERE x.admissiondate::date BETWEEN ${f}::date AND ${t}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS'${companyWhere(filter.payor)} GROUP BY 1,2`
     : "SELECT NULL::varchar department,NULL::varchar doctor,0 his_adm WHERE 1=0"
 }),
 u AS (SELECT department,doctor,billed,"matched",0 captured,0 emr,0 advised,0 admitted,0 lost,NULL::float revenue_l,0 revenue_known,0 his_adm FROM b
  UNION ALL SELECT department,doctor,0,pre_matched,captured,emr,advised,admitted,lost,revenue_l,revenue_known,0 FROM c
  UNION ALL SELECT department,doctor,0,0,0,0,0,0,0,NULL::float,0,his_adm FROM a)
 SELECT department,doctor,SUM(billed) billed,SUM("matched") "matched",SUM(captured) captured,SUM(emr) emr,SUM(advised) advised,SUM(admitted) admitted,SUM(lost) lost,SUM(revenue_l) revenue_l,SUM(revenue_known) revenue_known,${admissions ? "SUM(his_adm)" : "NULL::int"} his_adm FROM u GROUP BY 1,2 ORDER BY 1,2`,
  };
}

/**
 * Every unit's department and doctor rows for the window and payor: what a doctor's "How You Compare"
 * pools (spec E: same specialty, whole group). Case mix All, no SLM or doctor scope. Only the pooled
 * rate built from it leaves the server, never a colleague's name or counts.
 */
export function groupMatrixSql(filter: DataFilter) {
  return matrixSql(
    {
      from: filter.from,
      to: filter.to,
      // The viewer's authorized units (data route), else the units read: never every unit.
      unitKeys: filter.peerUnitKeys?.length
        ? filter.peerUnitKeys
        : filter.unitKeys,
      payor: filter.payor,
      casemix: "All",
      base: filter.base,
    },
    filter.from,
    filter.to,
  );
}
type PeerRate = {
  value: number | null;
  status: string;
  reason?: string;
};
/**
 * D7: the doctor's specialty group-wide, without him. Specialty is his care.doc bi_doc (the tables'
 * department), doctors are the tables' doctor labels (care.doc department_bi), so a doctor working in
 * several units is one doctor. The rate is D2's: admitted ÷ advised on the Advised base, HIS
 * admissions ÷ OPD billed on the OP base. Spec E: hidden under two doctors in the specialty.
 */
export function specialtyPeerRate(
  rows: Row[],
  label: string,
  base: "op" | "advised",
): PeerRate {
  const named = (r: Row) =>
    !["(unmapped)", "(blank)"].includes(text(r, "doctor"));
  const own = rows.filter(
    (r) => named(r) && text(r, "doctor").toLowerCase() === label.toLowerCase(),
  );
  const specialties = new Set(
    own.map((r) => text(r, "department")).filter((d) => d !== "(unmapped)"),
  );
  if (specialties.size !== 1)
    return {
      value: null,
      status: "unavailable",
      reason: specialties.size
        ? "Doctor maps to more than one specialty group-wide"
        : "Doctor has no mapped specialty in these dates",
    };
  const specialty = [...specialties][0]!;
  const cohort = rows.filter(
    (r) => named(r) && text(r, "department") === specialty,
  );
  if (cohort.length < 2)
    return {
      value: null,
      status: "suppressed",
      reason: "Fewer than two doctors in specialty cohort",
    };
  const peers = cohort.filter(
    (r) => text(r, "doctor").toLowerCase() !== label.toLowerCase(),
  );
  const [outKey, baseKey] =
    base === "advised" ? ["admitted", "advised"] : ["his_adm", "billed"];
  const numerator = sum(peers, outKey);
  const denominator = sum(peers, baseKey);
  if (numerator === null || denominator === null)
    return {
      value: null,
      status: "unavailable",
      reason: "Peer source aggregate unavailable",
    };
  if (denominator === 0)
    return { value: null, status: "no-data", reason: "Zero denominator" };
  return {
    value: Math.round((numerator / denominator) * 10000) / 100,
    status: "available",
  };
}

/**
 * KPI sheet K25: advised leads by lead source in the window, per table department and doctor so the
 * page filters narrow it. A blank source is its own "Not marked" segment, never dropped.
 */
export function leadSourceSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, filter);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    // The lead's source is on the live view and the lists' table, not on the summary table section
    // reads are swapped to, so this one statement reads the lists' table (rebuilt five times a day).
    sql: `${ctes} SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COALESCE(NULLIF(TRIM(l.source),''),'Not marked') source,COUNT(*) advised FROM leads l ${LEAD_JOIN} WHERE l.admission=1 AND l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2,3 ORDER BY 1,2,3`.replaceAll(
      LIVE_LEADS,
      LIST_LEADS,
    ),
  };
}

const DATABASE_ARPD =
  "SELECT LOWER(TRIM(unit)) arpd_unit,LOWER(TRIM(odep)) dept,MAX(arpd::float) price FROM care.arpd GROUP BY 1,2";

/** Days of OPD volume behind the capture-gap opportunity, ending on the window's last day. */
export const OPPORTUNITY_DAYS = 90;
const daysBefore = (date: string, days: number) => {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
};
/**
 * The capture-gap opportunity's inputs, per ARPD unit and department, over the OPPORTUNITY_DAYS to the
 * window's end: OPD billed and captured (mapped doctors, as the matrix counts them), advised and
 * admitted from advised, and the department's ARPD (care.arpd, or the saved Settings value).
 */
function deptEconSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, {
    from: daysBefore(filter.to, OPPORTUNITY_DAYS - 1),
    to: filter.to,
  });
  const f = bind(daysBefore(filter.to, OPPORTUNITY_DAYS - 1)),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes},
 b AS (SELECT LOWER(TRIM(s.arpd_unit)) arpd_unit,${DEPARTMENT} department,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) ${VISIT_JOIN} WHERE o.date::date BETWEEN ${f}::date AND ${t}::date${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`} GROUP BY 1,2),
 c AS (SELECT LOWER(TRIM(l.arpd_unit)) arpd_unit,${DEPARTMENT} department,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)},
 u AS (SELECT arpd_unit,department,billed,0 captured,0 advised,0 admitted FROM b UNION ALL SELECT arpd_unit,department,0,captured,advised,admitted FROM c)
 SELECT u.arpd_unit,u.department,SUM(u.billed) billed,SUM(u.captured) captured,SUM(u.advised) advised,SUM(u.admitted) admitted,MAX(ar.price) price FROM u LEFT JOIN ar ON ar.arpd_unit=u.arpd_unit AND ar.dept=LOWER(TRIM(u.department)) GROUP BY 1,2 ORDER BY 1,2`,
  };
}
export type DeptEcon = {
  /** OPD billed, captured, advised and admitted from advised over the OPPORTUNITY_DAYS. */
  opd3mo: number;
  captured: number;
  advised: number;
  admitted: number;
  /** Advised ÷ captured and admitted ÷ advised, as fractions; null with nothing to divide. */
  adv: number | null;
  conv: number | null;
  /** ₹ per admission, OPD-weighted across units; null when a unit with OPD here has no ARPD. */
  arpd: number | null;
  arpdMissing: string[];
};
/** One entry per department, rolled up from its units. No ARPD is no value, never a sample. */
export function deptEconomics(rows: Row[]): Record<string, DeptEcon> {
  return Object.fromEntries(
    [...by(rows, "department")].map(([dept, group]) => {
      const add = (key: string) =>
        group.reduce((n, r) => n + (num(r, key) ?? 0), 0);
      const opd3mo = add("billed");
      const captured = add("captured");
      const advised = add("advised");
      const admitted = add("admitted");
      // Weighted by each unit's OPD volume here; any unit with volume and no price leaves it unpriced.
      const priced = group.filter((r) => (num(r, "billed") ?? 0) > 0);
      const missing = priced
        .filter((r) => num(r, "price") === null)
        .map((r) => text(r, "arpd_unit"));
      const arpd =
        priced.length && !missing.length
          ? priced.reduce(
              (n, r) => n + num(r, "price")! * num(r, "billed")!,
              0,
            ) / opd3mo
          : null;
      return [
        dept,
        {
          opd3mo,
          captured,
          advised,
          admitted,
          adv: captured ? advised / captured : null,
          conv: advised ? admitted / advised : null,
          arpd: arpd === null ? null : Math.round(arpd),
          arpdMissing: missing,
        },
      ];
    }),
  );
}

// Snapshot: no report dates anywhere (D-47), same cohort as the engine's p.
function pipelineSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { ctes, bind } = scopeCtes(filter, values);
  return {
    values,
    sql: `${ctes},
 p AS (${OPEN_PIPELINE}),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}
 SELECT COALESCE(NULLIF(TRIM(l.assigned),''),'(unassigned)') slm,${DEPARTMENT} department,${DOCTOR} doctor,COUNT(*) leads,SUM(ar.price)/1e5 value_l,SUM(CASE WHEN ar.price IS NULL THEN 1 ELSE 0 END) unpriced,AVG((current_date-l.cons_date::date)::float) avg_age,COUNT(l.estimate) estimate_yes,SUM(CASE WHEN current_date-l.cons_date::date>=14 THEN 1 ELSE 0 END) stale,SUM(CASE WHEN current_date-l.cons_date::date>=14 THEN ar.price END)/1e5 stale_value_l,AVG(CASE WHEN current_date-l.cons_date::date>=14 THEN (current_date-l.cons_date::date)::float END) stale_avg_age FROM p l ${LEAD_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(l.doc_unit)) AND d.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=d.dept GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

/**
 * The Conversion page's pipeline for the picked dates (owner decision 2026-12-02): leads advised in the
 * dates that are still open today, neither converted nor lost (cohort.lostLead, the 90-day age-out
 * included), and in the pipeline's cohort (cohort.pipelineLead: a lead advised before PIPELINE_CUTOVER
 * counts only under the Pipeline page doctor rule it was reported under; owner 2026-12-03). Their lost leads beside them, priced
 * alike. Per department, doctor and payor group, so the page's filters, the CTI / Non-CTI split and the
 * top doctors all recount from one read. A lead's group is its own payor (BILL_PAYOR, the CTI filter's
 * rule for leads), looked up on its consult date's visit; the visit read is the picked dates' only.
 * Value is ARPD × leads, priced as the Pipeline card prices its leads (K16 / K17).
 */
export function periodPipelineSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { ctes, bind } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  const lost = lostLead("l.");
  // The CTI / Non-CTI split by Compliance's payor rule (owner decision 2026-12-03).
  const group = `CASE WHEN ${payorIs("CTI", BILL_PAYOR.replaceAll("c.admission_payor", "l.admission_payor"))} THEN 'CTI' ELSE 'Non-CTI' END`;
  return {
    values,
    sql: `${ctes},
 vpw AS (SELECT s.fam,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${VISIT_PAYOR})))=1 THEN MIN(${VISIT_PAYOR}) END t FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) WHERE o.date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2,3),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}
 SELECT ${DEPARTMENT} department,${DOCTOR} doctor,${group} payor_group,SUM(CASE WHEN ${lost} THEN 0 WHEN ${PIPELINE_LEAD} THEN 1 ELSE 0 END) open_leads,SUM(CASE WHEN ${lost} THEN NULL WHEN ${PIPELINE_LEAD} THEN ar.price END)/1e5 open_value_l,SUM(CASE WHEN ${lost} THEN 0 WHEN NOT ${PIPELINE_LEAD} THEN 0 WHEN ar.price IS NULL THEN 1 ELSE 0 END) open_unpriced,SUM(CASE WHEN ${lost} THEN 1 ELSE 0 END) lost_leads,SUM(CASE WHEN ${lost} THEN ar.price END)/1e5 lost_value_l,SUM(CASE WHEN ${lost} AND ar.price IS NULL THEN 1 ELSE 0 END) lost_unpriced FROM leads l JOIN scope s ON s.op=l.op ${LEAD_JOIN} LEFT JOIN vpw vp ON vp.fam=s.fam AND vp.r=TRIM(l.uhid::varchar) AND vp.dt=l.cons_date ${CENSUS_PAYOR_JOIN.replaceAll("c.uhid", "l.uhid")} ${PIPELINE_DOCTOR_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(l.doc_unit)) AND d.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=d.dept WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date AND l.admission=1 AND COALESCE(l."admission converted",0)<>1 GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

/**
 * Every lead lost as on today, whatever its advice date (review 2026-12-03: the Lost card's "Lost till
 * date", as the Pipeline card's "as on today"), by department and doctor so the page's filters narrow it.
 * Lost is cohort.lostLead (the source's lost marks and the leads aged out at 90 days); ₹ is the ARPD
 * price the Lost card uses. No patient identifiers.
 */
export function lostToDateSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { ctes, bind } = scopeCtes(filter, values);
  return {
    values,
    sql: `${ctes},
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}
 SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(*) lost_leads,SUM(ar.price)/1e5 lost_value_l FROM leads l JOIN scope s ON s.op=l.op ${LEAD_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(l.doc_unit)) AND d.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=d.dept WHERE ${lostLead("l.")} GROUP BY 1,2 ORDER BY 1,2`,
  };
}

/**
 * The open pipeline by every page filter dimension, so the tiles, charts and table recount from one
 * place when a filter narrows them. No patient identifiers. Every open lead, the Pipeline card's and the
 * page's own cohort alike (owner decision 2026-12-02).
 */
function pipelineCubeSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { ctes, bind } = scopeCtes(filter, values);
  const age = "current_date-l.cons_date::date";
  return {
    values,
    sql: `${ctes},
 p AS (${OPEN_PIPELINE}),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}
 SELECT COALESCE(NULLIF(TRIM(l.assigned),''),'(unassigned)') slm,${DEPARTMENT} department,${DOCTOR} doctor,${leadChallenge("l.")} challenge,CASE WHEN ${age}<=7 THEN '0-7' WHEN ${age}<14 THEN '8-13' WHEN ${age}=14 THEN '14' WHEN ${age}<=30 THEN '15-30' WHEN ${age}<=60 THEN '31-60' ELSE '61-89' END band,COUNT(*) leads,SUM(ar.price)/1e5 value_l,SUM(CASE WHEN ar.price IS NULL THEN 1 ELSE 0 END) unpriced,SUM((${age})::float) age_days,COUNT(l.estimate) estimate_yes FROM p l ${LEAD_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(l.doc_unit)) AND d.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=d.dept GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5`,
  };
}

/**
 * The Pipeline page (owner-approved mockup, 2026-12-02). Its open leads are every open advised lead (owner
 * decision 2026-12-02: the same cohort as the Pipeline card, the UHID list and the Conversion page's
 * period pipeline, whoever the doctor), each tagged with what the page slices by:
 * - pf_period: advised (consult date) in the chosen dates. The page's Pipeline is these; "Overall
 *   pipeline till date" is every open lead whatever its date (today's Pipeline card).
 * - pf_track: never, no call ever attempted (no call-centre row with a completed or attempted
 *   disposition on the lead's UHID, doctor and consult date, as the Never-called list, drill.ts);
 *   under, at least one.
 * - pf_cti: the lead's payor (BILL_PAYOR, the payor filter's rule) is CTI.
 * - pf_surgical: the Case Mix rule, admission type Surgery or DC.
 * - pf_congo: the doctor's one care.doc specialty is a CONGO line (the Specialty filter's rule).
 * - pf_high: the lead's value, its department's ARPD (K16), is PIPELINE_HIGH_VALUE or more.
 * - pf_band: days since the consult date.
 * A call record carries the lead's consult date, and an open lead is under 90 days old, so only the
 * last 90 days of calls and visits can match.
 */
export const PIPELINE_HIGH_VALUE = 150000;
const FOCUS_CONGO = OVERVIEW_LINES.filter((l) => l.group === "congo")
  .flatMap((l) => l.labels)
  .map((label) => `'${label.replace(/'/g, "''")}'`)
  .join(",");
const FOCUS_AGE = "current_date-c.cons_date::date";
const FOCUS = {
  track: "CASE WHEN cl.uhid IS NULL THEN 'never' ELSE 'under' END",
  cti: `CASE WHEN ${payorIs("CTI", BILL_PAYOR)} THEN 1 ELSE 0 END`,
  surgical: "CASE WHEN c.admissiontype IN ('Surgery','DC') THEN 1 ELSE 0 END",
  congo: `CASE WHEN LOWER(TRIM(m.department)) IN (${FOCUS_CONGO}) THEN 1 ELSE 0 END`,
  high: `CASE WHEN ar.price>=${PIPELINE_HIGH_VALUE} THEN 1 ELSE 0 END`,
  band: `CASE WHEN ${FOCUS_AGE}<1 THEN '0' WHEN ${FOCUS_AGE}<=7 THEN '1-7' WHEN ${FOCUS_AGE}<=14 THEN '8-14' WHEN ${FOCUS_AGE}<=30 THEN '15-30' ELSE '30+' END`,
  challenge: leadChallenge("c."),
  slm: "COALESCE(NULLIF(TRIM(c.assigned),''),'(unassigned)')",
};
function focusScope(
  filter: DataFilter,
  values: unknown[],
  inputs: SavedInputs | undefined,
  callLast: boolean,
) {
  const { ctes, bind } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    bind,
    period: `c.cons_date::date BETWEEN ${f}::date AND ${t}::date`,
    sql: `${ctes},
 p AS (${OPEN_PIPELINE}),
 calls AS (SELECT uhid::varchar uhid,${docKeyOf("doctor")} k,date::date d${callLast ? ",MAX(LEFT(activity_date,19)) call_last" : ""} FROM care.call_center_data WHERE date::date>current_date-${LEAD_LIFE_DAYS} AND (${CALL_DONE} OR ${CALL_TRIED}) GROUP BY 1,2,3),
 lead_vp AS (SELECT s.fam,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${VISIT_PAYOR})))=1 THEN MIN(${VISIT_PAYOR}) END t FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) WHERE o.date::date>current_date-${LEAD_LIFE_DAYS} GROUP BY 1,2,3),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}`,
    from: `FROM p c JOIN scope s ON s.op=c.op LEFT JOIN lead_map m ON m.doc_unit=LOWER(TRIM(c.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(c.doctor),' +',' ')) LEFT JOIN calls cl ON cl.uhid=TRIM(c.uhid::varchar) AND cl.k=${docKeyOf("c.doctor")} AND cl.d=c.cons_date::date LEFT JOIN lead_vp vp ON vp.fam=s.fam AND vp.r=TRIM(c.uhid::varchar) AND vp.dt=c.cons_date ${CENSUS_PAYOR_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(c.doc_unit)) AND d.k=LOWER(c.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(c.arpd_unit)) AND ar.dept=d.dept`,
  };
}
/** One grouped read of the page's open leads by every dimension it slices by. No patient identifiers. */
export function pipelineFocusSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const scope = focusScope(filter, values, inputs, false);
  return {
    values,
    sql: `${scope.sql}
 SELECT CASE WHEN ${scope.period} THEN 1 ELSE 0 END pf_period,${FOCUS.track} pf_track,${FOCUS.cti} pf_cti,${FOCUS.surgical} pf_surgical,${FOCUS.congo} pf_congo,${FOCUS.high} pf_high,${FOCUS.band} pf_band,${FOCUS.challenge} pf_challenge,${FOCUS.slm} pf_slm,COUNT(*) leads,SUM(ar.price)/1e5 value_l,SUM(CASE WHEN ar.price IS NULL THEN 1 ELSE 0 END) unpriced,SUM((${FOCUS_AGE})::float) age_days ${scope.from} GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY 1,2,3,4,5,6,7,8,9`,
  };
}
/**
 * The patients behind one focus of the page, highest value first: the same FROM and WHERE as the
 * grouped read, narrowed by the focus, so a list always holds what its row counts. Names and remarks
 * only with patient detail.
 */
export function pipelineFocusListSql(
  filter: DataFilter & { challenge?: string; slm?: string },
  focus: PipelineFocus,
  patientDetail: boolean,
  limit: number,
  inputs?: SavedInputs,
) {
  const values: unknown[] = [];
  const scope = focusScope(filter, values, inputs, true);
  const { bind } = scope;
  const steps = [FOCUS.cti, FOCUS.surgical, FOCUS.congo, FOCUS.high]
    .slice(0, focus.depth)
    .map((flag) => ` AND ${flag}=1`)
    .join("");
  const where =
    ` WHERE ${scope.period} AND ${FOCUS.track}=${bind(focus.track)}::varchar${steps}` +
    (focus.band === "all"
      ? ""
      : ` AND ${FOCUS.band}=${bind(focus.band)}::varchar`) +
    (filter.challenge === undefined || focus.track !== "under"
      ? ""
      : ` AND ${FOCUS.challenge}=${bind(filter.challenge)}::varchar`) +
    (filter.slm === undefined
      ? ""
      : ` AND ${FOCUS.slm}=${bind(filter.slm)}::varchar`);
  const shown = (expression: string) =>
    patientDetail ? expression : "NULL::varchar";
  return {
    values,
    sql: `${scope.sql}
 SELECT ${shown("TRIM(c.uhid::varchar)")} uhid,${shown("c.name")} name,c.cons_date::date date,c.location unit,COALESCE(m.department,c.department) department,COALESCE(m.doctor,c.doctor) doctor,${FOCUS.slm} slm,CASE WHEN ${FOCUS.cti}=1 THEN 'CTI' ELSE 'Non-CTI' END payor,${FOCUS_AGE} lead_age,ar.price/1e5 value_l,cl.call_last last_attempt,${FOCUS.challenge} challenge,${shown("c.note")} remarks ${scope.from}${where} ORDER BY ar.price DESC NULLS LAST,${FOCUS_AGE} DESC,c.uhid LIMIT ${bind(limit)}`,
  };
}

/**
 * The page's slices, compact: rows hold the period's leads only, as [track, cti, surgical, congo,
 * high, band, challenge, slm, leads, value ₹ L (priced leads only, null when none is), unpriced, days
 * open summed]; the browser adds them up for every card, focus row, band, challenge and SLM. overall
 * is every open lead, whatever its date.
 */
export function pipelineFocusPatch(rows: Row[]) {
  const period = rows.filter((r) => num(r, "pf_period") === 1);
  const overall = pricedValue(rows);
  return {
    highValueL: PIPELINE_HIGH_VALUE / 1e5,
    overall: {
      leads: rows.reduce((n, r) => n + (num(r, "leads") ?? 0), 0),
      valueL: overall.valueL,
      unpriced: overall.unpriced,
    },
    rows: period.map((r) => [
      text(r, "pf_track"),
      num(r, "pf_cti"),
      num(r, "pf_surgical"),
      num(r, "pf_congo"),
      num(r, "pf_high"),
      text(r, "pf_band"),
      text(r, "pf_challenge"),
      text(r, "pf_slm"),
      num(r, "leads"),
      num(r, "value_l"),
      num(r, "unpriced"),
      num(r, "age_days"),
    ]),
  };
}

// Both segments always, so one page's Case Mix filter cannot read as a real zero.
// never_called: open pipeline leads with no call-centre row at all (the neverCalled list, drill.ts).
function caseMixSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { ctes } = scopeCtes({ ...filter, casemix: "All" }, values);
  return {
    values,
    sql: `${ctes},
 c AS (SELECT uhid::varchar uhid,${docKeyOf("doctor")} k,date::date d FROM care.call_center_data WHERE date::date>current_date-90 AND (${CALL_DONE} OR ${CALL_TRIED}) GROUP BY 1,2,3)
 SELECT SUM(CASE WHEN admissiontype IN ('Surgery','DC') THEN 1 ELSE 0 END) surgical,SUM(CASE WHEN admissiontype='MM' THEN 1 ELSE 0 END) medical,SUM(CASE WHEN c.uhid IS NULL THEN 1 ELSE 0 END) never_called FROM leads l LEFT JOIN c ON c.uhid=TRIM(l.uhid::varchar) AND c.k=${docKeyOf("l.doctor")} AND c.d=l.cons_date::date ${PIPELINE_DOCTOR_JOIN} WHERE ${OPEN} AND ${PIPELINE_LEAD}`,
  };
}

function coordinatorSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, filter);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT INITCAP(CASE WHEN l."captured by"='dr' THEN 'sadhwini' WHEN ${emrCapture("l.")} THEN 'EMR' ELSE l."captured by" END) coordinator,${DEPARTMENT} department,${DOCTOR} doctor,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

/** Calendar months the Reports page's month-on-month grid shows, ending at the window's last day. */
export const MOM_MONTHS = 9;
/**
 * The month-on-month grid's "<Mon> Adv-Adm" cells: per table department and doctor, the leads advised
 * in each calendar month (by consult date) and those admitted from them, the same counts the Flash
 * Report's Adm Advised and Adm from Advised read. The last month runs to the window's last day.
 */
function momSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT TO_CHAR(DATE_TRUNC('month',l.cons_date::date),'YYYY-MM') ym,${DEPARTMENT} department,${DOCTOR} doctor,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN DATEADD(month,-${MOM_MONTHS - 1},DATE_TRUNC('month',${t}::date)) AND ${t}::date GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

/**
 * The Compliance page's monthly trends, the 13 months ending at the window's last day (monthKeysFor),
 * unit-wide as its other monthly charts. Each is one grouped statement over those months.
 */
const trendSince = (t: string) =>
  `DATEADD(month,-12,DATE_TRUNC('month',${t}::date))`;
const MONTH_OF = (column: string) =>
  `TO_CHAR(DATE_TRUNC('month',${column}),'YYYY-MM')`;
const MAPPED_LEAD_JOIN = mappedLeadJoin("LOWER(TRIM(l.doc_unit))", "l.doctor");
/**
 * KPI sheet K05/K07 by month, the same rule as the Recon lists (drill.ts capturedNotBilled,
 * billedNotCaptured): a capture and an OPD bill match on UHID + date + doctor within the unit (the
 * department dropped 2026-12-05, see capture-keys.ts), the bill's doctor and department read in OCTA's spelling through care.doc (op_doc -> octa_doc,
 * octa_dep). Captured, not billed counts the Captured card's doctors (MAPPED_DOCTORS), as its list
 * does; billed, not captured counts each distinct visit row, as its list does. base is the month's
 * captures or visits, so a month with none reads as no figure rather than a zero. The captured side
 * also splits the month's captures by source, as the EMR vs OCTA card does (cohort.ts emrCapture):
 * the same rows, so it costs no further statement.
 */
function reconTrendSql(
  filter: DataFilter,
  side: "capNotBilled" | "billedNotCap",
) {
  const values: unknown[] = [];
  // Billed, not captured: every capture can match a bill, whatever its payor, case mix or SLM, as in
  // the list.
  const anyLead = { ...filter, payor: "All", casemix: "All" } as DataFilter;
  delete anyLead.slmScope;
  const { bind, ctes } = scopeCtes(
    side === "billedNotCap" ? anyLead : filter,
    values,
  );
  const t = bind(filter.to);
  const since = trendSince(t);
  const billPayor =
    filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`;
  // A bill keyed in OCTA's spelling; a doctor care.doc doesn't map keeps a NULL key and never matches.
  const bills = `SELECT LOWER(s.loc) loc,TRIM(o.registrationno::varchar) uhid,o.date::date d,${docKeyOf("dm.octa")} doc,o.patientname,o.doctorname,o.companyname,o.comptype FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) LEFT JOIN (${HIS_DOCTOR}) dm ON dm.du=LOWER(TRIM(s.doc_unit)) AND dm.k=${docKeyOf("o.doctorname")} WHERE o.date BETWEEN ${since} AND ${t}::date${billPayor}`;
  if (side === "capNotBilled")
    return {
      values,
      sql: `${ctes},
 b AS (SELECT DISTINCT loc,uhid,d,doc FROM (${bills}) x)
 SELECT ${MONTH_OF("l.cons_date::date")} ym,COUNT(*) base,SUM(CASE WHEN b.uhid IS NULL THEN 1 ELSE 0 END) n,COUNT(l.uhid) captured,SUM(CASE WHEN ${emrCapture("l.")} AND l.uhid IS NOT NULL THEN 1 ELSE 0 END) emr FROM leads l ${MAPPED_LEAD_JOIN} LEFT JOIN b ON b.loc=LOWER(TRIM(l.location)) AND b.uhid=TRIM(l.uhid::varchar) AND b.d=l.cons_date::date AND b.doc=${docKeyOf("l.doctor")} WHERE ${MAPPED_LEAD} AND l.cons_date::date BETWEEN ${since} AND ${t}::date GROUP BY 1 ORDER BY 1`,
    };
  return {
    values,
    sql: `${ctes},
 v AS (SELECT DISTINCT loc,d,uhid,patientname,doctorname,companyname,comptype,doc FROM (${bills}) x),
 cap AS (SELECT DISTINCT LOWER(TRIM(location)) loc,TRIM(uhid::varchar) uhid,cons_date::date d,${docKeyOf("doctor")} doc FROM leads WHERE cons_date::date BETWEEN ${since} AND ${t}::date)
 SELECT ${MONTH_OF("v.d")} ym,COUNT(*) base,SUM(CASE WHEN cap.uhid IS NULL THEN 1 ELSE 0 END) n FROM v LEFT JOIN cap ON cap.loc=v.loc AND cap.uhid=v.uhid AND cap.d=v.d AND cap.doc=v.doc GROUP BY 1 ORDER BY 1`,
  };
}

function slmSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  const name = "COALESCE(NULLIF(TRIM(l.assigned),''),'(unassigned)')";
  return {
    values,
    // One reference to leads: a second would evaluate the captured view again. Grouped to
    // department and doctor so the page filters and each row's expansion read the same counts.
    sql: `${ctes},
 l AS (SELECT l.*,CASE WHEN cons_date::date BETWEEN ${f}::date AND ${t}::date THEN 1 ELSE 0 END in_window,CASE WHEN ${OPEN} AND ${PIPELINE_LEAD} THEN 1 ELSE 0 END is_open,CASE WHEN ${PIPELINE_LEAD} THEN 1 ELSE 0 END pipeline_lead FROM leads l ${PIPELINE_DOCTOR_JOIN}),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ${arpdCte(DATABASE_ARPD, inputs, filter.unitKeys, bind)}
 SELECT ${name} slm,${DEPARTMENT} department,${DOCTOR} doctor,COUNT(CASE WHEN in_window=1 AND ${MAPPED_LEAD} THEN uhid END) captured,COALESCE(SUM(CASE WHEN in_window=1 THEN admission ELSE 0 END),0) advised,COALESCE(SUM(CASE WHEN in_window=1 AND admission=1 THEN "admission converted" ELSE 0 END),0) won,SUM(CASE WHEN in_window=1 AND ${lostLead()} THEN 1 ELSE 0 END) lost,SUM(is_open) pipeline,SUM(CASE WHEN in_window=1 AND pipeline_lead=1 AND admission=1 AND "admission converted"=0 AND "admission lost"=0 AND ${withinLife("cons_date::date")} THEN 1 ELSE 0 END) pipeline_window,COALESCE(SUM(CASE WHEN in_window=1 AND pipeline_lead=1 AND admission=1 AND "admission converted"=0 AND "admission lost"=0 AND ${withinLife("cons_date::date")} THEN ar.price END)/1e5,0) pipeline_window_value FROM l ${LEAD_JOIN} LEFT JOIN price_doc pd ON pd.doc_unit=LOWER(TRIM(l.doc_unit)) AND pd.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=pd.dept WHERE in_window=1 OR is_open=1 GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

/**
 * A lead's call-centre record: the rows of care.call_center_data on the same UHID, doctor and
 * consult date (the SLM PBIP's Lead Status2). Completed means at least one "Call Completed"
 * disposition. Attempted means a call that did not complete: DNP, DND, Wrong Number or a
 * rescheduled call (owner decision 2026-11-09: these count as attempted, so completed, attempted
 * and never attempted add up to the open advised leads). Never attempted means no such row, or only
 * rows with a blank disposition.
 */
const CALL_DONE = "disposition='Call Completed'";
const CALL_TRIED =
  "disposition IN ('DNP','DND','Wrong Number','Rescheduled Call')";
const docKeyOf = (column: string) =>
  `LOWER(REGEXP_REPLACE(TRIM(${column}),' +',' '))`;
/** The 13 months ending at a date, as YYYY-MM keys and the labels the payload's monthly tables use. */
export const monthKeysFor = (date: string) =>
  Array.from({ length: 13 }, (_, i) => {
    const at = new Date(
      Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 13 + i, 1),
    );
    return {
      key: at.toISOString().slice(0, 7),
      label: new Intl.DateTimeFormat("en-GB", {
        month: "short",
        year: "2-digit",
        timeZone: "UTC",
      }).format(at),
    };
  });
/**
 * UHID is text on the summary table and a number on the call-centre table: both sides are compared
 * as text, as every other UHID join here does, since an implicit cast matched nothing (2026-11-09).
 * Call coverage and the organic/inorganic split by consult month, the 13 months ending at the
 * window's last day, plus the window's own completed follow-ups and conversions. Unit-wide, as the
 * page's other monthly tables are. Inorganic (PBIP: Inorganic Leads Converted) is a converted lead
 * whose SLM completed a call; organic is the rest of the converted.
 */
// The month key is aliased ym: month is a reserved word in Redshift and fails as a bare alias.
/**
 * KPI sheet K36/K37/K38 (owner decision 2026-11-19): a converted lead is inorganic only when its SLM
 * marked a call completed before the patient's admission. The admission is the lead's first HIS
 * admission at its unit's hospital within the 90-day conversion window; a converted lead with no
 * such admission found keeps any completed call. Follow-ups per conversion (K38) are the calls
 * made before admission on those inorganic leads, per inorganic lead.
 */
function callCoverageSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  const since = `DATEADD(month,-12,DATE_TRUNC('month',${t}::date))`;
  // Open: neither converted nor lost, and under 90 days old (a lead aged out is Lost, D-53).
  const open = `COALESCE(l.conv,0)=0 AND COALESCE(l.lost,0)<>1 AND ${withinLife("l.d")}`;
  const hospitals = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT ${bind(unit.captured)}::varchar loc,${bind(unit.admission)}::varchar adm`;
    })
    .join(" UNION ALL ");
  const before = "(a.ad IS NULL OR r.call_at<a.ad)";
  return {
    values,
    sql: `${ctes},
 l AS (SELECT DATE_TRUNC('month',cons_date::date)::date m,CASE WHEN cons_date::date BETWEEN ${f}::date AND ${t}::date THEN 1 ELSE 0 END in_window,TRIM(uhid::varchar) uhid,${docKeyOf("doctor")} k,cons_date::date d,LOWER(TRIM(location)) loc,"admission converted" conv,"admission lost" lost FROM leads WHERE admission=1 AND cons_date::date>=${since} AND cons_date::date<=${t}::date),
 hospital AS (${hospitals}),
 a AS (SELECT l.uhid,l.k,l.d,MIN(x.admissiondate) ad FROM l JOIN hospital h ON LOWER(h.loc)=l.loc JOIN care.admission_report x ON TRIM(x.registrationno::varchar)=l.uhid AND LOWER(TRIM(x.facility))=LOWER(h.adm) AND x.admissiondate::date BETWEEN l.d AND l.d+90 WHERE l.conv=1 GROUP BY 1,2,3),
 r AS (SELECT uhid::varchar uhid,${docKeyOf("doctor")} k,date::date d,CASE WHEN ${CALL_DONE} THEN 1 ELSE 0 END done,CASE WHEN ${CALL_TRIED} THEN 1 ELSE 0 END tried,CASE WHEN activity_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN CAST(LEFT(activity_date,19) AS timestamp) END call_at FROM care.call_center_data WHERE date::date>=${since} AND date::date<=${t}::date),
 c AS (SELECT r.uhid,r.k,r.d,MAX(r.done) done,MAX(r.tried) tried,MAX(CASE WHEN r.done=1 AND ${before} THEN 1 ELSE 0 END) done_before,SUM(CASE WHEN ${before} THEN 1 ELSE 0 END) calls_before FROM r LEFT JOIN a ON a.uhid=r.uhid AND a.k=r.k AND a.d=r.d GROUP BY 1,2,3)
 SELECT TO_CHAR(l.m,'YYYY-MM') ym,COUNT(*) advised,SUM(CASE WHEN ${open} THEN 1 ELSE 0 END) open_leads,SUM(CASE WHEN ${open} AND c.done=1 THEN 1 ELSE 0 END) done,SUM(CASE WHEN ${open} AND COALESCE(c.done,0)=0 AND c.tried=1 THEN 1 ELSE 0 END) attempted,SUM(CASE WHEN ${open} AND COALESCE(c.done,0)=0 AND COALESCE(c.tried,0)=0 THEN 1 ELSE 0 END) never,SUM(COALESCE(l.conv,0)) converted,SUM(CASE WHEN l.conv=1 AND c.done_before=1 THEN 1 ELSE 0 END) inorganic,SUM(CASE WHEN l.in_window=1 AND ${open} AND c.done=1 THEN 1 ELSE 0 END) done_window,SUM(CASE WHEN l.in_window=1 THEN COALESCE(l.conv,0) ELSE 0 END) converted_window,SUM(CASE WHEN l.in_window=1 AND l.conv=1 AND c.done_before=1 THEN 1 ELSE 0 END) inorganic_window,SUM(CASE WHEN l.in_window=1 AND l.conv=1 AND c.done_before=1 THEN c.calls_before ELSE 0 END) calls_on_inorganic_window FROM l LEFT JOIN c ON c.uhid=l.uhid AND c.k=l.k AND c.d=l.d GROUP BY 1 ORDER BY 1`,
  };
}

/**
 * The calendar months a window touches, each clipped to the window, with the whole month before it:
 * [admitted from, admitted to, advised from, advised to] as YYYY-MM-DD.
 */
export function spilloverMonths(
  from: string,
  to: string,
): [string, string, string, string][] {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const months: [string, string, string, string][] = [];
  const y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7)) - 1;
  for (;;) {
    const start = day(new Date(Date.UTC(y, m, 1)));
    if (start > to) break;
    const end = day(new Date(Date.UTC(y, m + 1, 0)));
    months.push([
      start < from ? from : start,
      end > to ? to : end,
      day(new Date(Date.UTC(y, m - 1, 1))),
      day(new Date(Date.UTC(y, m, 0))),
    ]);
    m += 1;
  }
  return months;
}
/**
 * KPI sheet K18, Spillover admissions (owner decision 2026-11-19): converted advised leads admitted in
 * the window whose advice (consult date) was in the calendar month before the month of admission. A
 * window inside one month counts last month's advice admitted this month; a window across months
 * compares each admission with the month before its own. The admission is the one the app matches to
 * a converted lead everywhere (callCoverageSql): the patient's first HIS admission at the unit's
 * hospital within 90 days of the consult. Counted per lead, like Admitted from Advised, under the
 * lead's mapped department and doctor; a converted lead with no such admission found is not counted.
 */
function spilloverSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const months = spilloverMonths(filter.from, filter.to);
  const hospitals = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT ${bind(unit.captured)}::varchar loc,${bind(unit.admission)}::varchar adm`;
    })
    .join(" UNION ALL ");
  // "at" is reserved in Redshift, so the span columns are spelt out.
  const spans = months
    .map(
      (m) =>
        `SELECT ${["adm_from", "adm_to", "adv_from", "adv_to"].map((name, i) => `${bind(m[i])}::date ${name}`).join(",")}`,
    )
    .join(" UNION ALL ");
  const lo = bind(months[0]![2]),
    hi = bind(filter.to);
  return {
    values,
    sql: `${ctes},
 hospital AS (${hospitals}),
 spans AS (SELECT * FROM (${spans}) x),
 l AS (SELECT TRIM(l.uhid::varchar) uhid,l.cons_date::date d,LOWER(TRIM(l.location)) loc,${DEPARTMENT} department,${DOCTOR} doctor FROM leads l ${LEAD_JOIN} WHERE l.admission=1 AND l."admission converted"=1 AND l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date),
 a AS (SELECT l.uhid,l.d,l.loc,l.department,l.doctor,MIN(x.admissiondate::date) ad FROM l JOIN hospital h ON LOWER(h.loc)=l.loc JOIN care.admission_report x ON TRIM(x.registrationno::varchar)=l.uhid AND LOWER(TRIM(x.facility))=LOWER(h.adm) AND x.admissiondate::date BETWEEN l.d AND l.d+90 GROUP BY 1,2,3,4,5)
 SELECT a.department,a.doctor,COUNT(*) spillover FROM a JOIN spans s ON a.ad BETWEEN s.adm_from AND s.adm_to AND a.d BETWEEN s.adv_from AND s.adv_to GROUP BY 1,2 ORDER BY 1,2`,
  };
}

/** How a Conversion tab names its service in a note. */
const SERVICE_NAMES: Record<string, string> = {
  pet: "PET-CT",
  ct: "CT",
  mri: "MRI",
  usg: "USG",
  lab: "Lab",
  pharm: "Pharmacy",
  linac: "LINAC (Radiation Oncology)",
  opp: "OPP",
};
// Advice flags only: PS item 5 keeps billing-window conversion in the engine,
// so per-doctor conversion here is left null rather than read from CRM flags.
const SERVICE_FLAGS = [
  ["ct", "ctscan", "ct"],
  ["mri", "mri", "mri"],
  ["pet", "petct", "pet"],
  ["pharm", "pharmacy", "pharmacy"],
  ["lab", "lab", "lab"],
] as const;
function serviceSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, filter);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COALESCE(SUM(l.admission),0) opip,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted,${SERVICE_FLAGS.map(([id, flag]) => `COALESCE(SUM(l."${flag}"),0) ${id}`).join(",")} FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2 ORDER BY 1,2`,
  };
}
function procedureSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, filter);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT TRIM(servicename) service,COUNT(*) leads FROM leads WHERE admission=1 AND NULLIF(TRIM(servicename),'') IS NOT NULL AND cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 5`,
  };
}

/**
 * A service funnel's last stage, row for row what its list holds: leads advised for the service with a
 * bill for it inside the saved window. A unit with no billing feed can't show one, so base counts only
 * the advised leads of units that can, and the stage's share is of those.
 */
function serviceFulfilledSql(filter: DataFilter, inputs?: SavedInputs) {
  if (!filter.unitKeys.some((key) => UNIT_BY_KEY.get(key)!.master)) return null;
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const family = (key: string) =>
    (!filter.split && UNIT_BY_KEY.get(key)!.conversionInto) || key;
  const covered = serviceCoverage(
    filter.unitKeys.flatMap((key) => {
      const master = UNIT_BY_KEY.get(key)!.master;
      return master ? [{ unitKey: family(key), master }] : [];
    }),
    inputs,
    filter,
    bind,
  );
  const units = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT LOWER(${bind(unit.captured)}::varchar) loc,${bind(family(key))}::varchar unit_key,${unit.master ? 1 : 0} billed`;
    })
    .join(" UNION ALL ");
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT ${SERVICE_FLAGS.map(([id, flag, name]) => `SUM(CASE WHEN l."${flag}"=1 AND v.${name}=1 THEN 1 ELSE 0 END) ${id},SUM(CASE WHEN l."${flag}"=1 AND u.billed=1 THEN 1 ELSE 0 END) ${id}_base`).join(",")} FROM leads l JOIN (${units}) u ON u.loc=LOWER(TRIM(l.location)) LEFT JOIN (${covered}) v ON v.unit_key=u.unit_key AND v.r=TRIM(l.uhid::varchar) AND v.dt=l.cons_date::date WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date`,
  };
}

/**
 * Every Conversion tab's figures by department and doctor (Admission keeps its own reads): captured,
 * and per service advised, converted and the advised a billing feed can answer for. A billed service
 * converts on its own bill inside the saved window (serviceCoverage, with ultrasound and radiotherapy
 * added); OPP converts when the unit marks the procedure converted (D-06). Lead rows, as the funnel and
 * its patient lists count them. The usg and opp columns are not on the cards' summary table, so this
 * reads the lists' copy by name, as leadSourceSql does: the lists behind each figure read it too.
 */
function conversionServicesSql(filter: DataFilter, inputs?: SavedInputs) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const family = (key: string) =>
    (!filter.split && UNIT_BY_KEY.get(key)!.conversionInto) || key;
  const billing = filter.unitKeys.flatMap((key) => {
    const master = UNIT_BY_KEY.get(key)!.master;
    return master ? [{ unitKey: family(key), master }] : [];
  });
  const covered = billing.length
    ? serviceCoverage(billing, inputs, filter, bind, CONVERSION_BILLS)
    : null;
  const units = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT LOWER(${bind(unit.captured)}::varchar) loc,${bind(family(key))}::varchar unit_key,${unit.master ? 1 : 0} billed`;
    })
    .join(" UNION ALL ");
  const f = bind(filter.from),
    t = bind(filter.to);
  const columns = CONVERSION_SERVICES.map(({ id, advice, bill, marked }) => {
    const advised = advice("l.");
    const converted = bill
      ? covered
        ? `SUM(CASE WHEN ${advised} AND v.${bill}=1 THEN 1 ELSE 0 END)`
        : "NULL::int"
      : `SUM(CASE WHEN ${advised} AND ${marked!("l.")} THEN 1 ELSE 0 END)`;
    const base = bill
      ? `SUM(CASE WHEN ${advised} AND u.billed=1 THEN 1 ELSE 0 END)`
      : `SUM(CASE WHEN ${advised} THEN 1 ELSE 0 END)`;
    // OPP's second leakage tile: still not marked converted a week after advice.
    const aged = marked
      ? `,SUM(CASE WHEN ${advised} AND NOT COALESCE(${marked("l.")},false) AND current_date-l.cons_date::date>7 THEN 1 ELSE 0 END) ${id}_aged`
      : "";
    return `SUM(CASE WHEN ${advised} THEN 1 ELSE 0 END) ${id},${converted} ${id}_conv,${base} ${id}_base${aged}`;
  }).join(",");
  return {
    values,
    sql: `${ctes} SELECT u.unit_key,${DEPARTMENT} department,${DOCTOR} doctor,MAX(COALESCE(lu.linac_dept,0)) linac_dept,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,${columns} FROM leads l JOIN (${units}) u ON u.loc=LOWER(TRIM(l.location)) ${LEAD_JOIN} LEFT JOIN (${LINAC_DEPARTMENT_SELECT}) lu ON lu.doc_unit=LOWER(TRIM(l.doc_unit))${covered ? ` LEFT JOIN (${covered}) v ON v.unit_key=u.unit_key AND v.r=TRIM(l.uhid::varchar) AND v.dt=l.cons_date::date` : ""} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2,3 ORDER BY 1,2,3`.replaceAll(
      LIVE_LEADS,
      LIST_LEADS,
    ),
  };
}
/**
 * OPP's Top 5 Opportunities (spec D.9, OPEN-2 keyed on procedure): advised and marked-converted OPP
 * leads by the captured row's procedure (servicename), most advised first. A blank one is its own row.
 */
function oppProcedureSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, filter);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT COALESCE(NULLIF(TRIM(l.servicename),''),'(procedure not named)') proc_name,COUNT(*) advised,SUM(CASE WHEN l."opp converted"=1 THEN 1 ELSE 0 END) converted FROM leads l WHERE l."opp"=1 AND l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 50`.replaceAll(
      LIVE_LEADS,
      LIST_LEADS,
    ),
  };
}

/**
 * A combined unit that is not split by visit (Vizag: Health City and Ramnagar) shows as one row when
 * both members are in scope, as everywhere else (payload.ts pooledGroups). Its members' counts are
 * added under the pair's key before any rate is taken; a key outside such a pair is kept.
 */
export function pooledUnitKey(unitKeys: string[]) {
  return (key: string) => {
    const g = groupOfUnit(key);
    return g && !g.split && g.members.every((m) => unitKeys.includes(m.key))
      ? g.key
      : key;
  };
}
/** Rows summed by key columns; a count no member has stays null. */
export function poolRows(rows: Row[], keyCols: string[], pool: (k: string) => string): Row[] {
  const out = new Map<string, Row>();
  for (const r of rows) {
    const row: Row = { ...r, [keyCols[0]!]: pool(String(r[keyCols[0]!])) };
    const id = JSON.stringify(keyCols.map((c) => row[c]));
    const seen = out.get(id);
    if (!seen) {
      out.set(id, row);
      continue;
    }
    for (const [col, v] of Object.entries(row)) {
      if (keyCols.includes(col) || v == null) continue;
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      seen[col] = seen[col] == null ? n : Number(seen[col]) + n;
    }
  }
  return [...out.values()];
}
export function levelSelections(unitKeys: string[]): string[][] {
  const keys = canonicalUnits(unitKeys);
  const parents = keys.filter((k) => {
    const into = UNIT_BY_KEY.get(k)?.conversionInto;
    return !into || !keys.includes(into);
  });
  if (parents.length <= 1) return [keys];
  return parents.map((k) => [
    k,
    ...keys.filter((c) => UNIT_BY_KEY.get(c)?.conversionInto === k),
  ]);
}
/**
 * Home › Overview, unit × specialty: the department table's counts (matrixSql, the same joins and the
 * same rules) for the specialty lines only, per hospital and window, in one statement so a many-hospital
 * scope costs one read. A hospital is the unit its rows pool under: COPC is Banjara's when both are in
 * scope. The windows may overlap, so each is a row of win and a row counts once in every window.
 */
export function overviewSql(
  filter: DataFilter,
  windows: { key: string; from: string; to: string }[],
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const hospitals = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : key;
      return `SELECT ${bind(unit.doc)}::varchar doc_unit,${bind(unit.admission)}::varchar adm,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const win = windows
    .map(
      (w) =>
        `SELECT ${bind(w.key)}::varchar p,${bind(w.from)}::date f,${bind(w.to)}::date t`,
    )
    .join(" UNION ALL ");
  const lo = bind(windows.map((w) => w.from).sort()[0]),
    hi = bind(
      windows
        .map((w) => w.to)
        .sort()
        .at(-1),
    );
  const wanted = OVERVIEW_LINES.flatMap((l) => l.labels)
    .map((x) => bind(x))
    .map((x) => `${x}::varchar`)
    .join(",");
  const on = `LOWER(TRIM(${DEPARTMENT})) IN (${wanted})`;
  const admissions = filter.casemix === "All";
  return {
    values,
    sql: `${ctes},
 win AS (${win}),
 hospital AS (${hospitals}),
 ${MATCH_KEYS(lo, hi)},${companyCte(filter.payor)}
 b AS (SELECT s.fam,${DEPARTMENT} department,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND ${matchedVisit()} THEN o.registrationno END) "matched" FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} ${MATCH_JOIN} WHERE o.date::date BETWEEN ${lo}::date AND ${hi}::date AND ${on}${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`} GROUP BY 1,2,3),
 c AS (SELECT s.fam,${DEPARTMENT} department,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COUNT(CASE WHEN ${MAPPED_LEAD} AND ${capturedBeforeCutover("l.cons_date")} THEN l.uhid END) pre_matched,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l JOIN scope s ON s.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date AND ${on} GROUP BY 1,2,3),
 a AS (${
   admissions
     ? `SELECT h.fam,${DEPARTMENT} department,w.p,COUNT(*) his_adm FROM care.admission_report x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t LEFT JOIN visit_map m ON m.doc_unit=LOWER(TRIM(h.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' '))${companyJoin(filter.payor)} WHERE x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS' AND ${on}${companyWhere(filter.payor)} GROUP BY 1,2,3`
     : "SELECT NULL::varchar fam,NULL::varchar department,NULL::varchar p,0 his_adm WHERE 1=0"
 }),
 u AS (SELECT fam,department,p,billed,"matched",0 captured,0 advised,0 admitted,0 his_adm FROM b
  UNION ALL SELECT fam,department,p,0,pre_matched,captured,advised,admitted,0 FROM c
  UNION ALL SELECT fam,department,p,0,0,0,0,0,his_adm FROM a)
 SELECT fam,department,p,SUM(billed) billed,SUM("matched") "matched",SUM(captured) captured,SUM(advised) advised,SUM(admitted) admitted,${admissions ? "SUM(his_adm)" : "NULL::int"} his_adm FROM u GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}
/**
 * Home › Overview, prescription capture by hospital, each on its own OPD bills and captures (the bill's
 * payor group, as the Compliance card): Banjara Hills and COPC, which every other read pools, stand
 * apart. The windows are the trend's, in its two parts (overviewTrendWindows).
 */
export function ownCaptureSql(
  filter: DataFilter,
  unitKeys: string[],
  windows: { key: string; from: string; to: string }[],
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes({ ...filter, payorBasis: "bill" }, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const own = unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT ${bind(key)}::varchar unit_key,${bind(unit.opvisit)}::varchar op`;
    })
    .join(" UNION ALL ");
  const win = windows
    .map(
      (w) =>
        `SELECT ${bind(w.key)}::varchar p,${bind(w.from)}::date f,${bind(w.to)}::date t`,
    )
    .join(" UNION ALL ");
  const lo = bind(windows.map((w) => w.from).sort()[0]),
    hi = bind(
      windows
        .map((w) => w.to)
        .sort()
        .at(-1),
    );
  return {
    values,
    sql: `${ctes},
 own AS (${own}),
 win AS (${win}),
 ${MATCH_KEYS(lo, hi)},
 b AS (SELECT n.unit_key,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND ${matchedVisit()} THEN o.registrationno END) "matched" FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN own n ON n.op=s.op JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} ${MATCH_JOIN} WHERE o.date::date BETWEEN ${lo}::date AND ${hi}::date${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`} GROUP BY 1,2),
 c AS (SELECT n.unit_key,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COUNT(CASE WHEN ${MAPPED_LEAD} AND ${capturedBeforeCutover("l.cons_date")} THEN l.uhid END) pre_matched FROM leads l JOIN own n ON n.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date GROUP BY 1,2)
 SELECT b.unit_key,b.p,b.billed,b.matched+COALESCE(c.pre_matched,0) "matched",COALESCE(c.captured,0) captured FROM b LEFT JOIN c ON c.unit_key=b.unit_key AND c.p=b.p ORDER BY 1,2`,
  };
}
/**
 * Home › Overview, advice, conversion and OP to IP by hospital. Advised, admitted and captured are the
 * leads' (advice = advised ÷ captured, conversion = admitted ÷ advised, whatever the Base). With ER is
 * the cards' K20: HIS admissions (dialysis excluded) ÷ OPD billed. Both OP to IP figures count a hospital only from the first day it has OPD bills and
 * admissions: a feed that starts late in its first month (Bhubaneswar: admissions 7 Aug, OPD 29 Aug
 * 2026) otherwise reads over 100%. Without ER and without non-admitting specialties are the app's
 * own rules (owner decision 2026-12-02, replacing the CARE sheet's ER-number rule), on the engine's
 * headlineCtes: admissions (dialysis and OPP out) whose doctor is in an admitting specialty, ER-only
 * admissions left out for without ER (45 days, same UHID and department, admission advised), kept for
 * without non-admitting; both ÷ OPD billed less the non-admitting specialties (by the HIS doctor's
 * department, care.doc). Per hospital and trend window; COPC is Banjara's when both are in scope.
 */
export function overviewRatesSql(
  filter: DataFilter,
  windows: { key: string; from: string; to: string }[],
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const hospitals = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : key;
      return `SELECT ${bind(unit.admission)}::varchar adm,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const win = windows
    .map(
      (w) =>
        `SELECT ${bind(w.key)}::varchar p,${bind(w.from)}::date f,${bind(w.to)}::date t`,
    )
    .join(" UNION ALL ");
  const lo = bind(windows.map((w) => w.from).sort()[0]),
    hi = bind(
      windows
        .map((w) => w.to)
        .sort()
        .at(-1),
    );
  const out = SHEET_NON_ADMITTING.map((x) => `${bind(x)}::varchar`).join(",");
  const payor = filter.payor;
  // The start-day check (live) is applied after the rules, in a: admission_scope is read three times
  // and Redshift evaluates a CTE at every reference, so live there scans every OPD bill three times.
  // The app's OP to IP rules (engine headlineSql): the hospital's own captures for the ER lookback,
  // looked up under the hospital's (Banjara's for COPC) doctor mapping, as the engine's scope does.
  const hscope = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : key;
      return `SELECT ${bind(fam)}::varchar unit_key,LOWER(${bind(UNIT_BY_KEY.get(fam)!.doc)}::varchar) doc_unit,LOWER(${bind(unit.captured)}::varchar) loc,LOWER(${bind(unit.admission)}::varchar) adm`;
    })
    .join(" UNION ALL ");
  return {
    values,
    sql: `${ctes},
 win AS (${win}),
 hospital AS (${hospitals}),
 op_start AS (SELECT s.fam,MIN(o.d) d FROM (SELECT unitname,MIN(date::date) d FROM care.opvisit GROUP BY 1) o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) GROUP BY 1),
 adm_start AS (SELECT h.fam,MIN(x.d) d FROM (SELECT facility,MIN(admissiondate::date) d FROM care.admission_report GROUP BY 1) x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) GROUP BY 1),
 live AS (SELECT p.fam,CASE WHEN q.d>p.d THEN q.d ELSE p.d END d FROM op_start p JOIN adm_start q ON q.fam=p.fam),${
   payor === "All"
     ? ""
     : `
 ${COMPANY_TYPE},`
 }
 b AS (SELECT s.fam,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND LOWER(TRIM(${DEPARTMENT})) NOT IN (${out}) THEN o.registrationno END) admitting FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN live v ON v.fam=s.fam JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} WHERE o.date::date>=v.d AND o.date::date BETWEEN ${lo}::date AND ${hi}::date${payor === "All" ? "" : ` AND ${payorIs(payor, VISIT_PAYOR)}`} GROUP BY 1,2),
 hscope AS (${hscope}),
 ${headlineCtes(`SELECT h.unit_key,h.doc_unit,w.p period_id,x.registrationno,x.admissiondate,x.facility,x.admission_from,x.doctorname,x.speciality,x.ernumber FROM care.admission_report x JOIN hscope h ON LOWER(TRIM(x.facility))=h.adm JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t${payor === "All" ? "" : " LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname))"} WHERE x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS'${payor === "All" ? "" : ` AND ${payorIs(payor, "ct.t")}`}`, "hscope")},
 a AS (SELECT x.unit_key fam,x.period_id p,COUNT(*) his,COUNT(CASE WHEN x.eligible=1 THEN x.registrationno END) no_er,COUNT(CASE WHEN ${ADMITTING_ADMISSION} THEN x.registrationno END) admitting_er FROM headline_admissions x JOIN live v ON v.fam=x.unit_key WHERE x.admissiondate::date>=v.d GROUP BY 1,2),
 c AS (SELECT s.fam,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l JOIN scope s ON s.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date GROUP BY 1,2),
 u AS (SELECT fam,p,billed,admitting,NULL::bigint his,NULL::bigint no_er,NULL::bigint admitting_er,NULL::bigint captured,NULL::bigint advised,NULL::bigint admitted FROM b
  UNION ALL SELECT fam,p,NULL,NULL,his,no_er,admitting_er,NULL,NULL,NULL FROM a
  UNION ALL SELECT fam,p,NULL,NULL,NULL,NULL,NULL,captured,advised,admitted FROM c)
 SELECT fam,p,SUM(billed) billed,SUM(admitting) admitting,SUM(his) his,SUM(no_er) no_er,SUM(admitting_er) admitting_er,SUM(captured) captured,SUM(advised) advised,SUM(admitted) admitted FROM u GROUP BY 1,2 ORDER BY 1,2`,
  };
}
/**
 * Command Center's doctor drill-down (owner request 2026-12-07): a table row opens its specialties,
 * and a specialty its doctors. level.department unset: a row per department (care.doc bi_doc, the
 * department tables' name); set: a row per doctor (care.doc department_bi) of that one department.
 * Every row of the parent's statement gets exactly one key, "(unmapped)" included, so the rows add up
 * to the parent's counts.
 */
export type OverviewDrillLevel = { department?: string };
const drillLevel = (
  bind: (value: unknown) => string,
  level: OverviewDrillLevel,
) => ({
  key: level.department === undefined ? DEPARTMENT : DOCTOR,
  narrow:
    level.department === undefined
      ? ""
      : ` AND ${DEPARTMENT}=${bind(level.department)}::varchar`,
});
const drillWindows = (
  bind: (value: unknown) => string,
  windows: { key: string; from: string; to: string }[],
) => ({
  win: windows
    .map(
      (w) =>
        `SELECT ${bind(w.key)}::varchar p,${bind(w.from)}::date f,${bind(w.to)}::date t`,
    )
    .join(" UNION ALL "),
  lo: bind(windows.map((w) => w.from).sort()[0]),
  hi: bind(
    windows
      .map((w) => w.to)
      .sort()
      .at(-1),
  ),
});
/**
 * overviewRatesSql by department or doctor (k): the same joins, start day and rules, one more group
 * column. An admission's department and doctor are its admitting doctor's (care.doc op_doc, under the
 * hospital's mapping, as headline_admissions keys it); an OPD bill's its billing doctor's; a lead's its
 * consulting doctor's (octa_doc).
 */
export function overviewDrillRatesSql(
  filter: DataFilter,
  windows: { key: string; from: string; to: string }[],
  level: OverviewDrillLevel,
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const { key, narrow } = drillLevel(bind, level);
  const hospitals = filter.unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : unitKey;
      return `SELECT ${bind(unit.admission)}::varchar adm,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const { win, lo, hi } = drillWindows(bind, windows);
  const out = SHEET_NON_ADMITTING.map((x) => `${bind(x)}::varchar`).join(",");
  const payor = filter.payor;
  const hscope = filter.unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : unitKey;
      return `SELECT ${bind(fam)}::varchar unit_key,LOWER(${bind(UNIT_BY_KEY.get(fam)!.doc)}::varchar) doc_unit,LOWER(${bind(unit.captured)}::varchar) loc,LOWER(${bind(unit.admission)}::varchar) adm`;
    })
    .join(" UNION ALL ");
  return {
    values,
    sql: `${ctes},
 win AS (${win}),
 hospital AS (${hospitals}),
 op_start AS (SELECT s.fam,MIN(o.d) d FROM (SELECT unitname,MIN(date::date) d FROM care.opvisit GROUP BY 1) o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) GROUP BY 1),
 adm_start AS (SELECT h.fam,MIN(x.d) d FROM (SELECT facility,MIN(admissiondate::date) d FROM care.admission_report GROUP BY 1) x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) GROUP BY 1),
 live AS (SELECT p.fam,CASE WHEN q.d>p.d THEN q.d ELSE p.d END d FROM op_start p JOIN adm_start q ON q.fam=p.fam),${
   payor === "All"
     ? ""
     : `
 ${COMPANY_TYPE},`
 }
 b AS (SELECT s.fam,${key} k,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND LOWER(TRIM(${DEPARTMENT})) NOT IN (${out}) THEN o.registrationno END) admitting FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN live v ON v.fam=s.fam JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} WHERE o.date::date>=v.d AND o.date::date BETWEEN ${lo}::date AND ${hi}::date${payor === "All" ? "" : ` AND ${payorIs(payor, VISIT_PAYOR)}`}${narrow} GROUP BY 1,2,3),
 hscope AS (${hscope}),
 ${headlineCtes(`SELECT h.unit_key,h.doc_unit,w.p period_id,x.registrationno,x.admissiondate,x.facility,x.admission_from,x.doctorname,x.speciality,x.ernumber FROM care.admission_report x JOIN hscope h ON LOWER(TRIM(x.facility))=h.adm JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t${payor === "All" ? "" : " LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname))"} WHERE x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS'${payor === "All" ? "" : ` AND ${payorIs(payor, "ct.t")}`}`, "hscope")},
 a AS (SELECT x.unit_key fam,${key} k,x.period_id p,COUNT(*) his,COUNT(CASE WHEN x.eligible=1 THEN x.registrationno END) no_er,COUNT(CASE WHEN ${ADMITTING_ADMISSION} THEN x.registrationno END) admitting_er FROM headline_admissions x JOIN live v ON v.fam=x.unit_key LEFT JOIN visit_map m ON m.doc_unit=x.doc_unit AND m.k=LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' ')) WHERE x.admissiondate::date>=v.d${narrow} GROUP BY 1,2,3),
 c AS (SELECT s.fam,${key} k,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l JOIN scope s ON s.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date${narrow} GROUP BY 1,2,3),
 u AS (SELECT fam,k,p,billed,admitting,NULL::bigint his,NULL::bigint no_er,NULL::bigint admitting_er,NULL::bigint captured,NULL::bigint advised,NULL::bigint admitted FROM b
  UNION ALL SELECT fam,k,p,NULL,NULL,his,no_er,admitting_er,NULL,NULL,NULL FROM a
  UNION ALL SELECT fam,k,p,NULL,NULL,NULL,NULL,NULL,captured,advised,admitted FROM c)
 SELECT fam,k,p,SUM(billed) billed,SUM(admitting) admitting,SUM(his) his,SUM(no_er) no_er,SUM(admitting_er) admitting_er,SUM(captured) captured,SUM(advised) advised,SUM(admitted) admitted FROM u GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}
/**
 * Payor Wise Conversion (owner decision 2026-12-07, CTI_NONCTI workbook): the conversion funnel with
 * CTI and Non-CTI side by side, every count by its own payor, in one statement grouped by payor group
 * (g); All is CTI + Non-CTI, added up by the caller. A row per hospital (fam), or per department (k,
 * care.doc bi_doc) or doctor (k, care.doc department_bi) of one hospital's department, as Command
 * Center's drill-down (overviewDrillRatesSql: the same start day, ER rule and non-admitting list).
 * - billed, admitting: OPD bills (mapped doctors), the bill's payor (VISIT_PAYOR); admitting leaves out
 *   the non-admitting specialties.
 * - advised: advised leads by the lead's OPD bill payor (BILL_PAYOR, the Pipeline filter's rule).
 * - admitted: advised and converted leads by the admission payor on the lead, blank → OPD bill payor
 *   (cohort.ts ADMITTED_PAYOR). Never matched to HIS by UHID.
 * - his_all: every HIS admission (dialysis kept); his, no_er, admitting_er: the app's admission base
 *   (dialysis out) and its two OP to IP numerators, as the overview's. An admission's group is its
 *   company's type (COMPANY_TYPE), its department and doctor its admitting doctor's.
 * narrowTo: the page's Department and Doctor filters, by the same names, one or several of each.
 */
/** Each calendar month the dates touch, as windows keyed YYYY-MM, the first and last cut to the dates. */
export function monthWindows(from: string, to: string) {
  const out: { key: string; from: string; to: string }[] = [];
  let y = Number(from.slice(0, 4)),
    m = Number(from.slice(5, 7));
  for (let i = 0; i < 40; i++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (key > to.slice(0, 7)) break;
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push({
      key,
      from: key + "-01" < from ? from : key + "-01",
      to: last > to ? to : last,
    });
    if (m === 12) {
      m = 1;
      y++;
    } else m++;
  }
  return out;
}
export type PayorwiseLevel = { department?: string; byDepartment?: boolean };
export const PAYOR_GROUP_OF = (type: string) =>
  `CASE WHEN ${payorIs("CTI", type)} THEN 'CTI' ELSE 'Non-CTI' END`;
export function payorwiseSql(
  filter: DataFilter,
  windows: { key: string; from: string; to: string }[],
  level: PayorwiseLevel,
  narrowTo: { departments?: string[]; doctors?: string[] } = {},
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes({ ...filter, payor: "All" }, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const key =
    level.department !== undefined
      ? DOCTOR
      : level.byDepartment
        ? DEPARTMENT
        : "''::varchar";
  const narrow = [
    level.department !== undefined
      ? ` AND ${DEPARTMENT}=${bind(level.department)}::varchar`
      : "",
    // Several departments or doctors at once (owner 2026-12-08, as on the other pages).
    narrowTo.departments?.length
      ? ` AND ${DEPARTMENT} IN (${narrowTo.departments.map((d) => `${bind(d)}::varchar`).join(",")})`
      : "",
    narrowTo.doctors?.length
      ? ` AND ${DOCTOR} IN (${narrowTo.doctors.map((d) => `${bind(d)}::varchar`).join(",")})`
      : "",
  ].join("");
  const hospitals = filter.unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : unitKey;
      return `SELECT ${bind(unit.admission)}::varchar adm,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const { win, lo, hi } = drillWindows(bind, windows);
  const out = SHEET_NON_ADMITTING.map((x) => `${bind(x)}::varchar`).join(",");
  const hscope = filter.unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : unitKey;
      return `SELECT ${bind(fam)}::varchar unit_key,LOWER(${bind(UNIT_BY_KEY.get(fam)!.doc)}::varchar) doc_unit,LOWER(${bind(unit.captured)}::varchar) loc,LOWER(${bind(unit.admission)}::varchar) adm`;
    })
    .join(" UNION ALL ");
  const onLead = (expr: string) =>
    expr.replaceAll("c.admission_payor", "l.admission_payor");
  const admissionGroup = PAYOR_GROUP_OF("ct.t");
  const hisDoctor = `LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' '))`;
  return {
    values,
    sql: `${ctes},
 win AS (${win}),
 hospital AS (${hospitals}),
 op_start AS (SELECT s.fam,MIN(o.d) d FROM (SELECT unitname,MIN(date::date) d FROM care.opvisit GROUP BY 1) o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) GROUP BY 1),
 adm_start AS (SELECT h.fam,MIN(x.d) d FROM (SELECT facility,MIN(admissiondate::date) d FROM care.admission_report GROUP BY 1) x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) GROUP BY 1),
 live AS (SELECT p.fam,CASE WHEN q.d>p.d THEN q.d ELSE p.d END d FROM op_start p JOIN adm_start q ON q.fam=p.fam),
 ${COMPANY_TYPE},
 lead_visit AS (SELECT s.fam,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${VISIT_PAYOR})))=1 THEN MIN(${VISIT_PAYOR}) END t FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) WHERE o.date::date BETWEEN ${lo}::date AND ${hi}::date GROUP BY 1,2,3),
 b AS (SELECT s.fam,${key} k,w.p,${PAYOR_GROUP_OF(VISIT_PAYOR)} g,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND LOWER(TRIM(${DEPARTMENT})) NOT IN (${out}) THEN o.registrationno END) admitting FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN live v ON v.fam=s.fam JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} WHERE o.date::date>=v.d AND o.date::date BETWEEN ${lo}::date AND ${hi}::date${narrow} GROUP BY 1,2,3,4),
 hscope AS (${hscope}),
 ${headlineCtes(`SELECT h.unit_key,h.doc_unit,w.p period_id,x.registrationno,x.admissiondate,x.facility,x.admission_from,x.doctorname,x.speciality,x.ernumber,${admissionGroup} pg FROM care.admission_report x JOIN hscope h ON LOWER(TRIM(x.facility))=h.adm JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname)) WHERE x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS'`, "hscope")},
 a AS (SELECT x.unit_key fam,${key} k,x.period_id p,x.pg g,COUNT(*) his,COUNT(CASE WHEN x.eligible=1 THEN x.registrationno END) no_er,COUNT(CASE WHEN ${ADMITTING_ADMISSION} THEN x.registrationno END) admitting_er FROM headline_admissions x JOIN live v ON v.fam=x.unit_key LEFT JOIN visit_map m ON m.doc_unit=x.doc_unit AND m.k=${hisDoctor} WHERE x.admissiondate::date>=v.d${narrow} GROUP BY 1,2,3,4),
 ha AS (SELECT h.unit_key fam,${key} k,w.p,${admissionGroup} g,COUNT(*) his_all FROM care.admission_report x JOIN hscope h ON LOWER(TRIM(x.facility))=h.adm JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t JOIN live v ON v.fam=h.unit_key LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname)) LEFT JOIN visit_map m ON m.doc_unit=h.doc_unit AND m.k=${hisDoctor} WHERE x.admissiondate::date>=v.d AND x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date${narrow} GROUP BY 1,2,3,4),
 lg AS (SELECT s.fam,${key} k,w.p,${PAYOR_GROUP_OF(onLead(BILL_PAYOR))} ga,${PAYOR_GROUP_OF(onLead(ADMITTED_PAYOR))} gm,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l JOIN scope s ON s.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t LEFT JOIN lead_visit vp ON vp.fam=s.fam AND vp.r=TRIM(l.uhid::varchar) AND vp.dt=l.cons_date ${CENSUS_PAYOR_JOIN.replaceAll("c.uhid", "l.uhid")} ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date${narrow} GROUP BY 1,2,3,4,5),
 c AS (SELECT fam,k,p,CASE WHEN z.i=0 THEN ga ELSE gm END g,SUM(CASE WHEN z.i=0 THEN advised ELSE 0 END) advised,SUM(CASE WHEN z.i=1 THEN admitted ELSE 0 END) admitted FROM lg CROSS JOIN (SELECT 0 i UNION ALL SELECT 1 i) z GROUP BY 1,2,3,4),
 u AS (SELECT fam,k,p,g,billed,admitting,NULL::bigint his,NULL::bigint no_er,NULL::bigint admitting_er,NULL::bigint his_all,NULL::bigint advised,NULL::bigint admitted FROM b
  UNION ALL SELECT fam,k,p,g,NULL,NULL,his,no_er,admitting_er,NULL,NULL,NULL FROM a
  UNION ALL SELECT fam,k,p,g,NULL,NULL,NULL,NULL,NULL,his_all,NULL,NULL FROM ha
  UNION ALL SELECT fam,k,p,g,NULL,NULL,NULL,NULL,NULL,NULL,advised,admitted FROM c)
 SELECT fam,k,p,g,COALESCE(SUM(billed),0) billed,COALESCE(SUM(admitting),0) admitting,COALESCE(SUM(his),0) his,COALESCE(SUM(no_er),0) no_er,COALESCE(SUM(admitting_er),0) admitting_er,COALESCE(SUM(his_all),0) his_all,COALESCE(SUM(advised),0) advised,COALESCE(SUM(admitted),0) admitted FROM u GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,
  };
}
/** The page's five ratios and their counts (owner, 2026-12-07), one place for the server and its tests. */
export const PAYORWISE_COUNTS = [
  "billed",
  "advised",
  "admitted",
  "his_all",
  "his",
] as const;
export const PAYORWISE_RATES = [
  ["opipEr", "his", "billed"],
  ["opipAdmitting", "admitting_er", "admitting"],
  ["opipNoEr", "no_er", "admitting"],
  ["advice", "advised", "billed"],
  ["conversion", "admitted", "advised"],
] as const;
const PAYORWISE_SUMS = [
  "billed",
  "admitting",
  "his",
  "no_er",
  "admitting_er",
  "his_all",
  "advised",
  "admitted",
] as const;
export type PayorwiseCells = Record<string, [number | null, number | null, number | null]>;
/**
 * Rows of payorwiseSql (one window) as table rows: for each count and rate, [All, CTI, Non-CTI]. All is
 * CTI + Non-CTI; a rate is its counts added, then divided, never an average, and is not clamped (an
 * admitted-from-advised group can pass 100%, owner 2026-12-07). Under the COPC mask OPD billed is blank.
 */
export function payorwiseRows(
  rows: Row[],
  keyOf: (r: Row) => string,
  maskOpdVolume: boolean,
): { key: string; cells: PayorwiseCells }[] {
  const acc = new Map<string, Record<string, Record<string, number>>>();
  for (const r of rows) {
    const key = keyOf(r);
    const g = text(r, "g") === "CTI" ? "CTI" : "Non-CTI";
    const row = acc.get(key) ?? { All: {}, CTI: {}, "Non-CTI": {} };
    acc.set(key, row);
    for (const c of PAYORWISE_SUMS)
      for (const side of ["All", g])
        row[side]![c] = (row[side]![c] ?? 0) + (num(r, c) ?? 0);
  }
  return [...acc.entries()].map(([key, sides]) => {
    const triple = (f: (s: Record<string, number>) => number | null) =>
      (["All", "CTI", "Non-CTI"] as const).map((s) => f(sides[s]!)) as [
        number | null,
        number | null,
        number | null,
      ];
    const cells: PayorwiseCells = {};
    // Every count the rates are made of, so a trendline can add months up before dividing (QoQ).
    for (const c of PAYORWISE_SUMS)
      cells[c] = triple((s) =>
        (c === "billed" || c === "admitting") && maskOpdVolume
          ? null
          : (s[c] ?? 0),
      );
    for (const [name, n, d] of PAYORWISE_RATES)
      cells[name] = triple((s) => pct(s[n] ?? 0, s[d] ?? 0));
    return { key, cells };
  });
}
/**
 * ownCaptureSql by department or doctor (k). A key with captures before the cut-over but no bill keeps
 * its matched, so the rows add up to the hospital's matched and billed.
 */
export function overviewDrillCaptureSql(
  filter: DataFilter,
  unitKeys: string[],
  windows: { key: string; from: string; to: string }[],
  level: OverviewDrillLevel,
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes({ ...filter, payorBasis: "bill" }, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const { key, narrow } = drillLevel(bind, level);
  const own = unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      return `SELECT ${bind(unitKey)}::varchar unit_key,${bind(unit.opvisit)}::varchar op`;
    })
    .join(" UNION ALL ");
  const { win, lo, hi } = drillWindows(bind, windows);
  return {
    values,
    sql: `${ctes},
 own AS (${own}),
 win AS (${win}),
 ${MATCH_KEYS(lo, hi)},
 b AS (SELECT n.unit_key,${key} k,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND ${matchedVisit()} THEN o.registrationno END) "matched" FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN own n ON n.op=s.op JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} ${MATCH_JOIN} WHERE o.date::date BETWEEN ${lo}::date AND ${hi}::date${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`}${narrow} GROUP BY 1,2,3),
 c AS (SELECT n.unit_key,${key} k,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COUNT(CASE WHEN ${MAPPED_LEAD} AND ${capturedBeforeCutover("l.cons_date")} THEN l.uhid END) pre_matched FROM leads l JOIN own n ON n.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date${narrow} GROUP BY 1,2,3),
 u AS (SELECT unit_key,k,p,billed,"matched",0 captured FROM b
  UNION ALL SELECT unit_key,k,p,0,pre_matched,captured FROM c)
 SELECT unit_key,k,p,SUM(billed) billed,SUM("matched") "matched",SUM(captured) captured FROM u GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}
/**
 * overviewSql's specialty line by doctor: the same counts for one line's departments, a row per doctor,
 * so a line's doctors add up to its row in the CONGO table.
 */
export function overviewDoctorSql(
  filter: DataFilter,
  windows: { key: string; from: string; to: string }[],
  labels: readonly string[],
) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values, {
    from: windows.map((w) => w.from).sort()[0]!,
    to: windows
      .map((w) => w.to)
      .sort()
      .at(-1)!,
  });
  const hospitals = filter.unitKeys
    .map((unitKey) => {
      const unit = UNIT_BY_KEY.get(unitKey)!;
      const parent = unit.conversionInto;
      const fam = parent && filter.unitKeys.includes(parent) ? parent : unitKey;
      return `SELECT ${bind(unit.doc)}::varchar doc_unit,${bind(unit.admission)}::varchar adm,${bind(fam)}::varchar fam`;
    })
    .join(" UNION ALL ");
  const { win, lo, hi } = drillWindows(bind, windows);
  const wanted = labels.map((x) => `${bind(x)}::varchar`).join(",");
  const on = `LOWER(TRIM(${DEPARTMENT})) IN (${wanted})`;
  const admissions = filter.casemix === "All";
  return {
    values,
    sql: `${ctes},
 win AS (${win}),
 hospital AS (${hospitals}),
 ${MATCH_KEYS(lo, hi)},${companyCte(filter.payor)}
 b AS (SELECT s.fam,${DEPARTMENT} department,${DOCTOR} doctor,w.p,COUNT(CASE WHEN ${MAPPED_VISIT} THEN o.registrationno END) billed,COUNT(CASE WHEN ${MAPPED_VISIT} AND ${matchedVisit()} THEN o.registrationno END) "matched" FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) JOIN win w ON o.date::date BETWEEN w.f AND w.t ${VISIT_JOIN} ${MATCH_JOIN} WHERE o.date::date BETWEEN ${lo}::date AND ${hi}::date AND ${on}${filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, VISIT_PAYOR)}`} GROUP BY 1,2,3,4),
 c AS (SELECT s.fam,${DEPARTMENT} department,${DOCTOR} doctor,w.p,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COUNT(CASE WHEN ${MAPPED_LEAD} AND ${capturedBeforeCutover("l.cons_date")} THEN l.uhid END) pre_matched,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted FROM leads l JOIN scope s ON s.op=l.op JOIN win w ON l.cons_date::date BETWEEN w.f AND w.t ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${lo}::date AND ${hi}::date AND ${on} GROUP BY 1,2,3,4),
 a AS (${
   admissions
     ? `SELECT h.fam,${DEPARTMENT} department,${DOCTOR} doctor,w.p,COUNT(*) his_adm FROM care.admission_report x JOIN hospital h ON LOWER(TRIM(x.facility))=LOWER(h.adm) JOIN win w ON x.admissiondate::date BETWEEN w.f AND w.t LEFT JOIN visit_map m ON m.doc_unit=LOWER(TRIM(h.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' '))${companyJoin(filter.payor)} WHERE x.admissiondate::date BETWEEN ${lo}::date AND ${hi}::date AND COALESCE(UPPER(TRIM(x.admission_from)),'')<>'DIALYSIS' AND ${on}${companyWhere(filter.payor)} GROUP BY 1,2,3,4`
     : "SELECT NULL::varchar fam,NULL::varchar department,NULL::varchar doctor,NULL::varchar p,0 his_adm WHERE 1=0"
 }),
 u AS (SELECT fam,department,doctor,p,billed,"matched",0 captured,0 advised,0 admitted,0 his_adm FROM b
  UNION ALL SELECT fam,department,doctor,p,0,pre_matched,captured,advised,admitted,0 FROM c
  UNION ALL SELECT fam,department,doctor,p,0,0,0,0,0,his_adm FROM a)
 SELECT fam,department,doctor,p,SUM(billed) billed,SUM("matched") "matched",SUM(captured) captured,SUM(advised) advised,SUM(admitted) admitted,${admissions ? "SUM(his_adm)" : "NULL::int"} his_adm FROM u GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,
  };
}
/**
 * Insights, the organization's average advice: captured and advised by hospital and specialty, every
 * hospital, in the window. Only a specialty's pooled rate and the viewer's own hospitals' counts are
 * used; no other hospital's figure leaves the server.
 */
export function adviceAverageSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(
    {
      from: filter.from,
      to: filter.to,
      unitKeys: canonicalUnits(UNITS.map((u) => u.key)),
      payor: filter.payor,
      casemix: "All",
      base: "advised",
    },
    values,
    filter,
  );
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes}
 SELECT s.fam,${DEPARTMENT} department,COUNT(CASE WHEN ${MAPPED_LEAD} THEN l.uhid END) captured,COALESCE(SUM(l.admission),0) advised FROM leads l JOIN scope s ON s.op=l.op ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2 ORDER BY 1,2`,
  };
}
/**
 * The trend's windows: cur, lm (the same dates a month before), then m0..m11, the newest full month first.
 * Read in two parts, cur with lm and the months: the months' statement is one for every date picked in
 * a month, so a date nobody has read yet only costs its own few days.
 */
export function overviewTrendWindows(filter: { from: string; to: string }) {
  const month = filter.to.slice(0, 8) + "01";
  const windows = [
    { key: "cur", from: filter.from, to: filter.to },
    {
      key: "lm",
      from: shiftMonth(filter.from, -1),
      to: shiftMonth(filter.to, -1),
    },
  ];
  for (let i = 0; i < 12; i++) {
    const from = shiftMonth(month, -(i + 1), false);
    windows.push({
      key: "m" + i,
      from,
      to: overviewPriorMonth(shiftMonth(month, -i, false)).to,
    });
  }
  return windows;
}

/** A month to date: from its 1st to a day before its last. */
export function isMonthToDate(filter: { from: string; to: string }) {
  const end = new Date(`${filter.to.slice(0, 8)}01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return (
    filter.from === filter.to.slice(0, 8) + "01" &&
    filter.to < end.toISOString().slice(0, 10)
  );
}
/**
 * What the specialty table compares the picked dates with: the last full month, or, for a month to
 * date, the same dates a month before (LMTD, review 2026-12-02), so a part month is never set against
 * a whole one.
 */
export function overviewCompareWindow(filter: { from: string; to: string }) {
  return isMonthToDate(filter)
    ? { from: previousMonth(filter.from), to: previousMonth(filter.to) }
    : overviewPriorMonth(filter.to);
}
/** Previous month, same day-of-month, clamped; the Flash report's LMTD window. */
function previousMonth(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, end.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

const by = (rows: Row[], key: string) => {
  const groups = new Map<string, Row[]>();
  for (const row of rows)
    groups.set(text(row, key), [...(groups.get(text(row, key)) ?? []), row]);
  return groups;
};
const doctorKey = (row: Row) =>
  `${text(row, "department")}|${text(row, "doctor")}`;

const one = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/** Best in class needs a base: a doctor with a handful of captures can reach 100% by chance. */
export const BIC_MIN_CAPTURED = 20;
/**
 * The doctor with the highest advised share of his own captured prescriptions, among named doctors
 * with at least BIC_MIN_CAPTURED captured in the window. Ties go to the larger base, then the name.
 */
export function bestInClass(
  rows: Row[],
  advisedKey: string,
): { doctor: string; department: string; rate: number } | null {
  let best: {
    doctor: string;
    department: string;
    rate: number;
    base: number;
  } | null = null;
  for (const r of rows) {
    const base = num(r, "captured");
    const rate = pct(num(r, advisedKey), base);
    const doctor = text(r, "doctor");
    if (base === null || base < BIC_MIN_CAPTURED || rate === null) continue;
    if (doctor === "(unmapped)" || doctor === "(blank)") continue;
    if (
      !best ||
      rate > best.rate ||
      (rate === best.rate &&
        (base > best.base || (base === best.base && doctor < best.doctor)))
    )
      best = { doctor, department: text(r, "department"), rate, base };
  }
  return (
    best && {
      doctor: best.doctor,
      department: best.department,
      rate: best.rate,
    }
  );
}
type FocusTab = {
  metric: string;
  baseKey: string;
  outKey: string;
  base: string;
  short: string;
};
/**
 * Top 3 departments by unit points on offer against an approved target, each with
 * the two doctors carrying most of the gap. Only departments below target appear.
 */
function focusTab(rows: Row[], tab: FocusTab, target: number) {
  const bench = target * 100;
  const total = sum(rows, tab.baseKey);
  const gap = (rowBase: number, out: number) =>
    Math.max(0, Math.round(rowBase * target - out));
  return {
    metric: tab.metric,
    bench,
    unit: "%",
    base: tab.base,
    short: tab.short,
    note: "",
    now: one(pct(sum(rows, tab.outKey), total)),
    rows: total
      ? [...by(rows, "department")]
          .map(([dept, group]) => {
            const b = sum(group, tab.baseKey) ?? 0;
            const out = sum(group, tab.outKey) ?? 0;
            const gapN = gap(b, out);
            return {
              dept,
              val: one(pct(out, b)),
              base: b,
              share: one(pct(b, total)),
              gapN,
              pts: one(pct(gapN, total)),
              docs: group
                .map((r) => ({
                  name: text(r, "doctor"),
                  val: one(pct(num(r, tab.outKey), num(r, tab.baseKey))),
                  base: num(r, tab.baseKey) ?? 0,
                  gapN: gap(num(r, tab.baseKey) ?? 0, num(r, tab.outKey) ?? 0),
                }))
                .filter((d) => d.gapN > 0)
                .sort((a, b2) => b2.gapN - a.gapN)
                .slice(0, 2),
            };
          })
          .filter((row) => row.gapN > 0)
          .sort((a, b2) => (b2.pts ?? 0) - (a.pts ?? 0))
          .slice(0, 3)
      : [],
  };
}
/**
 * Compliance only: the other panels need SLM call coverage, which has no validated source.
 * Owner decision 2026-12-01: compliance is matched ÷ billed (billed rows with a capture on the recon
 * key), so a department's cap % never exceeds 100. capGaps rows: [department, share of billed,
 * cap %, billed, captured, matched]; captured stays for the captured column.
 */
function complianceDiag(current: Row[], prior: Row[], target: number) {
  const billedTotal = sum(current, "billed");
  const capturedTotal = sum(current, "captured");
  const matchedTotal = sum(current, "matched");
  return {
    metric: "Capture compliance",
    unit: "%",
    now: one(pct(matchedTotal, billedTotal)),
    prev: one(pct(sum(prior, "matched"), sum(prior, "billed"))),
    benchmark: one(target * 100),
    target: one(target * 100),
    billedTotal,
    capturedTotal,
    matchedTotal,
    capGaps: [...by(current, "department")]
      .map(([name, rows]) => {
        const billed = sum(rows, "billed") ?? 0;
        const captured = sum(rows, "captured") ?? 0;
        const matched = sum(rows, "matched") ?? 0;
        return [
          name,
          one(pct(billed, billedTotal)),
          one(pct(matched, billed)),
          billed,
          captured,
          matched,
        ] as const;
      })
      .filter((row) => row[3] > 0)
      .sort((a, b) => b[3] - a[3]),
  };
}

/**
 * maskOpdVolume: the selection holds COPC for conversion only; no OPD count may show.
 * targets: Admin-approved fractions; a missing one leaves its table unavailable.
 */
export type SectionOptions = {
  maskOpdVolume?: boolean;
  cardFilter?: CardFilter;
  /** Saved Settings values, not the viewer's: see saved-inputs.ts. */
  inputs?: SavedInputs;
  targets?: {
    compliance?: number | null;
    advised?: number | null;
    advisedToIp?: number | null;
  };
  /** Command Center's doctor drill-down: one table row's specialties or doctors (overview only). */
  overviewDrill?: OverviewDrill;
  /** Payor Wise Conversion: the dates' figures month by month, for its hero cards' trendline. */
  byMonth?: boolean;
};
/** Why a month-on-month column is blank on every row: no source, or a rule that withholds it. */
export const MOM_NO_SOURCE = {
  wayforward:
    "Not available: the tracker's way-forward cases are marked by hand outside CarePro, and no source field records them",
  revenue:
    "Admission revenue of the doctor's converted leads (the leads' admission revenue, ₹). Blank where none of them has revenue recorded: the source has left it empty on most leads since October 2026",
  remarks:
    "Open leads as on today by the challenge the SLM marked. Patient-level remarks are on the Pipeline page's lists",
  pipelinePct:
    "Open leads as on today ÷ the window's advised, as the SLM report reads it",
};
type OpenByDoctor = Map<
  string,
  {
    leads: number;
    value: number | null;
    challenges: (readonly [string, number])[];
  }
>;
/**
 * The Reports page's month-on-month grid, in the v21 tracker's 28 column positions (octa-app.js momFmt
 * formats by index; rates are fractions). Every figure is the Reports section's own read: the window's
 * department and doctor matrix (billed, captured, advised, admitted, HIS admissions, lost, revenue),
 * the open pipeline as on today, and the advised and admitted per calendar month (momSql).
 */
export function momGrid({
  current,
  months,
  open,
  to,
  maskOpdVolume,
  caseMix,
  valueNote,
}: {
  current: Row[];
  /** null: the monthly read failed, so the month cells are blank, never zero. */
  months: Row[] | null;
  open: OpenByDoctor;
  to: string;
  maskOpdVolume: boolean;
  /** A case mix filter narrows the leads but not OPD billed, so no rate divides one by the other. */
  caseMix: boolean;
  valueNote: string | null;
}) {
  const keys = monthKeysFor(to).slice(-MOM_MONTHS);
  const byMonth = new Map(
    (months ?? []).map((r) => [`${text(r, "ym")}|${doctorKey(r)}`, r]),
  );
  const ratio = (n: number | null, d: number | null) =>
    n === null || d === null || d === 0 ? null : n / d;
  const momHeaders = [
    "Department",
    "Doctor",
    ...keys.map((m) => m.label + " Adv-Adm"),
    "Selected range Adv-Adm Converted",
    "OPD Billed",
    "OPD Captured",
    "Compliance %",
    "Advised from Captured",
    "Advised %",
    "Admitted from Advised",
    "Admitted (HIS)",
    "OP To IP Conv %",
    "Pipeline",
    "Pipeline %",
    "Pipeline Value (Lacs)",
    "Lost Leads",
    "Lost %",
    "Wayforward cases",
    "Revenue",
    "Pipeline Remarks",
  ];
  const momData = current.map((r) => {
    const key = doctorKey(r);
    const billed = maskOpdVolume ? null : num(r, "billed");
    const captured = num(r, "captured");
    // Compliance % (owner decision 2026-12-01): billed rows with a capture ÷ billed, never above 100%.
    const matched = num(r, "matched");
    const advised = num(r, "advised");
    const admitted = num(r, "admitted");
    const hisAdm = num(r, "his_adm");
    const lost = num(r, "lost");
    const pipe = open.get(key);
    const pipeline = pipe?.leads ?? 0;
    const known = num(r, "revenue_known") ?? 0;
    const revenueL = num(r, "revenue_l");
    return [
      text(r, "department"),
      text(r, "doctor"),
      ...keys.map(({ key: ym }) => {
        if (!months) return null;
        // A doctor with no lead that month advised none: a read that succeeded says 0-0.
        const m = byMonth.get(`${ym}|${key}`);
        return `${m ? (num(m, "advised") ?? 0) : 0}-${m ? (num(m, "admitted") ?? 0) : 0}`;
      }),
      `${advised ?? 0}-${admitted ?? 0}`,
      billed,
      captured,
      caseMix ? null : ratio(matched, billed),
      advised,
      ratio(advised, captured),
      admitted,
      hisAdm,
      maskOpdVolume ? null : ratio(hisAdm, billed),
      pipeline,
      ratio(pipeline, advised),
      pipe
        ? pipe.value === null
          ? null
          : Math.round(pipe.value * 100) / 100
        : 0,
      lost,
      ratio(lost, advised),
      null,
      // ₹, as momFmt prints it; nothing converted is ₹0, converted with no revenue recorded is blank.
      admitted === 0
        ? 0
        : known && revenueL !== null
          ? Math.round(revenueL * 1e5)
          : null,
      pipe && pipe.leads
        ? pipe.challenges.map(([name, n]) => `${name}: ${n}`).join(" · ")
        : null,
    ];
  });
  const momNotes: Record<number, string> = {
    21: MOM_NO_SOURCE.pipelinePct,
    25: MOM_NO_SOURCE.wayforward,
    26: MOM_NO_SOURCE.revenue,
    27: MOM_NO_SOURCE.remarks,
    22:
      "ARPD × open leads as on today (KPI sheet K16)" +
      (valueNote ? `. ${valueNote}` : ""),
  };
  if (!months)
    keys.forEach((_, i) => {
      momNotes[2 + i] = "Not available: the monthly read failed";
    });
  if (maskOpdVolume)
    for (const i of [12, 14, 19])
      momNotes[i] = "OPD volume is not shown for this selection";
  else if (caseMix)
    momNotes[14] =
      "Not shown under a case mix filter: OPD billed has no case mix";
  if (caseMix)
    momNotes[18] = momNotes[19] =
      "Not shown under a case mix filter: HIS admissions have no case mix";
  return { momHeaders, momData, momNotes };
}

/**
 * Command Center's doctor drill-down (owner request 2026-12-07). Read only when a row is opened.
 * kpi: the Main KPIs table, one hospital row: part rates (advice, conversion, the three OP to IP rates)
 * or capture (the hospital's own OPD bills, COPC apart). No department: the hospital's departments;
 * a department: its doctors. congo: the CONGO table, one hospital's specialty line, by doctor.
 */
export type OverviewDrill = {
  /** payor: the Payor Wise Conversion table's row (section payorwise). */
  table: "kpi" | "congo" | "payor";
  hospital: string;
  part?: "rates" | "capture";
  line?: string;
  department?: string;
};
/** The units behind one table row. own: capture's rows, where COPC is a row of its own. */
export function overviewDrillUnits(
  unitKeys: string[],
  hospital: string,
  own: boolean,
) {
  const pool = pooledUnitKey(unitKeys);
  return unitKeys.filter((k) => {
    const parent = UNIT_BY_KEY.get(k)?.conversionInto;
    const fam = !own && parent && unitKeys.includes(parent) ? parent : k;
    return pool(fam) === hospital;
  });
}
const UNMAPPED_LAST = (a: { name: string; w: number }, b: { name: string; w: number }) =>
  Number(a.name === "(unmapped)") - Number(b.name === "(unmapped)") ||
  b.w - a.w ||
  a.name.localeCompare(b.name);
export async function overviewDrillPatch(
  read: (query: { sql: string; values: unknown[] }) => Promise<Row[] | null>,
  filter: DataFilter,
  drill: OverviewDrill,
  maskOpdVolume: boolean,
): Promise<{
  patch?: Record<string, unknown>;
  reason?: string;
  /** The first part's rows only: the rest ran out of time and is asked again (backfill, page). */
  partial?: boolean;
}> {
  const own = drill.table === "kpi" && drill.part === "capture";
  const unitKeys = overviewDrillUnits(filter.unitKeys, drill.hospital, own);
  if (!unitKeys.length)
    return { reason: "Not available: that hospital is not in this selection" };
  const scoped = { ...filter, unitKeys };
  const pool = pooledUnitKey(unitKeys);
  const head = { table: drill.table, hospital: drill.hospital };
  if (drill.table === "congo") {
    const line = OVERVIEW_LINES.find((l) => l.key === drill.line);
    if (!line) return { reason: "Not available: no such specialty line" };
    const gap = conversionGap(filter);
    if (gap) return { reason: gap };
    const windows = [
      { key: "prev", ...overviewCompareWindow(filter) },
      { key: "cur", from: filter.from, to: filter.to },
    ];
    const rows: Row[] = [];
    // One statement per window, as the table's own reads, so a date's statement is shared. The
    // picked dates first: if the comparison runs out of time, their rows still show.
    let partial = false;
    for (const w of [...windows].reverse()) {
      const got = await read(overviewDoctorSql(scoped, [w], line.labels));
      if (!got) {
        if (!rows.length) return { reason: FAILED };
        partial = true;
        break;
      }
      rows.push(...got);
    }
    // The same cells and the same COPC mask as the specialty row (sections overview).
    const cells = (r: Row) => [
      maskOpdVolume ? null : (num(r, "billed") ?? 0),
      maskOpdVolume ? null : (num(r, "captured") ?? 0),
      num(r, "advised") ?? 0,
      num(r, "admitted") ?? 0,
      num(r, "his_adm"),
      maskOpdVolume ? null : (num(r, "matched") ?? 0),
    ];
    return {
      ...(partial ? { partial } : {}),
      patch: {
        ...head,
        ...(partial ? { partial } : {}),
        line: line.key,
        windows,
        rows: poolRows(rows, ["fam", "doctor", "department", "p"], pool).map(
          (r) => [
            text(r, "doctor"),
            text(r, "department"),
            text(r, "p"),
            ...cells(r),
          ],
        ),
      },
    };
  }
  const level: OverviewDrillLevel =
    drill.department === undefined ? {} : { department: drill.department };
  const trend = overviewTrendWindows(filter);
  const parts = [trend.slice(0, 2), trend.slice(2)];
  const rows: Row[] = [];
  const copcKey = UNITS.find((u) => u.conversionInto)?.key;
  if (own && maskOpdVolume && copcKey && unitKeys.includes(copcKey))
    return { reason: "OPD volume is not shown for this selection" };
  if (!own) {
    const gap = conversionGap(filter);
    if (gap) return { reason: gap };
  }
  // The picked dates and last month's first, the 12 months second (overviewTrendWindows' parts): if
  // the months run out of time, the first part's rows still show and the rest is asked again.
  let partial = false;
  for (const part of parts) {
    const got = await read(
      own
        ? overviewDrillCaptureSql(scoped, unitKeys, part, level)
        : overviewDrillRatesSql(scoped, part, level),
    );
    if (!got) {
      if (!rows.length) return { reason: FAILED };
      partial = true;
      break;
    }
    rows.push(...got);
  }
  // Counts added (Vizag's two hospitals, then each window), then divided: never a mean of rates.
  const pooled = poolRows(rows, [own ? "unit_key" : "fam", "k", "p"], pool);
  const out = new Map<
    string,
    { name: string; w: number; rates: Record<string, Record<string, number | null>> }
  >();
  for (const r of pooled) {
    const name = text(r, "k"),
      p = text(r, "p");
    const row = out.get(name) ?? { name, w: 0, rates: {} };
    out.set(name, row);
    const put = (metric: string, v: number | null) =>
      ((row.rates[metric] ??= {})[p] = v);
    if (p === "cur") row.w = num(r, "billed") ?? 0;
    if (own) put("compliance", pct(num(r, "matched"), num(r, "billed")));
    else {
      put("advice", pct(num(r, "advised"), num(r, "captured")));
      put("conversion", pct(num(r, "admitted"), num(r, "advised")));
      put("opipEr", pct(num(r, "his"), num(r, "billed")));
      put("opipNoEr", pct(num(r, "no_er"), num(r, "admitting")));
      put("opipAdmitting", pct(num(r, "admitting_er"), num(r, "admitting")));
    }
  }
  // Rates only, as the table: no OPD volume leaves. Biggest OPD first, the unmapped row last.
  return {
    ...(partial ? { partial } : {}),
    patch: {
      ...head,
      ...(partial ? { partial } : {}),
      part: own ? "capture" : "rates",
      ...(level.department === undefined ? {} : { department: level.department }),
      rows: [...out.values()]
        .sort(UNMAPPED_LAST)
        .map(({ name, rates }) => ({ name, rates })),
    },
  };
}

export function createSectionLoader(source: AggregateSource) {
  return async (
    section: SectionPage,
    filter: DataFilter,
    {
      maskOpdVolume = false,
      targets = {},
      inputs,
      cardFilter,
      overviewDrill,
      byMonth,
    }: SectionOptions = {},
  ): Promise<SectionResult> => {
    // Statements group across units, so unit order changes nothing but the cache key.
    filter = { ...filter, unitKeys: canonicalUnits(filter.unitKeys) };
    const available: string[] = [];
    const unavailable: Record<string, string> = {};
    let cards: SectionResult["cards"];
    const finish = (patch: Record<string, unknown>): SectionResult => ({
      ...(cards ? { cards } : {}),
      ...(inputs && ["pipeline", "reports"].includes(section)
        ? { inputSources: inputSources(inputs, filter.unitKeys)! }
        : {}),
      schemaVersion: "v21.1",
      section,
      status: !Object.keys(unavailable).length
        ? "available"
        : available.length
          ? "partial"
          : "source_unavailable",
      patch,
      available,
      unavailable,
    });
    const blocked = (keys: string[], reason: string) => {
      for (const key of keys) unavailable[key] = reason;
      return finish({});
    };
    const tables: Record<SectionPage, string[]> = {
      compliance: [
        "complianceDepartments",
        "coordinators",
        "emrOctaSplit",
        "trendOctaShare",
        "trendCapNotBilled",
        "trendBilledNotCap",
      ],
      conversion: ["departmentTables"],
      advised: ["advisedDetail", "advisedProcedures"],
      pipeline: [
        "pipelineFocus",
        "pipelineAssignments",
        "pipelineEstimates",
        "pipelineChallenges",
      ],
      slm: ["slmReport", "slmCallCoverage", "slmConverted"],
      reports: ["reportsFlash", "reportsMom"],
      command: ["focus", "diagCompliance", "pipelineCaseMix"],
      overview: ["overviewSpecialties", "overviewRates", "overviewCapture"],
      insights: ["insightCompliance", "insightAdvice", "insightAdmission"],
      payorwise: ["payorwise"],
    };
    if (!["compliance", "command", "overview", "insights"].includes(section)) {
      const gap = conversionGap(filter);
      if (gap) return blocked(tables[section], gap);
    }
    // One failed statement only blanks the tables it feeds.
    const read = async ({
      sql,
      values,
    }: {
      sql: string;
      values: unknown[];
    }) => {
      try {
        return await source(sql, values);
      } catch {
        return null;
      }
    };
    const lostOpBase = filter.casemix !== "All";
    const caseMixPatch = async () => {
      const row = (await read(caseMixSql(filter)))?.[0];
      if (!row) {
        unavailable.pipelineCaseMix = FAILED;
        return {};
      }
      available.push("pipelineCaseMix");
      return {
        caseMix: {
          surgical: { leads: num(row, "surgical") },
          medical: { leads: num(row, "medical") },
          neverCalled: { leads: num(row, "never_called") },
        },
      };
    };
    const NO_TARGET = "No approved target";
    if (section === "overview" && overviewDrill) {
      const drilled = await overviewDrillPatch(
        read,
        filter,
        overviewDrill,
        maskOpdVolume,
      );
      if (drilled.reason) unavailable.overviewDrill = drilled.reason;
      else available.push("overviewDrill");
      // Rows for the first part only: the page shows them and asks again for the rest.
      if (drilled.partial) unavailable.overviewDrillTrend = FAILED;
      return finish(drilled.patch ? { overviewDrill: drilled.patch } : {});
    }
    if (section === "overview") {
      // Home › Overview's two tables (owner request 2026-11-23). Every read runs for the picked dates
      // first, then for the full months, whose statements every date in the month shares.
      const gap = conversionGap(filter);
      const patch: Record<string, unknown> = {};
      const trend = overviewTrendWindows(filter);
      const parts = [trend.slice(0, 2), trend.slice(2)];
      const windows = [
        { key: "prev", ...overviewCompareWindow(filter) },
        { key: "cur", from: filter.from, to: filter.to },
      ];
      const rows: Record<"specialties" | "rates" | "capture", Row[]> = {
        specialties: [],
        rates: [],
        capture: [],
      };
      const failed = new Set<string>();
      const take = async (
        name: keyof typeof rows,
        query: { sql: string; values: unknown[] },
      ) => {
        const got = await read(query);
        if (got) rows[name].push(...got);
        else failed.add(name);
      };
      for (const [i, part] of parts.entries()) {
        if (!gap) {
          await take("specialties", overviewSql(filter, [windows[1 - i]!]));
          await take("rates", overviewRatesSql(filter, part));
        }
        await take("capture", ownCaptureSql(filter, filter.unitKeys, part));
      }
      const done = (name: string, table: string) => {
        if (failed.has(name)) unavailable[table] = FAILED;
        else available.push(table);
      };
      if (gap) {
        unavailable.overviewSpecialties = gap;
        unavailable.overviewRates = gap;
      } else {
        done("specialties", "overviewSpecialties");
        done("rates", "overviewRates");
      }
      done("capture", "overviewCapture");
      // Vizag's two hospitals are one row here, as on every other list (owner decision 2026-12-03).
      const pool = pooledUnitKey(filter.unitKeys);
      rows.rates = poolRows(rows.rates, ["fam", "p"], pool);
      rows.capture = poolRows(rows.capture, ["unit_key", "p"], pool);
      rows.specialties = poolRows(
        rows.specialties,
        ["fam", "department", "p"],
        pool,
      );
      // Half of the comparison is no comparison: the specialty table needs both windows.
      if (!gap && !failed.has("specialties")) {
        // Under the COPC mask no OPD volume shows, as on the level pages: billed and captured.
        // matched, last: the billed rows with a capture, Capture %'s numerator (owner, 2026-12-01).
        const cells = (r: Row) => [
          maskOpdVolume ? null : (num(r, "billed") ?? 0),
          maskOpdVolume ? null : (num(r, "captured") ?? 0),
          num(r, "advised") ?? 0,
          num(r, "admitted") ?? 0,
          num(r, "his_adm"),
          maskOpdVolume ? null : (num(r, "matched") ?? 0),
        ];
        patch.specialties = {
          windows,
          units: [
            ...new Map(
              levelSelections(filter.unitKeys).map((keys) => {
                const key = pool(keys[0]!);
                const label =
                  key === keys[0]
                    ? UNIT_BY_KEY.get(key)!.label
                    : groupOfUnit(keys[0]!)!.label;
                return [key, { key, label }] as const;
              }),
            ).values(),
          ],
          lines: OVERVIEW_LINES.map(({ key, label, group, by }) => ({
            key,
            label,
            group,
            by,
          })),
          rows: rows.specialties.flatMap((r) => {
            const department = text(r, "department");
            const line = overviewLineOf(department);
            return line
              ? [[text(r, "fam"), line, department, text(r, "p"), ...cells(r)]]
              : [];
          }),
        };
      }
      // Rates only: no OPD volume leaves in this table. Nothing to divide, or no row at all, is no
      // figure, never 0%. A part that failed leaves its own columns out and the reason is given.
      const rates: Record<
        string,
        Record<string, Record<string, number | null>>
      > = {};
      const put = (metric: string, unit: string, p: string, v: number | null) =>
        (((rates[metric] ??= {})[unit] ??= {})[p] = v);
      for (const r of rows.rates) {
        const fam = text(r, "fam"),
          p = text(r, "p");
        put("advice", fam, p, pct(num(r, "advised"), num(r, "captured")));
        put("conversion", fam, p, pct(num(r, "admitted"), num(r, "advised")));
        put("opipEr", fam, p, pct(num(r, "his"), num(r, "billed")));
        put("opipNoEr", fam, p, pct(num(r, "no_er"), num(r, "admitting")));
        put(
          "opipAdmitting",
          fam,
          p,
          pct(num(r, "admitting_er"), num(r, "admitting")),
        );
      }
      const copcKey = UNITS.find((u) => u.conversionInto)?.key;
      for (const r of rows.capture) {
        const key = text(r, "unit_key");
        // The COPC mask: the viewer holds only Banjara's OPD volume.
        if (!(maskOpdVolume && key === copcKey))
          put(
            "compliance",
            key,
            text(r, "p"),
            // Owner decision 2026-12-01: billed rows with a capture ÷ billed.
            pct(num(r, "matched"), num(r, "billed")),
          );
      }
      if (Object.keys(rates).length) patch.rates = rates;
      return finish({ overview: patch });
    }
    if (section === "payorwise") {
      // Payor Wise Conversion (owner decision 2026-12-07): All, CTI and Non-CTI side by side. Without a
      // drill, a row per hospital (the hero cards are their total); with one, a hospital's departments,
      // or a department's doctors. The page's Department and Doctor filters narrow every count.
      const gap = conversionGap(filter);
      if (gap) return blocked(["payorwise"], gap);
      const drill = overviewDrill?.table === "payor" ? overviewDrill : undefined;
      const unitKeys = drill
        ? overviewDrillUnits(filter.unitKeys, drill.hospital, false)
        : filter.unitKeys;
      if (!unitKeys.length)
        return blocked(
          ["payorwise"],
          "Not available: that hospital is not in this selection",
        );
      const scoped = { ...filter, unitKeys, payor: "All" as const };
      const level: PayorwiseLevel = drill
        ? drill.department === undefined
          ? { byDepartment: true }
          : { department: drill.department }
        : {};
      // The hero cards' trendline (owner 2026-12-08): one window per calendar month of the dates, the
      // first and last cut to them; the client asks for whole past months, so they are read once a day.
      const windows = byMonth
        ? monthWindows(filter.from, filter.to)
        : [{ key: "cur", from: filter.from, to: filter.to }];
      if (byMonth && (windows.length > 13 || drill))
        return blocked(["payorwise"], "Not available: too many months");
      const rows = await read(
        payorwiseSql(
          scoped,
          windows,
          level,
          {
            departments: cardFilter?.departments?.length
              ? cardFilter.departments
              : cardFilter?.department
                ? [cardFilter.department]
                : [],
            doctors: cardFilter?.doctors?.length
              ? cardFilter.doctors
              : cardFilter?.doctor
                ? [cardFilter.doctor]
                : [],
          },
        ),
      );
      if (!rows) return blocked(["payorwise"], FAILED);
      available.push("payorwise");
      const pool = pooledUnitKey(unitKeys);
      const units = [
        ...new Map(
          levelSelections(unitKeys).map((keys) => {
            const key = pool(keys[0]!);
            const label =
              key === keys[0]
                ? UNIT_BY_KEY.get(key)!.label
                : groupOfUnit(keys[0]!)!.label;
            return [key, label] as const;
          }),
        ),
      ];
      const labelOf = new Map(units);
      if (byMonth) {
        const byKey = new Map(
          payorwiseRows(rows, (r) => text(r, "p"), maskOpdVolume).map((m) => [
            m.key,
            m.cells,
          ]),
        );
        return finish({
          payorwise: {
            level: "month",
            // A month with no row (before the hospital's feeds begin) has no figure, never 0.
            months: windows.map((w) => ({
              key: w.key,
              cells: byKey.get(w.key) ?? null,
            })),
          },
        });
      }
      const table = payorwiseRows(
        rows,
        (r) => (drill ? text(r, "k") : pool(text(r, "fam"))),
        maskOpdVolume,
      );
      const total = payorwiseRows(rows, () => "total", maskOpdVolume)[0];
      return finish({
        payorwise: {
          ...(drill
            ? {
                hospital: drill.hospital,
                ...(drill.department === undefined
                  ? {}
                  : { department: drill.department }),
              }
            : {}),
          level: drill
            ? drill.department === undefined
              ? "department"
              : "doctor"
            : "unit",
          rows: table
            .map(({ key, cells }) => ({
              key,
              name: drill ? key : (labelOf.get(key) ?? key),
              cells,
            }))
            .sort(
              (a, b) =>
                Number(a.name === "(unmapped)") -
                  Number(b.name === "(unmapped)") ||
                (b.cells.advised![0] ?? 0) - (a.cells.advised![0] ?? 0) ||
                a.name.localeCompare(b.name),
            ),
          ...(total ? { total: total.cells } : {}),
        },
      });
    }
    if (section === "insights") {
      // Insights: top 3 specialties by compliance, advice and admission (review meeting 2026-11-25).
      const gap = conversionGap(filter);
      const insights: Record<string, unknown> = {};
      const count = (rows: Row[], base: string, out: string): InsightCount[] =>
        rows.map((r) => ({
          dept: text(r, "department"),
          doctor: text(r, "doctor"),
          base: num(r, base) ?? 0,
          out: num(r, out) ?? 0,
        }));
      const target = (
        approved: number | null | undefined,
        benchmark: number,
      ) => ({
        value: typeof approved === "number" ? approved : benchmark,
        approved: typeof approved === "number",
      });
      const goal = {
        compliance: target(targets.compliance, INSIGHT_BENCHMARK.compliance),
        admission: target(targets.advisedToIp, INSIGHT_BENCHMARK.admission),
      };
      const rows = await read(
        matrixSql({ ...filter, payorBasis: "bill" }, filter.from, filter.to),
      );
      const leads =
        filter.payor === "All" || !rows
          ? rows
          : await read(matrixSql(filter, filter.from, filter.to));
      const econRows = gap ? null : await read(deptEconSql(filter, inputs));
      const econ = econRows ? deptEconomics(econRows) : {};
      const rate = (list: InsightCount[]) => {
        const base = list.reduce((n, r) => n + r.base, 0);
        return pct(
          list.reduce((n, r) => n + r.out, 0),
          base,
        );
      };
      if (maskOpdVolume)
        unavailable.insightCompliance =
          "OPD volume is not shown for this selection";
      else if (!rows) unavailable.insightCompliance = FAILED;
      else {
        // Owner decision 2026-12-01: billed rows with a capture ÷ billed, never above 100%.
        const list = count(rows, "billed", "matched");
        insights.compliance = {
          now: rate(list),
          target: goal.compliance.value * 100,
          approved: goal.compliance.approved,
          rows: complianceInsight(list, goal.compliance.value, econ),
        };
        available.push("insightCompliance");
      }
      const organization = gap ? null : await read(adviceAverageSql(filter));
      if (gap) unavailable.insightAdvice = gap;
      else if (!leads || !organization) unavailable.insightAdvice = FAILED;
      else {
        const list = count(leads, "captured", "advised");
        insights.advice = {
          now: rate(list),
          rows: adviceInsight(
            list,
            organization.map((r) => ({
              unit: text(r, "fam"),
              dept: text(r, "department"),
              captured: num(r, "captured") ?? 0,
              advised: num(r, "advised") ?? 0,
            })),
            filter.unitKeys,
            econ,
          ),
        };
        available.push("insightAdvice");
      }
      const surgical = gap
        ? null
        : await read(
            matrixSql(
              { ...filter, casemix: "Surgical" },
              filter.from,
              filter.to,
            ),
          );
      if (gap) unavailable.insightAdmission = gap;
      else if (!surgical) unavailable.insightAdmission = FAILED;
      else {
        const list = count(surgical, "advised", "admitted");
        insights.admission = {
          now: rate(list),
          target: goal.admission.value * 100,
          approved: goal.admission.approved,
          rows: admissionInsight(list, goal.admission.value),
        };
        available.push("insightAdmission");
      }
      return finish({ insights });
    }
    if (section === "command") {
      const gap = conversionGap(filter);
      const current = await read(matrixSql(filter, filter.from, filter.to));
      const prior = await read(
        matrixSql(filter, previousMonth(filter.from), previousMonth(filter.to)),
      );
      const focus: Record<string, unknown> = {};
      const tabs: [string, number | null | undefined, FocusTab, boolean][] = [
        [
          "compliance",
          targets.compliance,
          {
            metric: "Compliance",
            baseKey: "billed",
            // Owner decision 2026-12-01: billed rows with a capture, so no department reads over 100%.
            outKey: "matched",
            base: "OPD Billed",
            short: "prescriptions",
          },
          !maskOpdVolume,
        ],
        [
          "admission",
          targets.advisedToIp,
          {
            metric: "Admission",
            baseKey: "advised",
            outKey: "admitted",
            base: "Advised",
            short: "admissions",
          },
          !gap,
        ],
        [
          "advise",
          targets.advised,
          {
            metric: "Advise",
            baseKey: "captured",
            outKey: "advised",
            base: "OPD Captured",
            short: "advices",
          },
          !gap,
        ],
      ];
      if (current)
        for (const [key, target, tab, allowed] of tabs)
          if (allowed && typeof target === "number")
            focus[key] = focusTab(current, tab, target);
      if (Object.keys(focus).length) available.push("focus");
      else unavailable.focus = current ? NO_TARGET : FAILED;
      const diag: Record<string, unknown> = {};
      if (
        current &&
        prior &&
        typeof targets.compliance === "number" &&
        !maskOpdVolume
      ) {
        diag.compliance = complianceDiag(current, prior, targets.compliance);
        available.push("diagCompliance", "diag");
      } else unavailable.diagCompliance = current && prior ? NO_TARGET : FAILED;
      const pipeline = gap ? {} : await caseMixPatch();
      // The capture-gap opportunity: the window's compliance by department, priced on 90 days of
      // OPD, advised and conversion rates and ARPD. No OPD volume may show under the COPC mask.
      let deptEcon: Record<string, DeptEcon> = {};
      let compliance: Record<string, unknown> = {};
      if (maskOpdVolume || gap)
        unavailable.deptEcon =
          gap ?? "OPD volume is not shown for this selection";
      else {
        const econ = await read(deptEconSql(filter, inputs));
        if (econ && current) {
          deptEcon = deptEconomics(econ);
          compliance = {
            // [name, billed, captured, emr, matched]: compliance is matched ÷ billed.
            depts: [...by(current, "department")].map(([name, rows]) => [
              name,
              sum(rows, "billed"),
              sum(rows, "captured"),
              sum(rows, "emr"),
              sum(rows, "matched"),
            ]),
            deptDoctors: Object.fromEntries(
              [...by(current, "department")].map(([name, rows]) => [
                name,
                rows.map((r) => [
                  text(r, "doctor"),
                  num(r, "billed"),
                  num(r, "captured"),
                  num(r, "emr"),
                  num(r, "matched"),
                ]),
              ]),
            ),
          };
          available.push("deptEcon");
        } else unavailable.deptEcon = FAILED;
      }
      return finish({
        focus,
        diag,
        deptEcon,
        ...(Object.keys(deptEcon).length
          ? {
              deptEconWindow: {
                from: daysBefore(filter.to, OPPORTUNITY_DAYS - 1),
                to: filter.to,
                days: OPPORTUNITY_DAYS,
              },
            }
          : {}),
        db: { pipeline, compliance },
      });
    }
    if (section === "compliance") {
      // Captures split by their bill's payor here, as OPD billed is (owner decision).
      const billBasis: DataFilter = { ...filter, payorBasis: "bill" };
      const matrix = await read(
        matrixSql(billBasis, billBasis.from, billBasis.to),
      );
      const coordinators = await read(coordinatorSql(billBasis));
      const compliance: Record<string, unknown> = {};
      if (matrix) {
        const departments = [...by(matrix, "department")];
        // [name, billed, captured, emr, matched]. Owner decision 2026-12-01: compliance is matched ÷
        // billed, the billed rows with a capture on the recon key, so it never exceeds 100%.
        compliance.depts = departments.map(([name, rows]) => [
          name,
          sum(rows, "billed"),
          sum(rows, "captured"),
          sum(rows, "emr"),
          sum(rows, "matched"),
        ]);
        compliance.deptDoctors = Object.fromEntries(
          departments.map(([name, rows]) => [
            name,
            rows.map((r) => [
              text(r, "doctor"),
              num(r, "billed"),
              num(r, "captured"),
              num(r, "emr"),
              num(r, "matched"),
            ]),
          ]),
        );
        const captured = sum(matrix, "captured");
        const emr = sum(matrix, "emr");
        compliance.emrOctaSplit = {
          octa: captured === null || emr === null ? null : captured - emr,
          emr,
        };
        available.push("complianceDepartments", "emrOctaSplit");
      } else
        unavailable.complianceDepartments = unavailable.emrOctaSplit = FAILED;
      if (coordinators && matrix) {
        const billed = new Map(
          matrix.map((r) => [doctorKey(r), num(r, "billed")]),
        );
        compliance.coordinators = coordinators.map((r) => [
          text(r, "coordinator"),
          text(r, "department"),
          text(r, "doctor"),
          billed.get(doctorKey(r)) ?? null,
          num(r, "captured"),
        ]);
        available.push("coordinators");
      } else unavailable.coordinators = FAILED;
      // Monthly trends: one statement each, so a failure blanks only its own chart.
      const months = monthKeysFor(filter.to);
      const monthly = (
        rows: Row[] | null,
        value: (row: Row) => number | null,
      ) => {
        if (!rows) return null;
        const byMonth = new Map(rows.map((r) => [text(r, "ym"), r]));
        // A month with nothing to count has no row: no figure, not a zero.
        return months.map(({ key }) => {
          const row = byMonth.get(key);
          return row && (num(row, "base") ?? 0) > 0 ? value(row) : null;
        });
      };
      const trend: Record<string, unknown> = {};
      const captures = await read(reconTrendSql(billBasis, "capNotBilled"));
      // OCTA's share of the month's captures (the Captured card's doctors, as the split card).
      const octaShare = monthly(captures, (r) =>
        round1(
          pct(
            num(r, "captured") === null || num(r, "emr") === null
              ? null
              : num(r, "captured")! - num(r, "emr")!,
            num(r, "captured"),
          ),
        ),
      );
      const capNotBilled = monthly(captures, (r) => num(r, "n"));
      if (octaShare && capNotBilled) {
        trend.octaShare = octaShare;
        trend.capNotBilled = capNotBilled;
        available.push("trendOctaShare", "trendCapNotBilled");
      } else
        unavailable.trendOctaShare = unavailable.trendCapNotBilled = FAILED;
      // A billed visit has no case mix, and a COPC-for-conversion selection may show no OPD count.
      const bncBlocked = maskOpdVolume
        ? "OPD volume is not shown for this selection"
        : filter.casemix !== "All"
          ? "billed visits carry no case mix; set Case mix to All"
          : null;
      const billedNotCap = bncBlocked
        ? null
        : monthly(await read(reconTrendSql(filter, "billedNotCap")), (r) =>
            num(r, "n"),
          );
      if (billedNotCap) {
        trend.billedNotCap = billedNotCap;
        available.push("trendBilledNotCap");
      } else unavailable.trendBilledNotCap = bncBlocked ?? FAILED;
      compliance.trend = trend;
      if (cardFilter && matrix) {
        // A coordinator's captures come from their own rows; the doctors they captured for bring the OPD.
        const byCoordinator = cardFilter.coordinator
          ? (coordinators ?? []).filter((r) => matches(r, cardFilter))
          : null;
        const doctors = byCoordinator
          ? new Set(byCoordinator.map(doctorKey))
          : null;
        const rows = matrix.filter((r) =>
          doctors
            ? doctors.has(doctorKey(r))
            : matches(r, { ...cardFilter, coordinator: undefined }),
        );
        const billed = total(rows, "billed");
        const captured = byCoordinator
          ? total(byCoordinator, "captured")
          : total(rows, "captured");
        // Owner decision 2026-12-01: rate = matched ÷ billed. A capture carries no bill's coordinator,
        // so under a coordinator it is the billed rows of the doctors they captured for that match.
        const matched = total(rows, "matched");
        const emr = byCoordinator ? null : total(rows, "emr");
        cards = {
          billed,
          captured,
          matched,
          rate: round1(pct(matched, billed)),
          emr,
          octa: emr === null || captured === null ? null : captured - emr,
        };
      }
      const diag: Record<string, unknown> = {};
      if (typeof targets.compliance === "number" && matrix) {
        // Last month on the same basis as this month's matrix: captures by the bill's payor.
        const prior = await read(
          matrixSql(
            billBasis,
            previousMonth(billBasis.from),
            previousMonth(billBasis.to),
          ),
        );
        if (prior) {
          diag.compliance = complianceDiag(matrix, prior, targets.compliance);
          available.push("diagCompliance", "diag");
        } else unavailable.diagCompliance = FAILED;
      } else unavailable.diagCompliance = matrix ? NO_TARGET : FAILED;
      return finish({ db: { compliance }, diag });
    }
    if (section === "conversion") {
      const matrix = await read(matrixSql(filter, filter.from, filter.to));
      if (!matrix) return blocked(tables.conversion, FAILED);
      available.push("departmentTables");
      const pipeline = await caseMixPatch();
      // The Lead Source chart left the page (review 2026-12-02), so its read is no longer made here.
      // The pipeline for the picked dates, with its CTI split and doctors: a failure blanks only those.
      const period = await read(periodPipelineSql(filter, inputs));
      if (period) available.push("periodPipeline");
      else unavailable.periodPipeline = FAILED;
      // Every lead lost as on today, for the Lost card (review 2026-12-03); a failure blanks only it.
      const lostToDate = await read(lostToDateSql(filter, inputs));
      if (lostToDate) available.push("lostToDate");
      else unavailable.lostToDate = FAILED;
      // OP to IP's three variants by department; a failure blanks only the two without-figures.
      // HIS admissions have no case mix, so under one there is nothing to read (as the matrix's).
      const opipRows =
        filter.casemix === "All"
          ? await read(headlineDepartmentSql(filter))
          : null;
      if (opipRows) available.push("opipVariants");
      else unavailable.opipVariants = FAILED;
      const opipOf = new Map(
        (opipRows ?? []).map((r) => [text(r, "department"), r] as const),
      );
      // K18: a failure here blanks only the Spillover column.
      const spill = await read(spilloverSql(filter));
      if (spill) available.push("spillover");
      else unavailable.spillover = FAILED;
      const spillOf = (department: string, doctor?: string) =>
        spill
          ? spill
              .filter(
                (r) =>
                  text(r, "department") === department &&
                  (doctor === undefined || text(r, "doctor") === doctor),
              )
              .reduce((n, r) => n + (num(r, "spillover") ?? 0), 0)
          : null;
      if (cardFilter) {
        const rows = matrix.filter((r) => matches(r, cardFilter));
        const billed =
          lostOpBase || maskOpdVolume ? null : total(rows, "billed");
        const captured = total(rows, "captured");
        // Compliance (owner decision 2026-12-01): billed rows with a capture ÷ billed.
        const matched = billed === null ? null : total(rows, "matched");
        const advised = total(rows, "advised");
        const admitted = total(rows, "admitted");
        const lost = total(rows, "lost");
        // The rows' own HIS admissions (blank under a case mix: no admission field narrows by it).
        const hisAdm = total(rows, "his_adm");
        const periodRows = period
          ? period.filter((r) => matches(r, cardFilter))
          : null;
        cards = {
          billed,
          captured,
          matched,
          capPct: round1(pct(matched, billed)),
          advised,
          advPct: round1(pct(advised, captured)),
          admitted,
          convPct: round1(pct(admitted, advised)),
          lost,
          lostPct: round1(pct(lost, advised)),
          // The picked dates' pipeline: their advised leads still open, in the pipeline's cohort
          // (cohort.pipelineLead; from 1 Dec 2026 advised − converted − lost of the same rows).
          periodPipeline: periodRows ? total(periodRows, "open_leads") : null,
          periodPipelineValueL: periodRows
            ? pricedValue(periodRows, PERIOD_OPEN).valueL
            : null,
          lostValueL: periodRows
            ? pricedValue(periodRows, PERIOD_LOST).valueL
            : null,
          ...pipelineCards(
            await read(pipelineCubeSql(filter, inputs)),
            cardFilter,
          ),
          // KPI sheet K19 and K20 from the same department and doctor rows as the table.
          hisAdm,
          opip: round1(pct(hisAdm, billed)),
          // The card is billed revenue (discharge report); the rows hold only their leads' revenue.
          revenue: null,
          spillover: spill
            ? total(
                spill.filter((r) => matches(r, cardFilter)),
                "spillover",
              )
            : null,
        };
      }
      // Pipeline columns of the department table, from the read the Pipeline card counts.
      const cube = await read(pipelineCubeSql(filter, inputs));
      const pipelineByDept = new Map<
        string,
        { leads: number; valueL: number | null }
      >();
      for (const [dept, rows] of cube ? by(cube, "department") : [])
        pipelineByDept.set(dept, {
          leads: rows.reduce((n, r) => n + (num(r, "leads") ?? 0), 0),
          valueL: pricedValue(rows).valueL,
        });
      // The Total row's value: every priced lead, the unpriced ones named (K16).
      const pipelineValue = cube ? pricedValue(cube) : null;
      // Revenue (₹ lakhs) of a department's converted leads; none billed yet is no figure, not zero.
      const revenueOf = (rows: Row[], admitted: number | null) => {
        if (admitted === null) return null;
        if (admitted === 0) return 0;
        if (!(sum(rows, "revenue_known") ?? 0)) return null;
        return rows.reduce((n, r) => n + (num(r, "revenue_l") ?? 0), 0);
      };
      // Same row shape conversionDoctorList reads, plus lost, its share and spillover (K18).
      const deptDoctors = Object.fromEntries(
        [...by(matrix, "department")].map(([name, rows]) => [
          name,
          rows.map((r) => {
            const billed =
              lostOpBase || maskOpdVolume ? null : num(r, "billed");
            return [
              text(r, "doctor"),
              billed,
              num(r, "his_adm"),
              pct(num(r, "his_adm"), billed),
              num(r, "captured"),
              // Compliance % (owner decision 2026-12-01): billed rows with a capture ÷ billed.
              pct(num(r, "matched"), billed),
              num(r, "advised"),
              pct(num(r, "advised"), num(r, "captured")),
              num(r, "admitted"),
              pct(num(r, "admitted"), num(r, "advised")),
              num(r, "lost"),
              pct(num(r, "lost"), num(r, "advised")),
              spillOf(name, text(r, "doctor")),
            ];
          }),
        ]),
      );
      // OP to IP's variants for one department's rows (review 2026-12-02): overall is HIS admissions ÷
      // billed; K21's without ER and the admitting-specialty one with ER only for an admitting department.
      const opipVariants = (
        dept: string,
        billed: number | null,
        hisAdm: number | null,
      ) => {
        const r = opipOf.get(dept);
        const admitting = k21Admitting(dept);
        return {
          overall: pct(hisAdm, billed),
          noEr:
            !opipRows || !admitting
              ? null
              : pct(r ? (num(r, "headline_admitted") ?? 0) : 0, billed),
          admitting:
            !opipRows || !admitting
              ? null
              : pct(r ? (num(r, "admitting_admitted") ?? 0) : 0, billed),
        };
      };
      // The selection's own: the admitting departments' admissions over their billed.
      const admittingRows = matrix.filter((r) =>
        k21Admitting(text(r, "department")),
      );
      const admittingBilled =
        lostOpBase || maskOpdVolume ? null : sum(admittingRows, "billed");
      const opipTotals = opipRows
        ? {
            noEr: pct(
              opipRows
                .filter((r) => k21Admitting(text(r, "department")))
                .reduce((n, r) => n + (num(r, "headline_admitted") ?? 0), 0),
              admittingBilled,
            ),
            admitting: pct(
              opipRows
                .filter((r) => k21Admitting(text(r, "department")))
                .reduce((n, r) => n + (num(r, "admitting_admitted") ?? 0), 0),
              admittingBilled,
            ),
          }
        : { noEr: null, admitting: null };
      return finish({
        db: {
          pipeline,
          conversion: {
            deptDoctors,
            // Rows of [department, doctor, payor group, open leads, their ₹ L, unpriced, lost, ₹ L, unpriced].
            periodPipeline: period ? periodPipelinePatch(period) : null,
            // Rows of [department, doctor, lost leads, their ₹ L or null].
            lostToDate: lostToDate
              ? lostToDate.map((r) => [
                  text(r, "department"),
                  text(r, "doctor"),
                  num(r, "lost_leads") ?? 0,
                  num(r, "lost_value_l"),
                ])
              : null,
            opipVariants: {
              available: !!opipRows,
              ...opipTotals,
              depts: Object.fromEntries(
                [...by(matrix, "department")].map(([name, rows]) => {
                  const billed =
                    lostOpBase || maskOpdVolume ? null : sum(rows, "billed");
                  return [
                    name,
                    opipVariants(name, billed, sum(rows, "his_adm")),
                  ];
                }),
              ),
            },
            pipelineValue: pipelineValue && {
              valueL: pipelineValue.valueL,
              note: pipelineValue.note,
            },
            // K18 for the whole selection: every spillover row, mapped to a department or not.
            spillover: spill ? (total(spill, "spillover") ?? 0) : null,
            // The static payload's ten columns, now with billed, HIS admissions and OP to IP filled.
            cardiologyDoctors: (deptDoctors.Cardiology ?? []).map((row) =>
              row.slice(0, 10),
            ),
            depts: [...by(matrix, "department")].map(([name, rows]) => {
              const billed =
                lostOpBase || maskOpdVolume ? null : sum(rows, "billed");
              const captured = sum(rows, "captured");
              const matched = sum(rows, "matched");
              const advised = sum(rows, "advised");
              const admitted = sum(rows, "admitted");
              const lost = sum(rows, "lost");
              const hisAdm = sum(rows, "his_adm");
              const open = pipelineByDept.get(name);
              return [
                name,
                billed,
                hisAdm,
                // KPI sheet K20 by department: HIS admissions ÷ OPD billed.
                pct(hisAdm, billed),
                revenueOf(rows, admitted),
                captured,
                // Compliance % (owner decision 2026-12-01): billed rows with a capture ÷ billed.
                pct(matched, billed),
                advised,
                pct(advised, captured),
                admitted,
                pct(admitted, advised),
                lost,
                pct(lost, advised),
                // As on today, as the Pipeline card: the department's open advised leads.
                cube ? (open?.leads ?? 0) : null,
                cube ? pct(open?.leads ?? 0, advised) : null,
                // No open lead is ₹0; open leads with no ARPD at all are no figure ("No ARPD").
                cube ? (open ? open.valueL : 0) : null,
                // KPI sheet K18: last month's advice admitted this month (spilloverSql).
                spillOf(name),
              ];
            }),
          },
        },
      });
    }
    if (section === "advised") {
      const rows = await read(serviceSql(filter));
      const procedures = await read(procedureSql(filter));
      // Every Conversion tab's own read. Should it fail, the five billed services keep the older
      // reads below (advice from the summary, bills as a total), and USG, LINAC and OPP say so.
      const serviceRows = rows
        ? await read(conversionServicesSql(filter, inputs))
        : null;
      // No billing feed in the selection is no source, not a failed read: no statement to run.
      const fulfilledRead =
        rows && !serviceRows ? serviceFulfilledSql(filter, inputs) : null;
      const fulfilled = fulfilledRead
        ? ((await read(fulfilledRead))?.[0] ?? null)
        : null;
      const oppProcedures = serviceRows
        ? await read(oppProcedureSql(filter))
        : null;
      const detail: Record<string, unknown> = {};
      if (rows) {
        const captured = sum(rows, "captured");
        const breakup = (share: number | null) => ({
          title: "Advised share of captured",
          centerLbl: "Advised",
          aLbl: "Advised",
          aVal: share === null ? null : Number(share.toFixed(1)),
          bLbl: "Not advised",
          bVal: share === null ? null : Number((100 - share).toFixed(1)),
          bestLbl: "BIC",
          bestVal: null,
          bestName: FAILED,
        });
        const row = (
          id: string,
          label: string,
          done: string | null,
          stage: {
            fulfilled: number | null;
            fulfilledBase?: number | null;
            fulfilledReason?: string;
          },
        ) => {
          const advised = sum(rows, id);
          const share = pct(advised, captured);
          const best = bestInClass(rows, id);
          const deptBest = new Map(
            [...by(rows, "department")].map(([dept, group]) => [
              dept,
              bestInClass(group, id),
            ]),
          );
          detail[id] = {
            fulfilledLabel: label,
            funnel: { captured, advised, ...stage },
            // Columns 6 and 8: the department's best in class, as a rate and a doctor's name.
            deptDoc: rows.map((r) => {
              const bic = deptBest.get(text(r, "department"));
              return [
                text(r, "department"),
                text(r, "doctor"),
                num(r, "captured"),
                num(r, id),
                pct(num(r, id), num(r, "captured")),
                done ? pct(num(r, done), num(r, id)) : null,
                bic ? round1(bic.rate) : null,
                done ? num(r, done) : null,
                bic?.doctor ?? null,
              ];
            }),
            breakup: {
              ...breakup(share),
              bestLbl: `BIC (doctors with ${BIC_MIN_CAPTURED}+ captured)`,
              bestVal: best ? round1(best.rate) : null,
              bestName: best
                ? `${best.doctor} (${best.department})`
                : `Not available: no doctor has ${BIC_MIN_CAPTURED} or more captured`,
            },
            status: "available",
          };
        };
        row("opip", "Admitted", "admitted", {
          fulfilled: sum(rows, "admitted"),
        });
        if (serviceRows) {
          // Department and doctor rows pooled across units; each unit keeps its own note below.
          const pooled = new Map<string, Row>();
          for (const r of serviceRows) {
            const key = JSON.stringify([
              text(r, "department"),
              text(r, "doctor"),
            ]);
            const prior = pooled.get(key);
            if (!prior) pooled.set(key, { ...r });
            else
              for (const k of Object.keys(r))
                if (!["unit_key", "department", "doctor"].includes(k))
                  prior[k] =
                    num(prior, k) === null || num(r, k) === null
                      ? null
                      : num(prior, k)! + num(r, k)!;
          }
          const docRows = [...pooled.values()];
          const servicesCaptured = sum(serviceRows, "captured");
          const unitRows = by(serviceRows, "unit_key");
          for (const { id, bill } of CONVERSION_SERVICES) {
            const advised = sum(serviceRows, id);
            const converted = sum(serviceRows, `${id}_conv`);
            const base = sum(serviceRows, `${id}_base`);
            // Per unit: no LINAC department, no advice at all, or (OPP) never marked converted.
            const notes: string[] = [];
            const label = (key: string) => UNIT_BY_KEY.get(key)?.label ?? key;
            const owners = [
              ...new Set(
                filter.unitKeys.map(
                  (key) =>
                    (!filter.split && UNIT_BY_KEY.get(key)!.conversionInto) ||
                    key,
                ),
              ),
            ].filter((key) => filter.unitKeys.includes(key));
            const silent: string[] = [];
            const noLinac: string[] = [];
            const unmarked: string[] = [];
            for (const key of owners) {
              const own = unitRows.get(key) ?? [];
              const unitAdvised = own.length ? sum(own, id) : 0;
              if (id === "linac" && !own.some((r) => num(r, "linac_dept")))
                noLinac.push(label(key));
              else if (!unitAdvised) silent.push(label(key));
              else if (id === "opp" && !sum(own, `${id}_conv`))
                unmarked.push(label(key));
            }
            if (noLinac.length)
              notes.push(`Unit has no LINAC: ${noLinac.join(", ")}.`);
            if (silent.length)
              notes.push(
                `No ${SERVICE_NAMES[id]} advice captured in these dates at ${silent.join(", ")}.`,
              );
            if (unmarked.length)
              notes.push(
                `No OPP conversion marked by ${unmarked.join(", ")}: OPP counts only when the unit marks the procedure converted after advice.`,
              );
            const share = pct(advised, servicesCaptured);
            detail[id] = {
              fulfilledLabel: bill ? "Billed" : "Converted",
              funnel: {
                captured: servicesCaptured,
                advised,
                fulfilled: converted,
                fulfilledBase: base,
                ...(id === "opp"
                  ? { agedOver7: sum(serviceRows, "opp_aged") }
                  : {}),
                ...(bill &&
                !filter.unitKeys.some((k) => UNIT_BY_KEY.get(k)!.master)
                  ? { fulfilledReason: "No billing source for this unit" }
                  : {}),
              },
              // [dept, doctor, captured, advised, advised %, converted % of base, BIC, converted, base].
              // Every doctor, as for Admission: a page filter's captured needs the ones not advised too.
              deptDoc: docRows.map((r) => [
                text(r, "department"),
                text(r, "doctor"),
                num(r, "captured"),
                num(r, id),
                pct(num(r, id), num(r, "captured")),
                pct(num(r, `${id}_conv`), num(r, `${id}_base`)),
                null,
                num(r, `${id}_conv`),
                num(r, `${id}_base`),
              ]),
              breakup: breakup(share),
              unitNotes: notes,
              status: "available",
            };
          }
          if (oppProcedures)
            (detail.opp as Record<string, unknown>).procedures =
              oppProcedures.map((r) => [
                text(r, "proc_name"),
                num(r, "advised"),
                num(r, "converted"),
              ]);
          available.push("conversionServices");
        } else {
          for (const [id] of SERVICE_FLAGS)
            row(id, "Billed", null, {
              fulfilled: fulfilled ? num(fulfilled, id) : null,
              fulfilledBase: fulfilled ? num(fulfilled, `${id}_base`) : null,
              ...(rows && !fulfilledRead
                ? { fulfilledReason: "No billing source for this unit" }
                : {}),
            });
          unavailable.conversionServices = FAILED;
        }
        available.push("advisedDetail");
      } else unavailable.advisedDetail = FAILED;
      if (procedures && rows) {
        (detail.opip as Record<string, unknown>).topProc = procedures.map(
          (r) => [text(r, "service"), "Advised leads", num(r, "leads")],
        );
        available.push("advisedProcedures");
      } else unavailable.advisedProcedures = FAILED;
      return finish({ advised: { detail } });
    }
    if (section === "pipeline") {
      // The page's own read first: the tables below it only back other pages' filters and lists.
      const focus = await read(pipelineFocusSql(filter, inputs));
      const rows = await read(pipelineSql(filter, inputs));
      const cube = await read(pipelineCubeSql(filter, inputs));
      const pipeline: Record<string, unknown> = await caseMixPatch();
      // The page's period pipeline is its own funnel read (pipelineFocus); the Conversion page's
      // periodPipelineSql is read only by the Conversion section.
      if (focus) {
        pipeline.focus = pipelineFocusPatch(focus);
        available.push("pipelineFocus");
      } else unavailable.pipelineFocus = FAILED;
      // Null, not empty: a failed read must not read as a filter that matched nothing.
      pipeline.cube = cube
        ? cube.map((r) => [
            text(r, "slm"),
            text(r, "department"),
            text(r, "doctor"),
            text(r, "challenge"),
            text(r, "band"),
            num(r, "leads"),
            num(r, "value_l"),
            num(r, "age_days"),
            num(r, "estimate_yes"),
          ])
        : null;
      if (rows) {
        const leads = sum(rows, "leads");
        // Shares of the priced total: a row with no ARPD keeps a blank value and share (K16).
        const priced = pricedValue(rows);
        const yes = sum(rows, "estimate_yes");
        pipeline.slmRows = rows.map((r) => [
          text(r, "slm"),
          text(r, "department"),
          text(r, "doctor"),
          num(r, "leads"),
          pct(num(r, "leads"), leads),
          num(r, "value_l"),
          pct(num(r, "value_l"), priced.valueL),
          num(r, "avg_age"),
          // Open leads in this row with no ARPD, for its "No ARPD" mark.
          num(r, "unpriced"),
        ]);
        pipeline.valueNote = priced.note;
        pipeline.estimate = {
          yes,
          no: leads === null || yes === null ? null : leads - yes,
        };
        // Every stale pocket, most valuable first; "Stale & valuable" shows the top 5.
        pipeline.staleBySlm = rows
          .filter((r) => (num(r, "stale") ?? 0) > 0)
          .sort(
            (a, b) =>
              (num(b, "stale_value_l") ?? -1) -
                (num(a, "stale_value_l") ?? -1) ||
              (num(b, "stale") ?? 0) - (num(a, "stale") ?? 0),
          )
          .map((r) => [
            text(r, "slm"),
            text(r, "doctor"),
            text(r, "department"),
            num(r, "stale"),
            num(r, "stale_value_l"),
            num(r, "stale_avg_age"),
          ]);
        pipeline.staleHot = (pipeline.staleBySlm as unknown[]).slice(0, 5);
        available.push("pipelineAssignments", "pipelineEstimates");
      } else
        unavailable.pipelineAssignments = unavailable.pipelineEstimates =
          FAILED;
      if (cardFilter) {
        // Every open lead the filter keeps, as the unfiltered card counts them (owner decision 2026-12-02).
        const kept = cube?.filter((r) => matches(r, cardFilter));
        const open = pipelineCards(kept ?? null, {});
        const leads = open.pipeline;
        const band = (...names: string[]) =>
          kept
            ? (sum(
                kept.filter((r) => names.includes(text(r, "band"))),
                "leads",
              ) ?? 0)
            : null;
        const stale = band("14", "15-30", "31-60", "61-89");
        const yes = kept ? (sum(kept, "estimate_yes") ?? 0) : null;
        const days = kept ? (sum(kept, "age_days") ?? 0) : null;
        cards = {
          leads,
          valueL: open.pipelineValueL,
          // Open leads the value leaves out, their department having no ARPD.
          valueUnpriced: open.valueUnpriced,
          avgAge: days === null || !leads ? null : round1(days / leads),
          stale,
          stalePct: pct(stale, leads),
          over1mo: band("31-60", "61-89"),
          estimateYes: yes,
          estimateNo: yes === null || leads === null ? null : leads - yes,
        };
      }
      if (cube) {
        pipeline.challenges = [...by(cube, "challenge")]
          .map(([name, group]) => [name, sum(group, "leads")] as const)
          .sort(
            (a, b) => (b[1] ?? 0) - (a[1] ?? 0) || a[0].localeCompare(b[0]),
          );
        available.push("pipelineChallenges");
      } else unavailable.pipelineChallenges = FAILED;
      return finish({ db: { pipeline } });
    }
    if (section === "slm") {
      const rows = await read(slmSql(filter, inputs));
      if (!rows) return blocked(tables.slm, FAILED);
      available.push("slmReport");
      // The call-centre feed is its own statement: a failure there blanks only its two tables.
      const coverage = await read(callCoverageSql(filter));
      let calls: Record<string, unknown> = {};
      if (coverage) {
        available.push("slmCallCoverage", "slmConverted");
        const months = monthKeysFor(filter.to);
        const byMonth = new Map(coverage.map((r) => [text(r, "ym"), r]));
        // A month with no advised lead has no row, and shows as unavailable rather than 0.
        const series = (key: string) =>
          months.map(({ key: m }) => {
            const row = byMonth.get(m);
            return row ? num(row, key) : null;
          });
        // As the SLM PBIP: each status's share of the leads being worked that month
        // (completed + not attempted + attempted, not completed), not of every advised lead.
        const worked = (row: Record<string, unknown>) => {
          const parts = ["done", "never", "attempted"].map((k) => num(row, k));
          return parts.some((n) => n === null)
            ? null
            : (parts as number[]).reduce((a, b) => a + b, 0);
        };
        const share = (key: string) =>
          months.map(({ key: m }) => {
            const row = byMonth.get(m);
            return row ? pct(num(row, key), worked(row)) : null;
          });
        const labels = months.map((m) => m.label);
        const callsOnInorganic = sum(coverage, "calls_on_inorganic_window");
        const inorganicWindow = sum(coverage, "inorganic_window");
        calls = {
          callCoverage: {
            labels,
            done: series("done"),
            donePct: share("done"),
            notAttempted: series("never"),
            naPct: share("never"),
            attemptedNC: series("attempted"),
            ancPct: share("attempted"),
          },
          converted: {
            labels,
            inorganic: series("inorganic"),
            organic: months.map(({ key: m }) => {
              const row = byMonth.get(m);
              const all = row ? num(row, "converted") : null;
              const inorganic = row ? num(row, "inorganic") : null;
              return all === null || inorganic === null
                ? null
                : all - inorganic;
            }),
            // KPI sheet K38: the follow-up calls made before admission on the window's inorganic
            // conversions (a call completed before admission), per such conversion (1 dp).
            fuPerConv:
              callsOnInorganic === null || !inorganicWindow
                ? null
                : Math.round((callsOnInorganic / inorganicWindow) * 10) / 10,
          },
        };
      } else unavailable.slmCallCoverage = unavailable.slmConverted = FAILED;
      if (cardFilter) {
        const kept = rows.filter((r) => matches(r, cardFilter));
        const captured = total(kept, "captured");
        const advised = total(kept, "advised");
        const won = total(kept, "won");
        const lost = total(kept, "lost");
        const open = pipelineCards(
          await read(pipelineCubeSql(filter, inputs)),
          cardFilter,
        );
        cards = {
          captured,
          advised,
          advPct: round1(pct(advised, captured)),
          won,
          wonPct: round1(pct(won, advised)),
          lost,
          lostPct: round1(pct(lost, advised)),
          pipe: total(kept, "pipeline"),
          // Today's open leads over the window's advised, as v21 shows it; the heading says as on today.
          pipePct: round1(pct(total(kept, "pipeline"), advised)),
          pipeVal: open.pipelineValueL,
          pipeValUnpriced: open.valueUnpriced,
          // Owner decision 2026-11-09: the window's own open leads too, as the SLM PBIP counts them.
          pipeWindow: total(kept, "pipeline_window"),
          // Owner decision 2026-12-04: the period pipeline leads, with its value; overall below it.
          pipeWindowVal: total(kept, "pipeline_window_value"),
        };
      }
      const slmTotal = (key: string) => sum(rows, key);
      /*
       * Prescription capture (%), as the SLM PBIP's SLM report reads it: the SLM's captured leads ÷ the
       * OPD billed of the doctors those captures are on (each doctor's whole billed: a visit carries no
       * SLM). Over 100% is real there: an SLM's doctor can have more captures than billed visits. No OPD
       * volume under the COPC mask, and none under a case mix filter, which billed has no field for.
       */
      const billedRows =
        maskOpdVolume || filter.casemix !== "All"
          ? null
          : await read(matrixSql(filter, filter.from, filter.to));
      const billedOf = billedRows
        ? new Map(billedRows.map((r) => [doctorKey(r), num(r, "billed")]))
        : null;
      const rxCap = (group: Row[]) => {
        if (!billedOf) return null;
        const doctors = new Set(
          group.filter((r) => (num(r, "captured") ?? 0) > 0).map(doctorKey),
        );
        let billed = 0;
        for (const key of doctors) {
          const n = billedOf.get(key);
          if (n === null) return null;
          billed += n ?? 0;
        }
        return pct(sum(group, "captured"), billed);
      };
      return finish({
        db: {
          slm: {
            report: [...by(rows, "slm")].map(([name, group]) => [
              name,
              sum(group, "captured"),
              sum(group, "advised"),
              sum(group, "won"),
              pct(sum(group, "won"), sum(group, "advised")),
              sum(group, "lost"),
              pct(sum(group, "lost"), sum(group, "advised")),
              sum(group, "pipeline"),
              pct(sum(group, "pipeline"), sum(group, "advised")),
              rxCap(group),
              sum(group, "pipeline_window"),
            ]),
            // The rows the page filters narrow and each SLM row expands to.
            reportDetail: rows.map((r) => [
              text(r, "slm"),
              text(r, "department"),
              text(r, "doctor"),
              num(r, "captured"),
              num(r, "advised"),
              num(r, "won"),
              num(r, "lost"),
              num(r, "pipeline"),
              num(r, "pipeline_window"),
            ]),
            reportTotal: {
              captured: slmTotal("captured"),
              advised: slmTotal("advised"),
              won: slmTotal("won"),
              wonPct: pct(slmTotal("won"), slmTotal("advised")),
              lost: slmTotal("lost"),
              lostPct: pct(slmTotal("lost"), slmTotal("advised")),
              pipe: slmTotal("pipeline"),
              pipePct: pct(slmTotal("pipeline"), slmTotal("advised")),
              pipeWindow: slmTotal("pipeline_window"),
              pipeWindowVal: slmTotal("pipeline_window_value"),
              rxCap: rxCap(rows),
            },
            ...calls,
          },
        },
      });
    }
    const current = await read(matrixSql(filter, filter.from, filter.to));
    const prior = await read(
      matrixSql(filter, previousMonth(filter.from), previousMonth(filter.to)),
    );
    // The open pipeline by doctor and challenge (as on today), priced per K16.
    const open = await read(pipelineCubeSql(filter, inputs));
    if (!current || !prior || !open) return blocked(tables.reports, FAILED);
    const months = await read(momSql(filter));
    const priorRows = new Map(prior.map((r) => [doctorKey(r), r]));
    const openRows = new Map(
      [
        ...by(
          open.map((r) => ({ ...r, doctor_key: doctorKey(r) })),
          "doctor_key",
        ),
      ].map(([key, rows]) => [
        key,
        {
          leads: rows.reduce((n, r) => n + (num(r, "leads") ?? 0), 0),
          value: pricedValue(rows).valueL,
          // The Pipeline page's challenge tags, most leads first; untagged leads say so.
          challenges: [...by(rows, "challenge")]
            .map(
              ([name, group]) =>
                [
                  name === "(blank)" ? "No challenge marked" : name,
                  group.reduce((n, r) => n + (num(r, "leads") ?? 0), 0),
                ] as const,
            )
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
        },
      ]),
    );
    const openValue = pricedValue(open);
    available.push("reportsFlash", "reportsMom");
    // KPI sheet K20 per doctor: HIS admissions ÷ OPD billed, for the window and for the same days of
    // the month before. No OPD volume may show under the COPC mask, so neither may a rate built on it.
    const opToIp = (row: Row | undefined) =>
      row && !maskOpdVolume
        ? pct(num(row, "his_adm"), num(row, "billed"))
        : null;
    const mom = momGrid({
      current,
      months,
      open: openRows,
      to: filter.to,
      maskOpdVolume,
      caseMix: filter.casemix !== "All",
      valueNote: openValue.note,
    });
    return finish({
      reports: {
        flash: current.map((r) => {
          const last = priorRows.get(doctorKey(r));
          const mtd = pct(num(r, "admitted"), num(r, "advised"));
          const lmtd = last
            ? pct(num(last, "admitted"), num(last, "advised"))
            : null;
          const pipe = openRows.get(doctorKey(r));
          const opMtd = opToIp(r);
          const opLmtd = opToIp(last);
          return [
            text(r, "department"),
            text(r, "doctor"),
            maskOpdVolume ? null : num(r, "billed"),
            num(r, "advised"),
            num(r, "admitted"),
            pipe?.leads ?? 0,
            // Priced leads only (K16); a doctor whose open leads have no ARPD has no value.
            pipe ? pipe.value : 0,
            mtd,
            lmtd,
            opMtd,
            opLmtd,
            // MoM Var follows OP to IP, as the hospital's Flash tracker's mom_variance does (MTD − LMTD, points).
            opMtd === null || opLmtd === null ? null : opMtd - opLmtd,
            num(r, "lost"),
            pct(num(r, "lost"), num(r, "advised")),
          ];
        }),
        flashValueNote: openValue.note,
        ...mom,
      },
    });
  };
}

/** One section read from any source: the same run() answers a request, a cache replay and the warmer. */
export const sectionRead =
  (section: SectionPage, filter: DataFilter, options: SectionOptions) =>
  (query: AggregateSource): Promise<SectionResult> =>
    createSectionLoader(
      withSpecialty(
        withReportedRules(withSplit(withLeadSource(query).query, filter)),
        filter.specialty,
      ),
    )(section, filter, options);

/** Lazy source: one connection and one database budget for the page's statements. */
export const loadSection = async (
  section: SectionPage,
  filter: DataFilter,
  options: SectionOptions = {},
): Promise<SectionResult> => {
  const inputs = await savedInputs(filter.unitKeys);
  const { value, figures } = await readFigures(
    sectionRead(section, filter, { ...options, inputs }),
    {
      connect: (work) =>
        withRedshift(
          work,
          undefined,
          // A deadline must fail the next statement, not the request, so finished tables still return.
          { reserveMs: 1000 },
        ),
      to: filter.to,
      short: () =>
        requestBackfill({
          filter,
          section,
          options: {
            ...(options.maskOpdVolume !== undefined
              ? { maskOpdVolume: options.maskOpdVolume }
              : {}),
            ...(options.cardFilter ? { cardFilter: options.cardFilter } : {}),
            ...(options.targets ? { targets: options.targets } : {}),
            ...(options.overviewDrill
              ? { overviewDrill: options.overviewDrill }
              : {}),
            // The trendline's month-by-month read is a different statement: hand it over as asked.
            ...(options.byMonth ? { byMonth: true } : {}),
          },
        }),
    },
  );
  return figures ? { ...value, figures } : value;
};
