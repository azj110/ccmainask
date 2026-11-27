import {
  DescribeStatementCommand,
  ExecuteStatementCommand,
  GetStatementResultCommand,
  RedshiftDataClient,
  type Field,
} from "@aws-sdk/client-redshift-data";

/**
 * Analysis mode: read-only SQL over the ttd_rules views, as the Redshift user ttd_reader (IAM
 * temporary credentials; that user can read ttd_rules and nothing else). This guard is the second
 * wall: aggregate SELECTs only, at most 200 rows, counts under 5 masked.
 */
export const MAX_ROWS = 200;

const FORBIDDEN =
  /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|unload|call|execute|prepare|set|reset|vacuum|analyze|lock|listagg|pg_[a-z_]*|stl_[a-z_]*|stv_[a-z_]*|svl_[a-z_]*|svv_[a-z_]*|sys_[a-z_]*|information_schema|ttd_raw|ttd_secure|care|octa|public)\b/i;
const AGGREGATE =
  /\b(count|sum|avg|min|max|median|percentile_cont|stddev)\s*\(|\bgroup\s+by\b/i;
const NOT_COUNT =
  /(pct|percent|rate|ratio|days|hours|month|year|date|week|rank|matured|flag|avg|median|amount|seconds)/i;

export class SqlRejected extends Error {}

export function checkSql(raw: unknown): string {
  if (typeof raw !== "string") throw new SqlRejected("sql must be text");
  const sql = raw.trim().replace(/;\s*$/, "").trim();
  if (sql.length > 4000)
    throw new SqlRejected("Query too long (4,000 characters max).");
  if (/;|--|\/\*/.test(sql))
    throw new SqlRejected("One statement only, and no comments.");
  if (!/^(select|with)\b/i.test(sql))
    throw new SqlRejected("Only SELECT queries are allowed.");
  const hit = FORBIDDEN.exec(sql);
  if (hit)
    throw new SqlRejected(
      `Not allowed here: "${hit[0]}". Use the ttd_rules views only.`,
    );
  if (!AGGREGATE.test(sql))
    throw new SqlRejected(
      "Aggregate the data (COUNT, SUM, AVG … or GROUP BY). Row-level lists are not available.",
    );
  return `SELECT * FROM (${sql}) AS q LIMIT ${MAX_ROWS}`;
}

/** Counts of 1–4 become "<5" (DPDP: small cells can point to a person). */
export function maskSmallCells(
  columns: string[],
  rows: unknown[][],
): unknown[][] {
  return rows.map((row) =>
    row.map((value, i) =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 4 &&
      !NOT_COUNT.test(columns[i] ?? "")
        ? "<5"
        : value,
    ),
  );
}

const fieldValue = (f: Field): unknown =>
  f.isNull
    ? null
    : (f.longValue ?? f.doubleValue ?? f.stringValue ?? f.booleanValue ?? null);

export type AnalysisConfig = {
  clusterIdentifier: string;
  database: string;
  dbUser: string;
  region: string;
};

export function analysisConfig(
  env: NodeJS.ProcessEnv = process.env,
): AnalysisConfig | null {
  if (!env.TTD_CLUSTER_ID || !env.TTD_DATABASE) return null;
  return {
    clusterIdentifier: env.TTD_CLUSTER_ID,
    database: env.TTD_DATABASE,
    dbUser: env.TTD_DB_USER ?? "ttd_reader",
    region: env.AWS_REGION ?? "ap-south-1",
  };
}

export async function runAnalysisSql(
  config: AnalysisConfig,
  rawSql: unknown,
  client = new RedshiftDataClient({ region: config.region }),
): Promise<{ columns: string[]; rows: unknown[][]; truncated: boolean }> {
  const sql = checkSql(rawSql);
  const started = await client.send(
    new ExecuteStatementCommand({
      ClusterIdentifier: config.clusterIdentifier,
      Database: config.database,
      DbUser: config.dbUser,
      Sql: sql,
    }),
  );
  const id = started.Id!;
  const deadline = Date.now() + 30_000;
  for (;;) {
    const d = await client.send(new DescribeStatementCommand({ Id: id }));
    if (d.Status === "FINISHED") break;
    if (d.Status === "FAILED" || d.Status === "ABORTED")
      throw new SqlRejected(
        `Query failed: ${(d.Error ?? "unknown error").slice(0, 300)}`,
      );
    if (Date.now() > deadline) throw new SqlRejected("Query took too long.");
    await new Promise((r) => setTimeout(r, 400));
  }
  const result = await client.send(new GetStatementResultCommand({ Id: id }));
  const columns = (result.ColumnMetadata ?? []).map((c) => c.name ?? "");
  const rows = (result.Records ?? []).map((r) => r.map(fieldValue));
  return {
    columns,
    rows: maskSmallCells(columns, rows),
    truncated: rows.length >= MAX_ROWS,
  };
}

/** What the assistant needs to write SQL: views and columns, nothing more. */
export const ANALYSIS_CATALOG = `Views (schema ttd_rules; aggregate them, never list rows):
- funnel_unit_month(conv_unit, month, opd_billed, captured, advised, in_hospital_advice, advised_clean, admitted_90d, admitted_90d_clean, admitted_21d, octa_converted, admissions, capture_pct, advise_pct, adv_to_ip_90d_clean_pct, adv_to_ip_90d_pct, octa_flag_pct, ip_per_1000_opd, matured_90d)
- advice_outcome(conv_unit, unit, consult_date, consult_month, department, doctor, advice_type, slm, payor_class, in_hospital_advice, octa_converted, admitted_90d, admitted_21d, days_to_admission, admission_er, admission_specialty, admission_amount, lost_reason, matured_90d)
- lead_work(conv_unit, unit, created_date, created_month, doctor, specialty, admission_advice, stage_name, status, owner_name, actions_d3, calls_d3, actions_total, hours_to_first_action, calls_logged, call_seconds, worked_by_d3, admitted_90d, days_to_admission, drop_reason)
- staff_activity_day(staff_name, conv_unit, event_date, actions, calls, status_changes, notes, callbacks_set, leads_touched)
- staff_login(staff_name, role, location, last_login_ist, days_since_login, lead_assignment_count, lead_assigned_count, snapshot_date)
- data_status(source, first_date, last_date)
Rules: conversion = HIS admission at the same conv_unit within 90 days (ER 45); headline = adv_to_ip_90d_clean (in-hospital advice reported separately); use matured_90d = 1 for conversion trends; Banjara + COPC is one conv_unit; payor is at the OPD visit; no department exclusions. conv_unit values: Hitech City, Nampally, Banjara + COPC, Malakpet, Musheerabad, Indore, Bhubaneswar, Raipur, Vizag Health City, Vizag Ramnagar.`;
