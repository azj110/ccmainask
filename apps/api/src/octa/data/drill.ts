import { withRequestWork } from "@aster/runtime";
import { exportWork } from "../context.js";
import { withSplit } from "./split.js";
import {
  capturedImport,
  CONVERSION_BILLS,
  CONVERSION_SERVICES,
  emrCapture,
  LEAD_ARPD_SELECT,
  LEAD_LABEL_SELECT,
  pipelineDoctorJoin,
  pipelineLead,
  BILL_PAYOR,
  CENSUS_PAYOR_JOIN,
  LEAD_PRICE_DOC_SELECT,
  leadAdmissionType,
  leadChallenge,
  leadEstimateGiven,
  leadPayorName,
  lostReasonGroup,
  agedOutLead,
  pastLife,
  withinLife,
  agedOutWithinLost,
  LEAD_LIFE_DAYS,
  leadLostReason,
  lostLead,
  payorIs,
  visitPayorOn,
  visitPayorSelect,
  HIS_DOCTOR,
  countedLeadDoctor,
  countedVisitDoctor,
  VISIT_PAYOR,
} from "./cohort.js";
import { withRedshift } from "../../redshift-source.js";
import { resolveDoctor, type AggregateSource } from "./engine.js";
import { withLeadSource, type LeadSource } from "./lead-source.js";
import { withSpecialty, withReportedRules } from "./specialty.js";
import {
  arpdCte,
  savedInputs,
  serviceCoverage,
  type SavedInputs,
} from "./saved-inputs.js";
import {
  admissionTypeSchema,
  adviceFlagSchema,
  ageSubsetSchema,
  capturedSourceSchema,
  CAPTURED_LIST_KINDS,
  challengeSchema,
  departmentSchema,
  estimateGivenSchema,
  isLabelList,
  labelSchema,
  leadAgeBounds,
  leadAgeSchema,
  listRequest,
  listSortDirSchema,
  listSortSchema,
  MASKED_SORT_KEYS,
  narrowingFits,
  procedureSchema,
  pipelineAgeBounds,
  parsePipelineFocus,
  reasonGroupSchema,
  uhidsSchema,
  type DrillFilter,
  type PipelineFocus,
} from "./drill-filter.js";
import { pipelineFocusListSql } from "./sections.js";
import { UNIT_BY_KEY, UNITS } from "../units.js";

/** Oct 16 sign-off, every popup and export; labels are what the user reads. */
export const PATIENT_COLUMNS = [
  { key: "uhid", label: "UHID" },
  { key: "name", label: "Patient" },
  { key: "date", label: "Date" },
  { key: "unit", label: "Unit" },
  { key: "department", label: "Department" },
  { key: "doctor", label: "Doctor" },
  { key: "slm", label: "SLM" },
  { key: "payor", label: "Payor" },
  { key: "leadAge", label: "Lead age" },
  { key: "estimate", label: "Estimate amount" },
  { key: "reason", label: "Challenge or lost reason" },
  { key: "status", label: "Status" },
  { key: "lastActivity", label: "Last activity date" },
  { key: "remarks", label: "Remarks" },
  { key: "nextFollowUp", label: "Next follow-up date" },
] as const;

/** Lists that show only who and when (Compliance's two recon lists): popup, file and email alike. */
const SHORT_LIST_KINDS: readonly string[] = ["capNotBilled", "billedNotCap"];
const SHORT_LIST_KEYS: readonly string[] = [
  "uhid",
  "name",
  "date",
  "department",
  "doctor",
  "slm",
];
/** A list's columns, in order: what its popup, its Excel file and its email table show. */
export const listColumns = (
  kind: string,
): readonly { key: string; label: string }[] =>
  SHORT_LIST_KINDS.includes(kind)
    ? PATIENT_COLUMNS.filter((c) => SHORT_LIST_KEYS.includes(c.key))
    : [...PATIENT_COLUMNS, ...(LIST_EXTRA_COLUMNS[kind] ?? [])];

/** A list's own fields, shown after the signed-off ones (v21). Each arrives with its source mapping. */
export const LIST_EXTRA_COLUMNS: Record<
  string,
  readonly { key: string; label: string }[]
> = {
  recon: [
    { key: "admissionSource", label: "Admission source" },
    { key: "reconcileRemarks", label: "Reconcile remarks" },
  ],
  billedNotCap: [],
  billedVisits: [],
  capNotBilled: [],
  neverCalled: [],
  calls: [{ key: "callStatus", label: "Follow-up status" }],
  converted: [{ key: "conversionType", label: "Conversion type" }],
  // The procedure is the captured row's OCTA service ID: no catalogue names it in the source.
  opp: [
    { key: "procedure", label: "Procedure (service ID)" },
    { key: "oppStatus", label: "OPP status" },
  ],
};
/**
 * What a source mapping supplies. relation is a FROM clause aliased c that exposes the captured
 * columns this file reads (uhid, name, cons_date, location, department, doctor, assigned,
 * admissiontype, estimate_payors, estimate, challenge, last_activity_date, note, followupdate,
 * rank_in_concat, "captured by"). population is the list's WHERE predicate on c. extra holds one SQL
 * expression per LIST_EXTRA_COLUMNS key. status and source back the listStatus and listSource filters.
 */
export type ListSource = {
  /** A fixed FROM, or one built per request (bind adds a value) so it reads only the list's dates. */
  relation:
    | string
    | ((filter: DrillFilter, bind: (v: unknown) => string) => string);
  population: string;
  extra: Record<string, string>;
  status?: string;
  source?: string;
  /** A rupee amount per row (K06: the consultation tariff), summed in the list's summary. */
  amount?: string;
};
/**
 * ==================== PURNIKA'S SOURCE MAPPING GOES HERE ====================
 * Set a list's entry to its ListSource and nothing else changes: the popup, tiles, filters, sort,
 * Download, Email and the file's columns all work from this entry. Null keeps the list honestly
 * unavailable. Never point an entry at a guess.
 */
/**
 * SLM lists, from the SLM PBIP (opd_captured Lead Status2, Latest Disposition and Inorganic Leads
 * Converted) and the owner's decisions of 2026-11-09. A lead's calls are the care.call_center_data
 * rows on the same UHID, doctor and consult date. call_done: a "Call Completed" disposition among
 * them. call_tried: a call that did not complete (DNP, DND, Wrong Number, Rescheduled Call), which
 * counts as attempted. Neither: never attempted. The calls are summed once per lead key, so the
 * list stays one scan of the leads plus one of the call records. UHID is compared as text: it is
 * text on the summary table and a number on the call-centre table.
 */
const LEAD_DOCTOR_KEY = (column: string) =>
  `LOWER(REGEXP_REPLACE(TRIM(${column}),' +',' '))`;
const CALLS_BY_LEAD = `SELECT uhid::varchar uhid,${LEAD_DOCTOR_KEY("doctor")} k,date::date d,MAX(CASE WHEN disposition='Call Completed' THEN 1 ELSE 0 END) call_done,MAX(CASE WHEN disposition IN ('DNP','DND','Wrong Number','Rescheduled Call') THEN 1 ELSE 0 END) call_tried,MAX(LEFT(activity_date,19)) call_last FROM care.call_center_data GROUP BY 1,2,3`;
const LEADS_WITH_CALLS = `(SELECT c0.*,cc.call_done,cc.call_tried,cc.call_last FROM care.opd_captured_ultimate c0 LEFT JOIN (${CALLS_BY_LEAD}) cc ON cc.uhid=TRIM(c0.uhid::varchar) AND cc.k=${LEAD_DOCTOR_KEY("c0.doctor")} AND cc.d=c0.cons_date::date) c`;
// Open: neither converted nor lost, and under 90 days old (a lead aged out is Lost, D-53).
const OPEN_ADVISED = `c.admission=1 AND c."admission converted"=0 AND COALESCE(c."admission lost",0)<>1 AND ${withinLife("c.cons_date::date")}`;
const CALL_STATUS =
  "CASE WHEN c.call_done=1 THEN 'Follow-up completed' WHEN c.call_tried=1 THEN 'Attempted, not completed' ELSE 'Not attempted' END";
const CONVERSION_TYPE =
  "CASE WHEN c.call_done_before=1 THEN 'Inorganic' ELSE 'Organic' END";
/**
 * Recon lists (owner decision 2026-11-17). A patient is matched across sources by UHID: HIS writes it
 * as registrationno, OCTA as uhid. Each source is shaped like a captured row (columns this file reads)
 * so the popup, tiles, filters, Download and Email work unchanged. Doctors map to OCTA's spelling
 * through care.doc op_doc, as the Billed card's mapped-doctor rule does.
 */
const sqlText = (text: string) => `'${text.replace(/'/g, "''")}'`;
const unitCase = (column: string, field: "opvisit" | "admission") =>
  `CASE LOWER(TRIM(${column})) ${UNITS.filter((u) => u[field])
    .map((u) => `WHEN LOWER(${sqlText(u[field]!)}) THEN ${sqlText(u.captured)}`)
    .join(" ")} END`;
/**
 * KPI sheet K36 (owner decision 2026-11-19): a converted lead is inorganic only when a call was marked
 * completed before the patient's admission: the first HIS admission at the lead's hospital within
 * the 90-day window. A converted lead with no admission found keeps any completed call. Same rule
 * as the SLM page's call-coverage figures (sections.ts callCoverageSql).
 */
