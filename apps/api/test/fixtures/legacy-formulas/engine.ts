import {
  capturedImport,
  headlineCtes,
  HEADLINE_MAPPING_BLOCKER,
  LABEL_FIELDS,
  LEAD_PAGE_DOCTORS,
  UNIT_LABEL_BLOCKER,
  unitLabelState,
} from "./cohort.js";
import { withRedshift } from "../../../src/redshift-source.js";
import {
  loadRedshiftCredentials,
  type RedshiftCredentials,
} from "../../../src/redshift.js";
import { checkRequest } from "@aster/runtime";
import { UNITS, UNIT_BY_KEY, type UnitDef } from "../../../src/octa/units.js";

export type DataFilter = {
  from: string;
  to: string;
  unitKeys: string[];
  doctor?: string;
  payor: "All" | "CTI" | "Non-CTI";
  casemix: "All" | "Medical" | "Surgical";
  base: "op" | "advised";
};
export type AggregateSource = (
  sql: string,
  params: unknown[],
) => Promise<Record<string, unknown>[]>;
export type MetricValue = {
  value: unknown;
  status: string;
  reason?: string;
  numerator?: number;
  denominator?: number;
};
export type MetricsUnit = {
  key: string;
  label: string;
  metrics: Record<string, MetricValue>;
  facts: Record<string, number | null>;
};
export type MetricsPeriod = { from: string; to: string; units: MetricsUnit[] };
export type MetricsResult = {
  units: MetricsUnit[];
  generatedAt: string;
  periods?: {
    months: MetricsPeriod[];
    previous: Record<"MoM" | "QoQ" | "YoY", MetricsPeriod>;
  };
};
export const METRIC_IDS = [
  "F1",
  "F2",
  "F3",
  "G1",
  "G2",
  "G3",
  "G4",
  "G5",
  "G6",
  "G7",
  "G8",
  "G9",
  "G10",
  "C1",
  "C2",
  "C3",
  "C4",
  "C5",
  "C6",
  "C7",
  "C8",
  "C9",
  "C10",
  "C11",
  "U1",
  "U2",
  "U3",
  "U4",
  "U5",
  "U6",
  "U7",
  "U8",
  "U9",
  "U10",
  "U11",
  "U12",
  "U13",
  "U14",
  "U15",
  "U16",
  "U17",
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "X1",
  "X2",
  "X3",
  "X4",
];
const unavailable = (reason: string, status = "unsupported"): MetricValue => ({
  value: null,
  status,
  reason,
});
const available = (value: unknown): MetricValue => ({
  value,
  status: "available",
});
const number = (row: Record<string, unknown>, key: string): number | null => {
  const v = row[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const rate = (n: number | null, d: number | null): MetricValue =>
  n === null || d === null
    ? unavailable("Source aggregate unavailable", "unavailable")
    : {
        ...(d === 0
          ? unavailable("Zero denominator", "no-data")
          : available(Math.round((n / d) * 10000) / 100)),
        numerator: n,
        denominator: d,
      };
/** Explicit, source-resolved cohort only; never infer global specialty from local labels.
 * doctorId must be a canonical group-wide identity (including multi-unit doctors).
 * The caller supplies the complete eligible specialty/service cohort and authorized
 * aggregate units. This helper grants neither cross-unit nor patient access.
 */
export function pooledDoctorPeerConversion(
  scope: {
    doctorId: string;
    specialtyId: string;
    service: string;
    authorizedUnitKeys: readonly string[];
  },
  cohort:
    | readonly {
        doctorId: string;
        unitKey: string;
        specialtyId: string;
        service: string;
        eligible: boolean;
        converted: number | null;
        advised: number | null;
      }[]
    | null,
): MetricValue {
  if (!cohort || !scope.doctorId || !scope.specialtyId || !scope.service)
    return unavailable("Validated peer cohort unavailable", "unavailable");
  const members = cohort.filter(
    (row) =>
      row.eligible &&
      row.specialtyId === scope.specialtyId &&
      row.service === scope.service,
  );
  // Reject incomplete authorization, rather than silently relabel a local subset group-wide.
  if (members.some((row) => !scope.authorizedUnitKeys.includes(row.unitKey)))
    return unavailable("Peer cohort unit scope denied", "unavailable");
  const identities = new Set(members.map((row) => row.doctorId));
  const keys = members.map((row) =>
    JSON.stringify([row.unitKey, row.doctorId]),
  );
  if (
    identities.has("") ||
    new Set(keys).size !== keys.length ||
    !identities.has(scope.doctorId)
  )
    return unavailable("Validated peer cohort unavailable", "unavailable");
  // Spec E: fewer than two doctors in the specialty group-wide (not two peer rows).
  if (identities.size < 2)
    return unavailable(
      "Fewer than two doctors in specialty cohort",
      "suppressed",
    );
  const peers = members.filter((row) => row.doctorId !== scope.doctorId);
  let converted = 0;
  let advised = 0;
  for (const peer of peers) {
    if (
      peer.converted === null ||
      peer.advised === null ||
      !Number.isSafeInteger(peer.converted) ||
      !Number.isSafeInteger(peer.advised) ||
      peer.converted < 0 ||
      peer.advised < 0 ||
      peer.converted > peer.advised
    )
      return unavailable("Peer source aggregate unavailable", "unavailable");
    converted += peer.converted;
    advised += peer.advised;
  }
  if (!Number.isSafeInteger(converted) || !Number.isSafeInteger(advised))
    return unavailable("Peer source aggregate unavailable", "unavailable");
  // Only the anonymous pooled rate leaves this boundary, never peer counts or identities.
  const pooled = rate(converted, advised);
  return {
    value: pooled.value,
    status: pooled.status,
    ...(pooled.reason ? { reason: pooled.reason } : {}),
  };
}

// KPI sheet K28: up to 7 days, 8-30 days, more than a month (of the app's 90-day pipeline).
export const pipelineAgeBuckets = (
  facts: Record<string, number | null>,
): [string, number | null][] =>
  [
    ["0–7 days", "pipelineAge0To7"],
    ["8–14 days", "pipelineAge8To14"],
    ["15–30 days", "pipelineAge15To30"],
    ["31–60 days", "pipelineAge31To60"],
    ["61–89 days", "pipelineAge61To90"],
  ].map(([label, key]) => [label, facts[key] ?? null]);

const BAD_LOST =
  "'Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised'";
const LOST = `admission=1 AND "admission converted"=0 AND "admission lost"=1 AND COALESCE(lead_lost_reason,'') NOT IN (${BAD_LOST})`;
const CAPTURED = `LOWER(TRIM(location)) IN (LOWER($4),LOWER($13)) AND ${capturedImport()} AND ($9::varchar IS NULL OR doctor=$9) AND ($10::varchar='All' OR ($10='Medical' AND admissiontype='MM') OR ($10='Surgical' AND admissiontype IN ('Surgery','DC')))`;
const INPUT_CTES = `WITH input AS (SELECT $1::date f,$2::date t,$3::varchar ov,$4::varchar loc,$5::varchar adm,$6::varchar mst,$7::varchar doc,$8::varchar arpd,$9::varchar doctor,$10::varchar mix,$11::varchar own,$12::varchar copc_op,$13::varchar copc_loc,$14::varchar copc_adm,$15::varchar copc_mst), dd AS (SELECT REGEXP_REPLACE(TRIM(op_doc),' +',' ') op_doc, MAX(octa_doc) octa_doc FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) GROUP BY 1), selected_doc AS (SELECT op_doc FROM dd WHERE octa_doc=$9::varchar), ${LEAD_PAGE_DOCTORS}, mapped_op AS (SELECT LOWER(RTRIM(op_doc)) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) counted FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) AND op_doc IS NOT NULL GROUP BY 1), mapped_octa AS (SELECT LOWER(RTRIM(octa_doc)) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) counted FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) AND octa_doc IS NOT NULL GROUP BY 1)`;
// Doctor scope as LEFT JOIN + IS NOT NULL: Redshift rejects correlated OR EXISTS. dd has one row per op_doc.
const doctorJoin = (field: string) =>
  `LEFT JOIN selected_doc sd ON sd.op_doc=REGEXP_REPLACE(TRIM(${field}),' +',' ')`;
// A selected doctor bypasses the page filter: no PBI doctor page exists, and zero would misstate a
// Dental doctor's own leads. c stays unfiltered for the Compliance page, revenue and services.
const LEAD_DOC_JOIN = (alias: string) =>
  `LEFT JOIN lead_doc ld ON ld.k=LOWER(${alias}.doctor)`;
const LEAD_PAGE =
  // KPI sheet K08-K13: every specialty; the page's Department filter narrows.
  "1 lead_page";
// Owner decision 2026-12-02: the pipeline counts every open advised lead, whoever the doctor.
const PIPELINE_PAGE = "1=1";
const DOCTOR_SCOPE = "($9::varchar IS NULL OR sd.op_doc IS NOT NULL)";
// PBI's bi_Doc-not-blank page filter: billed and captured drop doctors care.doc lists without a
// department_bi. A doctor with no care.doc row counts, on the unmapped row (owner decision).
const LEAD_MAPPED =
  "CASE WHEN mo.k IS NULL OR mo.counted=1 THEN 1 ELSE 0 END doc_mapped";
const LEAD_MAPPED_JOIN =
  "LEFT JOIN mapped_octa mo ON mo.k=LOWER(RTRIM(c.doctor))";
const VISIT_MAPPED =
  "CASE WHEN mp.k IS NULL OR mp.counted=1 THEN 1 ELSE 0 END doc_mapped";
const VISIT_MAPPED_JOIN =
  "LEFT JOIN mapped_op mp ON mp.k=LOWER(REPLACE(REPLACE(TRIM(o.doctorname),'  ',' '),'  ',' '))";
const CTES = `${INPUT_CTES},
 c AS (SELECT c.*,${LEAD_PAGE},${LEAD_MAPPED} FROM care.opd_captured_ultimate c ${LEAD_DOC_JOIN("c")} ${LEAD_MAPPED_JOIN} WHERE ${CAPTURED} AND cons_date::date BETWEEN $1::date AND $2::date),
 o AS (SELECT o.*,${VISIT_MAPPED} FROM care.opvisit o ${doctorJoin("o.doctorname")} ${VISIT_MAPPED_JOIN} WHERE LOWER(TRIM(unitname)) IN (LOWER($3),LOWER($12)) AND date::date BETWEEN $1::date AND $2::date AND ${DOCTOR_SCOPE})`;

// Aggregates only; no report-date predicate. PRD v1.1 / D-19: calendar age >=14, unaffected by SLM calls.
// Owner 2026-11-02: operational pipeline <90 days; older source-open stays Open separately.
// Never derive Lost from this cutoff: source status controls Lost, including 60-day expirations.
const ADMISSION_SCOPE = `${doctorJoin("a.doctorname")} WHERE LOWER(TRIM(facility)) IN (LOWER($5),LOWER($14)) AND ${DOCTOR_SCOPE}`;
const HEADLINE_FIELDS = [
  "headline_billed",
  "headline_admitted",
  "er_only",
  "headline_op_rows",
  "headline_admission_rows",
  "headline_capture_rows",
  "headline_unknown",
  ...LABEL_FIELDS,
];
const coreSql = (historical = false) => `${CTES},
 ${headlineCtes(`SELECT a.* FROM care.admission_report a ${ADMISSION_SCOPE} AND admissiondate::date BETWEEN $1::date AND $2::date`)},
 older_open_leads AS (SELECT l.* FROM care.opd_captured_ultimate l ${LEAD_DOC_JOIN("l")} WHERE ${CAPTURED} AND ${PIPELINE_PAGE} AND ${historical ? "FALSE" : 'admission=1 AND "admission converted"=0 AND "admission lost"=0 AND cons_date::date <= current_date-90'}),
 p AS (SELECT l.* FROM care.opd_captured_ultimate l ${LEAD_DOC_JOIN("l")} WHERE ${CAPTURED} AND ${PIPELINE_PAGE} AND ${historical ? "FALSE" : 'admission=1 AND "admission converted"=0 AND "admission lost"=0 AND cons_date::date > current_date-90 AND cons_date::date <= current_date'}),
 price_doc AS (SELECT LOWER(octa_doc) k, MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) GROUP BY 1),
 ar AS (SELECT LOWER(TRIM(odep)) dept, MAX(arpd::float) price FROM care.arpd WHERE LOWER(TRIM(unit))=LOWER($8) GROUP BY 1)
 SELECT
 (SELECT COUNT(registrationno) FROM headline_visits WHERE eligible=1) headline_billed,
 (SELECT COUNT(registrationno) FROM headline_admissions WHERE eligible=1) headline_admitted,
 (SELECT COUNT(registrationno) FROM headline_admissions WHERE er_only=1) er_only,
 (SELECT COUNT(*) FROM headline_visits) headline_op_rows,
 (SELECT COUNT(*) FROM headline_admissions) headline_admission_rows,
 (SELECT COUNT(*) FROM er_captured) headline_capture_rows,
 ${LABEL_FIELDS.map((k) => `(SELECT ${k} FROM label_profile) ${k}`).join(",")},
 ((SELECT COUNT(*) FROM headline_visits WHERE registrationno IS NOT NULL AND specialty_conflict=1)+(SELECT COUNT(*) FROM headline_admissions WHERE registrationno IS NOT NULL AND (specialty_conflict=1 OR attribution_unknown=1))) headline_unknown,
 (SELECT COUNT(registrationno) FROM o WHERE LOWER(TRIM(unitname))=LOWER($11) AND doc_mapped=1) billed,
 (SELECT COUNT(registrationno) FROM o WHERE doc_mapped=1) conversion_billed,
 (SELECT COUNT(uhid) FROM c WHERE doc_mapped=1) captured,
 (SELECT COUNT(uhid) FROM c WHERE lead_page=1) lead_captured,
 (SELECT COALESCE(SUM(admission),0) FROM c WHERE lead_page=1) advised,
 (SELECT COALESCE(SUM(CASE WHEN admission=1 THEN "admission converted" ELSE 0 END),0) FROM c WHERE lead_page=1) admitted,
 (SELECT COUNT(*) FROM headline_admissions WHERE COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS') his_adm,
 (SELECT COALESCE(SUM(admission_rev::float),0)/1e5 FROM c WHERE "admission converted"=1) revenue_l,
 (SELECT COUNT(*) FROM c WHERE lead_page=1 AND ${LOST}) lost,
 (SELECT COUNT(*) FROM c WHERE lead_page=1 AND ${LOST} AND lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days')) aged_out,
 (SELECT COALESCE(SUM(CASE WHEN admission=1 AND admissiontype IN ('Surgery','DC') THEN "admission converted" ELSE 0 END),0) FROM c WHERE lead_page=1) surgical,
 (SELECT COALESCE(SUM(CASE WHEN admission=1 AND admissiontype='MM' THEN "admission converted" ELSE 0 END),0) FROM c WHERE lead_page=1) medical,
 (SELECT COUNT(*) FROM p) pipeline,
 (SELECT COUNT(*) FROM older_open_leads) older_open,
 (SELECT AVG((current_date-cons_date::date)::float) FROM p) pipeline_avg_age,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 0 AND 7) pipeline_age_0_7,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 8 AND 14) pipeline_age_8_14,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 0 AND 14) pipeline_age_0_14,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 15 AND 30) pipeline_age_15_30,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 31 AND 60) pipeline_age_31_60,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date BETWEEN 61 AND 90) pipeline_age_61_90,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date > 30) pipeline_over_30,
 (SELECT COUNT(DISTINCT NULLIF(TRIM(assigned),'')) FROM p) slms,
 (SELECT COUNT(*) FROM p WHERE current_date-cons_date::date>=14) stale,
 (SELECT SUM(ar.price)/1e5 FROM p LEFT JOIN price_doc d ON d.k=LOWER(p.doctor) LEFT JOIN ar ON ar.dept=d.dept) pipeline_value_l,
 (SELECT COUNT(*) FROM p LEFT JOIN price_doc d ON d.k=LOWER(p.doctor) LEFT JOIN ar ON ar.dept=d.dept WHERE ar.price IS NULL) unpriced,
 ${historical ? "NULL" : `(SELECT SUM(ar.price)/1e5 FROM c LEFT JOIN price_doc d ON d.k=LOWER(c.doctor) LEFT JOIN ar ON ar.dept=d.dept WHERE lead_page=1 AND ${LOST})`} lost_value_l`;

// U12 is sliced by doc[department_bi] and doc[bi_Doc]: physical bi_doc and department_bi, each through
// Text.Proper (doc.tmdl:127-130). octa_doc is non-unique, so one row per doctor keeps totals additive;
// a doctor without a single value goes to the blank row. Raw columns still group the G8/C11 heatmap.
const MATRIX_DOC = `matrix_doc AS (SELECT LOWER(octa_doc) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END bi_department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END bi_doctor FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) GROUP BY LOWER(octa_doc))`;
const MATRIX_COLUMNS = "department,doctor,bi_department,bi_doctor";
const LEAD_PAGE_FACTS = [
  "leadCaptured",
  "advised",
  "admitted",
  "lost",
  "agedOut",
  "medical",
  "surgical",
  "olderOpen",
  "slms",
  "stale",
  "unpriced",
];
const LEAD_PAGE_METRICS = [
  "C5",
  "U5",
  "D3",
  "C6",
  "U7",
  "D4",
  "U6",
  "C7",
  "U8",
  "D6",
  "C9",
  "U10",
  "G9",
  "U11",
];
/** Lead facts and metrics read from the report window, not the undated pipeline snapshot. */
const WINDOW_LEAD_FACTS = [
  "leadCaptured",
  "advised",
  "admitted",
  "lost",
  "agedOut",
  "medical",
  "surgical",
];
const WINDOW_LEAD_METRICS = [
  "C5",
  "U5",
  "D3",
  "C7",
  "U8",
  "D6",
  "C9",
  "U10",
  "G9",
  "U11",
  "U12",
];

const SERVICES = [
  ["pet", "petct", `"sub department name"='PET CT SCAN'`],
  ["ct", "ctscan", `"sub department name"='CT SCAN'`],
  ["mri", "mri", `"sub department name"='MRI'`],
  [
    "pharmacy",
    "pharmacy",
    `"department name" IN ('OP PHARMACY-CH','OP PHARMACY-CHOPC')`,
  ],
  ["lab", "lab", `"department name"='LABORATORY'`],
];

function serviceSql(): string {
  return (
    `${CTES}, b AS (SELECT * FROM care.master WHERE LOWER(TRIM("facility name")) IN (LOWER($6),LOWER($15)) AND "invoice date"::date BETWEEN $1::date AND $2::date+7), v AS (SELECT DISTINCT TRIM(registrationno::varchar) r,date::date dt FROM o) SELECT (SELECT COUNT(*) FROM b WHERE "invoice date"::date <= $2::date) master_source_rows, ` +
    SERVICES.flatMap(([name, flag, predicate]) => [
      `(SELECT COUNT(*) FROM b ${doctorJoin('b."advising doctor"')} WHERE ${predicate} AND "invoice date"::date <= $2::date AND ${DOCTOR_SCOPE}) ${name}_rows`,
      `(SELECT COUNT(*) FROM (SELECT DISTINCT TRIM(uhid::varchar) r,cons_date::date dt FROM c WHERE "${flag}"=1) a) ${name}_advised`,
      `(SELECT COUNT(*) FROM (SELECT DISTINCT a.r,a.dt FROM (SELECT DISTINCT TRIM(uhid::varchar) r,cons_date::date dt FROM c WHERE "${flag}"=1) a JOIN b ON ${predicate} AND TRIM(b."registration no"::varchar)=a.r AND b."invoice date"::date BETWEEN a.dt AND a.dt+7) m) ${name}_converted`,
      `(SELECT COUNT(*) FROM v) ${name}_visits`,
      `(SELECT COUNT(*) FROM (SELECT DISTINCT v.r,v.dt FROM v JOIN b ON ${predicate} AND TRIM(b."registration no"::varchar)=v.r AND b."invoice date"::date BETWEEN v.dt AND v.dt+7) m) ${name}_billed`,
    ]).join(",\n")
  );
}

type QueryKind = "core" | "reasons" | "matrix" | "service";
type WindowSource = (
  kind: QueryKind,
  sql: string,
  values: unknown[],
) => ReturnType<AggregateSource>;

// One bounded relation holds calendar months AND exact shifted custom windows.
// Overlapping windows intentionally retain their own cohorts (never sum monthly rates).
function periodSql(kind: QueryKind, count: number): string {
  const windows = Array.from(
    { length: count },
    (_, i) =>
      `SELECT ${i}::integer period_id,$${16 + i * 2}::date f,$${17 + i * 2}::date t`,
  ).join(" UNION ALL ");
  const ctes = `${INPUT_CTES},
 windows AS (${windows}), bounds AS (SELECT MIN(f) f,MAX(t) t FROM windows),
 c AS (SELECT w.period_id,c.*,${LEAD_PAGE},${LEAD_MAPPED} FROM care.opd_captured_ultimate c JOIN windows w ON c.cons_date::date BETWEEN w.f AND w.t ${LEAD_DOC_JOIN("c")} ${LEAD_MAPPED_JOIN} WHERE ${CAPTURED}),
 o AS (SELECT w.period_id,o.*,${VISIT_MAPPED} FROM care.opvisit o JOIN windows w ON o.date::date BETWEEN w.f AND w.t ${doctorJoin("o.doctorname")} ${VISIT_MAPPED_JOIN} WHERE LOWER(TRIM(unitname)) IN (LOWER($3),LOWER($12)) AND ${DOCTOR_SCOPE})`;
  if (kind === "reasons")
    return `${ctes} SELECT period_id,CASE WHEN lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days') THEN 'Aged out' WHEN lead_lost_reason LIKE 'Chose another hospital%' THEN 'Move to Another Hospital' ELSE COALESCE(lead_lost_reason,'(blank)') END reason,COUNT(*) n FROM c WHERE lead_page=1 AND ${LOST} GROUP BY 1,2 ORDER BY period_id,n DESC`;
  if (kind === "matrix")
    return `${ctes}, ${MATRIX_DOC} SELECT period_id,${MATRIX_COLUMNS},COUNT(CASE WHEN doc_mapped=1 THEN uhid END) captured,COALESCE(SUM(admission),0) advised,COALESCE(SUM(CASE WHEN admission=1 THEN "admission converted" ELSE 0 END),0) admitted,SUM(CASE WHEN ${LOST} THEN 1 ELSE 0 END) lost FROM c LEFT JOIN matrix_doc md ON md.k=LOWER(c.doctor) GROUP BY period_id,${MATRIX_COLUMNS} ORDER BY period_id,${MATRIX_COLUMNS}`;
  if (kind === "core")
    return `${ctes},
 ${headlineCtes(`SELECT w.period_id,a.* FROM care.admission_report a JOIN windows w ON a.admissiondate::date BETWEEN w.f AND w.t ${ADMISSION_SCOPE}`)},
 hop AS (SELECT period_id,COUNT(*) headline_op_rows,COUNT(CASE WHEN eligible=1 THEN registrationno END) headline_billed,SUM(CASE WHEN registrationno IS NOT NULL AND specialty_conflict=1 THEN 1 ELSE 0 END) op_unknown FROM headline_visits GROUP BY period_id),
 hip AS (SELECT period_id,COUNT(*) headline_admission_rows,COUNT(CASE WHEN eligible=1 THEN registrationno END) headline_admitted,COUNT(CASE WHEN COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS' THEN 1 END) his_adm,COUNT(CASE WHEN er_only=1 THEN registrationno END) er_only,SUM(CASE WHEN registrationno IS NOT NULL AND (specialty_conflict=1 OR attribution_unknown=1) THEN 1 ELSE 0 END) admission_unknown FROM headline_admissions GROUP BY period_id),
 hcap AS (SELECT w.period_id,COUNT(*) headline_capture_rows FROM (SELECT period_id,MIN(admissiondate)::date f,MAX(admissiondate)::date t FROM admission_scope GROUP BY period_id) w JOIN er_captured e ON e.cons_date::date BETWEEN w.f-45 AND w.t GROUP BY w.period_id),
 ca AS (SELECT period_id,COUNT(CASE WHEN doc_mapped=1 THEN uhid END) captured,COUNT(CASE WHEN lead_page=1 THEN uhid END) lead_captured,COALESCE(SUM(CASE WHEN lead_page=1 THEN admission ELSE 0 END),0) advised,
 COALESCE(SUM(CASE WHEN lead_page=1 AND admission=1 THEN "admission converted" ELSE 0 END),0) admitted,
 COALESCE(SUM(CASE WHEN "admission converted"=1 THEN admission_rev::float ELSE 0 END),0)/1e5 revenue_l,
 SUM(CASE WHEN lead_page=1 AND ${LOST} THEN 1 ELSE 0 END) lost,
 SUM(CASE WHEN lead_page=1 AND ${LOST} AND lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days') THEN 1 ELSE 0 END) aged_out,
 COALESCE(SUM(CASE WHEN lead_page=1 AND admission=1 AND admissiontype IN ('Surgery','DC') THEN "admission converted" ELSE 0 END),0) surgical,
 COALESCE(SUM(CASE WHEN lead_page=1 AND admission=1 AND admissiontype='MM' THEN "admission converted" ELSE 0 END),0) medical FROM c GROUP BY period_id),
 oa AS (SELECT period_id,COUNT(CASE WHEN LOWER(TRIM(unitname))=LOWER($11) AND doc_mapped=1 THEN registrationno END) billed,COUNT(CASE WHEN doc_mapped=1 THEN registrationno END) conversion_billed FROM o GROUP BY period_id)
 SELECT w.period_id,COALESCE(op_unknown,0)+COALESCE(admission_unknown,0) headline_unknown,${[...HEADLINE_FIELDS.filter((k) => k !== "headline_unknown"), "billed", "conversion_billed", "captured", "lead_captured", "advised", "admitted", "his_adm", "revenue_l", "lost", "aged_out", "surgical", "medical"].map((k) => `COALESCE(${k},0) ${k}`).join(",")}
 FROM windows w CROSS JOIN label_profile LEFT JOIN ca ON ca.period_id=w.period_id LEFT JOIN oa ON oa.period_id=w.period_id LEFT JOIN hop ON hop.period_id=w.period_id LEFT JOIN hip ON hip.period_id=w.period_id LEFT JOIN hcap ON hcap.period_id=w.period_id ORDER BY w.period_id`;
  // Deduplicate patient/date pairs BEFORE joining bills, so duplicate invoices
  // cannot multiply converted visits/advice. Billing-row metrics stay row counts.
  return `${ctes},
 b AS (SELECT b.* FROM care.master b CROSS JOIN bounds WHERE LOWER(TRIM("facility name")) IN (LOWER($6),LOWER($15)) AND "invoice date"::date BETWEEN bounds.f AND bounds.t+7),
 sb AS (${SERVICES.map(([name, , predicate]) => `SELECT '${name}'::varchar service,TRIM("registration no"::varchar) r,"invoice date"::date dt,"advising doctor" doctor FROM b WHERE ${predicate}`).join(" UNION ALL ")}),
 advice AS (${SERVICES.map(([name, flag]) => `SELECT DISTINCT period_id,'${name}'::varchar service,TRIM(uhid::varchar) r,cons_date::date dt FROM c WHERE "${flag}"=1`).join(" UNION ALL ")}),
 am AS (SELECT DISTINCT a.period_id,a.service,a.r,a.dt FROM advice a JOIN sb b ON b.service=a.service AND b.r=a.r AND b.dt BETWEEN a.dt AND a.dt+7),
 ac AS (SELECT a.period_id,${SERVICES.flatMap(([name]) => [
   `SUM(CASE WHEN a.service='${name}' THEN 1 ELSE 0 END) ${name}_advised`,
   `SUM(CASE WHEN a.service='${name}' AND m.service IS NOT NULL THEN 1 ELSE 0 END) ${name}_converted`,
 ]).join(
   ",",
 )} FROM advice a LEFT JOIN am m ON m.period_id=a.period_id AND m.service=a.service AND m.r=a.r AND m.dt=a.dt GROUP BY a.period_id),
 v AS (SELECT DISTINCT period_id,TRIM(registrationno::varchar) r,date::date dt FROM o),
 vc AS (SELECT period_id,COUNT(*) visits FROM v GROUP BY period_id),
 vm AS (SELECT DISTINCT v.period_id,v.r,v.dt,b.service FROM v JOIN sb b ON b.r=v.r AND b.dt BETWEEN v.dt AND v.dt+7),
 bc AS (SELECT period_id,${SERVICES.map(([name]) => `SUM(CASE WHEN service='${name}' THEN 1 ELSE 0 END) ${name}_billed`).join(",")} FROM vm GROUP BY period_id),
 rc AS (SELECT w.period_id,${SERVICES.map(([name]) => `SUM(CASE WHEN b.service='${name}' THEN 1 ELSE 0 END) ${name}_rows`).join(",")} FROM windows w JOIN sb b ON b.dt BETWEEN w.f AND w.t ${doctorJoin("b.doctor")} WHERE ${DOCTOR_SCOPE} GROUP BY w.period_id),
 mc AS (SELECT w.period_id,COUNT(*) master_source_rows FROM windows w JOIN b ON b."invoice date"::date BETWEEN w.f AND w.t GROUP BY w.period_id)
 SELECT w.period_id,COALESCE(master_source_rows,0) master_source_rows,${SERVICES.flatMap(
   ([name]) => [
     ...["rows", "advised", "converted", "billed"].map(
       (suffix) => `COALESCE(${name}_${suffix},0) ${name}_${suffix}`,
     ),
     `COALESCE(visits,0) ${name}_visits`,
   ],
 ).join(",")}
 FROM windows w LEFT JOIN ac ON ac.period_id=w.period_id LEFT JOIN vc ON vc.period_id=w.period_id LEFT JOIN bc ON bc.period_id=w.period_id LEFT JOIN rc ON rc.period_id=w.period_id LEFT JOIN mc ON mc.period_id=w.period_id ORDER BY w.period_id`;
}

/** Class, SQLSTATE and a message with quoted text and long digit runs removed: driver messages can
 * quote a failing value (for example a UHID in a cast error). Never logs SQL, parameters or rows. */
function logSourceFailure(kind: QueryKind, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    JSON.stringify({
      event: "octa_metrics_source_failed",
      kind,
      errorClass:
        error instanceof Error ? error.constructor.name : typeof error,
      ...(typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
        ? { sqlState: code }
        : {}),
      message: (error instanceof Error ? error.message : "")
        .replace(/"[^"]*"|'[^']*'/g, "<quoted>")
        .replace(/\d{3,}/g, "<digits>")
        .slice(0, 300),
    }),
  );
}

function validate(filter: DataFilter): void {
  const date = (s: string) =>
    typeof s === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (!date(filter.from) || !date(filter.to) || filter.from > filter.to)
    throw new Error("Invalid metric date range");
  if (
    !Array.isArray(filter.unitKeys) ||
    !filter.unitKeys.length ||
    filter.unitKeys.some((k) => !UNIT_BY_KEY.has(k)) ||
    new Set(filter.unitKeys).size !== filter.unitKeys.length
  )
    throw new Error("Invalid metric unit keys");
  if (
    !["All", "CTI", "Non-CTI"].includes(filter.payor) ||
    !["All", "Medical", "Surgical"].includes(filter.casemix) ||
    !["op", "advised"].includes(filter.base) ||
    (filter.doctor !== undefined &&
      (typeof filter.doctor !== "string" ||
        !filter.doctor.trim() ||
        filter.doctor.length > 200))
  )
    throw new Error("Invalid metric filters");
}
function params(filter: DataFilter, unit: UnitDef): unknown[] {
  // Never widen the authorized unitKeys. COPC contributes only when explicitly selected.
  const roll = UNITS.find(
    (u) => u.conversionInto === unit.key && filter.unitKeys.includes(u.key),
  );
  return [
    filter.from,
    filter.to,
    unit.opvisit,
    unit.captured,
    unit.admission,
    unit.master,
    unit.doc,
    unit.arpd,
    filter.doctor ?? null,
    filter.casemix,
    unit.opvisit,
    roll?.opvisit ?? null,
    roll?.captured ?? null,
    roll?.admission ?? null,
    roll?.master ?? null,
  ];
}

export function createMetricsLoader(source: AggregateSource) {
  const loadWindow = async (
    filter: DataFilter,
    historical = false,
    query: WindowSource = (_, sql, values) => source(sql, values),
  ): Promise<MetricsResult> => {
    validate(filter);
    const units: MetricsUnit[] = [];
    for (const key of filter.unitKeys) {
      checkRequest();
      const unit = UNIT_BY_KEY.get(key)!;
      const metrics: Record<string, MetricValue> = Object.fromEntries(
        METRIC_IDS.map((id) => [
          id,
          unavailable("Definition or source mapping not implemented"),
        ]),
      );
      for (const [id, reason] of Object.entries({
        G7: "League requires validated conversion rates for the selected base",
        C10: "Comparison requires validated conversion rates for the selected base",
        G10: "Priority queue requires approved rule definitions and configured thresholds",
        U13: "Problem-doctor ranking formula is not approved",
        D5: "Procedure advice-to-billing service mapping is not validated",
        D7: "Pooled peer conversion approved; global specialty/doctor cohort mapping remains unvalidated",
      }))
        metrics[id] = unavailable(reason);
      const facts: Record<string, number | null> = Object.fromEntries(
        [
          "billed",
          "conversionBilled",
          "captured",
          "leadCaptured",
          "headlineBilled",
          "advised",
          "admitted",
          "hisAdm",
          "headlineAdmitted",
          "revenueL",
          "pipeline",
          "olderOpen",
          "pipelineAvgAge",
          "pipelineAge0To7",
          "pipelineAge8To14",
          "pipelineAge0To14",
          "pipelineAge15To30",
          "pipelineAge31To60",
          "pipelineAge61To90",
          "pipelineOver30",
          "pipelineValueL",
          "lostValueL",
          "lost",
          "agedOut",
          "slms",
          "stale",
          "unpriced",
          "medical",
          "surgical",
          "labPct",
        ].map((k) => [k, null]),
      );
      const set = (ids: string[], v: MetricValue) =>
        ids.forEach((id) => (metrics[id] = v));
      metrics.F1 = available({ from: filter.from, to: filter.to });
      metrics.F2 = available(filter.payor);
      metrics.F3 = available(filter.casemix);
      if (filter.payor !== "All") {
        for (const id of METRIC_IDS.filter((id) => !id.startsWith("F")))
          metrics[id] = unavailable(
            "CTI categories approved; source-column mapping across OP, leads and HIS not validated",
          );
        units.push({ key, label: unit.label, metrics, facts });
        continue;
      }
      const values = params(filter, unit);
      let row: Record<string, unknown>;
      try {
        row = (await query("core", coreSql(historical), values))[0] ?? {};
      } catch (error) {
        // Grouped history logged once when the batch ran; replays rethrow it per window.
        if (!historical) logSourceFailure("core", error);
        for (const id of METRIC_IDS.filter((id) => !id.startsWith("F")))
          metrics[id] = unavailable(
            "Aggregate source query failed",
            "unavailable",
          );
        units.push({ key, label: unit.label, metrics, facts });
        continue;
      }
      const fields: Record<string, string> = {
        billed: "billed",
        conversionBilled: "conversion_billed",
        captured: "captured",
        leadCaptured: "lead_captured",
        headlineBilled: "headline_billed",
        advised: "advised",
        admitted: "admitted",
        hisAdm: "his_adm",
        headlineAdmitted: "headline_admitted",
        revenueL: "revenue_l",
        pipeline: "pipeline",
        olderOpen: "older_open",
        pipelineAvgAge: "pipeline_avg_age",
        pipelineAge0To7: "pipeline_age_0_7",
        pipelineAge8To14: "pipeline_age_8_14",
        pipelineAge0To14: "pipeline_age_0_14",
        pipelineAge15To30: "pipeline_age_15_30",
        pipelineAge31To60: "pipeline_age_31_60",
        pipelineAge61To90: "pipeline_age_61_90",
        pipelineOver30: "pipeline_over_30",
        pipelineValueL: "pipeline_value_l",
        lostValueL: "lost_value_l",
        lost: "lost",
        agedOut: "aged_out",
        slms: "slms",
        stale: "stale",
        unpriced: "unpriced",
        medical: "medical",
        surgical: "surgical",
      };
      for (const [k, column] of Object.entries(fields))
        facts[k] = number(row, column);
      // Labels that do not map make the page filter meaningless, and INNER semantics would turn
      // every lead into a silent zero. A selected doctor bypasses the filter, so stays computable.
      const labels = unitLabelState(
        unit,
        number(row, "headline_label_mapped"),
        number(row, "headline_label_excluded"),
        number(row, "headline_label_variant"),
      );
      // Owner decision 2026-12-02: the pipeline counts every open lead, so labels never blank it.
      const labelsBlockLeads = false as boolean;
      // Window lead metrics count every specialty (KPI sheet K08-K13); only the Pipeline page's
      // own filter still needs the labels.
      if (labelsBlockLeads)
        for (const k of Object.keys(facts))
          if (
            (k.startsWith("pipeline") || LEAD_PAGE_FACTS.includes(k)) &&
            !WINDOW_LEAD_FACTS.includes(k)
          )
            facts[k] = null;
      if (facts.conversionBilled === null && unit.key !== "banjara")
        facts.conversionBilled = facts.billed;
      // PBI's SUM(arpd1) adds nothing for a blank price. Keep that total; the unpriced count travels with
      // it in C6/U7/D4 and the partial reason. Null only if the count itself is unknown, or nothing is priced.
      if (facts.unpriced === null) facts.pipelineValueL = null;
      if (facts.pipeline === 0) facts.pipelineValueL = 0;
      if (facts.lost === 0) facts.lostValueL = 0;
      const fact = (k: string) =>
        facts[k] === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : available(facts[k]);
      set(["C3", "U3", "D1"], fact("conversionBilled"));
      set(["C4", "U4"], rate(facts.captured, facts.conversionBilled));
      set(
        ["C5", "U5"],
        rate(
          facts.advised,
          filter.base === "advised" ? facts.captured : facts.conversionBilled,
        ),
      );
      // C2/U2 are the PBI card: same page filters as the G1 numerator, so they reconcile with it.
      // KPI sheet K19 counts admissions, not labels or mappings.
      const volumeBlocker: string | null = null;
      if (volumeBlocker) facts.hisAdm = null;
      set(
        ["C2", "U2"],
        volumeBlocker
          ? unavailable(volumeBlocker, "unavailable")
          : fact("hisAdm"),
      );
      const headlineReady =
        labels === "mapped" &&
        number(row, "headline_unknown") === 0 &&
        [
          "headline_op_rows",
          "headline_admission_rows",
          "headline_capture_rows",
        ].every((k) => (number(row, k) ?? 0) > 0);
      const headline = headlineReady
        ? rate(number(row, "headline_admitted"), number(row, "headline_billed"))
        : unavailable(
            labels === "unmapped"
              ? UNIT_LABEL_BLOCKER
              : HEADLINE_MAPPING_BLOCKER,
            "unavailable",
          );
      set(
        ["G1", "C1", "U1", "D2"],
        filter.base === "advised"
          ? rate(facts.admitted, facts.advised)
          : facts.hisAdm === null
            ? unavailable(
                volumeBlocker ?? HEADLINE_MAPPING_BLOCKER,
                "unavailable",
              )
            : rate(facts.hisAdm, facts.conversionBilled),
      );
      void headline;
      if (!headlineReady) facts.headlineAdmitted = null;
      metrics.D3 = rate(facts.advised, facts.leadCaptured);
      set(["C7", "U8", "D6"], fact("lost"));
      set(["C8", "U9"], fact("revenueL"));
      set(
        ["C9", "U10"],
        facts.medical === null || facts.surgical === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : available({ medical: facts.medical, surgical: facts.surgical }),
      );
      const pipelineGaps = [
        ...(facts.olderOpen === null
          ? ["Older source-open aggregate unavailable"]
          : []),
        ...(facts.unpriced === null
          ? ["ARPD missing for one or more pipeline leads"]
          : facts.unpriced > 0 && facts.pipeline !== 0
            ? [
                `ARPD missing for ${facts.unpriced} pipeline lead${facts.unpriced === 1 ? "" : "s"}; value sums priced leads only`,
              ]
            : []),
        ...(pipelineAgeBuckets(facts).some(([, n]) => n === null) ||
        facts.pipelineOver30 === null ||
        facts.stale === null ||
        (facts.pipeline !== 0 && facts.pipelineAvgAge === null)
          ? ["Pipeline age aggregates unavailable"]
          : []),
      ];
      set(
        ["C6", "U7", "D4"],
        facts.pipeline === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : {
              value: {
                volume: facts.pipeline,
                olderOpen: facts.olderOpen,
                avgAge: facts.pipelineAvgAge,
                ageBuckets: pipelineAgeBuckets(facts),
                over30: facts.pipelineOver30,
                valueL: facts.pipelineValueL,
                unpriced: facts.unpriced,
                stale: facts.stale,
              },
              status: pipelineGaps.length ? "partial" : "available",
              ...(pipelineGaps.length
                ? { reason: pipelineGaps.join("; ") }
                : {}),
            },
      );
      metrics.U6 =
        facts.pipeline === null || facts.slms === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : {
              ...(facts.slms === 0
                ? unavailable("Zero SLM denominator", "no-data")
                : available(facts.pipeline / facts.slms)),
              numerator: facts.pipeline,
              denominator: facts.slms,
            };
      try {
        const reasons = await query(
          "reasons",
          `${CTES} SELECT CASE WHEN lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days') THEN 'Aged out' WHEN lead_lost_reason LIKE 'Chose another hospital%' THEN 'Move to Another Hospital' ELSE COALESCE(lead_lost_reason,'(blank)') END reason, COUNT(*) n FROM c WHERE lead_page=1 AND ${LOST} GROUP BY 1 ORDER BY 2 DESC`,
          values,
        );
        if (
          facts.lost === null ||
          reasons.some(
            (r) => typeof r.reason !== "string" || number(r, "n") === null,
          )
        )
          throw new Error("Incomplete lost reasons");
        set(
          ["G9", "U11"],
          available(
            reasons.map((r) => ({ reason: r.reason, count: number(r, "n") })),
          ),
        );
      } catch (error) {
        if (!historical) logSourceFailure("reasons", error);
        set(
          ["G9", "U11"],
          unavailable("Lost-reason aggregate query failed", "unavailable"),
        );
      }
      if (filter.base === "advised") {
        try {
          const matrix = await query(
            "matrix",
            `${CTES}, ${MATRIX_DOC} SELECT ${MATRIX_COLUMNS},COUNT(CASE WHEN doc_mapped=1 THEN uhid END) captured,COALESCE(SUM(admission),0) advised,COALESCE(SUM(CASE WHEN admission=1 THEN "admission converted" ELSE 0 END),0) admitted,SUM(CASE WHEN ${LOST} THEN 1 ELSE 0 END) lost FROM c LEFT JOIN matrix_doc md ON md.k=LOWER(c.doctor) GROUP BY ${MATRIX_COLUMNS} ORDER BY ${MATRIX_COLUMNS}`,
            values,
          );
          const doctors = matrix.map((r) => ({
            department: r.department ?? "(blank)",
            biDepartment: r.bi_department ?? "(blank)",
            biDoctor: r.bi_doctor ?? "(unmapped)",
            captured: number(r, "captured"),
            advised: number(r, "advised"),
            admitted: number(r, "admitted"),
            lost: number(r, "lost"),
          }));
          if (
            facts.captured === null ||
            facts.advised === null ||
            facts.admitted === null ||
            doctors.some(
              (r) =>
                r.captured === null ||
                r.advised === null ||
                r.admitted === null ||
                r.lost === null,
            )
          )
            throw new Error("Incomplete matrix");
          const mapped = new Map<
            string,
            {
              department: unknown;
              doctor: unknown;
              captured: number;
              advised: number;
              admitted: number;
              lost: number;
            }
          >();
          for (const r of doctors) {
            const key = JSON.stringify([r.biDepartment, r.biDoctor]);
            const row = mapped.get(key) ?? {
              department: r.biDepartment,
              doctor: r.biDoctor,
              captured: 0,
              advised: 0,
              admitted: 0,
              lost: 0,
            };
            row.captured += r.captured!;
            row.advised += r.advised!;
            row.admitted += r.admitted!;
            row.lost += r.lost!;
            mapped.set(key, row);
          }
          metrics.U12 = available(
            [...mapped.entries()]
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([, row]) => ({
                ...row,
                conversionPct: rate(row.admitted, row.advised).value,
              })),
          );
          const departments = new Map<
            unknown,
            {
              department: unknown;
              captured: number;
              advised: number;
              admitted: number;
            }
          >();
          for (const r of doctors) {
            const d = departments.get(r.department) ?? {
              department: r.department,
              captured: 0,
              advised: 0,
              admitted: 0,
            };
            d.captured += r.captured!;
            d.advised += r.advised!;
            d.admitted += r.admitted!;
            departments.set(r.department, d);
          }
          set(
            ["G8", "C11"],
            available(
              [...departments.values()].map((d) => ({
                ...d,
                conversionPct: rate(d.admitted, d.advised).value,
              })),
            ),
          );
        } catch (error) {
          if (!historical) logSourceFailure("matrix", error);
          set(
            ["G8", "C11", "U12"],
            unavailable("Matrix aggregate query failed", "unavailable"),
          );
        }
      } else
        set(
          ["G8", "C11", "U12"],
          unavailable(
            "OP-based matrix requires validated department attribution and headline exclusions",
          ),
        );
      const serviceIds = [
        "G3",
        "G4",
        "G5",
        "G6",
        "U14",
        "U15",
        "U16",
        "U17",
        "D8",
        "D9",
        "D10",
        "D11",
      ];
      if (!unit.master)
        set(
          serviceIds,
          unavailable("Not available for this unit", "no-source"),
        );
      else {
        try {
          const service =
            (await query("service", serviceSql(), values))[0] ?? {};
          for (const [name, ids] of [
            ["pet", ["G3", "U15", "D9"]],
            ["ct", ["G4", "U16", "D10"]],
            ["mri", ["G5", "U17", "D11"]],
            ["pharmacy", ["G6", "U14", "D8"]],
            ["lab", []],
          ] as [string, string[]][]) {
            const n = number(
              service,
              `${name}_${filter.base === "advised" ? "converted" : name === "pharmacy" || name === "lab" ? "billed" : "rows"}`,
            );
            const d =
              filter.base === "advised"
                ? number(service, `${name}_advised`)
                : name === "pharmacy" || name === "lab"
                  ? number(service, `${name}_visits`)
                  : facts.conversionBilled;
            const result =
              (number(service, "master_source_rows") ?? 0) <= 0
                ? unavailable(
                    "No billing feed rows in selected period",
                    "no-source",
                  )
                : rate(n, d);
            set(ids, result);
            if (name === "lab")
              facts.labPct =
                typeof result.value === "number" ? result.value : null;
          }
        } catch (error) {
          if (!historical) logSourceFailure("service", error);
          set(
            serviceIds,
            unavailable("Service aggregate query failed", "unavailable"),
          );
        }
      }
      metrics.G2 = unavailable(
        "OPP service catalogue has missing service IDs; validated master service-ID mapping required (legacy OPP feed is stopped)",
        "no-source",
      );
      set(
        ["X1", "X2", "X3"],
        unavailable("Special view dropped by D-36", "dropped"),
      );
      metrics.X4 = headline;
      if (labelsBlockLeads)
        set(
          LEAD_PAGE_METRICS.filter((id) => !WINDOW_LEAD_METRICS.includes(id)),
          unavailable(UNIT_LABEL_BLOCKER, "unavailable"),
        );
      if (filter.casemix !== "All") {
        set(
          ["C2", "U2", "C3", "U3", "D1", "C4", "U4", "X4"],
          unavailable("Case mix applies to lead-based metrics only"),
        );
        facts.billed = null;
        facts.conversionBilled = null;
        facts.hisAdm = null;
        if (filter.base === "op") {
          set(
            ["G1", "C1", "U1", "D2", "C5", "U5", ...serviceIds],
            unavailable("OP denominator has no validated case-mix mapping"),
          );
          facts.labPct = null;
        }
      }
      if (
        unit.conversionInto ||
        (unit.key === "banjara" && !filter.unitKeys.includes("copc"))
      ) {
        const reason = unit.conversionInto
          ? "Conversion metrics rolled into Banjara; OPD volume remains separate"
          : "Banjara conversion requires COPC in the authorized selection";
        for (const id of METRIC_IDS.filter(
          (id) => !["F1", "F2", "F3", "C3", "U3", "D1"].includes(id),
        ))
          metrics[id] = unavailable(reason, "rolled-up");
        // Banjara without COPC keeps its own billed card (conversionBilled = billed).
        for (const k of Object.keys(facts).filter(
          (k) =>
            k !== "billed" &&
            !(!unit.conversionInto && k === "conversionBilled"),
        ))
          facts[k] = null;
      }
      units.push({ key, label: unit.label, metrics, facts });
    }
    if (historical) {
      for (const unit of units) {
        for (const key of Object.keys(unit.facts))
          if (
            key.startsWith("pipeline") ||
            ["olderOpen", "slms", "stale", "unpriced"].includes(key)
          )
            unit.facts[key] = null;
        for (const id of ["C6", "U7", "D4", "U6"])
          if (unit.metrics[id].status !== "rolled-up")
            unit.metrics[id] = unavailable(
              "Historical pipeline snapshots are not available",
              "unavailable",
            );
      }
    }
    if (filter.base === "advised" && filter.payor === "All") {
      const comparable = units.filter(
        (u) => !UNIT_BY_KEY.get(u.key)!.conversionInto,
      );
      const comparison = comparable.map((u) => ({
        key: u.key,
        label: u.label,
        cluster: UNIT_BY_KEY.get(u.key)!.cluster,
        ...u.facts,
        conversionPct: u.metrics.G1.value,
      }));
      const complete = comparable.every(
        (u) => u.facts.advised !== null && u.facts.admitted !== null,
      );
      const clusters = new Map<
        string,
        {
          cluster: string;
          advised: number;
          admitted: number;
          admissions: number;
        }
      >();
      if (complete)
        for (const u of comparable) {
          const key = UNIT_BY_KEY.get(u.key)!.cluster;
          const c = clusters.get(key) ?? {
            cluster: key,
            advised: 0,
            admitted: 0,
            admissions: 0,
          };
          c.advised += u.facts.advised!;
          c.admitted += u.facts.admitted!;
          // Case-mix is lead-only: tie-break uses converted-lead admission volume for that cohort.
          c.admissions +=
            filter.casemix === "All"
              ? (u.facts.hisAdm ?? u.facts.admitted!)
              : u.facts.admitted!;
          clusters.set(key, c);
        }
      const league = [...clusters.values()]
        .map((c) => ({
          ...c,
          conversionPct: rate(c.admitted, c.advised).value as number | null,
        }))
        .sort(
          (a, b) =>
            b.admitted / (b.advised || Infinity) -
              a.admitted / (a.advised || Infinity) ||
            b.admissions - a.admissions,
        )
        .map((c, i) => ({
          ...c,
          rank: c.conversionPct === null ? null : i + 1,
        }));
      for (const u of comparable) {
        if (u.metrics.G1.status === "rolled-up") continue;
        u.metrics.C10 = {
          value: comparison,
          status: complete ? "available" : "partial",
          ...(!complete
            ? {
                reason:
                  "One or more selected units have unavailable aggregates",
              }
            : {}),
        };
        u.metrics.G7 = complete
          ? available(league)
          : unavailable(
              "One or more selected units have unavailable conversion aggregates",
              "unavailable",
            );
      }
    }
    return { units, generatedAt: new Date().toISOString() };
  };
  return async (
    filter: DataFilter,
    includePeriods = false,
  ): Promise<MetricsResult> => {
    const result = await loadWindow(filter);
    if (!includePeriods) return result;
    const windows: { from: string; to: string }[] = [];
    const selectedMonth = filter.to.slice(0, 8) + "01";
    for (let offset = 12; offset >= 0; offset--) {
      const from = shiftMonth(selectedMonth, -offset, false);
      const end = new Date(shiftMonth(from, 1, false));
      end.setUTCDate(0);
      const to = offset === 0 ? filter.to : end.toISOString().slice(0, 10);
      windows.push({ from, to });
    }
    for (const offset of [1, 3, 12])
      windows.push({
        from: shiftMonth(filter.from, -offset),
        to: shiftMonth(filter.to, -offset),
      });
    // Request-local grouped results only; no cross-request cache or concurrent DB fan-out.
    // ponytail: four grouped reads/unit plus current reads; batch units if unit count grows.
    const grouped = new Map<
      string,
      Map<QueryKind, Record<string, unknown>[] | Error>
    >();
    if (filter.payor === "All")
      for (const key of filter.unitKeys) {
        checkRequest();
        const unit = UNIT_BY_KEY.get(key)!;
        const batches = new Map<QueryKind, Record<string, unknown>[] | Error>();
        grouped.set(key, batches);
        const values = [
          ...params(filter, unit),
          ...windows.flatMap((w) => [w.from, w.to]),
        ];
        const kinds: QueryKind[] = ["core", "reasons"];
        if (filter.base === "advised") kinds.push("matrix");
        if (unit.master) kinds.push("service");
        for (const kind of kinds) {
          checkRequest();
          try {
            batches.set(
              kind,
              await source(periodSql(kind, windows.length), values),
            );
          } catch (error) {
            logSourceFailure(kind, error);
            batches.set(kind, new Error("Period aggregate unavailable"));
            if (kind === "core") break;
          }
        }
      }
    const periods: MetricsPeriod[] = [];
    for (const [index, window] of windows.entries()) {
      checkRequest();
      const query: WindowSource = async (kind, _, values) => {
        const unit = filter.unitKeys.find(
          (key) => UNIT_BY_KEY.get(key)!.captured === values[3],
        )!;
        const rows = grouped.get(unit)?.get(kind);
        if (rows instanceof Error) throw rows;
        return (rows ?? []).filter(
          (row) =>
            (typeof row.period_id === "number" ||
              (typeof row.period_id === "string" &&
                /^\d+$/.test(row.period_id))) &&
            Number(row.period_id) === index,
        );
      };
      periods.push({
        ...window,
        units: (await loadWindow({ ...filter, ...window }, true, query)).units,
      });
    }
    const months = periods.slice(0, 13);
    const previous = { MoM: periods[13], QoQ: periods[14], YoY: periods[15] };
    result.periods = { months, previous };
    return result;
  };
}

/** Shift calendar dates, preserving month-end and clamping other days. */
function shiftMonth(value: string, offset: number, preserveEnd = true): string {
  const date = new Date(value);
  const day = date.getUTCDate();
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + offset);
  const targetEnd = new Date(date);
  targetEnd.setUTCMonth(targetEnd.getUTCMonth() + 1, 0);
  date.setUTCDate(
    preserveEnd && day === end.getUTCDate()
      ? targetEnd.getUTCDate()
      : Math.min(day, targetEnd.getUTCDate()),
  );
  return date.toISOString().slice(0, 10);
}

// Cache only a completed value: pending/abandoned SDK work is invocation-local.
let credentials: RedshiftCredentials | undefined;
/** Lazy connection; importing never loads credentials or source data. */
export async function loadMetrics(
  filter: DataFilter,
  includePeriods = false,
): Promise<MetricsResult> {
  checkRequest();
  validate(filter);
  if (filter.payor !== "All")
    return createMetricsLoader(async () => [])(filter, includePeriods);
  return withRedshift(
    (query) => createMetricsLoader(query)(filter, includePeriods),
    async (signal) => {
      const value = credentials ?? (await loadRedshiftCredentials(signal));
      checkRequest();
      credentials = value;
      return value;
    },
  );
}
