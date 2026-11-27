import {
  DescribeStatementCommand,
  ExecuteStatementCommand,
  GetStatementResultCommand,
  RedshiftDataClient,
  type Field,
} from "@aws-sdk/client-redshift-data";

/**
 * Analyst mode: read-only SQL over ttd_raw and ttd_rules, as the Redshift user ttd_reader (it can
 * read those two schemas and nothing else). No row cap and no masking (owner decision 27 Nov
 * 2026); patient name, phone, age and address are never in these tables.
 *
 * The one limit is what the model can read in one go: a result larger than READ_BUDGET characters
 * reaches the model as its first rows plus the full row count, so it can aggregate instead.
 */
export const READ_BUDGET = 120_000;

const FORBIDDEN =
  /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|unload|call|execute|prepare|set|reset|vacuum|analyze|lock|pg_[a-z_]*|stl_[a-z_]*|stv_[a-z_]*|svl_[a-z_]*|svv_[a-z_]*|sys_[a-z_]*|information_schema|care|octa|public)\b/i;

export class SqlRejected extends Error {}

export function checkSql(raw: unknown): string {
  if (typeof raw !== "string") throw new SqlRejected("sql must be text");
  const sql = raw.trim().replace(/;\s*$/, "").trim();
  if (sql.length > 8000)
    throw new SqlRejected("Query too long (8,000 characters max).");
  if (/;|--|\/\*/.test(sql))
    throw new SqlRejected("One statement only, and no comments.");
  if (!/^(select|with)\b/i.test(sql))
    throw new SqlRejected("Only SELECT queries are allowed.");
  const hit = FORBIDDEN.exec(sql);
  if (hit)
    throw new SqlRejected(
      `Not allowed here: "${hit[0]}". Use the ttd_raw tables and ttd_rules views.`,
    );
  return sql;
}

/** Fits a result to what the model can read; the full row count always goes with it. */
export function fitForModel(columns: string[], rows: unknown[][]) {
  let size = JSON.stringify(columns).length;
  let shown = 0;
  for (const row of rows) {
    const next = JSON.stringify(row).length + 1;
    if (size + next > READ_BUDGET) break;
    size += next;
    shown += 1;
  }
  return {
    columns,
    rows: rows.slice(0, shown),
    totalRows: rows.length,
    ...(shown < rows.length
      ? {
          note: `Showing the first ${shown} of ${rows.length} rows (the most this assistant can read at once). Aggregate or filter to see the rest.`,
        }
      : {}),
  };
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
) {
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
  const deadline = Date.now() + 120_000;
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
  let columns: string[] = [];
  const rows: unknown[][] = [];
  let token: string | undefined;
  do {
    const page = await client.send(
      new GetStatementResultCommand({ Id: id, NextToken: token }),
    );
    if (!columns.length)
      columns = (page.ColumnMetadata ?? []).map((c) => c.name ?? "");
    for (const r of page.Records ?? []) rows.push(r.map(fieldValue));
    token = page.NextToken;
  } while (token);
  return fitForModel(columns, rows);
}

/** What the assistant needs to write SQL: tables, views and columns, nothing more. */
export const ANALYSIS_CATALOG = `Schema ttd_raw (rows; UHID and ticket id visible; never name, phone, age or address):
- opd_visit(unit, conv_unit, visit_date, uhid, doctor, payor_class, scheme_flag)
- prescription(unit, conv_unit, consult_date, uhid, department, doctor, advised, advice_type, slm, captured_by, octa_converted, lost_reason, estimate, admission_rev, rank_in_concat)
- admission(unit, conv_unit, admission_date, uhid, encounter_no, er_flag, specialty, admission_from, payor_class, dialysis_flag, net_amount)
- lead(ticket_id, uhid, unit, conv_unit, created_date, created_ts_ist, doctor, specialty, admission_advice, stage_name, status, substage_active, creator_name, owner_name, assigned_names)
- lead_event(ticket_id, event_ts_ist, event_date, event_type, actor, status_to)  -- every OCTA action
- lead_call(ticket_id, call_ts_ist, call_date, duration_sec, has_recording)
- lead_note(ticket_id, author, note_date)
- lead_lost(ticket_id, lost_date, drop_reason)
- lead_callback(ticket_id, scheduled_date, reason, completed)
- staff_day(snapshot_date, staff_name, role, unit, last_login_ist, lead_assignment_count, lead_assigned_count)
Schema ttd_rules (views built with the suggested starting rules; use only if the analyst's rules match them):
- funnel_unit_month, advice_outcome, lead_work, staff_activity_day, staff_login, data_status
conv_unit values: Hitech City, Nampally, Banjara + COPC, Malakpet, Musheerabad, Indore, Bhubaneswar, Raipur, Vizag Health City, Vizag Ramnagar.`;

/** Offered when an analyst has no rules yet; they can accept, edit or replace every line. */
export const SUGGESTED_RULES = `1. Conversion = a HIS admission at the same unit 0–90 days after the consult; ER admissions count 0–45 days. 21 days is the early read.
2. Banjara Hills and COPC are one unit for conversion.
3. Advice given to a patient admitted at that unit 1–15 days before the consult (in-hospital advice) is reported separately and left out of the headline rate.
4. Payor is the payor at the OPD visit (CTI = Corporate, Cash, TPA, Insurance; scheme patients are Non-CTI), never OCTA's admission payor.
5. Dialysis admissions are left out.
6. A month counts for conversion only when every consult in it has had its full 90 days.
7. No department exclusions.`;
