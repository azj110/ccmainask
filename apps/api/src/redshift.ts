import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import pg from "pg";

export type OperationalSummaryData = {
  opdBilled: number;
  admissions: number;
  advised: number;
  admittedFromAdvised: number;
};
export type OperationalSummarySource = (range: {
  from: string;
  to: string;
}) => Promise<OperationalSummaryData>;
export type RedshiftCredentials = {
  host: string;
  port: number;
  dbname: string;
  user: string;
  password: string;
};

const PARAMETER_NAME = "/aster/stage1/nonclinical/rest/redshift";
const DEFAULT_TIMEOUT_MS = 12000; // ponytail: covers cold start (SSM+TLS+connect); warm path ~0.3s

// ponytail: Hitech City identifiers hardcoded (UAT scope = one unit); parameterize per-unit when a second unit onboards.
const SUMMARY_SQL = `
SELECT
  (SELECT COUNT(*) FROM care.opvisit
    WHERE "date"::date BETWEEN $1 AND $2
      AND TRIM(UPPER(unitname)) = 'HITECH CITY') AS opd_billed,
  (SELECT COUNT(*) FROM care.admission_report
    WHERE admissiondate::date BETWEEN $1 AND $2
      AND REGEXP_REPLACE(TRIM(UPPER(facility)), '[[:space:]]+', ' ') = 'CARE HOSPITAL HI-TECH CITY'
      AND COALESCE(TRIM(UPPER(admission_from)), '') NOT IN ('OPP', 'DIALYSIS')) AS admissions,
  (SELECT COALESCE(SUM(admission), 0) FROM care.opd_captured_ultimate
    WHERE cons_date::date BETWEEN $1 AND $2
      AND LOWER(TRIM(location)) = 'hitech'
      AND rank_in_concat = 1
      AND ("captured by" IS NULL OR LOWER(TRIM("captured by")) NOT IN ('purnika', 'sachin'))) AS advised,
  (SELECT COUNT(*) FROM care.opd_captured_ultimate
    WHERE cons_date::date BETWEEN $1 AND $2
      AND LOWER(TRIM(location)) = 'hitech'
      AND rank_in_concat = 1
      AND ("captured by" IS NULL OR LOWER(TRIM("captured by")) NOT IN ('purnika', 'sachin'))
      AND admission = 1 AND "admission converted" = 1) AS admitted_from_advised
`;

function checkedCredentials(value: unknown): RedshiftCredentials {
  const record = value as Record<string, unknown>;
  if (
    !record ||
    typeof record.host !== "string" ||
    typeof record.dbname !== "string" ||
    typeof record.user !== "string" ||
    typeof record.password !== "string" ||
    !Number.isInteger(Number(record.port))
  )
    throw new Error("Redshift credentials unavailable");
  return {
    host: record.host,
    port: Number(record.port),
    dbname: record.dbname,
    user: record.user,
    password: record.password,
  };
}

/** Lazy Redshift-backed operational summary; creds from SSM (cached), bounded response wait, callers treat rejection as unavailable. */
export function createRedshiftSummarySource(overrides?: {
  loadCredentials?: () => Promise<RedshiftCredentials>;
  query?: (
    credentials: RedshiftCredentials,
    from: string,
    to: string,
  ) => Promise<Record<string, unknown>>;
  timeoutMs?: number;
}): OperationalSummarySource {
  let cached: Promise<RedshiftCredentials> | undefined;
  const loadCredentials =
    overrides?.loadCredentials ??
    (async () => {
      const parameter = await new SSMClient({ region: "ap-south-1" }).send(
        new GetParameterCommand({ Name: PARAMETER_NAME, WithDecryption: true }),
      );
      return checkedCredentials(JSON.parse(parameter.Parameter?.Value ?? "{}"));
    });
  const query =
    overrides?.query ??
    (async (credentials, from, to) => {
      // ponytail: fresh connection per request keeps frozen-Lambda sockets harmless; pool if latency matters.
      const client = new pg.Client({
        host: credentials.host,
        port: credentials.port,
        database: credentials.dbname,
        user: credentials.user,
        password: credentials.password,
        ssl: { rejectUnauthorized: true },
        connectionTimeoutMillis: 8000,
        query_timeout: 8000,
      });
      await client.connect();
      try {
        const result = await client.query(SUMMARY_SQL, [from, to]);
        return result.rows[0] ?? {};
      } finally {
        await client.end().catch(() => undefined);
      }
    });
  const timeoutMs = overrides?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async (range) => {
    const run = async (): Promise<OperationalSummaryData> => {
      cached ??= loadCredentials();
      let credentials: RedshiftCredentials;
      try {
        credentials = await cached;
      } catch (error) {
        cached = undefined;
        throw error;
      }
      const row = await query(credentials, range.from, range.to);
      const count = (key: string) => {
        const raw = row[key];
        if (
          typeof raw !== "number" &&
          (typeof raw !== "string" || raw.trim() === "")
        )
          throw new Error(`Redshift summary missing ${key}`);
        const value = Number(raw);
        if (!Number.isFinite(value))
          throw new Error(`Redshift summary missing ${key}`);
        return value;
      };
      return {
        opdBilled: count("opd_billed"),
        admissions: count("admissions"),
        advised: count("advised"),
        admittedFromAdvised: count("admitted_from_advised"),
      };
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Redshift summary timeout")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}
export const loadRedshiftCredentials = async (
  abortSignal?: AbortSignal,
): Promise<RedshiftCredentials> =>
  checkedCredentials(
    JSON.parse(
      (
        await new SSMClient({ region: "ap-south-1" }).send(
          new GetParameterCommand({
            Name: PARAMETER_NAME,
            WithDecryption: true,
          }),
          { abortSignal },
        )
      ).Parameter?.Value ?? "{}",
    ),
  );
