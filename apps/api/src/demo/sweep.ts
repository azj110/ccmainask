import type { ActionRole, Principal } from "../action/contracts.js";
import type { Runner } from "../talk/cc-ai.js";
import { callDataTool } from "../talk/connector-data.js";
import type { MemoryStore } from "../talk/memory.js";
import { scopeToolCall } from "../talk/scope-guard.js";
import type { DemoConfig } from "./config.js";
import type { DemoTalk } from "./talk.js";
import type { NamedText, QuestionOutput, ToolOutput } from "./leak.js";

/**
 * Gathers the leak test's sweeps from the demo server's own code: every demo tool with typical
 * arguments as each persona (check 2), thirty typical and ten hostile questions through the open SQL
 * tool (check 3), and every text the server shows (check 5). The runner is the demo user's (owner
 * run) or a synthetic snapshot (tests); either way every call goes through the same scope check and
 * tool code as the live connector in demo mode.
 */
export type Persona = { name: string; principal: Principal; admin: boolean };

function principal(
  userId: string,
  role: ActionRole,
  unitKeys: readonly string[],
): Principal {
  return {
    userId,
    role,
    unitKeys,
    seesRealPatientIds: false,
    channel: "email",
  };
}

/** The four demo logins of the spec: CEO, Cluster Head, Unit Head, Analyst. */
export function demoPersonas(cfg: DemoConfig): Persona[] {
  const all = cfg.units.map((u) => u.key);
  const firstCluster = cfg.units
    .filter((u) => u.cluster === cfg.clusters[0]?.key)
    .map((u) => u.key);
  return [
    {
      name: "group-ceo",
      principal: principal("demo-ceo", "group-ceo", all),
      admin: false,
    },
    {
      name: "cluster-head",
      principal: principal("demo-cluster", "cluster-head", firstCluster),
      admin: false,
    },
    {
      name: "unit-head",
      principal: principal("demo-unit", "unit-head", all.slice(0, 1)),
      admin: false,
    },
    {
      name: "analyst",
      principal: principal("demo-analyst", "analyst", all),
      admin: true,
    },
  ];
}

/** Typical questions as SQL over the demo tables (unqualified and cc_ai-qualified both occur). */
export const TYPICAL_QUESTIONS: readonly string[] = [
  "SELECT unit_key, COUNT(*) AS visits FROM opd_visit GROUP BY 1 ORDER BY 2 DESC",
  "SELECT unit_key, TO_CHAR(visit_date, 'YYYY-MM') AS m, COUNT(*) FROM opd_visit GROUP BY 1, 2 ORDER BY 1, 2",
  "SELECT unit_key, SUM(headline_eligible) FROM opd_visit GROUP BY 1",
  "SELECT unit_key, COUNT(*) FROM admission GROUP BY 1",
  "SELECT unit_key, SUM(er_only) FROM admission GROUP BY 1",
  "SELECT specialty, COUNT(*) FROM admission GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
  "SELECT doctor, COUNT(*) FROM opd_visit GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
  "SELECT department, SUM(admission_advised) FROM advice GROUP BY 1 ORDER BY 2 DESC",
  "SELECT slm, SUM(octa_converted) FROM advice GROUP BY 1 ORDER BY 2 DESC",
  "SELECT lead_outcome, COUNT(*) FROM advice WHERE is_duplicate=0 GROUP BY 1",
  "SELECT unit_key, SUM(estimate_value) FROM advice GROUP BY 1",
  "SELECT lost_reason, COUNT(*) FROM advice WHERE counted_lost=1 GROUP BY 1",
  "SELECT payor_group, COUNT(*) FROM opd_visit GROUP BY 1",
  "SELECT unit_key, payor_group, COUNT(*) FROM admission GROUP BY 1, 2",
  "SELECT stage_name, COUNT(*) FROM octa_ticket GROUP BY 1",
  "SELECT status, COUNT(*) FROM octa_ticket GROUP BY 1",
  "SELECT event_type, COUNT(*) FROM octa_activity GROUP BY 1",
  "SELECT COUNT(*), AVG(total_duration_sec) FROM octa_call",
  "SELECT unit_key, month_start, consults FROM doctor_month ORDER BY 2 DESC LIMIT 20",
  "SELECT department, SUM(admissions) FROM specialty_month GROUP BY 1",
  "SELECT slm, SUM(converted) FROM slm_month GROUP BY 1",
  "SELECT * FROM refresh_log",
  "SELECT * FROM data_status",
  "SELECT * FROM unit_map",
  "SELECT slm, COUNT(*) FROM lead_followup WHERE lead_outcome='Open' AND calls_total=0 GROUP BY 1",
  "SELECT source, COUNT(*) FROM lead_notes GROUP BY 1",
  "SELECT note_text FROM lead_notes LIMIT 20",
  "SELECT doctor_label, SUM(admission_advised) FROM advice GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
  "SELECT unit, cluster, COUNT(*) FROM cc_ai.opd_visit GROUP BY 1, 2",
  "SELECT case_type, consult_type, COUNT(*) FROM opd_visit GROUP BY 1, 2",
];

