import type { UnitDef } from "../../../src/octa/units.js";

// Exact import tuple of the authorized Hitech PBIP: the only unit whose bi_doc labels are, by
// definition, what the PBI page filter sees. Evidence and lineage: SOURCE_COHORT.md.
export const isPbiReferenceUnit = (unit: UnitDef): boolean =>
  unit.key === "hitech" &&
  unit.opvisit === "HITECH CITY" &&
  unit.captured === "hitech" &&
  unit.admission === "CARE Hospital Hi-Tech City" &&
  unit.doc === "HITECH";

// Recovered PBI Conversion - Admission page + admission[ER OP-IP Flag].
// doc_/dept_ are LOOKUPVALUE results, NOT columns of the Redshift captured view.
export const EXCLUDED_SPECIALTIES = [
  "Anaesthesiology",
  "Dental",
  "Dermatology",
  "Endocrinology",
  "Nuclear Medicine",
  "Oncology/Haematology",
  "Ophthalmology",
  "Physiotherapy",
  "Psychiatry",
  "Radiation Oncology",
  "Emergency And Acute Care",
] as const;
const excluded = EXCLUDED_SPECIALTIES.map((s) => `'${s.toLowerCase()}'`).join(
  ",",
);

// Owner decision: same formulas for all units. But labels differ per unit, and a label the exact
// NOT IN cannot see would silently not be excluded, so each unit must prove its vocabulary from
// care.doc: it has labels, at least one is an exact excluded name, and none merely resembles one.
// Surgical Oncology is deliberately not a variant: PBI's list does not exclude it at Hitech.
const LABEL_VARIANT =
  "anaesth|anesth|dental|dentist|dermat|endocrin|nuclear|ophthal|physio|psychiat|emergency|haemat|hemat|radiation|radiother|medical oncology|^oncology$";
export const LABEL_FIELDS = [
  "headline_label_mapped",
  "headline_label_excluded",
  "headline_label_variant",
];
export const UNIT_LABEL_BLOCKER =
  "This unit's care.doc bi_doc labels do not map to the Power BI specialty names, so excluded specialties cannot be applied";
/** Unknown only when the columns are absent; the emitted SQL always returns counts. */
export function unitLabelState(
  unit: UnitDef,
  mapped: number | null,
  exact: number | null,
  variant: number | null,
): "mapped" | "unmapped" | "unknown" {
  if (mapped === null || exact === null || variant === null) return "unknown";
  return mapped > 0 && exact > 0 && (variant === 0 || isPbiReferenceUnit(unit))
    ? "mapped"
    : "unmapped";
}

// Shared import eligibility only: ER lookback must NOT inherit report dates,
// selected doctor/casemix, admission-advice flags or headline exclusions.
export const capturedImport = (prefix = "") =>
  `${prefix}rank_in_concat=1 AND COALESCE(LOWER(TRIM(${prefix}"captured by")),'') NOT IN ('purnika','sachin')`;
const opDoctor = (field: string) =>
  `LOWER(REPLACE(REPLACE(TRIM(${field}),'  ',' '),'  ',' '))`;
const admissionDoctor = (field: string) =>
  `LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(${field}),'[[:cntrl:]]',''),'  ',' '),'  ',' '))`;
// Regex-guarded, not TRY_CAST: Redshift availability of TRY_CAST is unconfirmed. Capped at 18 digits so an
// overlong text UHID becomes unmatched rather than failing the whole statement on BIGINT overflow.
const NUMERIC_UHID = "'^[0-9]{1,18}$'";
const numericUhid = (field: string) =>
  `CASE WHEN REGEXP_INSTR(TRIM(${field}::varchar),${NUMERIC_UHID})>0 THEN CAST(TRIM(${field}::varchar) AS BIGINT) END`;
// PBI's page filter is Not(doc[department_bi] In ...), which keeps a blank specialty and the
// blank dimension row of an unmapped doctor (regular relationship: opvisit/admission -> doc.op_doc).
const eligible = (field: string) =>
  `(${field} IS NULL OR ${field} NOT IN (${excluded}))`;
// KPI sheet K21 (ideal logic): ten departments, without Emergency And Acute Care.
const k21Excluded = EXCLUDED_SPECIALTIES.filter(
  (s) => s !== "Emergency And Acute Care",
)
  .map((s) => `'${s.toLowerCase()}'`)
  .join(",");
const k21Eligible = (field: string) =>
  `(${field} IS NULL OR ${field} NOT IN (${k21Excluded}))`;

// Report pages Conversion - Admission and Admission Lead Lost carry the 11-specialty filter; page
// Pipeline adds Not(doc[bi_Doc] In null), where model bi_Doc is physical department_bi. It reaches
// opd_captured over doctor -> doc.octa_doc (relationships.tmdl:52-55), a many-to-many and therefore
// limited relationship: no blank row, so a doctor absent from doc is dropped, and a doctor survives
// if any of its doc rows does. That differs from visits and admissions on purpose.
export const LEAD_PAGE_DOCTORS = `lead_doc AS (SELECT LOWER(octa_doc) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) pipeline_page FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) AND ${eligible("LOWER(bi_doc)")} GROUP BY LOWER(octa_doc))`;

