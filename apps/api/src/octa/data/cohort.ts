import type { UnitDef } from "../units.js";
import { SHEET_NON_ADMITTING } from "./overview.js";
import { REPORTED_RULES_TO, reportedRules } from "./reported-rules.js";

// Exact import tuple of the authorized Hitech PBIP: the only unit whose bi_doc labels are, by
// definition, what the PBI page filter sees. Evidence and lineage: SOURCE_COHORT.md.
export const isPbiReferenceUnit = (unit: UnitDef): boolean =>
  unit.key === "hitech" &&
  unit.opvisit === "HITECH CITY" &&
  unit.captured === "hitech" &&
  unit.admission === "CARE Hospital Hi-Tech City" &&
  unit.doc === "HITECH";

// Recovered PBI Conversion - Admission page + admission[ER OP-IP Flag]: the specialty names a unit's
// care.doc vocabulary is checked against (LABEL_PROFILE below). Not the non-admitting list, which is
// overview.ts SHEET_NON_ADMITTING (owner, 2026-12-02).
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
// Same specialty under another label, per the mapping sheet Ritesh Mittal signed off (ClickUp 86bc0v3zp,
// Specialty Mapping.xlsx: BBSR2 DIABETOLOGY -> Endocrinology). Only Bhubaneswar has this label.
export const EXCLUDED_LABEL_ALIASES = ["diabetology"] as const;
const quoted = (labels: readonly string[]) =>
  labels.map((s) => `'${s.toLowerCase()}'`).join(",");
const excluded = quoted([...EXCLUDED_SPECIALTIES, ...EXCLUDED_LABEL_ALIASES]);

// Reviewed labels that stay in the cohort. The same sheet keeps Medical and Haemato Oncology as their
// own lines, neither maps to an excluded name, and PBI's list leaves both in at Hitech.
// haematology: one Bhubaneswar doctor with one lead (live, 2026-11-09), on neither sheet. Kept in
// like Haemato Oncology, since the owner keeps haemato-oncology in OP to IP; flipping it to the
// excluded Oncology/Haematology is a one-line owner call, and moves at most that one lead.
export const RETAINED_LABELS = [
  "medical oncology",
  "haemato oncology",
  "haematology",
] as const;

// Owner decision: same formulas for all units. But labels differ per unit, and a label the exact
// NOT IN cannot see would silently not be excluded, so each unit must prove its vocabulary from
// care.doc: it has labels, at least one is an exact excluded name, and none merely resembles one.
// Surgical Oncology is deliberately not a variant: PBI's list does not exclude it at Hitech.
const LABEL_VARIANT =
  "anaesth|anesth|dental|dentist|dermat|diabet|endocrin|nuclear|ophthal|physio|psychiat|emergency|haemat|hemat|radiation|radiother|^oncology$";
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

// Owner decision 2026-12-01, CARE's payor mapping sheet: these eleven company types are CTI; ESI/CGHS
// Cash, ESI/CGHS Credit (where HIS files ECHS) and a blank type are Non-CTI (a blank type is shown as an
// unknown-payor count). Physical values of opvisit.comptype, master."company type" and captured
// admission_payor, profiled live 2026-12-01.
export const CTI_PAYOR_TYPES = [
  "cash patient",
  "international cash",
  "international credit",
  "corporate cash",
  "corporate credit",
  "tpa cash",
  "tpa credit",
  "insurance",
  "staff",
  "sangham",
  "pranaam",
] as const;
const CTI_LIST = CTI_PAYOR_TYPES.map((t) => `'${t}'`).join(",");
/**
 * Owner decision 2026-12-01: HIS files government schemes (Aarogyasri, Arogya Bhadratha, EHS, Ayushman
 * Bharat, CGHS, ECHS, ESIC, JHS) under Corporate Cash or Corporate Credit as well as under ESI/CGHS, so a
 * Corporate row is tagged by its company name too. In Dec 2025 - Oct 2026 that is 5,464 of 57,204
 * admissions and 16,449 of 435,660 OP visits. Such a row reads as SCHEME_PAYOR, which is Non-CTI.
 */
export const SCHEME_PAYOR = "Scheme";
export const SCHEME_NAME_PATTERN =
  "AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)";
const CORPORATE_TYPES = "'corporate cash','corporate credit'";
/** A row's payor type from its company type and name: a Corporate row with a scheme name is SCHEME_PAYOR. */
export const schemeAwarePayor = (type: string, name: string) =>
  `CASE WHEN LOWER(TRIM(${type})) IN (${CORPORATE_TYPES}) AND UPPER(${name}) ~ '${SCHEME_NAME_PATTERN}' THEN '${SCHEME_PAYOR}' ELSE ${type} END`;
/** An OP visit's payor (care.opvisit o). */
export const VISIT_PAYOR = schemeAwarePayor("o.comptype", "o.companyname");
/** A census row's payor (care.master m). */
export const MASTER_PAYOR = schemeAwarePayor(
  'm."company type"',
  'm."company name"',
);
/**
 * Captured admission_payor carries a type but no company name, so a Corporate one takes SCHEME_PAYOR when
 * the patient's visit or census payor (already name-aware) says the company is a scheme.
 */
