import {
  SqlRejected,
  cachedRunner,
  ccAiConfig,
  redshiftData,
  type Resumer,
  type Runner,
} from "../talk/cc-ai.js";
import { DEMO_SCHEMA } from "./config.js";

/**
 * Every demo read goes to schema cc_demo as the demo database user (data/cc_demo/03-access.sql),
 * which can read cc_demo and is refused everywhere else. This wrapper is the second line: SQL written
 * for cc_ai or cc_ai_m is pointed at cc_demo, and SQL naming any other schema is refused before it
 * is sent.
 */
export const DEMO_DB_USER = "cc_demo_reader";

/** Schemas a demo query may never name (cc_ai and cc_ai_m are rewritten, not refused). */
const OTHER_SCHEMA =
  /\b(cc_demo_key|cc_ai_raw|ttd|ttd_raw|ttd_rules|public|pg_catalog|pg_temp|information_schema)\s*\./i;

export function toDemoSql(sql: string): string {
  const out = sql.replace(/\bcc_ai(_m)?\s*\./gi, `${DEMO_SCHEMA}.`);
  const other = OTHER_SCHEMA.exec(out);
  if (other)
    throw new SqlRejected(
      `Not allowed here: "${other[1]}". The demo reads its own tables only.`,
    );
  return out;
}

export function demoRunner(run: Runner): Runner {
  return (sql) => run(toDemoSql(sql));
}

export type DemoCcAi = {
  full: { run: Runner; resume: Resumer };
  masked: { run: Runner; resume: Resumer };
};

/** Both connector paths (analysts and everyone else) read cc_demo as the demo user. */
export function demoCcAi(
  env: NodeJS.ProcessEnv,
  connect: typeof redshiftData = redshiftData,
): DemoCcAi | null {
  const c = ccAiConfig(env);
  if (!c) return null;
  const data = connect({
    ...c,
    dbUser: DEMO_DB_USER,
    maskedDbUser: DEMO_DB_USER,
  });
  const path = {
    run: demoRunner(cachedRunner(data.run)),
    resume: data.resume,
  };
  return { full: path, masked: path };
}