export function headlineCtes(admissions: string): string {
  // Duplicate identical mappings are harmless; no mapping or an all-null value is a blank, as in PBI.
  // Conflicts could not refresh in PBI (one-side key / LOOKUPVALUE error), so they stay a blocker:
  // do not choose MAX arbitrarily to conceal a nonunique LOOKUPVALUE.
  const mapping = (key: string, value: string) =>
    `SELECT LOWER(${key}) k,CASE WHEN COUNT(${value})=COUNT(*) AND COUNT(DISTINCT LOWER(${value}))=1 THEN MIN(LOWER(${value})) END v,CASE WHEN COUNT(DISTINCT LOWER(${value}))>1 OR (COUNT(${value})>0 AND COUNT(${value})<COUNT(*)) THEN 1 ELSE 0 END conflict FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) GROUP BY LOWER(${key})`;
  // Redshift rejects many correlated forms (CASE WHEN EXISTS, OR EXISTS), so attribution is
  // aggregated once per distinct admission key and LEFT JOINed back. Row counts are preserved:
  // er_match has one row per key, and a NULL registrationno stays unmatched.
  const matching = `e.uhid_num=a.registrationno AND e.cons_date::date BETWEEN a.a_date-45 AND a.a_date AND ((a.a_facility=LOWER($5) AND LOWER(TRIM(e.location))=LOWER($4)) OR (a.a_facility=LOWER($14) AND LOWER(TRIM(e.location))=LOWER($13)))`;
  return `label_profile AS (SELECT COUNT(lbl) headline_label_mapped,COUNT(CASE WHEN lbl IN (${excluded}) THEN 1 END) headline_label_excluded,COUNT(CASE WHEN lbl NOT IN (${excluded}) AND REGEXP_INSTR(lbl,'${LABEL_VARIANT}')>0 THEN 1 END) headline_label_variant FROM (SELECT DISTINCT LOWER(bi_doc) lbl FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7)) l),
 headline_specialty AS (${mapping("op_doc", "bi_doc")}),
 er_doctor AS (${mapping("octa_doc", "op_doc")}),
 er_specialty AS (${mapping("octa_dep", "REPLACE(op_dep,'EMERGENCY MEDICINE','EMERGENCY AND ACUTE CARE')")}),
 admission_scope AS (${admissions}),
 er_captured AS (SELECT e.uhid,${numericUhid("e.uhid")} uhid_num,e.cons_date,e.location,d.v doc_,s.v dept_,COALESCE(d.conflict,0)+COALESCE(s.conflict,0) lookup_conflict FROM care.opd_captured_ultimate e LEFT JOIN er_doctor d ON d.k=LOWER(e.doctor) LEFT JOIN er_specialty s ON s.k=LOWER(e.department) WHERE LOWER(TRIM(e.location)) IN (LOWER($4),LOWER($13)) AND ${capturedImport("e.")} AND e.cons_date::date BETWEEN (SELECT MIN(admissiondate)::date-45 FROM admission_scope) AND (SELECT MAX(admissiondate)::date FROM admission_scope)),
 headline_visits AS (SELECT o.*,s.v headline_specialty,COALESCE(s.conflict,0) specialty_conflict,CASE WHEN ${k21Eligible("s.v")} THEN 1 ELSE 0 END eligible FROM o LEFT JOIN headline_specialty s ON s.k=${opDoctor("o.doctorname")}),
 admission_keys AS (SELECT a.*,a.admissiondate::date a_date,LOWER(TRIM(a.facility)) a_facility,COALESCE(${admissionDoctor("a.doctorname")},'') a_doctor,COALESCE(LOWER(a.speciality),'') a_speciality FROM admission_scope a),
 er_match AS (SELECT a.registrationno r,a.a_date ad,a.a_facility fac,a.a_doctor doc_key,a.a_speciality spec_key,
 MAX(CASE WHEN COALESCE(e.doc_,'')=a.a_doctor AND COALESCE(e.dept_,'')=a.a_speciality THEN 1 ELSE 0 END) op_match,
 MAX(CASE WHEN e.lookup_conflict>0 THEN 1 ELSE 0 END) unknown_match
 FROM (SELECT DISTINCT registrationno,a_date,a_facility,a_doctor,a_speciality FROM admission_keys) a JOIN er_captured e ON ${matching} GROUP BY a.registrationno,a.a_date,a.a_facility,a.a_doctor,a.a_speciality),
 er_attribution AS (SELECT a.*,s.v headline_specialty,COALESCE(s.conflict,0) specialty_conflict,COALESCE(m.op_match,0) op_match,COALESCE(m.unknown_match,0) unknown_match
 FROM admission_keys a LEFT JOIN er_match m ON m.r=a.registrationno AND m.ad=a.a_date AND m.fac=a.a_facility AND m.doc_key=a.a_doctor AND m.spec_key=a.a_speciality LEFT JOIN headline_specialty s ON s.k=a.a_doctor),
 classified_admissions AS (SELECT a.*,
 CASE WHEN UPPER(COALESCE(admission_from,'')) LIKE '%EMERGENCY%' AND op_match=0 AND unknown_match=0 THEN 1 ELSE 0 END er_only,
 CASE WHEN UPPER(COALESCE(admission_from,'')) LIKE '%EMERGENCY%' AND op_match=0 AND unknown_match=1 THEN 1 ELSE 0 END attribution_unknown
 FROM er_attribution a),
 headline_admissions AS (SELECT a.*,CASE WHEN ${k21Eligible("headline_specialty")} AND COALESCE(UPPER(TRIM(admission_from)),'') NOT IN ('OPP','DIALYSIS') AND er_only=0 AND attribution_unknown=0 THEN 1 ELSE 0 END eligible FROM classified_admissions a)`;
}

export const HEADLINE_MAPPING_BLOCKER =
  "Power BI exclusions recovered; care.doc op_doc→bi_doc (PBI department_bi) and octa_doc→op_doc / octa_dep→op_dep mappings or source coverage unavailable";