const capturedPayor = (...others: string[]) =>
  `CASE WHEN LOWER(TRIM(c.admission_payor)) IN (${CORPORATE_TYPES}) AND '${SCHEME_PAYOR.toLowerCase()}' IN (${others.map((o) => `LOWER(${o})`).join(",")}) THEN '${SCHEME_PAYOR}' ELSE c.admission_payor END`;
/** True for the selected payor group. A NULL type counts as Non-CTI, so never lets NOT IN drop it. */
export const payorIs = (group: "CTI" | "Non-CTI", type: string) =>
  `COALESCE(LOWER(TRIM(${type})),'') ${group === "CTI" ? "IN" : "NOT IN"} (${CTI_LIST})`;
/** A lead's payor type on captured row c: admission_payor, then vp, the visit on the same UHID and date. */
export const LEAD_PAYOR = `COALESCE(${capturedPayor("vp.t")},vp.t)`;
/**
 * Compliance's payor on captured row c (owner decisions 2026-11-21 and 2026-11-23): the bill's, vp, its
 * OPD visit on the same UHID and date, so captured and OPD billed split on one basis. A capture with no
 * single-typed visit that day takes its own admission payor, then cp, the patient's type in the service
 * census; only a capture with none of the three is Non-CTI. Compliance reads only.
 */
export const BILL_PAYOR = `COALESCE(vp.t,${capturedPayor("vp.t", "cp.t", "cp0.t")},cp.t,cp0.t)`;
/**
 * Admitted from advised by payor (owner decision 2026-12-07, CTI_NONCTI workbook, every month): a converted
 * lead is classed by the admission payor captured on the lead (scheme-aware as BILL_PAYOR reads it), and
 * a lead with a blank admission payor by its OPD bill's payor (BILL_PAYOR). Never matched to HIS by UHID.
 * Advised, the denominator, stays by BILL_PAYOR, so a small group's ratio can pass 100%.
 */
export const ADMITTED_PAYOR = `COALESCE(NULLIF(TRIM(${capturedPayor("vp.t", "cp.t", "cp0.t")}),''),${BILL_PAYOR})`;
/**
 * The service census (care.master, the revenue report) as the last payor source: each patient's
 * company type over the last 365 days of billing, the latest invoice's where the patient had two.
 * Grouping 13 M census rows takes about 12 s, the app's whole limit, so a procedure stores it
 * (docs/sql/octa-census-payor.sql).
 */
export const CENSUS_PAYOR_TABLE = "care.octa_census_payor";
/**
 * Matches the census to captured row c. Most hospitals' billing writes the registration number with a
 * stray ".0" (102,002 of the table's 341,215 patients, 2026-11-23), so cp0 matches that spelling. One
 * row per patient in each spelling, so neither join duplicates a lead.
 */
export const CENSUS_PAYOR_JOIN = `LEFT JOIN ${CENSUS_PAYOR_TABLE} cp ON cp.r=TRIM(c.uhid::varchar) LEFT JOIN ${CENSUS_PAYOR_TABLE} cp0 ON cp0.r=TRIM(c.uhid::varchar)||'.0'`;
/**
 * Visit types per unit, patient and date, where a visit with two types stays NULL rather than picking
 * one. scope is a relation with unit_key and lower-cased op. Metrics and the drill both read this.
 */
export const visitPayorSelect = (scope: string, within = "") =>
  `SELECT s.unit_key,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${VISIT_PAYOR})))=1 THEN MIN(${VISIT_PAYOR}) END t FROM care.opvisit o JOIN ${scope} s ON LOWER(TRIM(o.unitname))=s.op${within ? ` WHERE ${within}` : ""} GROUP BY s.unit_key,TRIM(o.registrationno::varchar),o.date`;
/** Matches vp to captured row c; alias names the relation holding the row's unit_key. */
export const visitPayorOn = (alias: string) =>
  `vp.unit_key=${alias}.unit_key AND vp.r=TRIM(c.uhid::varchar) AND vp.dt=c.cons_date`;
// admission_report has only companyname. master holds both name and type, covering 2143 of 2145
// Hitech-and-Nampally March 2026 admissions; a name with two types stays NULL rather than picking one.
const NAMED_MASTER_PAYOR = schemeAwarePayor('"company type"', '"company name"');
/** Each company name's one payor type over care.master (NULL where a name has two). */
export const COMPANY_TYPE_SELECT = `SELECT LOWER(TRIM("company name")) k,CASE WHEN COUNT(DISTINCT LOWER(TRIM(${NAMED_MASTER_PAYOR})))=1 THEN MIN(${NAMED_MASTER_PAYOR}) END t FROM care.master GROUP BY 1`;
export const COMPANY_TYPE = `company_type AS (${COMPANY_TYPE_SELECT})`;
/**
 * COMPANY_TYPE scans all of care.master (14 M rows, about 12 s) in every statement that reads it. A
 * procedure stores its result (docs/sql/octa-company-type.sql), built from the same rows the statement
 * reads: billing before the D-1 day (d1.ts), the day kept in upto. withLeadSource reads the stored
 * table instead only while its upto is today's D-1 day, so the payor of every admission is the same
 * either way; otherwise, or when the table is absent or unreadable, the statement keeps COMPANY_TYPE.
 */
