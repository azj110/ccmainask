import {
  DescribeStatementCommand,
  ExecuteStatementCommand,
  GetStatementResultCommand,
  RedshiftDataClient,
  type Field,
} from "@aws-sdk/client-redshift-data";

/**
 * Open SQL for the Claude connector over schema cc_ai (data/cc_ai): read-only views with Command
 * Center's rules applied, read as the Redshift user cc_ai_reader, which can read cc_ai and nothing
 * else. Owner decisions 3 Dec 2026: open to every signed-in user; UHID shown.
 *
 * Token budget: each person pays with their own Claude plan, so results go back as compact CSV, at
 * most MAX_ROWS rows (default DEFAULT_ROWS) with the full row count, and identical queries on the
 * same data day come from a short in-memory cache.
 */
export const DEFAULT_ROWS = 200;
export const MAX_ROWS = 2000;
const CACHE_MS = 30 * 60_000;
const CACHE_ENTRIES = 100;

export class SqlRejected extends Error {}
/** A query still running when the request must answer; get_result collects it later by id. */
export class StillRunning extends Error {
  constructor(readonly id: string) {
    super("still running");
  }
}
/**
 * How long one request waits for Redshift. The API Lambda has 25 s and API Gateway 29 s, so a
 * longer query answers with its id instead of timing out (StillRunning).
 */
export const SOFT_WAIT_MS = 17_000;

const FORBIDDEN =
  /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|unload|call|execute|prepare|set|reset|vacuum|analyze|lock|pg_[a-z_]*|stl_[a-z_]*|stv_[a-z_]*|svl_[a-z_]*|svv_[a-z_]*|sys_[a-z_]*|information_schema|care|octa|public|ttd_raw|ttd_rules|med|medanta|paras|sharda|star|aster)\b/i;

/** One SELECT over cc_ai, no comments, no writes, no other schema. */
export function checkCcAiSql(raw: unknown): string {
  if (typeof raw !== "string") throw new SqlRejected("sql must be text");
  const sql = raw.trim().replace(/;\s*$/, "").trim();
  if (!sql) throw new SqlRejected("sql is empty");
  if (sql.length > 8000)
    throw new SqlRejected("Query too long (8,000 characters max).");
  if (/;|--|\/\*/.test(sql))
    throw new SqlRejected("One statement only, and no comments.");
  if (!/^(select|with)\b/i.test(sql))
    throw new SqlRejected("Only SELECT queries are allowed.");
  const hit = FORBIDDEN.exec(sql);
  if (hit)
    throw new SqlRejected(
      `Not allowed here: "${hit[0]}". Only the cc_ai views can be read (see get_context topic data).`,
    );
  return sql;
}

export type CcAiConfig = {
  clusterIdentifier: string;
  database: string;
  dbUser: string;
  /** Reads schema cc_ai_m (hashed UHIDs, no line-level billing): every user who is not an analyst. */
  maskedDbUser?: string;
  region: string;
};

export function ccAiConfig(
  env: NodeJS.ProcessEnv = process.env,
): CcAiConfig | null {
  if (!env.CC_AI_CLUSTER_ID || !env.CC_AI_DATABASE) return null;
  return {
    clusterIdentifier: env.CC_AI_CLUSTER_ID,
    database: env.CC_AI_DATABASE,
    dbUser: env.CC_AI_DB_USER ?? "cc_ai_reader",
    maskedDbUser: env.CC_AI_DB_USER_MASKED ?? "cc_ai_reader_m",
    region: env.AWS_REGION ?? "ap-south-1",
  };
}

export type Table = { columns: string[]; rows: unknown[][] };
/** Runs one checked statement; tests swap in a fake. May throw StillRunning. */
export type Runner = (sql: string) => Promise<Table>;
/** Collects a statement started earlier (by id). May throw StillRunning again. */
export type Resumer = (id: string) => Promise<Table>;

const fieldValue = (f: Field): unknown =>
  f.isNull
    ? null
    : (f.longValue ?? f.doubleValue ?? f.stringValue ?? f.booleanValue ?? null);

export function redshiftData(
  config: CcAiConfig,
  client = new RedshiftDataClient({ region: config.region }),
  waitMs = SOFT_WAIT_MS,
): { run: Runner; resume: Resumer } {
  const collect: Resumer = async (id) => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const d = await client.send(new DescribeStatementCommand({ Id: id }));
      if (d.Status === "FINISHED") break;
      if (d.Status === "FAILED" || d.Status === "ABORTED")
        throw new SqlRejected(
          `Query failed: ${(d.Error ?? "unknown error").slice(0, 300)}`,
        );
      if (Date.now() > deadline) throw new StillRunning(id);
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
    return { columns, rows };
  };
  return {
    async run(sql) {
      const started = await client.send(
        new ExecuteStatementCommand({
          ClusterIdentifier: config.clusterIdentifier,
          Database: config.database,
          DbUser: config.dbUser,
          Sql: sql,
        }),
      );
      return collect(started.Id!);
    },
    resume: (id) => {
      if (!/^[0-9a-f-]{36}$/.test(id))
        throw new SqlRejected("Unknown query id.");
      return collect(id);
    },
  };
}

/** Same SQL on the same IST day reads from memory: no Redshift time, and a repeat answer is quick. */
export function cachedRunner(
  run: Runner,
  now: () => number = Date.now,
): Runner {
  const hits = new Map<string, { at: number; table: Table }>();
  return async (sql) => {
    const day = new Date(now() + 330 * 60_000).toISOString().slice(0, 10);
    const key = `${day}\n${sql}`;
    const held = hits.get(key);
    if (held && now() - held.at < CACHE_MS) return held.table;
    const table = await run(sql);
    hits.set(key, { at: now(), table });
    if (hits.size > CACHE_ENTRIES) hits.delete(hits.keys().next().value!);
    return table;
  };
}

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "number")
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV with the header once: about a third of the tokens of JSON rows. */
export function compact(table: Table, maxRows = DEFAULT_ROWS): string {
  const limit = Math.max(1, Math.min(MAX_ROWS, Math.floor(maxRows)));
  const shown = table.rows.slice(0, limit);
  const lines = [
    table.columns.join(","),
    ...shown.map((r) => r.map(cell).join(",")),
  ];
  const more =
    table.rows.length > shown.length
      ? `\n(${shown.length} of ${table.rows.length} rows shown. Aggregate in SQL rather than reading more rows.)`
      : `\n(${table.rows.length} rows)`;
  return lines.join("\n") + more;
}

/**
 * Starts the D-1 rebuild (data/cc_ai/03-daily.sql) as cc_ai_refresher, which may only run that
 * procedure. Returns the statement id; the procedure swaps fresh tables in when done.
 */
export async function startDailyRefresh(
  env: NodeJS.ProcessEnv,
  client?: RedshiftDataClient,
): Promise<string> {
  const config = ccAiConfig(env);
  if (!config) throw new Error("cc_ai is not configured");
  const c = client ?? new RedshiftDataClient({ region: config.region });
  const started = await c.send(
    new ExecuteStatementCommand({
      ClusterIdentifier: config.clusterIdentifier,
      Database: config.database,
      DbUser: env.CC_AI_REFRESH_USER ?? "cc_ai_refresher",
      Sql: "CALL cc_ai.refresh_daily()",
    }),
  );
  console.log(
    JSON.stringify({ event: "cc_ai_refresh_started", id: started.Id }),
  );
  return started.Id!;
}
