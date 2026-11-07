import { withRequestWork } from "@aster/runtime";
import { exportWork } from "../context.js";
import {
  capturedImport,
  LEAD_DOC_SELECT,
  LEAD_LABEL_SELECT,
  LEAD_PAYOR,
  lostReasonGroup,
  payorIs,
  visitPayorOn,
  visitPayorSelect,
} from "./cohort.js";
import { withRedshift } from "../../redshift-source.js";
import type { AggregateSource } from "./engine.js";
import {
  adviceFlagSchema,
  ageSubsetSchema,
  CAPTURED_LIST_KINDS,
  challengeSchema,
  departmentSchema,
  labelSchema,
  procedureSchema,
  pipelineAgeBounds,
  reasonGroupSchema,
  type DrillFilter,
} from "./drill-filter.js";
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

export type DrillResult = {
  columns?: typeof PATIENT_COLUMNS;
  rows: unknown[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  status: string;
  reason?: string;
};
const BAD_LOST =
  "'Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised'";
const AGED =
  "c.lead_lost_reason IN ('Expiration of 60 days','Expiration of 90 days')";

const UNVERIFIED: Record<string, string> = {
  recon:
    "Reconciliation episode matching and source attribution are not validated",
  neverCalled:
    "SLM Lead Status2 source mapping and unique-per-day call grain are not validated",
  calls: "SLM call-status source mapping and activity joins are not validated",
  converted:
    "SLM organic/inorganic converted-lead source semantics are not validated",
  opp: "OPP service IDs are not loaded; OPP stays unavailable for launch",
  billed:
    "OPD billed visits carry no patient-list fields here; only captured prescriptions list by patient",
};
// Whitelisted columns, the same as the Advised page's section read.
const ADVICE_COLUMNS: Record<string, string> = {
  ct: "ctscan",
  mri: "mri",
  pet: "petct",
  pharm: "pharmacy",
  lab: "lab",
};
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
          "slm",
          "service",
          "adviceFlag",
        ].includes(key),
    ) ||
    (filter.deptLabel !== undefined &&
      !labelSchema.safeParse(filter.deptLabel).success) ||
    (filter.doctorLabel !== undefined &&
      !labelSchema.safeParse(filter.doctorLabel).success) ||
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
type SourceRows = Pick<DrillResult, "rows" | "status" | "reason">;
export const EXPORT_MAX_ROWS = 10000;

export function createDrillLoader(source: AggregateSource) {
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
    );
    return {
      ...result,
      columns: PATIENT_COLUMNS,
      rows: result.rows.slice(0, pageSize),
      page,
      pageSize,
      hasMore: result.rows.length > pageSize,
    };
  };
}

/** One bounded result, including an overflow sentinel; never deduplicate source rows. */
export function createExportLoader(source: AggregateSource) {
  return (
    filter: DrillFilter,
    kind: string,
    patientDetail: boolean,
  ): Promise<SourceRows> =>
    readRows(source, filter, kind, patientDetail, EXPORT_MAX_ROWS + 1);
}
export const loadExport = createExportLoader(drillSource);