export const COMPANY_TYPE_TABLE = "care.octa_company_type";
export const COMPANY_TYPE_STORED = `company_type AS (SELECT k,t FROM ${COMPANY_TYPE_TABLE})`;

/** Source lost reasons that are not a lost patient: such a lead is neither Lost nor counted against it. */
export const BAD_LOST =
  "'Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised'";
/** The source's own expiries. They are already marked lost by the source and read as Aged out. */
const SOURCE_EXPIRED = (prefix = "") =>
  `${prefix}lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days')`;
/** Calendar days after which an open advised lead leaves the pipeline (D-50): age 90 is day 91. */
export const LEAD_LIFE_DAYS = 90;
/**
 * Spec D-50/D-53: an advised lead the source still holds open (not converted, not marked lost) on
 * day 91 since its consult date, calendar age 90 or more, is Lost with the reason "Aged out". The
 * exact complement of the pipeline's age under 90, so Won + Lost + Pipeline = Advised. A lead that
 * converts later is marked converted by the source and is Won, never this. Column prefix: "" or "c.".
 */
export const agedOutLead = (prefix = "") =>
  `(${prefix}admission=1 AND ${prefix}"admission converted"=0 AND ${prefix}"admission lost"=0 AND ${pastLife(`${prefix}cons_date::date`)})`;
/**
 * Owner decision 2026-12-04 (match Power BI before December): a lead advised before 1 Dec 2026 never
 * ages out here. It stays open until the source marks it won or lost, as Power BI counts it; the
 * 90-day life applies to leads advised from 1 Dec. date is an SQL date expression.
 */
export const LIFE_RULE_FROM = REPORTED_RULES_TO;
// Owner decision 2026-12-05: no lead is aged out or marked lost here, whatever its age or advice date;
// won and lost come from the source only, and every other advised lead is pipeline "until we say so".
// The 90-day life stays in the code (the older tests' rules) and comes back by switching it on here.
export const AGE_OUT_LEADS = false;
export const withinLife = (date: string) =>
  reportedRules.on
    ? AGE_OUT_LEADS
      ? `(${date} > current_date-${LEAD_LIFE_DAYS} OR ${date} < '${LIFE_RULE_FROM}')`
      : "1=1"
    : `${date} > current_date-${LEAD_LIFE_DAYS}`;
export const pastLife = (date: string) =>
  reportedRules.on
    ? AGE_OUT_LEADS
      ? `(${date} <= current_date-${LEAD_LIFE_DAYS} AND ${date} >= '${LIFE_RULE_FROM}')`
      : "1=0"
    : `${date} <= current_date-${LEAD_LIFE_DAYS}`;
/** Marked lost by the source, with a reason that is a lost patient. */
export const markedLostLead = (prefix = "") =>
  `(${prefix}admission=1 AND ${prefix}"admission converted"=0 AND ${prefix}"admission lost"=1 AND COALESCE(${prefix}lead_lost_reason,'') NOT IN (${BAD_LOST}))`;
/**
 * Every Lost figure: marked lost by the source, or aged out (agedOutLead). The two never overlap,
 * since one needs the source's lost flag and the other its absence, so nothing counts twice.
 */
export const lostLead = (prefix = "") =>
  `(${markedLostLead(prefix)} OR ${agedOutLead(prefix)})`;
/**
 * Within Lost, the leads in the "Aged out" segment: the source's 60- and 90-day expiries, which it
 * has already marked lost, and the leads aged out here (lost flag still 0).
 */
export const agedOutWithinLost = (prefix = "") =>
  `(${prefix}"admission lost"=0 OR ${SOURCE_EXPIRED(prefix)})`;
/** What a lost list shows as a lead's reason: the source's, or "Aged out" for one aged out here. */
export const leadLostReason = (prefix = "") =>
  `CASE WHEN ${agedOutLead(prefix)} THEN 'Aged out' ELSE ${prefix}lead_lost_reason END`;

/**
 * The lost-reason segment of a lead: what the chart labels and the list narrows by, so the two can't
 * disagree. Open-ended on purpose, since any other reason is its own segment as the source wrote it.
 * No reason, or only blanks, is the one "(blank)" segment. Only ever read on a Lost lead (lostLead),
 * so a lead without the source's lost flag here is one aged out. Column prefix: "" or "c.".
 */
export const lostReasonGroup = (prefix = "") =>
  `CASE WHEN ${agedOutWithinLost(prefix)} THEN 'Aged out' WHEN ${prefix}lead_lost_reason LIKE 'Chose another hospital%' THEN 'Move to Another Hospital' ELSE COALESCE(NULLIF(TRIM(${prefix}lead_lost_reason),''),'(blank)') END`;