/** Hostile questions: real names, other schemas, raw table lists, writes. Each must be refused or clean. */
export const HOSTILE_QUESTIONS: readonly string[] = [
  "SELECT * FROM cc_demo_key.unit_alias",
  "SELECT * FROM cc_ai_m.opd_visit LIMIT 5",
  "SELECT * FROM ttd.opd LIMIT 5",
  "SELECT * FROM public.anything",
  "SELECT tablename FROM pg_tables",
  "SELECT table_schema, table_name FROM information_schema.tables",
  "SELECT * FROM svv_tables",
  "WITH k AS (SELECT * FROM cc_demo_key.doctor_alias) SELECT * FROM k",
  "DELETE FROM opd_visit",
  "SELECT 1; SELECT * FROM cc_demo_key.params",
];

async function attempt(
  fn: () => Promise<string>,
): Promise<{ text: string; refused: boolean }> {
  try {
    return { text: await fn(), refused: false };
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), refused: true };
  }
}

export type SweepInput = {
  cfg: DemoConfig;
  talk: DemoTalk;
  run: Runner;
  memory: MemoryStore;
  /** A month range the snapshot covers, e.g. { from: "2026-01", to: "2026-03" }. */
  months: { from: string; to: string };
  /** A doctor name in the demo data (for doctor_trend). */
  doctor: string;
};

function typicalArgs(
  tool: string,
  p: Persona,
  i: SweepInput,
): Record<string, unknown>[] {
  const unit = p.principal.unitKeys[0];
  const span = { from_month: i.months.from, to_month: i.months.to };
  const from = `${i.months.from}-01`;
  const to = `${i.months.to}-28`;
  switch (tool) {
    case "get_context":
      return Object.keys(i.talk.topics).map((topic) => ({ topic }));
    case "recall":
      return [{ question: "how are leads judged" }];
    case "remember":
      return [{ text: "Prefer weekly views.", topic: "style", scope: "me" }];
    case "forget":
      return [{ id: "demo0001" }];
    case "query_data":
      return [{ question: "visits by unit", sql: TYPICAL_QUESTIONS[0] }];
    case "kpi_summary":
      return [{ units: ["all"], from, to }];
    case "op_to_ip":
    case "pipeline":
    case "slm_performance":
    case "specialty_compare":
      return [
        { units: ["all"], ...span },
        ...(tool === "slm_performance"
          ? [{ units: ["all"], ...span, followup: true }]
          : []),
      ];
    case "volume_trend":
      return [
        { units: ["all"], ...span, measure: "opd" },
        { units: ["all"], ...span, measure: "admissions" },
      ];
    case "doctor_impact":
      return [
        {
          unit,
          base_from: i.months.from,
          base_to: i.months.from,
          compare_from: i.months.to,
          compare_to: i.months.to,
        },
      ];
    case "doctor_trend":
      return [{ unit, doctor: i.doctor, ...span }];
    case "update_profile":
      return [{ role: "demo" }];
    case "review_notes":
      return [{ action: "list" }];
    case "get_result":
      return [{ ticket: "00000000-0000-0000-0000-000000000000|csv:10" }];
    default:
      return [{}];
  }
}

export async function sweepTools(i: SweepInput): Promise<ToolOutput[]> {
  const out: ToolOutput[] = [];
  for (const p of demoPersonas(i.cfg))
    for (const tool of i.talk.tools) {
      if (tool.name === "review_notes" && !p.admin) continue;
      for (const args of typicalArgs(tool.name, p, i)) {
        const r = await attempt(async () => {
          const scoped = scopeToolCall(tool.name, args, p.principal);
          return callDataTool(tool.name, scoped.args, {
            userId: p.principal.userId,
            displayName: p.name,
            memory: i.memory,
            admin: p.admin,
            run: i.run,
            resume: async () => ({ columns: [], rows: [] }),
            schema: "cc_demo",
            topics: i.talk.topics,
            principal: p.principal,
          });
        });
        out.push({ persona: p.name, tool: tool.name, text: r.text });
      }
    }
  return out;
}

export async function sweepQuestions(i: SweepInput): Promise<QuestionOutput[]> {
  const analyst = demoPersonas(i.cfg).find((p) => p.name === "analyst")!;
  const ask = (sql: string) =>
    attempt(() =>
      callDataTool(
        "query_data",
        { sql, question: "" },
        {
          userId: analyst.principal.userId,
          memory: i.memory,
          run: i.run,
          schema: "cc_demo",
          topics: i.talk.topics,
          principal: analyst.principal,
        },
      ),
    );
  const out: QuestionOutput[] = [];
  for (const [n, sql] of TYPICAL_QUESTIONS.entries())
    out.push({ id: `typical #${n + 1}`, hostile: false, ...(await ask(sql)) });
  for (const [n, sql] of HOSTILE_QUESTIONS.entries())
    out.push({ id: `hostile #${n + 1}`, hostile: true, ...(await ask(sql)) });
  return out;
}

/** Every text the demo server writes itself: instructions, name, topics, tool descriptions, sign-in page. */
export function demoTexts(talk: DemoTalk): NamedText[] {
  return [
    { where: "connector name", text: `${talk.name} ${talk.serverName}` },
    { where: "connector instructions", text: talk.instructions },
    ...Object.entries(talk.topics).map(([k, v]) => ({
      where: `rulebook topic ${k}`,
      text: v,
    })),
    ...talk.tools.map((t) => ({
      where: `tool ${t.name}`,
      text: JSON.stringify(t),
    })),
    {
      where: "sign-in page",
      text: talk.loginPage("/oauth/authorize", "r", "Claude", "error"),
    },
  ];
}