const CONVERTED_ADMISSION = `SELECT TRIM(l.uhid::varchar) uhid,${LEAD_DOCTOR_KEY("l.doctor")} k,l.cons_date::date d,MIN(a.admissiondate) ad FROM care.opd_captured_ultimate l JOIN care.admission_report a ON TRIM(a.registrationno::varchar)=TRIM(l.uhid::varchar) AND LOWER(${unitCase("a.facility", "admission")})=LOWER(TRIM(l.location)) AND a.admissiondate::date BETWEEN l.cons_date::date AND l.cons_date::date+90 WHERE l.admission=1 AND l."admission converted"=1 GROUP BY 1,2,3`;
const CALLS_BEFORE_ADMISSION = `SELECT r.uhid::varchar uhid,${LEAD_DOCTOR_KEY("r.doctor")} k,r.date::date d,MAX(CASE WHEN r.disposition='Call Completed' AND (m.ad IS NULL OR CASE WHEN r.activity_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN CAST(LEFT(r.activity_date,19) AS timestamp) END<m.ad) THEN 1 ELSE 0 END) call_done_before FROM care.call_center_data r LEFT JOIN (${CONVERTED_ADMISSION}) m ON m.uhid=r.uhid::varchar AND m.k=${LEAD_DOCTOR_KEY("r.doctor")} AND m.d=r.date::date GROUP BY 1,2,3`;
const CONVERTED_WITH_CALLS = `(SELECT c0.*,cc.call_done,cc.call_tried,cc.call_last,COALESCE(cb.call_done_before,0) call_done_before FROM care.opd_captured_ultimate c0 LEFT JOIN (${CALLS_BY_LEAD}) cc ON cc.uhid=TRIM(c0.uhid::varchar) AND cc.k=${LEAD_DOCTOR_KEY("c0.doctor")} AND cc.d=c0.cons_date::date LEFT JOIN (${CALLS_BEFORE_ADMISSION}) cb ON cb.uhid=TRIM(c0.uhid::varchar) AND cb.k=${LEAD_DOCTOR_KEY("c0.doctor")} AND cb.d=c0.cons_date::date) c`;
const docUnitOf = (captured: string) =>
  `CASE LOWER(TRIM(${captured})) ${UNITS.map((u) => `WHEN LOWER(${sqlText(u.captured)}) THEN LOWER(${sqlText(u.doc)})`).join(" ")} END`;
const opvisitOf = (captured: string) =>
  `CASE LOWER(TRIM(${captured})) ${UNITS.filter((u) => u.opvisit)
    .map(
      (u) =>
        `WHEN LOWER(${sqlText(u.captured)}) THEN LOWER(${sqlText(u.opvisit!)})`,
    )
    .join(" ")} END`;
/** The captured columns a non-lead row doesn't have, as NULLs of the right type. */
const LEAD_ONLY_NULLS = `NULL::varchar assigned,NULL::varchar admissiontype,NULL::float estimate,NULL::varchar challenge,NULL::varchar last_activity_date,NULL::varchar note,NULL::varchar followupdate,1 rank_in_concat,NULL::varchar "captured by",NULL::varchar lead_lost_reason,NULL::varchar servicename`;
/** The selected units' names in one source table, so every scan reads only those units. */
const namesIn = (
  filter: DrillFilter,
  field: "opvisit" | "admission" | "captured",
) =>
  filter.unitKeys
    .map((key) => UNIT_BY_KEY.get(key)?.[field])
    .filter((name): name is string => !!name)
    .map((name) => `LOWER(${sqlText(name)})`)
    .join(",") || "NULL";
const DOCTOR_KEY = (column: string) =>
  `LOWER(REGEXP_REPLACE(TRIM(${column}),' +',' '))`;
/**
 * KPI sheet K05/K07 match key: UHID + date + doctor, within the unit (owner, 2026-11-18; department
 * dropped 2026-12-05, as in capture-keys.ts: the doctor carries it, and care.doc's octa_dep spelling
 * drifted). A bill's doctor is read in OCTA's spelling through care.doc (op_doc -> octa_doc); a bill
 * whose doctor care.doc doesn't map can't match, so it stays billed-not-captured.
 */
const billKeys = (from: string, to: string, filter: DrillFilter) =>
  `SELECT DISTINCT LOWER(${unitCase("o.unitname", "opvisit")}) loc,TRIM(o.registrationno::varchar) uhid,o.date d,${DOCTOR_KEY("dm.octa")} doc FROM care.opvisit o LEFT JOIN (${HIS_DOCTOR}) dm ON dm.du=${docUnitOf(unitCase("o.unitname", "opvisit"))} AND dm.k=${DOCTOR_KEY("o.doctorname")} WHERE o.date BETWEEN ${from} AND ${to} AND LOWER(TRIM(o.unitname)) IN (${namesIn(filter, "opvisit")})`;
/**
 * The page tables' label for a billed visit (sections.ts visit_map): keyed by the HIS doctor's op_doc,
 * one single mapped value or nothing, so a list narrowed by a label holds the rows that cell counted.
 */
const VISIT_LABEL_SELECT = `SELECT LOWER(TRIM(unit)) du,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doctor FROM care.doc GROUP BY 1,2`;
/** Lists whose rows are billed visits: their labels come from VISIT_LABEL_SELECT, not lead_map. */
const VISIT_LIST_KINDS = ["billedVisits", "billedNotCap"];
/**
 * OPD visits billed in HIS (care.opvisit) for the selected units and dates, with the bill's doctor and
 * department in OCTA's spelling through care.doc, as every other list maps them, plus the page
 * tables' visit labels (visit_department, visit_doctor) and the HIS doctor (his_doctor).
 * notCaptured keeps only the visits with no OCTA capture on the same key (K05/K07). The Billed list
 * keeps every visit row, as the Flash report's OP Billed cell counts them (sections.ts matrixSql b).
 */
const billedVisitRows = (
  filter: DrillFilter,
  bind: (v: unknown) => string,
  notCaptured: boolean,
) => {
  const from = `${bind(filter.from)}::date`,
    to = `${bind(filter.to)}::date`;
  const visits = notCaptured
    ? `SELECT DISTINCT ${unitCase("unitname", "opvisit")} AS location,date,TRIM(registrationno::varchar) uhid,patientname,doctorname,companyname,comptype FROM care.opvisit WHERE date BETWEEN ${from} AND ${to} AND LOWER(TRIM(unitname)) IN (${namesIn(filter, "opvisit")})`
    : `SELECT ${unitCase("unitname", "opvisit")} AS location,date,TRIM(registrationno::varchar) uhid,patientname,doctorname,companyname,comptype FROM care.opvisit WHERE date BETWEEN ${from} AND ${to} AND LOWER(TRIM(unitname)) IN (${namesIn(filter, "opvisit")}) AND registrationno IS NOT NULL`;
  return `(SELECT o.location,o.date AS cons_date,o.uhid,o.patientname AS name,COALESCE(dm.dept,'(unmapped)') AS department,COALESCE(dm.octa,o.doctorname) AS doctor,o.companyname AS estimate_payors,${VISIT_PAYOR} AS admission_payor,0 admission,0 "admission converted",0 "admission lost",${LEAD_ONLY_NULLS},o.doctorname AS his_doctor,vm.department AS visit_department,vm.doctor AS visit_doctor
      FROM (${visits}) o
      LEFT JOIN (${HIS_DOCTOR}) dm ON dm.du=${docUnitOf("o.location")} AND dm.k=${DOCTOR_KEY("o.doctorname")}
      LEFT JOIN (${VISIT_LABEL_SELECT}) vm ON vm.du=${docUnitOf("o.location")} AND vm.k=${DOCTOR_KEY("o.doctorname")}${
        notCaptured
          ? `
      LEFT JOIN (SELECT DISTINCT LOWER(TRIM(x.location)) loc,TRIM(x.uhid::varchar) uhid,x.cons_date::date d,${DOCTOR_KEY("x.doctor")} doc FROM care.opd_captured_ultimate x WHERE ${capturedImport("x.")} AND x.cons_date::date BETWEEN ${from} AND ${to} AND LOWER(TRIM(x.location)) IN (${namesIn(filter, "captured")})) cap
        ON cap.loc=LOWER(o.location) AND cap.uhid=o.uhid AND cap.d=o.date AND cap.doc=${DOCTOR_KEY("dm.octa")}
      WHERE cap.uhid IS NULL`
          : ""
      }) c`;
};
/** OPD visits billed in HIS with no OCTA capture on the same key. */
const billedNotCaptured = (filter: DrillFilter, bind: (v: unknown) => string) =>
  billedVisitRows(filter, bind, true);
/** Every OPD visit billed in HIS: the Flash report's Billed cells, by doctor. */
const billedVisits = (filter: DrillFilter, bind: (v: unknown) => string) =>
  billedVisitRows(filter, bind, false);
/** Captures with no OPD bill in HIS on the same key. */
/**
 * Median billed first-consultation charge per OCTA doctor and captured location (K06 fallback). Too
 * slow to read on every list open (six months of care.master), so care.refresh_octa_consult_fee()
 * stores it in care.octa_consult_fee on the lists' schedule (docs/sql/octa-consult-fee.sql); lists
 * read that table. This text is the procedure's source: regenerate the SQL file when it changes.
 */
export const CONSULT_FEE_TABLE = "care.octa_consult_fee";
export const BILLED_CONSULT_FEE = `SELECT dm.loc,dm.k,MEDIAN(bm.fee) fee FROM (SELECT LOWER(TRIM("facility name")) fac,${DOCTOR_KEY('"rendering doctor"')} hk,"gross amount" fee FROM care.master WHERE opip='OPD' AND "invoice date">=current_date-180 AND "gross amount">100 AND UPPER("service name") LIKE '%CONSULTATION%' AND UPPER("service name") NOT LIKE '%FOLLOW%' AND UPPER("service name") NOT LIKE '%PRE-ANAESTHESIA%' AND UPPER("service name") NOT LIKE '%DIETICIAN%') bm JOIN (SELECT DISTINCT u.loc,u.fac,${DOCTOR_KEY("d.octa_doc")} k,${DOCTOR_KEY("d.op_doc")} hk FROM care.doc d JOIN (${UNITS.filter(
  (u) => u.master,
)
  .map(
    (u) =>
      `SELECT LOWER(${sqlText(u.doc)}) du,LOWER(${sqlText(u.captured)}) loc,LOWER(${sqlText(u.master!)}) fac`,
  )
  .join(
    " UNION ALL ",
  )}) u ON u.du=LOWER(TRIM(d.unit)) WHERE d.octa_doc IS NOT NULL AND d.op_doc IS NOT NULL) dm ON dm.fac=bm.fac AND dm.hk=bm.hk GROUP BY 1,2`;