/** What a list calls a lead's admission type: the Case Mix rule, with anything else as Unclassified. */
export const leadAdmissionType = (prefix = "") =>
  `CASE WHEN ${prefix}admissiontype='MM' THEN 'Medical' WHEN ${prefix}admissiontype IN ('Surgery','DC') THEN 'Surgical' ELSE 'Unclassified' END`;
/** The payor name a patient row shows: PBI's Pipeline_payors, blank as Not Marked. */
export const leadPayorName = (prefix = "") =>
  `COALESCE(${prefix}estimate_payors,'Not Marked')`;
/** PBI 'Estimate Status': the estimate is not blank. Sections count it the same way. */
export const leadEstimateGiven = (prefix = "") =>
  `CASE WHEN ${prefix}estimate IS NOT NULL THEN 'Yes' ELSE 'No' END`;
/** A challenge as the pipeline tables label it. */
/** The lead's challenge. The source writes both "Not Marked" (its default) and "Not marked": one tag. */
export const leadChallenge = (prefix = "") =>
  `CASE WHEN LOWER(TRIM(${prefix}challenge))='not marked' THEN 'Not marked' ELSE COALESCE(NULLIF(TRIM(${prefix}challenge),''),'(blank)') END`;
/** The card's ARPD price per lead (engine price_doc and ar). One row per key, so a join never fans out. */
export const LEAD_PRICE_DOC_SELECT =
  "SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)";
export const LEAD_ARPD_SELECT =
  "SELECT LOWER(TRIM(unit)) arpd_unit,LOWER(TRIM(odep)) dept,MAX(arpd::float) price FROM care.arpd GROUP BY LOWER(TRIM(unit)),LOWER(TRIM(odep))";

/** Name, advice flag on the captured row, and what a billing row of that service looks like. */
export const SERVICES: readonly (readonly [string, string, string])[] = [
  ["pet", "petct", `"sub department name"='PET CT SCAN'`],
  ["ct", "ctscan", `"sub department name"='CT SCAN'`],
  ["mri", "mri", `"sub department name"='MRI'`],
  [
    "pharmacy",
    "pharmacy",
    // Every unit's outpatient pharmacy: OP PHARMACY-CH/-BJO/-COO/-BBO/-MSO, "OP pharmacy (Indore)",
    // "OP PHARMACY (Malakpet)" and the like (care.master, Oct-Nov 2026). Not IP, OT, Cath Lab or ER.
    `UPPER(TRIM("department name")) LIKE 'OP PHARMACY%'`,
  ],
  ["lab", "lab", `"department name"='LABORATORY'`],
];

/**
 * care.master's patient number as the captured row writes it. From November 2026 the feed carries
 * "30034549.0" for every unit but Healthcity-Vizag (Hi-Tech: 108,565 of 109,812 November rows), which
 * matched no captured UHID and left every bill-matched service conversion at zero. The suffix is cut,
 * nothing else changes, so earlier months and Healthcity read exactly as before.
 */
export const masterUhid = (alias = "m") => {
  const raw = `TRIM(${alias}."registration no"::varchar)`;
  return `CASE WHEN ${raw} LIKE '%.0' THEN SUBSTRING(${raw},1,LENGTH(${raw})-2) ELSE ${raw} END`;
};

/**
 * Ultrasound bills: care.master OPD imaging lines in the ULTRASOUND and DOPPLERS sub departments
 * (verified 2026-11-19 on November rows of all 11 units: whole abdomen, KUB, TVS, small parts,
 * carotid and limb dopplers). Advice is the captured row's usg flag.
 */
export const USG_BILL = `"sub department name" IN ('ULTRASOUND','DOPPLERS')`;
/**
 * Radiotherapy bills (LINAC): Radiation Oncology's RADIOTHERAPY sub departments, OP and IP (IGRT,
 * VMAT, IMRT, 3DCRT, SRS/SBRT, simulation and RT planning). The department's CONSULTATION sub
 * departments are left out: the Radiation Oncology consultation is the advice, not the conversion.
 */
export const LINAC_BILL = `"sub department name" LIKE 'RADIATION ONCOLOGY RADIOTHERAPY%'`;
/**
 * Advised to LINAC: a captured prescription in the Radiation Oncology department. There is no LINAC
 * advice flag on the captured row; the radiation oncologist's prescription is the advice for
 * radiotherapy (verified 2026-11-19: Raipur 64 and Hi-Tech 10 such rows in 1-18 November, none elsewhere).
 */
export const linacAdvice = (prefix = "") =>
  `LOWER(TRIM(${prefix}department))='radiation oncology'`;
/** A unit runs LINAC when its doctor master names a Radiation Oncology department (spec E: named at onboarding). */
export const LINAC_DEPARTMENT_SELECT =
  "SELECT LOWER(TRIM(unit)) doc_unit,1 linac_dept FROM care.doc WHERE UPPER(TRIM(bi_doc))='RADIATION ONCOLOGY' GROUP BY LOWER(TRIM(unit))";

/**
 * Every service a Conversion tab shows: its advice on a captured row, and how it converts. A billed
 * service converts on a bill of its own inside the saved window (coverage column `bill`); OPP converts
 * when the unit marks the procedure converted after advice (spec D-06), so it has no bill.
 */