async function readRows(
  source: AggregateSource,
  filter: DrillFilter,
  kind: string,
  patientDetail: boolean,
  limit: number,
  offset?: number,
): Promise<SourceRows> {
  validate(filter, kind, patientDetail);
  const unavailable = (reason: string): SourceRows => ({
    rows: [],
    status: "unavailable",
    reason,
  });
  if (UNVERIFIED[kind]) return unavailable(UNVERIFIED[kind]);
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
  const funnel = FUNNEL_LISTS.includes(kind);
  const labelled =
    filter.deptLabel !== undefined || filter.doctorLabel !== undefined;
  // The summary's page filter, so rows reconcile with the counts: Lost uses the 11-specialty filter,
  // the pipeline also needs department_bi. A selected doctor bypasses it, as in the engine.
  const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
  // COPC leads count under Banjara on the cards, and read visits of both, so they do here too.
  const unitKey = (key: string) => {
    const parent = UNIT_BY_KEY.get(key)!.conversionInto;
    return parent && filter.unitKeys.includes(parent) ? parent : key;
  };
  const docUnits = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT LOWER(${literal(unit.captured)}) loc,LOWER(${literal(unit.doc)}) doc_unit,${literal(unitKey(key))} unit_key`;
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
  const visitPayor =
    filter.payor === "All"
      ? ""
      : `
      LEFT JOIN (${visitPayorSelect(`(${visitUnits})`)}) vp ON ${visitPayorOn("pu")}`;
  const payor =
    filter.payor === "All" ? "" : ` AND ${payorIs(filter.payor, LEAD_PAYOR)}`;
  const page = open ? "ld.pipeline_page=1" : "ld.k IS NOT NULL";
  const dates = open
    ? kind === "olderOpen"
      ? "c.cons_date::date <= current_date-90"
      : "c.cons_date::date > current_date-90 AND c.cons_date::date <= current_date"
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
      : ` AND COALESCE(NULLIF(TRIM(c.challenge),''),'(blank)')=${bind(filter.challenge)}::varchar`;
  const bucket = open
    ? "NULL::varchar"
    : `CASE WHEN ${AGED} THEN 'Aged out' ELSE 'Hospital lost' END`;
  // Masked reads still expose the aged-out/hospital bucket; open leads carry their challenge.
  const reason = !patientDetail
    ? bucket
    : open
      ? "c.challenge"
      : "c.lead_lost_reason";
  const status = open
    ? "'Open'"
    : funnel
      ? `CASE WHEN c.admission=1 AND c."admission converted"=1 THEN 'Converted' WHEN c.admission=1 AND c."admission lost"=1 THEN 'Lost' WHEN c.admission=1 THEN 'Open' ELSE 'Captured' END`
      : `CASE WHEN ${AGED} THEN 'Aged out' ELSE 'Lost' END`;
  const identified = (expression: string, cast = "varchar") =>
    patientDetail ? expression : `NULL::${cast}`;
  const population = open
    ? 'c.admission=1 AND c."admission converted"=0 AND c."admission lost"=0'
    : kind === "captured"
      ? "1=1"
      : kind === "advised"
        ? filter.adviceFlag
          ? `c."${ADVICE_COLUMNS[filter.adviceFlag]}"=1`
          : "c.admission=1"
        : kind === "admitted"
          ? 'c.admission=1 AND c."admission converted"=1'
          : `c.admission=1 AND c."admission converted"=0 AND c."admission lost"=1 AND COALESCE(c.lead_lost_reason,'') NOT IN (${BAD_LOST})`;
  const labels =
    (filter.deptLabel === undefined
      ? ""
      : ` AND COALESCE(lm.department,'(unmapped)')=${bind(filter.deptLabel)}::varchar`) +
    (filter.doctorLabel === undefined
      ? ""
      : ` AND COALESCE(lm.doctor,'(unmapped)')=${bind(filter.doctorLabel)}::varchar`);
  const labelJoin = labelled
    ? `
      LEFT JOIN (${LEAD_LABEL_SELECT}) lm ON lm.doc_unit=pu.doc_unit AND lm.k=LOWER(REGEXP_REPLACE(TRIM(c.doctor),' +',' '))`
    : "";
  const slm =
    filter.slm === undefined
      ? ""
      : ` AND COALESCE(NULLIF(TRIM(c.assigned),''),'(unassigned)')=${bind(filter.slm)}::varchar`;
  const service =
    filter.service === undefined
      ? ""
      : ` AND TRIM(c.servicename)=${bind(filter.service)}::varchar`;
  // First name only (owner decision 2026-11-06): PBI's last-name lookup keys on UHID
  // and latest date, which octa_care does not hold unique.
  // estimate is the numeric column PBI reads for 'Estimate Status'; estimate_payors
  // is PBI's Pipeline_payors with blanks shown as Not Marked (opd_captured.tmdl:767,1112).
  const sql = `SELECT c.cons_date::date AS date, ${identified("c.uhid::varchar")} AS uhid,
      ${identified("c.name")} AS name, c.location AS unit, c.department, c.doctor, c.assigned AS slm,
      c.admissiontype AS casemix, ${reason} AS reason, ${bucket} AS bucket,
      COALESCE(c.estimate_payors,'Not Marked') AS payor, current_date-c.cons_date::date AS lead_age,
      c.estimate AS estimate, ${status} AS status, c.last_activity_date AS last_activity,
      ${identified("c.note")} AS remarks, c.followupdate AS next_follow_up
      FROM care.opd_captured_ultimate c
      JOIN (${docUnits}) pu ON pu.loc=LOWER(TRIM(c.location))
      LEFT JOIN (${LEAD_DOC_SELECT}) ld ON ld.doc_unit=pu.doc_unit AND ld.k=LOWER(c.doctor)${labelJoin}${visitPayor}
      WHERE LOWER(TRIM(c.location)) IN (${locations.map((p) => `LOWER(${p})`).join(",")})
      AND (${doctor}::varchar IS NOT NULL OR ${labelled ? "1=1" : page})
      AND ${capturedImport("c.")}
      AND (${doctor}::varchar IS NULL OR c.doctor=${doctor})
      AND (${mix}::varchar='All' OR (${mix}='Medical' AND c.admissiontype='MM') OR (${mix}='Surgical' AND c.admissiontype IN ('Surgery','DC')))
      AND ${dates}${age}${department}${challenge}${payor}${labels}${slm}${service}${
        filter.reasonGroup
          ? ` AND ${lostReasonGroup("c.")}=${bind(filter.reasonGroup)}::varchar`
          : ""
      } AND ${population}
      ORDER BY c.cons_date::date DESC, c.location, c.uhid, c.department, c.doctor, c.assigned, c.admissiontype, ${reason}
      LIMIT ${bind(limit)}${offset === undefined ? "" : ` OFFSET ${bind(offset)}`}`;
  try {
    const rows = await source(sql, values);
    // SQL masks first. Whitelisting also prevents accidental future source-column leakage.
    const safeRows = rows.map((row) => ({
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
          ].includes(key),
        ),
      ),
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
    return { rows: safeRows, status: "available" };
  } catch {
    return unavailable("Drill source unavailable");
  }
}
/** Lazy source: imports and unsupported requests never fetch credentials or touch Redshift. */
export const loadDrill: (
  filter: DrillFilter,
  kind: string,
  page: number,
  pageSize: number,
  patientDetail: boolean,
) => Promise<DrillResult> = createDrillLoader(drillSource);

export async function drillSource(sql: string, params: unknown[]) {
  const work = exportWork.getStore();
  return withRequestWork(
    work?.deadline ?? Date.now() + 12000,
    () => withRedshift((query) => query(sql, params)),
    work?.signal,
  );
}