/** The SQL file that creates care.refresh_octa_consult_fee() (docs/sql/octa-consult-fee.sql). */
export const consultFeeProcedureSql =
  () => `-- OCTA K06 (revenue leakage): each doctor's billed consultation charge, stored.
--
-- Why: where care.doc has no consultation tariff (Nampally and Indore carry none), leakage prices a
-- captured-not-billed visit at the doctor's median billed first-consultation charge over the last
-- 180 days, from care.master. Reading that on every list open took 7-12 s, at the app's 12 s limit.
--
-- What it changes: it ADDS one table (care.octa_consult_fee: location, doctor key, fee, refreshed_at;
-- no patient data) and one procedure (care.refresh_octa_consult_fee). It touches nothing else.
--
-- How it stays fresh: the app's warm Lambda calls the procedure each time it rebuilds the lists'
-- table (9 am, noon, 3, 6 and 9 pm IST), and builds it if it is missing.
--
-- Generated from apps/api/src/octa/data/drill.ts by scripts/sql/octa-consult-fee.mjs: edit there.
--
-- To remove: DROP PROCEDURE care.refresh_octa_consult_fee(); DROP TABLE care.octa_consult_fee;
-- (captured-not-billed lists then report unavailable until it is rebuilt).

CREATE OR REPLACE PROCEDURE care.refresh_octa_consult_fee() AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_consult_fee_next;
  CREATE TABLE care.octa_consult_fee_next DISTSTYLE ALL SORTKEY (loc, k) AS
  SELECT q.loc, q.k, q.fee, GETDATE() AS refreshed_at
  FROM (${BILLED_CONSULT_FEE}) q;
  DROP TABLE IF EXISTS care.octa_consult_fee;
  ALTER TABLE care.octa_consult_fee_next RENAME TO octa_consult_fee;
END;
$$ LANGUAGE plpgsql;
`;
const capturedNotBilled = (
  filter: DrillFilter,
  bind: (v: unknown) => string,
) => {
  const from = `${bind(filter.from)}::date`,
    to = `${bind(filter.to)}::date`;
  // K06: the consultation tariff of the patient's doctor, from care.doc (a fee of 0 is no tariff).
  // Where the tariff master has none (Nampally and Indore carry no fees), the doctor's median billed
  // first-consultation charge at that hospital over the last 180 days, from care.master: the HIS
  // doctor name (rendering doctor) maps to OCTA's through care.doc op_doc. Follow-ups, PAC and
  // dietician lines and charges of ₹100 or less are not a consultation tariff.
  return `(SELECT c0.*,COALESCE(tf.fee,bf.fee) consult_fee FROM care.opd_captured_ultimate c0
      LEFT JOIN (SELECT LOWER(TRIM(unit)) du,${DOCTOR_KEY("octa_doc")} k,MAX(CASE WHEN fee>0 THEN fee END) fee FROM care.doc WHERE octa_doc IS NOT NULL GROUP BY 1,2) tf ON tf.du=${docUnitOf("c0.location")} AND tf.k=${DOCTOR_KEY("c0.doctor")}
      LEFT JOIN ${CONSULT_FEE_TABLE} bf ON bf.loc=LOWER(TRIM(c0.location)) AND bf.k=${DOCTOR_KEY("c0.doctor")}
      LEFT JOIN (${billKeys(from, to, filter)}) b ON b.loc=LOWER(TRIM(c0.location)) AND b.uhid=TRIM(c0.uhid::varchar) AND b.d=c0.cons_date::date AND b.doc=${DOCTOR_KEY("c0.doctor")}
      WHERE c0.cons_date::date BETWEEN ${from} AND ${to} AND LOWER(TRIM(c0.location)) IN (${namesIn(filter, "captured")}) AND b.uhid IS NULL) c`;
};
/** Days before an admission an advised lead counts towards it (the engine's capture_bounds). */
const ADVICE_DAYS = 45;
// An ER admission is one with an ER number, not one whose source reads Emergency (owner 2026-12-05, as Power BI).
const RECON_REMARK = `CASE WHEN c.his=0 THEN 'Converted in CRM, no HIS admission'
  WHEN NULLIF(TRIM(c.ernumber::varchar),'') IS NOT NULL THEN 'ER-route admission'
  WHEN c.leads=0 AND UPPER(TRIM(c.admission_from)) IN ('ELECTIVE','DIALYSIS','CHEMOTHERAPY','DAY CARE') THEN 'Direct / planned admission'
  WHEN c.leads=0 THEN 'Not captured on CarePro'
  WHEN c.advised=0 THEN 'Captured · never marked advised'
  ELSE 'Advised but not logged in CRM' END`;
/**
 * Admitted-from-advised against HIS actual admissions, both ways: HIS admissions with no converted
 * advised lead in the 45 days before, and leads marked converted with no HIS admission in the 45 days after.
 */
const admissionRecon = (filter: DrillFilter, bind: (v: unknown) => string) => {
  const from = `${bind(filter.from)}::date`,
    to = `${bind(filter.to)}::date`;
  const admissions = (lo: string, hi: string) =>
    `SELECT DISTINCT ${unitCase("facility", "admission")} AS location,admissiondate,TRIM(registrationno::varchar) uhid,patientname,doctorname,speciality,companyname,admission_from,ernumber FROM care.admission_report WHERE admissiondate BETWEEN ${lo} AND ${hi} AND LOWER(TRIM(facility)) IN (${namesIn(filter, "admission")})`;
  const leads = (lo: string, hi: string) =>
    `SELECT LOWER(TRIM(location)) loc,TRIM(uhid::varchar) uhid,cons_date::date d,admission,"admission converted" conv,name,doctor,department,estimate_payors,admission_payor FROM care.opd_captured_ultimate WHERE ${capturedImport()} AND cons_date::date BETWEEN ${lo} AND ${hi} AND LOWER(TRIM(location)) IN (${namesIn(filter, "captured")})`;
  return `(SELECT a.location,a.admissiondate AS cons_date,a.uhid,a.patientname AS name,UPPER(TRIM(COALESCE(dm.dept,a.speciality))) AS department,COALESCE(dm.octa,a.doctorname) AS doctor,a.companyname AS estimate_payors,NULL::varchar admission_payor,1 admission,0 "admission converted",0 "admission lost",${LEAD_ONLY_NULLS},a.admission_from,1 his,a.leads,a.advised,a.ernumber
      FROM (SELECT a.location,a.admissiondate,a.uhid,a.patientname,a.doctorname,a.speciality,a.companyname,a.admission_from,a.ernumber,COUNT(l.uhid) leads,COALESCE(MAX(l.admission),0) advised,COALESCE(MAX(CASE WHEN l.admission=1 THEN l.conv END),0) conv
        FROM (${admissions(from, to)}) a
        LEFT JOIN (${leads(`${from}-${ADVICE_DAYS}`, to)}) l ON l.uhid=a.uhid AND l.loc=LOWER(a.location) AND l.d BETWEEN a.admissiondate-${ADVICE_DAYS} AND a.admissiondate
        GROUP BY 1,2,3,4,5,6,7,8,9) a
      LEFT JOIN (${HIS_DOCTOR}) dm ON dm.du=${docUnitOf("a.location")} AND dm.k=LOWER(REGEXP_REPLACE(TRIM(a.doctorname),' +',' '))
      WHERE a.conv=0
    UNION ALL
    SELECT l.loc,l.d,l.uhid,l.name,UPPER(TRIM(l.department)),l.doctor,l.estimate_payors,l.admission_payor,1,1,0,${LEAD_ONLY_NULLS},NULL::varchar,0,1,1,NULL::varchar
      FROM (${leads(from, to)}) l
      LEFT JOIN (${admissions(from, `${to}+${ADVICE_DAYS}`)}) a ON a.uhid=l.uhid AND LOWER(a.location)=l.loc AND a.admissiondate BETWEEN l.d AND l.d+${ADVICE_DAYS}
      WHERE l.admission=1 AND l.conv=1 AND a.uhid IS NULL) c`;
};
/** An OPP lead's state: the unit's own conversion mark, nothing else (D-06). */
const OPP_STATUS = `CASE WHEN c."opp converted"=1 THEN 'Converted' ELSE 'Not converted' END`;
/** The Top 5 Opportunities row a lead counts under (sections.oppProcedureSql). */
const OPP_PROCEDURE = `COALESCE(NULLIF(TRIM(c.servicename),''),'(procedure not named)')`;
/** What a Recon row's Status says; these rows have no lost reason or challenge. */
const RECON_STATUS: Record<string, string> = {
  recon: RECON_REMARK,
  billedNotCap: "'Billed, not captured'",
  billedVisits: "'Billed'",
  capNotBilled: "'Captured, not billed'",
};
export const LIST_SOURCES: Record<string, ListSource | null> = {
  recon: {
    relation: admissionRecon,
    population: "1=1",
    extra: {
      admissionSource: "COALESCE(c.admission_from,'CRM')",
      reconcileRemarks: RECON_REMARK,
    },
    status: RECON_REMARK,
    source: "COALESCE(c.admission_from,'CRM')",
  },
  billedNotCap: {
    relation: billedNotCaptured,
    population: "1=1",
    extra: {},
  },
  // Flash report Billed cells: the doctor's billed OPD visits, with the same patient-detail rule,
  // counted as the cell counts them: only doctors listed with a department_bi, or not listed at all.
  billedVisits: {
    relation: billedVisits,
    population: countedVisitDoctor("pu.doc_unit", "c.his_doctor"),
    extra: {},
  },
  capNotBilled: {
    relation: capturedNotBilled,
    // The Captured card's rule: only doctors PBI's bi_Doc filter keeps.
    population: countedLeadDoctor("pu.doc_unit", "c.doctor"),
    extra: {},
    amount: "c.consult_fee",
  },
  neverCalled: {
    relation: LEADS_WITH_CALLS,
    population: `${OPEN_ADVISED} AND COALESCE(c.call_done,0)=0 AND COALESCE(c.call_tried,0)=0`,
    extra: {},
  },
  calls: {
    relation: LEADS_WITH_CALLS,
    population: `${OPEN_ADVISED} AND (c.call_done=1 OR c.call_tried=1)`,
    extra: { callStatus: CALL_STATUS },
    status: CALL_STATUS,
  },
  converted: {
    relation: CONVERTED_WITH_CALLS,
    population: 'c.admission=1 AND c."admission converted"=1',
    extra: { conversionType: CONVERSION_TYPE },
    status: CONVERSION_TYPE,
  },
  // Spec D.9 / D-06: advised for an outpatient procedure; converted when the unit marks it so.
  opp: {
    relation: "care.opd_captured_ultimate c",
    population: 'c."opp"=1',
    extra: { procedure: OPP_PROCEDURE, oppStatus: OPP_STATUS },
    status: OPP_STATUS,
  },
};