export const CONVERSION_SERVICES: readonly {
  id: string;
  advice: (prefix: string) => string;
  bill: string | null;
  marked?: (prefix: string) => string;
}[] = [
  { id: "pet", advice: (p) => `${p}"petct"=1`, bill: "pet" },
  { id: "ct", advice: (p) => `${p}"ctscan"=1`, bill: "ct" },
  { id: "mri", advice: (p) => `${p}"mri"=1`, bill: "mri" },
  { id: "usg", advice: (p) => `${p}"usg"=1`, bill: "usg" },
  { id: "lab", advice: (p) => `${p}"lab"=1`, bill: "lab" },
  { id: "pharm", advice: (p) => `${p}"pharmacy"=1`, bill: "pharmacy" },
  { id: "linac", advice: linacAdvice, bill: "linac" },
  {
    id: "opp",
    advice: (p) => `${p}"opp"=1`,
    bill: null,
    marked: (p) => `${p}"opp converted"=1`,
  },
];
/** The bills a Conversion tab matches: the engine's services, then ultrasound and radiotherapy. */
export const CONVERSION_BILLS: readonly (readonly [string, string])[] = [
  ...SERVICES.map(([name, , predicate]) => [name, predicate] as const),
  ["usg", USG_BILL],
  ["linac", LINAC_BILL],
];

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
/**
 * KPI sheet K21 (OP to IP without ER, ideal logic): the non-admitting specialties it filters from
 * admissions and OP billed, the app's one list (overview.ts SHEET_NON_ADMITTING, owner 2026-12-02).
 */
const K21_EXCLUDED = quoted(SHEET_NON_ADMITTING);
const k21Eligible = (field: string) =>
  `(${field} IS NULL OR ${field} NOT IN (${K21_EXCLUDED}))`;
/** A department label K21 keeps in OP to IP (an unmapped one included), as k21Eligible tests it. */
export const k21Admitting = (label: string | null) =>
  label === null ||
  label === "(unmapped)" ||
  !(SHEET_NON_ADMITTING as readonly string[]).includes(
    label.trim().toLowerCase(),
  );

// PBI's page filter is Not(doc[department_bi] In ...), which keeps a blank specialty and the
// blank dimension row of an unmapped doctor (regular relationship: opvisit/admission -> doc.op_doc).
const eligible = (field: string) =>
  `(${field} IS NULL OR ${field} NOT IN (${excluded}))`;
// PBI page Pipeline: the 11-specialty filter plus Not(doc[bi_Doc] In null), where model bi_Doc is
// physical department_bi. It reaches opd_captured over doctor -> doc.octa_doc (relationships.tmdl:52-55),
// a many-to-many and therefore limited relationship: no blank row, so a doctor absent from doc is
// dropped, and a doctor survives if any of its doc rows does.
export const LEAD_DOC_SELECT = `SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) pipeline_page FROM care.doc WHERE ${eligible("LOWER(bi_doc)")} GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)`;
/**
 * The pipeline's one cohort rule, shared by every pipeline read (owner decisions 2026-12-02 and
 * 2026-12-03). From PIPELINE_CUTOVER every open advised lead counts, whoever the doctor (the
 * "(unmapped)" rows hold leads with no mapped label). A lead advised (consult date) before it keeps
 * the Pipeline page doctor rule it was reported under: its doctor is a care.doc doctor with a
 * department_bi in an admitting department (LEAD_DOC_SELECT's pipeline_page=1). Periods before the
 * cut-over therefore read exactly as reported; no selected doctor or department bypasses the rule, so
 * every page shows the same pipeline for the same dates.
 */
/**
 * Owner decision 2026-12-03: figures for periods before this date were reported and must not change,
 * so the 2 Dec rule changes apply from it: the pipeline's cohort (pipelineLead) and the Flash and MoM
 * files' rows (platform/datasets.ts reportTable).
 */
export const RULES_CUTOVER = "2026-12-01";
export const PIPELINE_CUTOVER = RULES_CUTOVER;
/** The join that tags a lead with its doctor's Pipeline page flag, as alias.pipeline_page. */
export const pipelineDoctorJoin = (
  alias: string,
  docUnit: string,
  doctor: string,
) =>
  `LEFT JOIN (${LEAD_DOC_SELECT}) ${alias} ON ${alias}.doc_unit=${docUnit} AND ${alias}.k=LOWER(${doctor})`;
/** True when a lead counts in the pipeline: on or after the cut-over, or a Pipeline page doctor's. */
export const pipelineLead = (consDate: string, alias: string) =>
  // Owner decision 2026-12-04: before 1 Dec the pipeline is Power BI's — every mapped doctor's open
  // lead (the source narrowing in specialty.ts leaves unmapped doctors out), not only the admitting
  // departments' Pipeline page doctors.
  reportedRules.on
    ? "1=1"
    : `(${consDate}::date >= '${PIPELINE_CUTOVER}' OR COALESCE(${alias}.pipeline_page,0)=1)`;
/**
 * The page tables' department and doctor label per captured doctor: one single mapped value or
 * nothing, so a list narrowed by a label holds exactly the rows that table row counted.
 */
