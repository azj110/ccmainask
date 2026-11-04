import type { UnitDef } from "../units.js";

// Exact import tuple in the authorized Hitech PBIP; other units are not clones.
// Evidence and physical-column lineage: SOURCE_COHORT.md.
export const hasHeadlineProfile = (unit: UnitDef): boolean =>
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

// Shared import eligibility only: ER lookback must NOT inherit report dates,
// selected doctor/casemix, admission-advice flags or headline exclusions.
export const capturedImport = (prefix = "") =>
  `${prefix}rank_in_concat=1 AND COALESCE(LOWER(TRIM(${prefix}"captured by")),'') NOT IN ('purnika','sachin')`;
const opDoctor = (field: string) =>
  `LOWER(REPLACE(REPLACE(TRIM(${field}),'  ',' '),'  ',' '))`;
const admissionDoctor = (field: string) =>
  `LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(${field}),'[[:cntrl:]]',''),'  ',' '),'  ',' '))`;
const eligible = (field: string) =>
  `${field} IS NOT NULL AND ${field} NOT IN (${excluded})`;

export function headlineCtes(admissions: string): string {
  // Duplicate identical mappings are harmless; conflicting/null mappings stay unknown.
  // Do not choose MAX arbitrarily to conceal a nonunique LOOKUPVALUE.
  const mapping = (key: string, value: string) =>
    `SELECT LOWER(${key}) k,CASE WHEN COUNT(${value})=COUNT(*) AND COUNT(DISTINCT LOWER(${value}))=1 THEN MIN(LOWER(${value})) END v FROM care.doc WHERE LOWER(TRIM(unit))=LOWER($7) GROUP BY LOWER(${key})`;
  const matching = `TRY_CAST(NULLIF(TRIM(e.uhid::varchar),'') AS BIGINT)=a.registrationno AND e.cons_date::date BETWEEN a.admissiondate::date-45 AND a.admissiondate::date AND ((LOWER(TRIM(a.facility))=LOWER($5) AND LOWER(TRIM(e.location))=LOWER($4)) OR (LOWER(TRIM(a.facility))=LOWER($14) AND LOWER(TRIM(e.location))=LOWER($13)))`;
  return `headline_specialty AS (${mapping("op_doc", "bi_doc")}),
 er_doctor AS (${mapping("octa_doc", "op_doc")}),
 er_specialty AS (${mapping("octa_dep", "REPLACE(op_dep,'EMERGENCY MEDICINE','EMERGENCY AND ACUTE CARE')")}),
 admission_scope AS (${admissions}),
 er_captured AS (SELECT e.uhid,CASE WHEN NULLIF(TRIM(e.uhid::varchar),'') IS NOT NULL AND TRY_CAST(NULLIF(TRIM(e.uhid::varchar),'') AS BIGINT) IS NULL THEN 1 ELSE 0 END invalid_uhid,e.cons_date,e.location,d.v doc_,s.v dept_ FROM care.opd_captured_ultimate e LEFT JOIN er_doctor d ON d.k=LOWER(e.doctor) LEFT JOIN er_specialty s ON s.k=LOWER(e.department) WHERE LOWER(TRIM(e.location)) IN (LOWER($4),LOWER($13)) AND ${capturedImport("e.")} AND e.cons_date::date BETWEEN (SELECT MIN(admissiondate)::date-45 FROM admission_scope) AND (SELECT MAX(admissiondate)::date FROM admission_scope)),
 headline_visits AS (SELECT o.*,s.v headline_specialty,CASE WHEN ${eligible("s.v")} THEN 1 ELSE 0 END eligible FROM o LEFT JOIN headline_specialty s ON s.k=${opDoctor("o.doctorname")}),
 er_attribution AS (SELECT a.*,s.v headline_specialty,
 CASE WHEN EXISTS (SELECT 1 FROM er_captured e WHERE ${matching} AND e.doc_=${admissionDoctor("a.doctorname")} AND e.dept_=LOWER(a.speciality)) THEN 1 ELSE 0 END op_match,
 CASE WHEN EXISTS (SELECT 1 FROM er_captured e WHERE ${matching} AND (e.doc_ IS NULL OR e.dept_ IS NULL)) THEN 1 ELSE 0 END unknown_match
 FROM admission_scope a LEFT JOIN headline_specialty s ON s.k=${admissionDoctor("a.doctorname")}),
 classified_admissions AS (SELECT a.*,
 CASE WHEN UPPER(COALESCE(admission_from,'')) LIKE '%EMERGENCY%' AND op_match=0 AND unknown_match=0 AND speciality IS NOT NULL AND registrationno IS NOT NULL THEN 1 ELSE 0 END er_only,
 CASE WHEN UPPER(COALESCE(admission_from,'')) LIKE '%EMERGENCY%' AND op_match=0 AND (unknown_match=1 OR speciality IS NULL OR registrationno IS NULL) THEN 1 ELSE 0 END attribution_unknown
 FROM er_attribution a),
 headline_admissions AS (SELECT a.*,CASE WHEN ${eligible("headline_specialty")} AND COALESCE(UPPER(TRIM(admission_from)),'') NOT IN ('OPP','DIALYSIS') AND er_only=0 AND attribution_unknown=0 THEN 1 ELSE 0 END eligible FROM classified_admissions a)`;
}

export const HEADLINE_MAPPING_BLOCKER =
  "Power BI exclusions recovered; care.doc op_doc→bi_doc (PBI department_bi) and octa_doc→op_doc / octa_dep→op_dep mappings or source coverage unavailable";