export type ListSummary = {
  /** Every row of the filtered list, the same FROM and WHERE as its rows. */
  total: number;
  /** ARPD sum in lakhs, as the Pipeline Value card; null on a list without one or nothing priced. */
  valueL: number | null;
  unpriced: number;
  aged14: number;
  advised: number | null;
  ofAdvisedPct: number | null;
  /** How the list splits by a mapped list's status. */
  byStatus: Record<string, number>;
  /** K06 and the like: the list's rupee amount, null when nothing is priced, and how many aren't. */
  amount?: number | null;
  amountUnpriced?: number;
};
export type ListOptions = Record<string, string[]>;

export type DrillResult = {
  columns?: readonly { key: string; label: string }[];
  summary?: ListSummary;
  options?: ListOptions;
  rows: unknown[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  status: string;
  reason?: string;
  /** Which copy these rows came from and how fresh it is, worded on screen as the cards' stamp is. */
  leadSource?: LeadSource;
};
export const NO_BILLING_FEED = "No billing source for this unit";
const hasBilling = (key: string) => !!UNIT_BY_KEY.get(key)?.master;
// Within a lost list, the Aged out bucket: the source's expiries and the leads aged out at 90 days.
const AGED = agedOutWithinLost("c.");

export const UNVERIFIED: Record<string, string> = {
  recon:
    "Reconciliation episode matching and source attribution are not validated",
  neverCalled:
    "SLM Lead Status2 source mapping and unique-per-day call grain are not validated",
  calls: "SLM call-status source mapping and activity joins are not validated",
  converted:
    "SLM organic/inorganic converted-lead source semantics are not validated",
  billed:
    "OPD billed visits carry no patient-list fields here; only captured prescriptions list by patient",
};
// Whitelisted advice, the same as the Conversion tabs' section read (cohort.CONVERSION_SERVICES).
const ADVICE = Object.fromEntries(
  CONVERSION_SERVICES.map((service) => [service.id, service]),
);
/** Funnel lists: the captured table, with the same cohort as the cards they drill from. */
const FUNNEL_LISTS: readonly string[] = ["captured", "advised", "admitted"];

function validate(
  filter: DrillFilter,
  kind: string,
  patientDetail: boolean,
): void {
  const date = (s: string) =>
    typeof s === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (
    !filter ||
    (filter.department !== undefined &&
      (!departmentSchema.safeParse(filter.department).success ||
        filter.unitKeys?.length !== 1 ||
        !["pipeline", "olderOpen", "lost"].includes(kind))) ||
    Object.keys(filter).some(
      (key) =>
        ![
          "from",
          "to",
          "unitKeys",
          "payor",
          "casemix",
          "base",
          "doctor",
          "ageSubset",
          "department",
          "reasonGroup",
          "challenge",
          "procedure",
          "deptLabel",
          "doctorLabel",
          "deptLabels",
          "doctorLabels",
          "slm",
          "service",
          "adviceFlag",
          "payorName",
          "admissionType",
          "estimateGiven",
          "leadAge",
          "listDepartment",
          "listDepartments",
          "listDoctors",
          "listStatus",
          "listSource",
          "leadSource",
          "capturedSource",
          "converted",
          "pageCohort",
          "doctorKeys",
          "slmScope",
          // A split pair's member (units.ts UNIT_GROUPS), set by the route, never by the browser.
          "split",
          "uhids",
          "exceptUhids",
          "sortBy",
          "sortDir",
        ].includes(key),
    ) ||
    !narrowingFits(kind, filter) ||
    (filter.split !== undefined && filter.split !== true) ||
    (filter.payorName !== undefined &&
      !labelSchema.safeParse(filter.payorName).success) ||
    (filter.admissionType !== undefined &&
      !admissionTypeSchema.safeParse(filter.admissionType).success) ||
    (filter.estimateGiven !== undefined &&
      !estimateGivenSchema.safeParse(filter.estimateGiven).success) ||
    (filter.leadAge !== undefined &&
      !leadAgeSchema.safeParse(filter.leadAge).success) ||
    (filter.listDepartment !== undefined &&
      !labelSchema.safeParse(filter.listDepartment).success) ||
    (filter.listDepartments !== undefined &&
      !isLabelList(filter.listDepartments)) ||
    (filter.listDoctors !== undefined && !isLabelList(filter.listDoctors)) ||
    (filter.listStatus !== undefined &&
      !labelSchema.safeParse(filter.listStatus).success) ||
    (filter.listSource !== undefined &&
      !labelSchema.safeParse(filter.listSource).success) ||
    (filter.leadSource !== undefined &&
      !labelSchema.safeParse(filter.leadSource).success) ||
    (filter.capturedSource !== undefined &&
      !capturedSourceSchema.safeParse(filter.capturedSource).success) ||
    ((filter.uhids !== undefined || filter.exceptUhids !== undefined) &&
      (!patientDetail ||
        (filter.uhids !== undefined &&
          !uhidsSchema.safeParse(filter.uhids).success) ||
        (filter.exceptUhids !== undefined &&
          !uhidsSchema.safeParse(filter.exceptUhids).success))) ||
    (filter.sortBy !== undefined &&
      (!listSortSchema.safeParse(filter.sortBy).success ||
        (!patientDetail && MASKED_SORT_KEYS.includes(filter.sortBy)))) ||
    (filter.sortDir !== undefined &&
      !listSortDirSchema.safeParse(filter.sortDir).success) ||
    (filter.deptLabel !== undefined &&
      !labelSchema.safeParse(filter.deptLabel).success) ||
    (filter.doctorLabel !== undefined &&
      !labelSchema.safeParse(filter.doctorLabel).success) ||
    (filter.deptLabels !== undefined && !isLabelList(filter.deptLabels)) ||
    (filter.doctorLabels !== undefined && !isLabelList(filter.doctorLabels)) ||
    (filter.slmScope !== undefined &&
      (typeof filter.slmScope !== "string" ||
        !filter.slmScope.trim() ||
        filter.slmScope.length > 128)) ||
    (filter.slm !== undefined &&
      (!CAPTURED_LIST_KINDS.includes(kind) ||
        !labelSchema.safeParse(filter.slm).success)) ||
    (filter.service !== undefined &&
      (kind !== "advised" || !labelSchema.safeParse(filter.service).success)) ||
    (filter.adviceFlag !== undefined &&
      (kind !== "advised" ||
        !adviceFlagSchema.safeParse(filter.adviceFlag).success)) ||
    (filter.challenge !== undefined &&
      (!["pipeline", "olderOpen"].includes(kind) ||
        !challengeSchema.safeParse(filter.challenge).success)) ||
    (filter.procedure !== undefined &&
      (kind !== "opp" ||
        !procedureSchema.safeParse(filter.procedure).success)) ||
    (filter.reasonGroup !== undefined &&
      (kind !== "lost" ||
        !reasonGroupSchema.safeParse(filter.reasonGroup).success)) ||
    (filter.ageSubset !== undefined &&
      (kind !== "pipeline" ||
        !ageSubsetSchema.safeParse(filter.ageSubset).success)) ||
    !date(filter.from) ||
    !date(filter.to) ||
    filter.from > filter.to ||
    !Array.isArray(filter.unitKeys) ||
    !filter.unitKeys.length ||
    filter.unitKeys.some((key) => !UNIT_BY_KEY.has(key)) ||
    new Set(filter.unitKeys).size !== filter.unitKeys.length ||
    !["All", "CTI", "Non-CTI"].includes(filter.payor) ||
    !["All", "Medical", "Surgical"].includes(filter.casemix) ||
    !["op", "advised"].includes(filter.base) ||
    (filter.doctor !== undefined &&
      (typeof filter.doctor !== "string" ||
        !filter.doctor.trim() ||
        filter.doctor.length > 200)) ||
    ![
      "recon",
      "billedNotCap",
      "billedVisits",
      "capNotBilled",
      "lost",
      "neverCalled",
      "pipeline",
      "olderOpen",
      "calls",
      "converted",
      "opp",
      "billed",
      "captured",
      "advised",
      "admitted",
    ].includes(kind) ||
    typeof patientDetail !== "boolean"
  )
    throw new Error("Invalid drill request");
}

// Cohorts: metric_spec.md + 2026-11-01-metric-decisions.md; SLM gaps: business_decisions_addendum.md.
// This source receives already-authorized unitKeys/doctor; never infer a COPC rollup or widen scope.
type SourceRows = Pick<DrillResult, "rows" | "status" | "reason"> & {
  extraFields?: readonly { key: string; label: string }[];
  /** The captured spellings a named doctor resolved to: a file's rows are checked against them. */
  doctorSpellings?: string[];
  /** The list's columns (listColumns): a file and an email show what the popup does. */
  fields?: readonly { key: string; label: string }[];
};
export const EXPORT_MAX_ROWS = 10000;

export function createDrillLoader(
  source: AggregateSource,
  sources: Record<string, ListSource | null> = LIST_SOURCES,
) {
  return async (
    filter: DrillFilter,
    kind: string,
    page: number,
    pageSize: number,
    patientDetail: boolean,
  ): Promise<DrillResult> => {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 500 ||
      !Number.isSafeInteger(page * pageSize)
    )
      throw new Error("Invalid drill request");
    const result = await readRows(
      source,
      filter,
      kind,
      patientDetail,
      pageSize + 1,
      (page - 1) * pageSize,
      sources,
    );
    // The popup's columns are its own field; fields is the file's copy of the same list.
    const read: SourceRows = { ...result };
    delete read.fields;
    return {
      ...read,
      columns: [...listColumns(kind)],
      rows: result.rows.slice(0, pageSize),
      page,
      pageSize,
      hasMore: result.rows.length > pageSize,
    };
  };
}