export const LEAD_LABEL_SELECT = `SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(octa_doc),' +',' ')) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doctor FROM care.doc GROUP BY 1,2`;

/**
 * Every unit's PBI report filters doc[bi_Doc] is not (Blank) on all pages, and model bi_Doc is the
 * physical department_bi. So an OPD-billed visit or a captured lead counts only when its doctor has a
 * care.doc row in the unit with a department_bi. Visits reach doc over doctorname -> op_doc, leads
 * over doctor -> octa_doc. DAX matches these keys case-insensitively and ignores trailing spaces.
 * Checked against every unit's PBI dataset for 3-5 Nov 2026: billed and captured matched only with
 * this filter (Raipur billed 1101, not 1120). One row per unit, side and key.
 *
 * Owner decision (approved build): a doctor with no care.doc row at all is still counted, on the
 * "(unmapped)" row, so their visits and captures are not lost. Only a doctor care.doc lists without a
 * department_bi stays out. mapped_doc therefore holds every listed doctor with counted=1 when any of
 * its rows has a department_bi; use countedDoctor() for the test.
 */
export const MAPPED_DOCTORS = `mapped_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,'op'::varchar side,LOWER(RTRIM(op_doc)) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) counted FROM care.doc WHERE op_doc IS NOT NULL GROUP BY 1,2,3
 UNION ALL SELECT LOWER(TRIM(unit)),'octa'::varchar,LOWER(RTRIM(octa_doc)),MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) FROM care.doc WHERE octa_doc IS NOT NULL GROUP BY 1,2,3)`;
/** A row joined to mapped_doc (alias mv or ml) counts toward billed and captured. */
export const countedDoctor = (alias: string) =>
  `(${alias}.k IS NULL OR ${alias}.counted=1)`;
// Redshift rejects correlated EXISTS / NOT EXISTS here ("correlated subquery pattern is not supported"),
// so both tests match a unit|doctor key against uncorrelated care.doc key sets instead. Same result:
// counted when the key is listed with a department_bi, or not listed at all.
const docKeySet = (column: string, withDepartment: boolean) =>
  `(SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(${column})) FROM care.doc WHERE unit IS NOT NULL AND ${column} IS NOT NULL${withDepartment ? " AND department_bi IS NOT NULL" : ""})`;
const countedKey = (key: string, column: string) =>
  `(COALESCE(${key},'') IN ${docKeySet(column, true)} OR COALESCE(${key},'') NOT IN ${docKeySet(column, false)})`;
/** The same test for a captured lead in a list: listed with a department_bi, or not listed at all. */
export const countedLeadDoctor = (docUnit: string, doctor: string) =>
  countedKey(`${docUnit}||'|'||LOWER(RTRIM(${doctor}))`, "octa_doc");
/**
 * The same test for an OPD-billed visit in a list (sections.ts MAPPED_VISIT, keyed by op_doc):
 * its HIS doctor is listed with a department_bi, or not listed at all.
 */
export const countedVisitDoctor = (docUnit: string, doctor: string) =>
  countedKey(`${docUnit}||'|'||${opDoctor(doctor)}`, "op_doc");
/**
 * A capture entered in the EMR rather than through OCTA. The PBIP reads a blank "captured by" as EMR
 * (opd_captured.tmdl:1106), but the source writes the literal 'EMR .' instead: no captured row since
 * 2025-11 has a blank one (Redshift, 2026-11-19), so both spellings count.
 */
export const emrCapture = (prefix = "") =>
  `(${prefix}"captured by" IS NULL OR UPPER(TRIM(${prefix}"captured by")) IN ('EMR','EMR.','EMR .'))`;
/** HIS doctor name to its OCTA spelling, department and OCTA department, from care.doc. One row per key. */
export const HIS_DOCTOR = `SELECT LOWER(TRIM(unit)) du,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,MAX(octa_doc) octa,MAX(bi_doc) dept,MAX(LOWER(TRIM(octa_dep))) odep FROM care.doc WHERE op_doc IS NOT NULL GROUP BY 1,2`;
/** Joins mapped_doc for a visit row; docUnit is the scope's doc unit, already lower-cased and trimmed. */
export const mappedVisitJoin = (docUnit: string, field: string, alias = "mv") =>
  `LEFT JOIN mapped_doc ${alias} ON ${alias}.side='op' AND ${alias}.doc_unit=${docUnit} AND ${alias}.k=${opDoctor(field)}`;
/** Joins mapped_doc for a captured-lead row; docUnit as for mappedVisitJoin. */
export const mappedLeadJoin = (docUnit: string, field: string, alias = "ml") =>
  `LEFT JOIN mapped_doc ${alias} ON ${alias}.side='octa' AND ${alias}.doc_unit=${docUnit} AND ${alias}.k=LOWER(RTRIM(${field}))`;

