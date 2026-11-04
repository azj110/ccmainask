import pg from "pg";
import { exportWork } from "../context.js";
import { capturedImport } from "./cohort.js";
import { loadRedshiftCredentials } from "../../redshift.js";
import type { AggregateSource } from "./engine.js";
import {
  ageSubsetSchema,
  departmentSchema,
  pipelineAgeBounds,
  type DrillFilter,
} from "./drill-filter.js";
import { UNIT_BY_KEY } from "../units.js";

export type DrillResult = {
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
};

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
        ].includes(key),
    ) ||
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
  if (filter.payor !== "All")
    return unavailable(
      "CTI/Non-CTI payor source-column mapping is not validated",
    );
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
  const bucket = open
    ? "NULL::varchar"
    : `CASE WHEN ${AGED} THEN 'Aged out' ELSE 'Hospital lost' END`;
  const reason =
    kind === "lost" && patientDetail ? "c.lead_lost_reason" : bucket;
  const population = open
    ? 'c."admission lost"=0'
    : `c."admission lost"=1 AND COALESCE(c.lead_lost_reason,'') NOT IN (${BAD_LOST})`;
  const sql = `SELECT c.cons_date::date AS date, ${patientDetail ? "c.uhid::varchar" : "NULL::varchar"} AS uhid,
      NULL::varchar AS name, c.location AS unit, c.department, c.doctor, c.assigned AS slm,
      c.admissiontype AS casemix, ${reason} AS reason, ${bucket} AS bucket
      FROM care.opd_captured_ultimate c
      WHERE LOWER(TRIM(c.location)) IN (${locations.map((p) => `LOWER(${p})`).join(",")})
      AND ${capturedImport("c.")}
      AND (${doctor}::varchar IS NULL OR c.doctor=${doctor})
      AND (${mix}::varchar='All' OR (${mix}='Medical' AND c.admissiontype='MM') OR (${mix}='Surgical' AND c.admissiontype IN ('Surgery','DC')))
      AND ${dates}${age}${department} AND c.admission=1 AND c."admission converted"=0 AND ${population}
      ORDER BY c.cons_date::date DESC, c.location, c.uhid, c.department, c.doctor, c.assigned, c.admissiontype, ${reason}
      LIMIT ${bind(limit)}${offset === undefined ? "" : ` OFFSET ${bind(offset)}`}`;
  try {
    const rows = await source(sql, values);
    // SQL masks first. Whitelisting also prevents accidental future source-column leakage.
    const safeRows = rows.map((row) => ({
      ...Object.fromEntries(
        Object.entries(row).filter(([key]) =>
          ["date", "unit", "department", "doctor", "slm", "casemix"].includes(
            key,
          ),
        ),
      ),
      name: null,
      uhid: patientDetail ? (row.uhid ?? null) : null,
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
      status: patientDetail ? "partial" : "available",
      ...(patientDetail
        ? {
            reason:
              "Patient name, payor, estimate, challenge and activity fields lack validated source mappings; only verified fields returned",
          }
        : {}),
    };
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
  const deadline = Math.min(Date.now() + 12000, work?.deadline ?? Infinity);
  const remaining = () => {
    const ms = deadline - Date.now();
    if (work?.signal.aborted || ms <= 0)
      throw new Error("Drill source deadline exceeded");
    return ms;
  };
  remaining(); // Exhausted work must not fetch credentials or create a client.
  let client: pg.Client | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    if (client && !closing) {
      // pg Client.end() destroys the stream for an active query. During connect
      // it ends the connection; connectionTimeoutMillis remains the backstop.
      closing = Promise.resolve(); // end() can itself emit an error synchronously.
      try {
        closing = client.end();
      } catch (error) {
        closing = Promise.reject(error);
      }
      void closing.catch(() => undefined);
    }
    return closing;
  };
  let rejectStopped!: (error: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  const credentialsAbort = new AbortController();
  const stop = () => {
    credentialsAbort.abort();
    close(); // Start teardown synchronously, including on the route's abort.
    rejectStopped(new Error("Drill source unavailable"));
  };
  const onDeadline = () => {
    // Timers can wake before the wall-clock deadline. Do not turn that early
    // wake into source_unavailable before the export route can classify timeout.
    const left = deadline - Date.now();
    if (left > 0) timer = setTimeout(onDeadline, left);
    else stop();
  };
  let timer = setTimeout(onDeadline, remaining());
  work?.signal.addEventListener("abort", stop, { once: true });
  try {
    const auth = await Promise.race([
      loadRedshiftCredentials(credentialsAbort.signal),
      stopped,
    ]);
    const budget = remaining();
    client = new pg.Client({
      host: auth.host,
      port: auth.port,
      database: auth.dbname,
      user: auth.user,
      password: auth.password,
      ssl: { rejectUnauthorized: true },
      connectionTimeoutMillis: Math.min(8000, budget),
      query_timeout: budget,
      statement_timeout: budget,
    });
    client.on?.("error", stop);
    await Promise.race([client.connect(), stopped]);
    // pg supports per-query query_timeout; @types/pg omits that option.
    const query = { text: sql, values: params, query_timeout: remaining() };
    const result = await Promise.race([client.query(query), stopped]);
    remaining();
    return result.rows;
  } finally {
    // Await normal teardown, but never let a stuck end() extend the deadline.
    try {
      await Promise.race([close(), stopped]);
      remaining();
    } finally {
      clearTimeout(timer);
      work?.signal.removeEventListener("abort", stop);
      // Socket events can arrive after end rejects or the deadline wins. Keep a
      // lifetime error sink without retaining the request through the stop closure.
      client?.on?.("error", ignoreDrillClientError);
      client?.removeListener?.("error", stop);
    }
  }
}
function ignoreDrillClientError() {}