/** One bounded result, including an overflow sentinel; never deduplicate source rows. */
export function createExportLoader(
  source: AggregateSource,
  sources: Record<string, ListSource | null> = LIST_SOURCES,
) {
  return (
    filter: DrillFilter,
    kind: string,
    patientDetail: boolean,
  ): Promise<SourceRows> =>
    readRows(
      source,
      filter,
      kind,
      patientDetail,
      EXPORT_MAX_ROWS + 1,
      undefined,
      sources,
    );
}
export const loadExport = (
  filter: DrillFilter,
  kind: string,
  patientDetail: boolean,
): Promise<SourceRows> =>
  // The Pipeline page's patient list: its own read, every row of the focus, highest value first.
  kind === "pipelineFocus"
    ? loadPipelineFocus(filter, EXPORT_MAX_ROWS, patientDetail, true)
    : fromListSource(kind, filter, (source, resolved) =>
        createExportLoader(source)(resolved, kind, patientDetail),
      );

/** The list's FROM and WHERE, one text for its rows and its tiles, so the two can't disagree. */
function listStatement(
  filter: DrillFilter,
  kind: string,
  patientDetail: boolean,
  mapped: ListSource | null | undefined,
  forSummary: boolean,
  inputs?: SavedInputs,
) {
  const values: unknown[] = [];
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const locations = filter.unitKeys.map((key) =>
    bind(UNIT_BY_KEY.get(key)!.captured),
  );
  const doctor = bind(filter.doctor ?? null);
  const mix = bind(filter.casemix);
  const open = kind === "pipeline" || kind === "olderOpen";
  // The pipeline's open-lead lists (and the SLM page's never-called and called lists of the same open
  // leads) keep the pipeline's one cohort rule, cohort.pipelineLead, as their cards count it.
  const pipelineCohort = open || kind === "neverCalled" || kind === "calls";
  const funnel = FUNNEL_LISTS.includes(kind);
  const labelled =
    filter.deptLabel !== undefined ||
    filter.doctorLabel !== undefined ||
    filter.deptLabels !== undefined ||
    filter.doctorLabels !== undefined;
  // Several values of one column: bound one by one, never written into the text.
  const oneOf = (expression: string, list: string[] | undefined) =>
    list === undefined
      ? ""
      : ` AND ${expression} IN (${list.map((v) => `${bind(v)}::varchar`).join(",")})`;
  const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
  // COPC leads count under Banjara on the cards, and read visits of both, so they do here too.
  const unitKey = (key: string) => {
    const parent = UNIT_BY_KEY.get(key)!.conversionInto;
    return parent && filter.unitKeys.includes(parent) ? parent : key;
  };
  const docUnits = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT LOWER(${literal(unit.captured)}) loc,LOWER(${literal(unit.doc)}) doc_unit,${literal(unitKey(key))} unit_key,${literal(key)} own_key,LOWER(${literal(unit.arpd)}) arpd_unit`;
    })
    .join(" UNION ALL ");
  // Read only when a payor is selected, as on the cards, so All never pays for this join.
  const visitUnits = [...new Set(filter.unitKeys.map(unitKey))]
    .flatMap((key) =>
      [
        UNIT_BY_KEY.get(key)!,
        ...UNITS.filter((unit) => unit.conversionInto === key),
      ].map(
        (unit) =>
          `SELECT ${literal(key)} unit_key,LOWER(${literal(unit.opvisit)}) op`,
      ),
    )
    .join(" UNION ALL ");
  // A visit matches a lead on its own date, so only the list's dates can match: nothing else need be read.
  const visitWithin =
    filter.payor === "All"
      ? ""
      : kind === "pipeline"
        ? withinLife("o.date::date")
        : kind === "olderOpen"
          ? pastLife("o.date::date")
          : `o.date::date BETWEEN ${bind(filter.from)}::date AND ${bind(filter.to)}::date`;
  const visitPayor =
    filter.payor === "All"
      ? ""
      : `
      LEFT JOIN (${visitPayorSelect(`(${visitUnits})`, visitWithin)}) vp ON ${visitPayorOn("pu")}
      ${CENSUS_PAYOR_JOIN}`;
  const payor =
    filter.payor === "All"
      ? ""
      : // Every list splits by Compliance's payor rule, as the cards do (owner decision 2026-12-03).
        ` AND ${payorIs(filter.payor, BILL_PAYOR)}`;
  const dates = open
    ? kind === "olderOpen"
      ? pastLife("c.cons_date::date")
      : `${withinLife("c.cons_date::date")} AND c.cons_date::date <= current_date`
    : `c.cons_date::date BETWEEN ${bind(filter.from)}::date AND ${bind(filter.to)}::date`;
  const age =
    filter.ageSubset === undefined
      ? ""
      : ` AND current_date-c.cons_date::date BETWEEN ${bind(pipelineAgeBounds[filter.ageSubset][0])}::integer AND ${bind(pipelineAgeBounds[filter.ageSubset][1])}::integer`;
  // Redshift equality ignores trailing blanks; force case AND byte length.
  const department =
    filter.department === undefined
      ? ""
      : (() => {
          const value = bind(filter.department);
          return ` AND COLLATE(c.department, 'case_sensitive')=COLLATE(${value}::varchar(800), 'case_sensitive') AND OCTET_LENGTH(c.department)=OCTET_LENGTH(${value}::varchar(800))`;
        })();
  const challenge =
    filter.challenge === undefined
      ? ""
      : ` AND ${leadChallenge("c.")}=${bind(filter.challenge)}::varchar`;
  const recon = RECON_STATUS[kind];
  // A service's own list (a Conversion tab's advice, or OPP) has no admission lost reason or status.
  const serviceList =
    kind === "opp" || (kind === "advised" && !!filter.adviceFlag);
  const bucket =
    open || recon || serviceList
      ? "NULL::varchar"
      : `CASE WHEN ${AGED} THEN 'Aged out' ELSE 'Hospital lost' END`;
  // Masked reads still expose the aged-out/hospital bucket; open leads carry their challenge.
  const reason =
    recon || serviceList
      ? "NULL::varchar"
      : !patientDetail
        ? bucket
        : open
          ? "c.challenge"
          : leadLostReason("c.");
  const serviceStatus =
    kind === "opp" || filter.adviceFlag === "opp"
      ? OPP_STATUS
      : filter.converted === "1"
        ? "'Billed in window'"
        : filter.converted === "0"
          ? "'Not billed in window'"
          : "'Advised'";
  const status = recon
    ? recon
    : serviceList
      ? serviceStatus
      : open
        ? "'Open'"
        : funnel
          ? `CASE WHEN c.admission=1 AND c."admission converted"=1 THEN 'Converted' WHEN c.admission=1 AND c."admission lost"=1 THEN 'Lost' WHEN ${agedOutLead("c.")} THEN 'Lost' WHEN c.admission=1 THEN 'Open' ELSE 'Captured' END`
          : `CASE WHEN ${AGED} THEN 'Aged out' ELSE 'Lost' END`;
  const identified = (expression: string, cast = "varchar") =>
    patientDetail ? expression : `NULL::${cast}`;
  const population = mapped
    ? mapped.population
    : open
      ? 'c.admission=1 AND c."admission converted"=0 AND c."admission lost"=0'
      : kind === "captured"
        ? // The captured tile's rule (cohort.ts MAPPED_DOCTORS): only doctors PBI's bi_Doc filter keeps.
          countedLeadDoctor("pu.doc_unit", "c.doctor")
        : kind === "advised"
          ? filter.adviceFlag
            ? ADVICE[filter.adviceFlag]!.advice("c.") +
              // OPP converts on the unit's own mark, not on a bill.
              (filter.converted && !ADVICE[filter.adviceFlag]!.bill
                ? ` AND ${filter.converted === "1" ? "" : "NOT "}COALESCE(${ADVICE[filter.adviceFlag]!.marked!("c.")},false)`
                : "")
            : "c.admission=1"
          : kind === "admitted"
            ? 'c.admission=1 AND c."admission converted"=1'
            : lostLead("c.");
  // A billed visit carries the page tables' visit label (op_doc); a lead, lead_map's (octa_doc).
  const visitLabels = VISIT_LIST_KINDS.includes(kind);
  const labelDept = visitLabels ? "c.visit_department" : "lm.department";
  const labelDoctor = visitLabels ? "c.visit_doctor" : "lm.doctor";
  const labels =
    (filter.deptLabel === undefined
      ? ""
      : ` AND COALESCE(${labelDept},'(unmapped)')=${bind(filter.deptLabel)}::varchar`) +
    (filter.doctorLabel === undefined
      ? ""
      : ` AND COALESCE(${labelDoctor},'(unmapped)')=${bind(filter.doctorLabel)}::varchar`) +
    oneOf(`COALESCE(${labelDept},'(unmapped)')`, filter.deptLabels) +
    oneOf(`COALESCE(${labelDoctor},'(unmapped)')`, filter.doctorLabels);
  const labelJoin =
    labelled && !visitLabels
      ? `
      LEFT JOIN (${LEAD_LABEL_SELECT}) lm ON lm.doc_unit=pu.doc_unit AND lm.k=LOWER(REGEXP_REPLACE(TRIM(c.doctor),' +',' '))`
      : "";
  const slm =
    (filter.slm === undefined
      ? ""
      : ` AND COALESCE(NULLIF(TRIM(c.assigned),''),'(unassigned)')=${bind(filter.slm)}::varchar`) +
    // A signed-in SLM's own leads, whatever list this is (DataFilter.slmScope).
    (filter.slmScope === undefined
      ? ""
      : ` AND LOWER(TRIM(c.assigned))=LOWER(TRIM(${bind(filter.slmScope)}::varchar))`);
  const service =
    (filter.service === undefined
      ? ""
      : ` AND TRIM(c.servicename)=${bind(filter.service)}::varchar`) +
    (filter.procedure === undefined
      ? ""
      : ` AND ${OPP_PROCEDURE}=${bind(filter.procedure)}::varchar`);
  const reasonFilter = filter.reasonGroup
    ? ` AND ${lostReasonGroup("c.")}=${bind(filter.reasonGroup)}::varchar`
    : "";
  // The popup's Department and Doctor multi-selects. A summary reads them as a flag instead, so its
  // department and doctor options still list every value while some are ticked.
  const ownFacets =
    oneOf("c.department", filter.listDepartments) +
    oneOf("c.doctor", filter.listDoctors);
  const listed =
    (filter.payorName === undefined
      ? ""
      : ` AND ${leadPayorName("c.")}=${bind(filter.payorName)}::varchar`) +
    (filter.admissionType === undefined
      ? ""
      : ` AND ${leadAdmissionType("c.")}=${bind(filter.admissionType)}::varchar`) +
    (filter.estimateGiven === undefined
      ? ""
      : ` AND ${leadEstimateGiven("c.")}=${bind(filter.estimateGiven)}::varchar`) +
    (filter.leadAge === undefined
      ? ""
      : ` AND current_date-c.cons_date::date BETWEEN ${bind(leadAgeBounds[filter.leadAge][0])}::integer AND ${bind(leadAgeBounds[filter.leadAge][1])}::integer`) +
    (filter.listDepartment === undefined
      ? ""
      : ` AND c.department=${bind(filter.listDepartment)}::varchar`) +
    (forSummary ? "" : ownFacets) +
    (filter.listStatus === undefined || !mapped?.status
      ? ""
      : ` AND ${mapped.status}=${bind(filter.listStatus)}::varchar`) +
    (filter.listSource === undefined || !mapped?.source
      ? ""
      : ` AND ${mapped.source}=${bind(filter.listSource)}::varchar`) +
    (filter.leadSource === undefined
      ? ""
      : ` AND COALESCE(NULLIF(TRIM(c.source),''),'Not marked')=${bind(filter.leadSource)}::varchar`) +
    (filter.capturedSource === undefined
      ? ""
      : ` AND ${filter.capturedSource === "EMR" ? "" : "NOT "}${emrCapture("c.")}`) +
    (filter.uhids === undefined
      ? ""
      : ` AND TRIM(c.uhid::varchar) IN (${filter.uhids.map((u) => bind(u) + "::varchar").join(",")})`) +
    (filter.exceptUhids === undefined
      ? ""
      : ` AND COALESCE(TRIM(c.uhid::varchar),'') NOT IN (${filter.exceptUhids.map((u) => bind(u) + "::varchar").join(",")})`);
  // Lost's tile needs its share of advised, from one scan: the WHERE widens to advised, and in_list
  // marks the rows the list holds. A lost reason narrows the list, never the advised it is a share of.
  const ofAdvised = forSummary && kind === "lost" && !mapped;
  const notBilled =
    filter.converted === "0" &&
    filter.adviceFlag &&
    ADVICE[filter.adviceFlag]!.bill
      ? " AND cv.r IS NULL"
      : "";
  const where = `${dates}${age}${department}${challenge}${payor}${labels}${slm}${service}${listed}${ofAdvised ? "" : reasonFilter} AND ${ofAdvised ? "c.admission=1" : population}${notBilled}`;
  const inList = ofAdvised ? `${population}${reasonFilter}` : "1=1";
  // A service funnel's last stage: the same bills and saved windows as the service figures.
  // Not converted: advised, with no such bill in the window, as the funnel's remainder counts it.
  const bill = filter.adviceFlag ? ADVICE[filter.adviceFlag]!.bill : null;
  const coverage =
    filter.converted === undefined || !bill
      ? ""
      : `
      ${filter.converted === "1" ? "" : "LEFT "}JOIN (${serviceCoverage(
        filter.unitKeys.flatMap((key) => {
          const master = UNIT_BY_KEY.get(key)!.master;
          return master ? [{ unitKey: unitKey(key), master }] : [];
        }),
        inputs,
        filter,
        bind,
        CONVERSION_BILLS,
      )}) cv ON cv.unit_key=pu.unit_key AND cv.r=TRIM(c.uhid::varchar) AND cv.dt=c.cons_date::date AND cv.${bill}=1`;
  // estimate is the numeric column PBI reads for 'Estimate Status'; estimate_payors
  // is PBI's Pipeline_payors with blanks shown as Not Marked (opd_captured.tmdl:767,1112).
  const relation =
    typeof mapped?.relation === "function"
      ? mapped.relation(filter, bind)
      : mapped?.relation;
  const scope = `FROM ${relation ?? "care.opd_captured_ultimate c"}
      JOIN (${docUnits}) pu ON pu.loc=LOWER(TRIM(c.location))${
        pipelineCohort
          ? `
      ${pipelineDoctorJoin("ld", "pu.doc_unit", "c.doctor")}`
          : ""
      }${labelJoin}${visitPayor}${coverage}${
        forSummary
          ? `
      LEFT JOIN (${LEAD_PRICE_DOC_SELECT}) price_doc ON price_doc.doc_unit=pu.doc_unit AND price_doc.k=LOWER(c.doctor)
      LEFT JOIN ar ON ar.arpd_unit=pu.arpd_unit AND ar.dept=price_doc.dept`
          : ""
      }
      WHERE LOWER(TRIM(c.location)) IN (${locations.map((p) => `LOWER(${p})`).join(",")})
      AND ${capturedImport("c.")}${
        pipelineCohort
          ? `
      AND ${pipelineLead("c.cons_date", "ld")}`
          : ""
      }
      AND ${
        filter.doctorKeys
          ? // Resolved spellings of the selected doctor: the doctor stays bound, as the other branch.
            `(${doctor}::varchar IS NOT NULL AND (${Object.entries(
              filter.doctorKeys,
            )
              .map(
                ([docUnit, spellings]) =>
                  `(pu.doc_unit=LOWER(${bind(docUnit)}::varchar) AND LOWER(REGEXP_REPLACE(TRIM(c.doctor),' +',' ')) IN (${spellings.map((s) => `LOWER(REGEXP_REPLACE(TRIM(${bind(s)}::varchar),' +',' '))`).join(",")}))`,
              )
              .join(" OR ")}))`
          : `(${doctor}::varchar IS NULL OR c.doctor=${doctor})`
      }
      AND (${mix}::varchar='All' OR (${mix}='Medical' AND c.admissiontype='MM') OR (${mix}='Surgical' AND c.admissiontype IN ('Surgery','DC')))
      AND ${where}`;
  // The value tile prices as the Pipeline Value card does: a saved ARPD replaces its care.arpd row.
  const pricing = forSummary
    ? arpdCte(LEAD_ARPD_SELECT, inputs, filter.unitKeys, bind)
    : "";
  return {
    values,
    bind,
    scope,
    inList,
    reason,
    bucket,
    status,
    identified,
    pricing,
    /** Summary only: the popup's own department and doctor choices, as a predicate ("" when none). */
    own: forSummary && ownFacets ? `1=1${ownFacets}` : "",
  };
}

// The server's sort, ahead of the fixed order that keeps paging stable.
function sortOrder(filter: DrillFilter, reason: string, status: string) {
  if (!filter.sortBy) return "";
  const columns: Record<string, string> = {
    date: "c.cons_date::date",
    uhid: "c.uhid",
    name: "c.name",
    unit: "c.location",
    department: "c.department",
    doctor: "c.doctor",
    slm: "c.assigned",
    payor: leadPayorName("c."),
    leadAge: "current_date-c.cons_date::date",
    estimate: "c.estimate",
    reason,
    status,
    lastActivity: "c.last_activity_date",
    remarks: "c.note",
    nextFollowUp: "c.followupdate",
  };
  return `${columns[filter.sortBy]} ${filter.sortDir === "asc" ? "ASC" : "DESC"} NULLS LAST, `;
}

async function readRows(
  source: AggregateSource,
  filter: DrillFilter,
  kind: string,
  patientDetail: boolean,
  limit: number,
  offset?: number,
  sources: Record<string, ListSource | null> = LIST_SOURCES,
): Promise<SourceRows> {
  validate(filter, kind, patientDetail);
  const unavailable = (reason: string): SourceRows => ({
    rows: [],
    status: "unavailable",
    reason,
  });
  const mapped = sources[kind];
  if (UNVERIFIED[kind] && !mapped) return unavailable(UNVERIFIED[kind]);
  if (filter.converted && !filter.unitKeys.some(hasBilling))
    return unavailable(NO_BILLING_FEED);
  let inputs: SavedInputs | undefined;
  try {
    if (filter.converted) inputs = await savedInputs(filter.unitKeys);
  } catch {
    return unavailable("Drill source unavailable");
  }
  const { values, bind, scope, reason, bucket, status, identified } =
    listStatement(filter, kind, patientDetail, mapped, false, inputs);
  // Only the extras the list shows (listColumns): a short list reads none.
  const shown = listColumns(kind).map((c) => c.key);
  const extras = (LIST_EXTRA_COLUMNS[kind] ?? []).filter(({ key }) =>
    shown.includes(key),
  );
  const extraSelect = extras
    .map(({ key }) => `, ${mapped?.extra[key] ?? "NULL::varchar"} AS "${key}"`)
    .join("");
  // First name only (owner decision 2026-11-06): PBI's last-name lookup keys on UHID
  // and latest date, which octa_care does not hold unique.
  const sql = `SELECT c.cons_date::date AS date, ${identified("c.uhid::varchar")} AS uhid,
      ${identified("c.name")} AS name, c.location AS unit, pu.own_key AS unit_key, c.department, c.doctor, c.assigned AS slm,
      c.admissiontype AS casemix, ${reason} AS reason, ${bucket} AS bucket,
      ${leadPayorName("c.")} AS payor, current_date-c.cons_date::date AS lead_age,
      c.estimate AS estimate, ${status} AS status, c.last_activity_date AS last_activity,
      ${identified("c.note")} AS remarks, c.followupdate AS next_follow_up${extraSelect}
      ${scope}
      ORDER BY ${sortOrder(filter, reason, status)}c.cons_date::date DESC, c.location, c.uhid, c.department, c.doctor, c.assigned, c.admissiontype, ${reason}
      LIMIT ${bind(limit)}${offset === undefined ? "" : ` OFFSET ${bind(offset)}`}`;
  try {
    const rows = await source(sql, values);
    // SQL masks first. Whitelisting also prevents accidental future source-column leakage.
    const safeRows = rows.map((row) => ({
      // Redshift folds column names to lower case: a list's own fields come back as
      // reconcileremarks, callstatus. Each is read under its declared name either way.
      ...Object.fromEntries(
        extras.map(({ key }) => [
          key,
          row[key] ?? row[key.toLowerCase()] ?? null,
        ]),
      ),
      ...Object.fromEntries(
        Object.entries(row).filter(([key]) =>
          [
            "date",
            "unit",
            "department",
            "doctor",
            "slm",
            "casemix",
            "payor",
            "estimate",
            "status",
            ...extras.map(({ key }) => key),
          ].includes(key),
        ),
      ),
      ...(typeof row.unit_key === "string" ? { unitKey: row.unit_key } : {}),
      // Parsed pg DATE is local midnight; a JSON Date would shift IST dates.
      ...(row.date instanceof Date
        ? {
            date: [
              row.date.getFullYear(),
              String(row.date.getMonth() + 1).padStart(2, "0"),
              String(row.date.getDate()).padStart(2, "0"),
            ].join("-"),
          }
        : {}),
      name: patientDetail ? (row.name ?? null) : null,
      uhid: patientDetail ? (row.uhid ?? null) : null,
      leadAge: row.lead_age ?? null,
      lastActivity: row.last_activity ?? null,
      remarks: patientDetail ? (row.remarks ?? null) : null,
      nextFollowUp: row.next_follow_up ?? null,
      ...(Object.hasOwn(row, "reason")
        ? {
            reason:
              patientDetail ||
              ["Aged out", "Hospital lost"].includes(String(row.reason))
                ? row.reason
                : null,
          }
        : {}),
      ...(Object.hasOwn(row, "bucket")
        ? {
            bucket: ["Aged out", "Hospital lost"].includes(String(row.bucket))
              ? row.bucket
              : null,
          }
        : {}),
    }));
    return {
      rows: safeRows,
      status: "available",
      ...(extras.length ? { extraFields: extras } : {}),
      fields: listColumns(kind),
    };
  } catch {
    return unavailable("Drill source unavailable");
  }
}
/** Lists with a value tile on v21: the Pipeline Value card's formula, and PBI's Lost Leads arpd. */
const VALUE_LISTS: readonly string[] = ["pipeline", "olderOpen", "lost"];
/** The dropdowns each list can fill from its own population. Reason and challenge need patient detail. */
const LIST_FACETS: Record<string, readonly string[]> = {
  pipeline: ["unit", "department", "doctor", "payor", "estimate", "challenge"],
  olderOpen: ["unit", "department", "doctor", "payor", "estimate", "challenge"],
  lost: ["unit", "department", "doctor", "payor", "admissionType", "reason"],
  captured: [
    "unit",
    "department",
    "doctor",
    "payor",
    "admissionType",
    "estimate",
  ],
  advised: [
    "unit",
    "department",
    "doctor",
    "payor",
    "admissionType",
    "estimate",
  ],
  admitted: [
    "unit",
    "department",
    "doctor",
    "payor",
    "admissionType",
    "estimate",
  ],
  recon: ["unit", "department", "doctor", "status", "source"],
  billedNotCap: ["unit", "department", "doctor", "payor"],
  billedVisits: ["unit", "department", "doctor", "payor"],
  capNotBilled: ["unit", "department", "doctor", "payor"],
  neverCalled: ["unit", "payor"],
  calls: ["unit", "department", "doctor", "slm", "status"],
  converted: ["unit", "department", "doctor", "slm", "status"],
  opp: ["unit", "department", "doctor", "payor", "status"],
};
const PATIENT_FACETS: readonly string[] = ["reason", "challenge"];
// A guard on memory only: groups can't outnumber the population, and a list this varied is unusable.
const SUMMARY_MAX_GROUPS = 100000;

/**
 * Tiles and dropdowns for the whole filtered list, from one scan: one row per combination of the
 * list's facets, aggregated here. No patient identifiers ever leave the database in this read.
 */
export function createListSummaryLoader(
  source: AggregateSource,
  sources: Record<string, ListSource | null> = LIST_SOURCES,
) {
  return async (
    filter: DrillFilter,
    kind: string,
    patientDetail: boolean,
  ): Promise<DrillResult> => {
    validate(filter, kind, patientDetail);
    const base = {
      columns: [...listColumns(kind)],
      rows: [],
      page: 1,
      pageSize: 100,
      hasMore: false,
    };
    const mapped = sources[kind];
    if (UNVERIFIED[kind] && !mapped)
      return { ...base, status: "unavailable", reason: UNVERIFIED[kind] };
    if (filter.converted && !filter.unitKeys.some(hasBilling))
      return { ...base, status: "unavailable", reason: NO_BILLING_FEED };
    let inputs: SavedInputs | undefined;
    try {
      if (filter.converted || VALUE_LISTS.includes(kind))
        inputs = await savedInputs(filter.unitKeys);
    } catch {
      return {
        ...base,
        status: "unavailable",
        reason: "Drill source unavailable",
      };
    }
    const { values, bind, scope, inList, pricing, own } = listStatement(
      filter,
      kind,
      patientDetail,
      mapped,
      true,
      inputs,
    );
    const EXPRESSIONS: Record<string, string> = {
      unit: "pu.own_key",
      department: "c.department",
      doctor: "c.doctor",
      slm: "COALESCE(NULLIF(TRIM(c.assigned),''),'(unassigned)')",
      payor: leadPayorName("c."),
      admissionType: leadAdmissionType("c."),
      estimate: leadEstimateGiven("c."),
      challenge: leadChallenge("c."),
      reason: lostReasonGroup("c."),
      status: mapped?.status ?? "NULL::varchar",
      source: mapped?.source ?? "NULL::varchar",
    };
    const facets = (LIST_FACETS[kind] ?? []).filter(
      (name) => patientDetail || !PATIENT_FACETS.includes(name),
    );
    const flag = `CASE WHEN ${inList}${own ? ` AND ${own}` : ""} THEN 1 ELSE 0 END`;
    // With the popup's own department or doctor chosen: own_ok marks rows those choices keep, in_pop
    // rows of the list whatever they are, so those two dropdowns still offer every value.
    const ownFlags = own
      ? `CASE WHEN ${own} THEN 1 ELSE 0 END own_ok,CASE WHEN ${inList} THEN 1 ELSE 0 END in_pop,`
      : "";
    const sql = `WITH ${pricing} SELECT ${flag} in_list,${ownFlags}${facets
      .map((f) => `CASE WHEN ${inList} THEN ${EXPRESSIONS[f]} END facet_${f}`)
      .join(
        ",",
      )},COUNT(*) n,SUM(ar.price) priced_value,COUNT(ar.price) priced,SUM(CASE WHEN current_date-c.cons_date::date>=14 THEN 1 ELSE 0 END) aged14${mapped?.amount ? `,SUM(${mapped.amount}::float) amount_sum,COUNT(${mapped.amount}) amount_n` : ""}
      ${scope}
      GROUP BY ${[0, ...(own ? [0, 0] : []), ...facets].map((_, i) => i + 1).join(",")}
      LIMIT ${bind(SUMMARY_MAX_GROUPS + 1)}`;
    try {
      const rows = await source(sql, values);
      if (rows.length > SUMMARY_MAX_GROUPS) throw new Error("too many groups");
      const number = (value: unknown) => {
        const n = Number(value ?? 0);
        if (!Number.isFinite(n)) throw new Error("not a number");
        return n;
      };
      const held = rows.filter((row) => number(row.in_list) === 1);
      const add = (list: typeof rows, key: string) =>
        list.reduce((sum, row) => sum + number(row[key]), 0);
      const total = add(held, "n");
      const priced = add(held, "priced");
      const everyAdvised = add(
        own ? rows.filter((row) => number(row.own_ok) === 1) : rows,
        "n",
      );
      const population = own
        ? rows.filter((row) => number(row.in_pop) === 1)
        : held;
      const hasValue = VALUE_LISTS.includes(kind);
      const options: ListOptions = {};
      for (const facet of facets)
        options[facet] = [
          ...new Set(
            (facet === "department" || facet === "doctor" ? population : held)
              .map((row) => row[`facet_${facet}`])
              .filter((v) => typeof v === "string" && v.trim() !== "")
              .map(String),
          ),
        ].sort((a, b) => a.localeCompare(b));
      const byStatus: Record<string, number> = {};
      if (facets.includes("status"))
        for (const row of held) {
          const name = String(row.facet_status ?? "");
          if (name) byStatus[name] = (byStatus[name] ?? 0) + number(row.n);
        }
      const summary: ListSummary = {
        total,
        // Matches the card: nothing open is zero; open leads with no price are not a zero.
        valueL: !hasValue
          ? null
          : total === 0
            ? 0
            : priced === 0
              ? null
              : add(held, "priced_value") / 1e5,
        unpriced: hasValue ? total - priced : 0,
        aged14: add(held, "aged14"),
        advised: kind === "lost" && !mapped ? everyAdvised : null,
        ofAdvisedPct:
          kind === "lost" && !mapped && everyAdvised > 0
            ? (total / everyAdvised) * 100
            : null,
        byStatus,
        ...(mapped?.amount
          ? (() => {
              const priced = add(held, "amount_n");
              return {
                amount:
                  total === 0
                    ? 0
                    : priced === 0
                      ? null
                      : add(held, "amount_sum"),
                amountUnpriced: total - priced,
              };
            })()
          : {}),
      };
      return { ...base, status: "available", summary, options };
    } catch {
      return {
        ...base,
        status: "unavailable",
        reason: "Drill source unavailable",
      };
    }
  };
}

/**
 * A patient list's read budget, rows and tiles alike. 12 s, the page figures' budget, was too short for
 * a list on a busy cluster: when Power BI refreshes run, connecting and the list's few statements take
 * longer, every list read was cancelled at 12 s and every list said "not available" (owner report
 * 2026-12-07). 20 s still answers inside the API's own 25 s limit, with room to audit and recheck.
 */
export const LIST_READ_MS = 20_000;
export const listRedshift = <T>(
  run: Parameters<typeof withRedshift<T>>[0],
): Promise<T> => withRedshift(run, undefined, { budgetMs: LIST_READ_MS });

/**
 * A list's reads share one connection and read the hourly summary once it carries their columns, so a
 * list reads the same copy as its card. Patient rows reach the source and the caller, and nothing between:
 * this path never touches the figure cache. A list with no source opens no connection at all.
 */
async function fromListSource<R extends SourceRows | DrillResult>(
  kind: string,
  filter: DrillFilter,
  read: (source: AggregateSource, filter: DrillFilter) => Promise<R>,
): Promise<R> {
  if (UNVERIFIED[kind] && !LIST_SOURCES[kind]) return read(drillSource, filter);
  const work = exportWork.getStore();
  try {
    return await withRequestWork(
      work?.deadline ?? Date.now() + LIST_READ_MS,
      () =>
        listRedshift(async (query) => {
          const list = withLeadSource(query, { needsListColumns: true });
          // The same keys as the Doctor page's figures, so its lists hold what its tiles count.
          const named = filter.doctor
            ? await resolveDoctor(query, filter)
            : null;
          const result = await read(
            withSpecialty(
              withReportedRules(withSplit(list.query, filter)),
              filter.specialty,
            ),
            named?.filter ?? filter,
          );
          return {
            ...result,
            leadSource: list.info,
            ...(named?.matched ? { doctorSpellings: named.spellings } : {}),
          };
        }),
      work?.signal,
    );
  } catch {
    return {
      rows: [],
      status: "unavailable",
      reason: "Drill source unavailable",
    } as unknown as R;
  }
}
/** The Pipeline page's patient list: what each row shows, in order. */
export const PIPELINE_FOCUS_COLUMNS = [
  { key: "uhid", label: "UHID" },
  { key: "name", label: "Patient" },
  { key: "department", label: "Department" },
  { key: "doctor", label: "Doctor" },
  { key: "payor", label: "Payor" },
  { key: "leadAge", label: "Days open" },
  { key: "valueL", label: "Value (₹ L)" },
  { key: "lastAttempt", label: "Last attempt" },
  { key: "reason", label: "Challenge" },
  { key: "remarks", label: "Last comment" },
  { key: "date", label: "Advised on" },
  { key: "slm", label: "SLM" },
] as const;
const PIPELINE_FOCUS_KEYS: readonly string[] = [
  "from",
  "to",
  "unitKeys",
  "payor",
  "casemix",
  "base",
  "specialty",
  "doctor",
  "doctorKeys",
  "slmScope",
  "split",
  "focus",
  "challenge",
  "slm",
];
const isoDay = (value: unknown) =>
  value instanceof Date
    ? [
        value.getFullYear(),
        String(value.getMonth() + 1).padStart(2, "0"),
        String(value.getDate()).padStart(2, "0"),
      ].join("-")
    : (value ?? null);
/**
 * The patients behind one focus of the Pipeline page (sections.pipelineFocusListSql), highest value
 * first, read on demand. Same scope, masking and audit as every list: the route's checks run first.
 * file: the export's one bounded read (EXPORT_MAX_ROWS and an overflow sentinel), its columns named.
 */
function loadPipelineFocus(
  filter: DrillFilter,
  pageSize: number,
  patientDetail: boolean,
  file = false,
): Promise<
  DrillResult & { fields?: readonly { key: string; label: string }[] }
> {
  let focus: PipelineFocus;
  try {
    if (
      Object.keys(filter).some((key) => !PIPELINE_FOCUS_KEYS.includes(key)) ||
      filter.focus === undefined ||
      (filter.challenge !== undefined &&
        !challengeSchema.safeParse(filter.challenge).success) ||
      (filter.slm !== undefined && !labelSchema.safeParse(filter.slm).success)
    )
      throw new Error("Invalid drill request");
    focus = parsePipelineFocus(filter.focus);
    // Dates, units, payor and case mix: the same checks as every other list.
    validate(
      {
        from: filter.from,
        to: filter.to,
        unitKeys: filter.unitKeys,
        payor: filter.payor,
        casemix: filter.casemix,
        base: filter.base,
      },
      "pipeline",
      patientDetail,
    );
  } catch (error) {
    return Promise.reject(error as Error);
  }
  return fromListSource("pipelineFocus", filter, async (source, resolved) => {
    const base = { columns: [...PIPELINE_FOCUS_COLUMNS], page: 1, pageSize };
    try {
      const inputs = await savedInputs(resolved.unitKeys);
      const { sql, values } = pipelineFocusListSql(
        resolved,
        focus,
        patientDetail,
        (file ? EXPORT_MAX_ROWS : pageSize) + 1,
        inputs,
      );
      const rows = (await source(sql, values)).map((r) => ({
        uhid: patientDetail ? (r.uhid ?? null) : null,
        name: patientDetail ? (r.name ?? null) : null,
        date: isoDay(r.date),
        unit: r.unit ?? null,
        department: r.department ?? null,
        doctor: r.doctor ?? null,
        slm: r.slm ?? null,
        payor: r.payor ?? null,
        leadAge: r.lead_age == null ? null : Number(r.lead_age),
        valueL: r.value_l == null ? null : Number(r.value_l),
        lastAttempt: r.last_attempt ?? null,
        reason: r.challenge ?? null,
        remarks: patientDetail ? (r.remarks ?? null) : null,
      }));
      if (file)
        return {
          ...base,
          rows,
          hasMore: false,
          status: "available",
          fields: PIPELINE_FOCUS_COLUMNS,
        };
      return {
        ...base,
        rows: rows.slice(0, pageSize),
        hasMore: rows.length > pageSize,
        status: "available",
      };
    } catch {
      return {
        ...base,
        rows: [],
        hasMore: false,
        status: "unavailable",
        reason: "Drill source unavailable",
      };
    }
  });
}
/** Lazy source: imports and unsupported requests never fetch credentials or touch Redshift. */
export const loadDrill = (
  filter: DrillFilter,
  kind: string,
  page: number,
  pageSize: number,
  patientDetail: boolean,
): Promise<DrillResult> => {
  // The list route's additions, if this request came through it. They only narrow.
  const list = listRequest.getStore();
  const narrowed = {
    ...filter,
    ...list?.narrowing,
    ...(list?.sortBy ? { sortBy: list.sortBy } : {}),
    ...(list?.sortDir ? { sortDir: list.sortDir } : {}),
  };
  // A bad request is refused before any connection.
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 500
  )
    return Promise.reject(new Error("Invalid drill request"));
  // One page, highest value first: the list route's popup narrowing never reaches it.
  if (kind === "pipelineFocus")
    return list || page !== 1
      ? Promise.reject(new Error("Invalid drill request"))
      : loadPipelineFocus(filter, pageSize, patientDetail);
  try {
    validate(narrowed, kind, patientDetail);
  } catch (error) {
    return Promise.reject(error as Error);
  }
  return fromListSource(kind, narrowed, (source, resolved) =>
    list?.view === "summary"
      ? createListSummaryLoader(source)(resolved, kind, patientDetail)
      : createDrillLoader(source)(
          resolved,
          kind,
          page,
          pageSize,
          patientDetail,
        ),
  );
};

export async function drillSource(sql: string, params: unknown[]) {
  const work = exportWork.getStore();
  return withRequestWork(
    work?.deadline ?? Date.now() + LIST_READ_MS,
    () => listRedshift((query) => query(sql, params)),
    work?.signal,
  );
}