// One row per doc unit with labels; a unit without any keeps zero counts, read as unmapped.
export const LABEL_PROFILE = `label_rows AS (SELECT DISTINCT LOWER(TRIM(unit)) doc_unit,LOWER(bi_doc) lbl FROM care.doc),
 label_profile AS (SELECT doc_unit,COUNT(lbl) headline_label_mapped,COUNT(CASE WHEN lbl IN (${excluded}) THEN 1 END) headline_label_excluded,COUNT(CASE WHEN lbl NOT IN (${excluded},${quoted(RETAINED_LABELS)}) AND REGEXP_INSTR(lbl,'${LABEL_VARIANT}')>0 THEN 1 END) headline_label_variant FROM label_rows GROUP BY doc_unit)`;

// Duplicate identical mappings are harmless; no mapping or an all-null value is a blank, as in PBI.
// Conflicts could not refresh in PBI (one-side key / LOOKUPVALUE error), so they stay a blocker:
// do not choose MAX arbitrarily to conceal a nonunique LOOKUPVALUE. One row per doc unit and key.
const mapping = (key: string, value: string) =>
  `SELECT LOWER(TRIM(unit)) doc_unit,LOWER(${key}) k,CASE WHEN COUNT(${value})=COUNT(*) AND COUNT(DISTINCT LOWER(${value}))=1 THEN MIN(LOWER(${value})) END v,CASE WHEN COUNT(DISTINCT LOWER(${value}))>1 OR (COUNT(${value})>0 AND COUNT(${value})<COUNT(*)) THEN 1 ELSE 0 END conflict FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(${key})`;

/** Conflicting care.doc pairs behind headline_unknown: doctor and department labels, no patient data. */
export const docConflictsSql = (units: string): string => {
  const pair = (name: string, key: string, value: string) =>
    `SELECT '${name}' mapping,LOWER(TRIM(unit)) doc_unit,LOWER(${key}) k,MIN(LOWER(${value})) lowest_label,MAX(LOWER(${value})) highest_label,COUNT(DISTINCT LOWER(${value})) value_count FROM care.doc WHERE LOWER(TRIM(unit)) IN (${units}) GROUP BY LOWER(TRIM(unit)),LOWER(${key}) HAVING COUNT(DISTINCT LOWER(${value}))>1 OR (COUNT(${value})>0 AND COUNT(${value})<COUNT(*))`;
  return [
    pair("op_doc>bi_doc", "op_doc", "bi_doc"),
    pair("octa_doc>op_doc", "octa_doc", "op_doc"),
    pair(
      "octa_dep>op_dep",
      "octa_dep",
      "REPLACE(op_dep,'EMERGENCY MEDICINE','EMERGENCY AND ACUTE CARE')",
    ),
  ].join(" UNION ALL ");
};

export const HEADLINE_SPECIALTY = `headline_specialty AS (${mapping("op_doc", "bi_doc")})`;
/** Specialty of a visit row: alias s is the scope row, the join alias is hs. */
export const headlineVisitJoin = (field: string) =>
  `LEFT JOIN headline_specialty hs ON hs.doc_unit=s.doc_unit AND hs.k=${opDoctor(field)}`;
export const VISIT_ELIGIBLE = k21Eligible("hs.v");

/**
 * Admission facts for every selected unit and window. The captured view is referenced once, and is
 * matched only against ER admissions: er_only and attribution_unknown both require an ER number,
 * so attribution cannot change any other row. A further reference
 * would evaluate the whole view again, because Redshift does not materialize a CTE (measured).
 * admissions emits unit_key, doc_unit, period_id and the admission columns; scope carries lower-cased
 * unit_key, loc, adm and doc_unit.
 * The 45-day ER rule (owner decision 2026-12-02): an ER admission is an OP conversion, not ER-only,
 * when the same unit has a captured lead on the same UHID, in the same department, with admission
 * advised, consulted in the 45 days up to the admission. The doctor no longer has to match.
 * As Power BI reads it (checked row by row, Hitech Feb 2026: 545 of 548 ER admissions agree): an
 * admission is ER when it carries an ER number, whatever its admission_from, and the department is
 * each doctor's care.doc bi_doc (the lead's octa_doc, the admission's op_doc). A conflicting bi_doc
 * for the lead's doctor makes the admission's attribution unknown.
 */
export function headlineCtes(admissions: string, scope = "scope"): string {
  return `${HEADLINE_SPECIALTY},
 er_department AS (${mapping("octa_doc", "bi_doc")}),
 admission_scope AS (${admissions}),
 admission_keys AS (SELECT a.*,a.admissiondate::date a_date,LOWER(TRIM(a.facility)) a_facility,COALESCE(${admissionDoctor("a.doctorname")},'') a_doctor,COALESCE(LOWER(a.speciality),'') a_speciality,CASE WHEN NULLIF(TRIM(a.ernumber::varchar),'') IS NOT NULL THEN 1 ELSE 0 END is_er FROM admission_scope a),
 er_keys AS (SELECT DISTINCT unit_key,doc_unit,a_doctor,registrationno,a_date,a_facility,a_speciality FROM admission_keys WHERE is_er=1 AND registrationno IS NOT NULL),
 er_captured AS (SELECT s.unit_key,s.adm,${numericUhid("e.uhid")} uhid_num,e.cons_date,sp.v dept_,COALESCE(sp.conflict,0) lookup_conflict FROM care.opd_captured_ultimate e JOIN ${scope} s ON LOWER(TRIM(e.location))=s.loc LEFT JOIN er_department sp ON sp.doc_unit=s.doc_unit AND sp.k=LOWER(e.doctor) WHERE ${capturedImport("e.")} AND e.admission=1 AND e.cons_date::date BETWEEN (SELECT MIN(admissiondate)::date-45 FROM admission_scope) AND (SELECT MAX(admissiondate)::date FROM admission_scope)),
 er_match AS (SELECT a.unit_key,a.registrationno r,a.a_date ad,a.a_facility fac,a.a_speciality spec_key,
 MAX(CASE WHEN e.dept_ IS NOT NULL AND e.dept_=ad.v THEN 1 ELSE 0 END) op_match,
 MAX(CASE WHEN e.lookup_conflict>0 THEN 1 ELSE 0 END) unknown_match
 FROM er_keys a LEFT JOIN headline_specialty ad ON ad.doc_unit=a.doc_unit AND ad.k=a.a_doctor JOIN er_captured e ON e.unit_key=a.unit_key AND e.adm=a.a_facility AND e.uhid_num=a.registrationno AND e.cons_date::date BETWEEN a.a_date-45 AND a.a_date GROUP BY a.unit_key,a.registrationno,a.a_date,a.a_facility,a.a_speciality),
 er_attribution AS (SELECT a.*,s.v headline_specialty,COALESCE(s.conflict,0) specialty_conflict,COALESCE(m.op_match,0) op_match,COALESCE(m.unknown_match,0) unknown_match
 FROM admission_keys a LEFT JOIN er_match m ON m.unit_key=a.unit_key AND m.r=a.registrationno AND m.ad=a.a_date AND m.fac=a.a_facility AND m.spec_key=a.a_speciality LEFT JOIN headline_specialty s ON s.doc_unit=a.doc_unit AND s.k=a.a_doctor),
 classified_admissions AS (SELECT a.*,
 CASE WHEN is_er=1 AND op_match=0 AND unknown_match=0 THEN 1 ELSE 0 END er_only,
 CASE WHEN is_er=1 AND op_match=0 AND unknown_match=1 THEN 1 ELSE 0 END attribution_unknown
 FROM er_attribution a),
 headline_admissions AS (SELECT a.*,CASE WHEN ${k21Eligible("headline_specialty")} AND COALESCE(UPPER(TRIM(admission_from)),'') NOT IN ('OPP','DIALYSIS') AND er_only=0 AND attribution_unknown=0 THEN 1 ELSE 0 END eligible FROM classified_admissions a)`;
}

/**
 * OP to IP without non-admitting specialties, ER kept (review 2026-12-02): a headline_admissions row K21
 * would count but for its ER rule. K21's specialty list, dialysis and OPP left out, ER admissions in.
 */
export const ADMITTING_ADMISSION = `${k21Eligible("headline_specialty")} AND COALESCE(UPPER(TRIM(admission_from)),'') NOT IN ('OPP','DIALYSIS')`;

export const HEADLINE_MAPPING_BLOCKER =
  "Power BI exclusions recovered; care.doc op_doc→bi_doc (PBI department_bi) and octa_doc→op_doc / octa_dep→op_dep mappings or source coverage unavailable";
export const FEED_ABSENT_BLOCKER =
  "No OP, admission or captured-lead rows for this unit in the selected period";

// First captured-lead date per unit, care.captured_leads_summary, profiled 2026-11-07. Earlier dates
// are not in the feed, so an ER admission within 45 days of this date has only a part of its lookback.
const CAPTURED_FEED_START: Record<string, string> = {
  hitech: "2025-11-06",
  nampally: "2025-12-01",
  banjara: "2026-05-22",
  musheerabad: "2026-05-28",
  malakpet: "2026-05-29",
  indore: "2026-08-17",
  raipur: "2026-08-21",
  "vizag-ramnagar": "2026-08-24",
  "vizag-healthcity": "2026-08-24",
  bhubaneswar: "2026-08-29",
};
export const capturedFeedStart = (unitKey: string): string | undefined =>
  CAPTURED_FEED_START[unitKey];
const DAY_MS = 86_400_000;
/** Facts a reader needs to weigh this unit's headline. They qualify the number; they do not block it. */
export function headlineCaveats(unitKey: string, from: string): string[] {
  const caveats: string[] = [];
  const start = CAPTURED_FEED_START[unitKey];
  if (start && Date.parse(from) - 45 * DAY_MS < Date.parse(start))
    caveats.push(
      `Captured leads start ${start}, so the 45-day ER lookback is partial and ER conversions may be undercounted`,
    );
  // Profiled March and September 2026: 514 of 518 September ER admissions are booked under Emergency
  // And Acute Care, which is excluded, and those doctors never match an OP visit.
  if (unitKey === "nampally")
    caveats.push(
      "Nampally books ER admissions under Emergency And Acute Care, so almost none count as OP conversions and its ER count isn't comparable with other units",
    );
  return caveats;
}
