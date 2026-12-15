import { CLUSTERS, UNIT_GROUP_BY_KEY, UNITS } from "../octa/units.js";
import {
  DEFAULT_ROWS,
  MAX_ROWS,
  SqlRejected,
  StillRunning,
  checkCcAiSql,
  compact,
  type Resumer,
  type Runner,
  type Table,
} from "./cc-ai.js";
import {
  isShared,
  rank,
  type MemoryEntry,
  type MemoryStore,
} from "./memory.js";
import { TOPICS, TOPIC_KEYS } from "./rulebook.js";
import { ToolInputError } from "./tools.js";
import { COMPLIANCE_CUTOVER } from "../octa/data/capture-keys.js";
// --- am-scope ---
import type { Principal } from "../action/contracts.js";
import { holdsEveryUnit } from "../action/scope.js";
import { NO_UNITS, ScopeRefused } from "./scope-guard.js";
import { SqlScopeRefused, scopeCcAiSql } from "./scope-sql.js";
// --- end am-scope ---

/**
 * The connector's context, memory and data tools (owner decisions 3 Dec 2026): Command Center's
 * rules as context, a memory every user adds to, open SQL on cc_ai for everyone, and fixed
 * analysis tools that compute on the server and return a few rows, so each person's Claude usage
 * stays low.
 */
const MONTH = { type: "string", pattern: "^\\d{4}-\\d{2}$" };
const UNIT_KEYS = UNITS.map((u) => u.key);
const UNIT_ARG = {
  type: "array",
  items: { type: "string", maxLength: 40 },
  description: "Unit keys, vizag, a cluster or all.",
};
/** One unit key; checked on the server, so the list is not repeated in every tool (token budget). */
const ONE_UNIT = { type: "string", maxLength: 40, description: "Unit key" };
type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export const DATA_TOOLS: ToolDef[] = [
  {
    name: "get_context",
    description:
      "Command Center's rules and the analyst method, one topic at a time. Call 'start' once per chat. Rules: units, payor, conversion, leads, kpis, services, data (SQL tables), clinical (prescriptions, procedures, EMR), followup (follow-up dates, calls, comments), team (approved notes). Analyst: method, metrics, terms, diagnose, causes, standards, plan, answers, playbook, limits.",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", enum: [...TOPIC_KEYS, "team"] } },
      additionalProperties: false,
    },
  },
  {
    name: "recall",
    description:
      "Search the team's memory (decisions, findings, earlier worked queries) and your own notes. Returns the 5 best matches. Use before solving a question from scratch.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", maxLength: 500 },
        topic: { type: "string", maxLength: 40 },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
  {
    name: "remember",
    description:
      "Save a rule, decision, finding or preference so later chats know it. scope 'me' is only for this user; 'team' is proposed to the team and shared once an admin approves it. One fact per note, with dates where it matters.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", maxLength: 1500 },
        topic: { type: "string", maxLength: 40 },
        scope: { type: "string", enum: ["team", "me"] },
      },
      required: ["text", "topic", "scope"],
      additionalProperties: false,
    },
  },
  {
    name: "forget",
    description:
      "Delete a note you saved (by its id from recall or get_context team).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", maxLength: 20 } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "query_data",
    description: `One read-only SELECT on the cc_ai views (get_context topic data lists them). Returns CSV, first ${DEFAULT_ROWS} rows by default (max_rows up to ${MAX_ROWS}) plus the row count: aggregate in SQL. question = the user's question in a few words (saved so the team can recall it).`,
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", maxLength: 300 },
        sql: { type: "string", maxLength: 8000 },
        max_rows: { type: "integer", minimum: 1, maximum: MAX_ROWS },
      },
      required: ["question", "sql"],
      additionalProperties: false,
    },
  },
  {
    name: "op_to_ip",
    description:
      "Command Center's OP to IP by unit and month, COPC inside Banjara: op_to_ip_with_er_pct (the dashboard's main figure) and op_to_ip_pct (without ER and non-admitting).",
    inputSchema: {
      type: "object",
      properties: {
        units: UNIT_ARG,
        from_month: MONTH,
        to_month: MONTH,
        payor: { type: "string", enum: ["All", "CTI", "Non-CTI"] },
      },
      required: ["units", "from_month", "to_month"],
      additionalProperties: false,
    },
  },
  {
    name: "volume_trend",
    description:
      "Monthly OPD billed or admissions (dialysis and OPP out) by unit.",
    inputSchema: {
      type: "object",
      properties: {
        units: UNIT_ARG,
        from_month: MONTH,
        to_month: MONTH,
        measure: { type: "string", enum: ["opd", "admissions"] },
        payor: { type: "string", enum: ["All", "CTI", "Non-CTI"] },
      },
      required: ["units", "from_month", "to_month", "measure"],
      additionalProperties: false,
    },
  },
  {
    name: "pipeline",
    description:
      "OCTA advice outcomes by unit and consult month, Command Center counting (duplicates out): advised, converted, lost, not counted, open. Optionally split by slm, doctor or department.",
    inputSchema: {
      type: "object",
      properties: {
        units: UNIT_ARG,
        from_month: MONTH,
        to_month: MONTH,
        by: { type: "string", enum: ["none", "slm", "doctor", "department"] },
      },
      required: ["units", "from_month", "to_month"],
      additionalProperties: false,
    },
  },
  {
    name: "doctor_impact",
    description:
      "Root cause by doctor (Command Center's doctor label): monthly average consults, headline billed, admissions, headline admitted and advised, compare vs base period; biggest falls and gains.",
    inputSchema: {
      type: "object",
      properties: {
        unit: ONE_UNIT,
        base_from: MONTH,
        base_to: MONTH,
        compare_from: MONTH,
        compare_to: MONTH,
        payor: { type: "string", enum: ["CTI", "All"] },
        top: { type: "integer", minimum: 3, maximum: 20 },
      },
      required: ["unit", "base_from", "base_to", "compare_from", "compare_to"],
      additionalProperties: false,
    },
  },
];

DATA_TOOLS.splice(5, 0, {
  name: "kpi_summary",
  description:
    "Headline KPIs for any dates and units, as the dashboard: OPD billed, captured, compliance %, advised, advice %, OCTA converted %, admissions, OP to IP % with ER (main figure) and without (op_to_ip_pct).",
  inputSchema: {
    type: "object",
    properties: {
      units: UNIT_ARG,
      from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      payor: { type: "string", enum: ["All", "CTI", "Non-CTI"] },
    },
    required: ["units", "from", "to"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "doctor_trend",
  description:
    "One doctor month by month at a unit (partial name ok): consults, headline billed, admissions, headline admitted, advice outcomes.",
  inputSchema: {
    type: "object",
    properties: {
      unit: ONE_UNIT,
      doctor: { type: "string", maxLength: 80 },
      from_month: MONTH,
      to_month: MONTH,
    },
    required: ["unit", "doctor", "from_month", "to_month"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "specialty_compare",
  description:
    "Department performance (Command Center's department label): consults, headline billed, admissions, headline admitted, OP to IP %, advised and converted. With compare_from/to: compare vs base, biggest changes.",
  inputSchema: {
    type: "object",
    properties: {
      units: UNIT_ARG,
      from_month: MONTH,
      to_month: MONTH,
      compare_from: MONTH,
      compare_to: MONTH,
      payor: { type: "string", enum: ["CTI", "All"] },
      top: { type: "integer", minimum: 3, maximum: 40 },
    },
    required: ["units", "from_month", "to_month"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "slm_performance",
  description:
    "SLM lead outcomes, Command Center counting: advised, converted, lost, not counted, open, converted %. by month optional. followup=true (analysts): calls, next follow-up set, overdue, untouched open leads.",
  inputSchema: {
    type: "object",
    properties: {
      units: UNIT_ARG,
      from_month: MONTH,
      to_month: MONTH,
      by_month: { type: "boolean" },
      followup: { type: "boolean" },
    },
    required: ["units", "from_month", "to_month"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "update_profile",
  description:
    "Save what you learn about this user (role, units, interests, answer style); later chats start with it.",
  inputSchema: {
    type: "object",
    properties: {
      role: { type: "string", maxLength: 120 },
      focus_units: UNIT_ARG,
      interests: { type: "string", maxLength: 600 },
      answer_style: { type: "string", maxLength: 300 },
    },
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "review_notes",
  description:
    "Admins: list team notes waiting for approval, or approve / reject one by id.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "approve", "reject"] },
      id: { type: "string", maxLength: 20 },
    },
    required: ["action"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "lead_detail",
  description:
    "Analysts: one patient's leads at a unit: follow-up, calls, comments, prescription, procedures, EMR.",
  inputSchema: {
    type: "object",
    properties: {
      unit: ONE_UNIT,
      uhid: { type: "string", maxLength: 30 },
    },
    required: ["unit", "uhid"],
    additionalProperties: false,
  },
});
DATA_TOOLS.push({
  name: "get_result",
  description: "Collect a query that answered 'still running' (its ticket).",
  inputSchema: {
    type: "object",
    properties: { ticket: { type: "string", maxLength: 120 } },
    required: ["ticket"],
    additionalProperties: false,
  },
});

export const DATA_TOOL_NAMES = new Set(DATA_TOOLS.map((t) => t.name));

/** Tables only analysts and admins read: clinical text, prescription reads, procedures, SLM comments. */
export const ANALYST_ONLY =
  /\b(emr_note|prescription_read|prescription_service|procedure_billed|lead_followup|lead_notes)\b/i;

export type DataContext = {
  userId: string;
  /** The signed-in user's name, for the personal part of the context. */
  displayName?: string;
  memory: MemoryStore;
  /** Admins approve team notes; their own team notes need no approval. */
  admin?: boolean;
  run: Runner | null;
  resume?: Resumer;
  /**
   * "cc_ai" for analysts (real UHIDs); "cc_ai_m" for everyone else: the same objects with hashed
   * UHIDs and no line-level billing (owner, 4 Dec 2026).
   */
  schema?: "cc_ai" | "cc_ai_m" | "cc_demo"; // am-demo-mcp: cc_demo in demo mode
  // --- am-demo-mcp ---
  /** Demo mode: the rulebook after the alias pass (demo/text.ts). Undefined: the live TOPICS. */
  topics?: Record<string, string>;
  // --- end am-demo-mcp ---
  // --- am-scope ---
  /**
   * The caller (US-0.1, US-0.2). Every SQL this runs is limited to the principal's units in the
   * query itself; null (no Command Center record) or no units reads nothing. Undefined only for
   * trusted internal callers and the unit tests; the connector always passes one.
   */
  principal?: Principal | null;
  // --- end am-scope ---
};

// --- am-scope ---
/** Limits SQL to the caller's units, or refuses (fails closed). */
function scopeFor(ctx: DataContext, sql: string): string {
  if (ctx.principal === undefined) return sql;
  const p = ctx.principal;
  if (!p?.unitKeys.length) throw new ScopeRefused("no_units", NO_UNITS);
  try {
    return scopeCcAiSql(sql, holdsEveryUnit(p) ? "all" : p.unitKeys);
  } catch (e) {
    if (e instanceof SqlScopeRefused)
      throw new ScopeRefused("sql_refused", e.message);
    throw e;
  }
}
// --- end am-scope ---

/** Points SQL written for cc_ai at the user's schema. */
export function forSchema(sql: string, schema: string | undefined): string {
  // --- am-demo-mcp ---
  if (schema === "cc_demo") return sql.replace(/\bcc_ai\./g, "cc_demo.");
  // --- end am-demo-mcp ---
  return schema === "cc_ai_m" ? sql.replace(/\bcc_ai\./g, "cc_ai_m.") : sql;
}

type Args = Record<string, unknown>;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

function month(v: unknown, name: string): string {
  if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v))
    throw new ToolInputError(`${name} must be a month like 2026-10.`);
  return v;
}
const firstDay = (m: string) => `${m}-01`;
const nextMonth = (m: string) => {
  const [y, mm] = m.split("-").map(Number);
  return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
};
const monthsBetween = (a: string, b: string) => {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma) + 1;
};
function span(args: Args, from = "from_month", to = "to_month") {
  const f = month(args[from], from);
  const t = month(args[to], to);
  if (t < f) throw new ToolInputError(`${to} is before ${from}.`);
  if (monthsBetween(f, t) > 24)
    throw new ToolInputError("At most 24 months at a time.");
  return { f, t, lo: firstDay(f), hi: firstDay(nextMonth(t)) };
}

/** Unit keys from units, paired units (vizag, banjara-hills), clusters or 'all'; for conversion COPC folds into Banjara. */
export function unitKeys(raw: unknown, conversion: boolean): string[] {
  const list = Array.isArray(raw) ? raw.map(String) : [];
  if (!list.length) throw new ToolInputError("Give at least one unit.");
  const keys = new Set<string>();
  for (const x of list) {
    if (x === "all") UNITS.forEach((u) => keys.add(u.key));
    else if (CLUSTERS.some((c) => c.key === x))
      UNITS.filter((u) => u.cluster === x).forEach((u) => keys.add(u.key));
    else if (UNIT_GROUP_BY_KEY.has(x))
      UNIT_GROUP_BY_KEY.get(x)!.members.forEach((m) => keys.add(m.key));
    else if (UNIT_KEYS.includes(x)) keys.add(x);
    else throw new ToolInputError(`Unknown unit ${x}.`);
  }
  if (!conversion) return [...keys];
  return [
    ...new Set(
      [...keys].map((k) => UNITS.find((u) => u.key === k)?.conversionInto ?? k),
    ),
  ];
}
const inList = (keys: string[]) => keys.map(lit).join(",");
const payorFilter = (args: Args, col = "payor_group") => {
  const payor = String(args.payor ?? "All");
  if (!["All", "CTI", "Non-CTI"].includes(payor))
    throw new ToolInputError("payor must be All, CTI or Non-CTI.");
  return payor === "All" ? "" : ` AND ${col}=${lit(payor)}`;
};

/**
 * Command Center's OP to IP, COPC inside Banjara: without ER and non-admitting (K21, headline admitted /
 * headline billed) and with ER (K20, every HIS admission but dialysis / OPD billed).
 */
export function opToIpSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, true));
  const p = payorFilter(args);
  return `WITH o AS (SELECT conversion_unit_key u, DATE_TRUNC('month', visit_date) m, SUM(headline_eligible) billed, SUM(counts_as_billed) opd_billed FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${p} GROUP BY 1, 2),
a AS (SELECT conversion_unit_key u, DATE_TRUNC('month', admission_date) m, SUM(headline_eligible) admitted, SUM(er_only) er_only, SUM(CASE WHEN is_dialysis=0 THEN 1 ELSE 0 END) his_admissions FROM cc_ai.admission WHERE conversion_unit_key IN (${units}) AND admission_date >= '${lo}' AND admission_date < '${hi}'${p} GROUP BY 1, 2)
SELECT o.u AS unit, TO_CHAR(o.m, 'YYYY-MM') AS month, o.billed AS headline_billed, COALESCE(a.admitted, 0) AS headline_admitted, ROUND(100.0 * COALESCE(a.admitted, 0) / NULLIF(o.billed, 0), 2) AS op_to_ip_pct, COALESCE(a.er_only, 0) AS er_only, o.opd_billed, COALESCE(a.his_admissions, 0) AS his_admissions, ROUND(100.0 * COALESCE(a.his_admissions, 0) / NULLIF(o.opd_billed, 0), 2) AS op_to_ip_with_er_pct
FROM o LEFT JOIN a ON a.u=o.u AND a.m=o.m ORDER BY 1, 2`;
}

export function volumeSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const p = payorFilter(args);
  return args.measure === "admissions"
    ? `SELECT unit_key AS unit, TO_CHAR(admission_date, 'YYYY-MM') AS month, COUNT(*) AS admissions FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND unit_key IN (${units}) AND admission_date >= '${lo}' AND admission_date < '${hi}'${p} GROUP BY 1, 2 ORDER BY 1, 2`
    : `SELECT unit_key AS unit, TO_CHAR(visit_date, 'YYYY-MM') AS month, SUM(counts_as_billed) AS opd_visits FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${p} GROUP BY 1, 2 ORDER BY 1, 2`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Command Center's headline KPIs for any dates (parity: Hitech City, Mar 2026 = 10,127 / 9,138 / 1,110 / 830 / 1,408). */
export function kpiSummarySql(args: Args): string {
  const from = String(args.from ?? "");
  const to = String(args.to ?? "");
  if (!DAY.test(from) || !DAY.test(to) || to < from)
    throw new ToolInputError(
      "from and to must be dates like 2026-10-01, from first.",
    );
  const units = inList(unitKeys(args.units, false));
  const pg = payorFilter(args);
  // Advice rows carry ccmain's BILL_PAYOR (payor_group), the rule every Command Center page uses.
  const advicePayor = payorFilter(args, "a.payor_group");
  return `WITH o AS (SELECT unit_key u, SUM(counts_as_billed) opd_billed, SUM(CASE WHEN counts_as_billed=1 AND visit_date >= '${COMPLIANCE_CUTOVER}' THEN is_captured ELSE 0 END) matched_visits, SUM(headline_eligible) headline_billed FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1),
c AS (SELECT a.unit_key u, SUM(CASE WHEN a.consult_date < '${COMPLIANCE_CUTOVER}' THEN a.counts_as_capture ELSE 0 END) captured_pre, SUM(a.admission_advised) advised, SUM(CASE WHEN a.admission_advised=1 AND a.octa_converted=1 THEN 1 ELSE 0 END) converted FROM cc_ai.advice a WHERE a.is_duplicate=0${advicePayor} AND a.unit_key IN (${units}) AND a.consult_date BETWEEN '${from}' AND '${to}' GROUP BY 1),
ad AS (SELECT unit_key u, SUM(CASE WHEN is_dialysis=0 AND is_opp=0 THEN 1 ELSE 0 END) admissions, SUM(CASE WHEN is_dialysis=0 THEN 1 ELSE 0 END) his_admissions, SUM(headline_eligible) headline_admitted FROM cc_ai.admission WHERE unit_key IN (${units}) AND admission_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1)
SELECT o.u AS unit, o.opd_billed, o.matched_visits + COALESCE(c.captured_pre, 0) AS captured, ROUND(100.0 * (o.matched_visits + COALESCE(c.captured_pre, 0)) / NULLIF(o.opd_billed, 0), 1) AS compliance_pct,
COALESCE(c.advised, 0) AS advised, ROUND(100.0 * COALESCE(c.advised, 0) / NULLIF(o.matched_visits + COALESCE(c.captured_pre, 0), 0), 1) AS advice_pct,
COALESCE(c.converted, 0) AS octa_converted, ROUND(100.0 * COALESCE(c.converted, 0) / NULLIF(c.advised, 0), 1) AS advised_conversion_pct,
COALESCE(ad.admissions, 0) AS admissions, o.headline_billed, COALESCE(ad.headline_admitted, 0) AS headline_admitted, ROUND(100.0 * COALESCE(ad.headline_admitted, 0) / NULLIF(o.headline_billed, 0), 1) AS op_to_ip_pct, ROUND(100.0 * COALESCE(ad.his_admissions, 0) / NULLIF(o.opd_billed, 0), 1) AS op_to_ip_with_er_pct
FROM o LEFT JOIN c ON c.u=o.u LEFT JOIN ad ON ad.u=o.u ORDER BY 1`;
}

/** Follow-up discipline on advised leads by SLM (lead_followup, OCTA rescheduler dates). */
export function followupSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const open = "lead_outcome='Open'";
  return `SELECT unit_key AS unit, slm, COUNT(*) AS advised, SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) AS converted,
  SUM(CASE WHEN ${open} THEN 1 ELSE 0 END) AS open_leads, SUM(CASE WHEN ticket_id IS NOT NULL THEN 1 ELSE 0 END) AS with_ticket,
  SUM(CASE WHEN calls_total > 0 THEN 1 ELSE 0 END) AS called, ROUND(AVG(calls_total::float), 1) AS calls_per_lead,
  SUM(CASE WHEN ${open} AND has_followup=1 AND followup_completed=0 THEN 1 ELSE 0 END) AS open_with_next_followup,
  SUM(CASE WHEN followup_overdue_days > 0 THEN 1 ELSE 0 END) AS open_overdue, ROUND(AVG(CASE WHEN followup_overdue_days > 0 THEN followup_overdue_days END), 1) AS avg_days_overdue,
  SUM(CASE WHEN ${open} AND has_followup=0 AND calls_total=0 THEN 1 ELSE 0 END) AS open_untouched,
  SUM(CASE WHEN comments_count > 0 THEN 1 ELSE 0 END) AS with_comment
FROM cc_ai.lead_followup WHERE unit_key IN (${units}) AND consult_date >= '${lo}' AND consult_date < '${hi}'
GROUP BY 1, 2 ORDER BY 1, 4 DESC`;
}

/** One patient's leads at a unit: the sections lead_detail shows, in order. */
export function leadDetailSql(args: Args): { title: string; sql: string }[] {
  const unit = String(args.unit ?? "");
  if (!UNIT_KEYS.includes(unit)) throw new ToolInputError("Unknown unit.");
  const uhid = String(args.uhid ?? "").trim();
  if (!/^[A-Za-z0-9./-]{3,30}$/.test(uhid))
    throw new ToolInputError("Give the patient's UHID.");
  const w = `unit_key=${lit(unit)} AND uhid=${lit(uhid)}`;
  return [
    {
      title: "Leads and follow-up",
      sql: `SELECT consult_date, department_label, doctor_label, slm, lead_outcome, lead_disposition, ticket_id, calls_total, last_call_at, last_call_disposition, next_followup_at, followup_reason, reschedules, followup_completed, followup_overdue_days, comments_count FROM cc_ai.lead_followup WHERE ${w} ORDER BY consult_date DESC LIMIT 20`,
    },
    {
      title: "Comments",
      sql: `SELECT consult_date, note_at, author, source, note_text FROM cc_ai.lead_notes WHERE ${w} ORDER BY consult_date DESC, note_at DESC LIMIT 30`,
    },
    {
      title: "Prescription reads",
      sql: `SELECT consult_date, doctor, department, admission_type, service_name, remarks, ct, mri, petct, usg, lab FROM cc_ai.prescription_read WHERE ${w} ORDER BY consult_date DESC LIMIT 15`,
    },
    {
      title: "Procedures billed",
      sql: `SELECT first_invoice_date, encounter_no, opip, procedure_family, vessels, rendering_doctor, payor_group, procedure_net FROM cc_ai.procedure_billed WHERE ${w} ORDER BY first_invoice_date DESC LIMIT 20`,
    },
    {
      title: "EMR notes",
      sql: `SELECT encounter_date, doctor, department, provisional_diagnosis, diagnosis, plan_of_care, surgery_name, follow_up_date FROM cc_ai.emr_note WHERE ${w} ORDER BY encounter_date DESC LIMIT 10`,
    },
  ];
}

/** How a finished table is shown; travels in a get_result ticket so any Lambda can finish it. */
function present(table: Table, fmt: string): string {
  const [, a] = fmt.split(":");
  return compact(table, Number(a) || DEFAULT_ROWS);
}

export function pipelineSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const by = String(args.by ?? "none");
  if (!["none", "slm", "doctor", "department"].includes(by))
    throw new ToolInputError("by must be none, slm, doctor or department.");
  const col =
    by === "none"
      ? ""
      : by === "doctor"
        ? "doctor_label AS doctor, "
        : by === "department"
          ? "department_label AS department, "
          : "slm, ";
  return `SELECT unit_key AS unit, TO_CHAR(consult_date, 'YYYY-MM') AS month, ${col}COUNT(*) AS advised,
SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) AS converted, SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) AS lost,
SUM(CASE WHEN lead_outcome='Aged out' THEN 1 ELSE 0 END) AS aged_out, SUM(CASE WHEN lead_outcome='Not counted' THEN 1 ELSE 0 END) AS not_counted,
SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) AS open_leads, ROUND(100.0 * SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) / COUNT(*), 1) AS converted_pct
FROM cc_ai.advice WHERE admission_advised=1 AND is_duplicate=0 AND unit_key IN (${units}) AND consult_date >= '${lo}' AND consult_date < '${hi}'
GROUP BY 1, 2${by === "none" ? "" : ", 3"} ORDER BY 1, 2${by === "none" ? "" : ", 4 DESC"}`;
}

/** Monthly averages of a column over a period, for base vs compare. */
const avgOver = (col: string, x: { lo: string; hi: string }, n: number) =>
  `ROUND(SUM(CASE WHEN month_start >= '${x.lo}' AND month_start < '${x.hi}' THEN ${col} ELSE 0 END) / ${n}.0, 1)`;
const sumOver = (col: string, x: { lo: string; hi: string }) =>
  `SUM(CASE WHEN month_start >= '${x.lo}' AND month_start < '${x.hi}' THEN ${col} ELSE 0 END)`;
const u1 = (x: { lo: string; hi: string }) =>
  `ROUND(100.0 * ${sumOver("headline_admitted", x)} / NULLIF(${sumOver("headline_billed", x)}, 0), 1)`;

export function doctorImpactSql(args: Args): string {
  const unit = String(args.unit ?? "");
  if (!UNIT_KEYS.includes(unit)) throw new ToolInputError("Unknown unit.");
  const b = span(args, "base_from", "base_to");
  const c = span(args, "compare_from", "compare_to");
  const nb = monthsBetween(b.f, b.t);
  const nc = monthsBetween(c.f, c.t);
  const top = Math.min(20, Math.max(3, Number(args.top ?? 10)));
  const cti = args.payor === "CTI";
  const op = cti ? "cti_consults" : "consults";
  const ip = cti ? "cti_admissions" : "admissions";
  return `WITH j AS (SELECT doctor, MAX(department) department,
  ${avgOver(op, b, nb)} op_base, ${avgOver(op, c, nc)} op_cmp, ${avgOver(ip, b, nb)} ip_base, ${avgOver(ip, c, nc)} ip_cmp,
  ${avgOver("headline_billed", b, nb)} billed_base, ${avgOver("headline_billed", c, nc)} billed_cmp, ${avgOver("headline_admitted", b, nb)} admitted_base, ${avgOver("headline_admitted", c, nc)} admitted_cmp,
  ${u1(b)} op_to_ip_base_pct, ${u1(c)} op_to_ip_cmp_pct, ${avgOver("advised", b, nb)} advised_base, ${avgOver("advised", c, nc)} advised_cmp
FROM cc_ai.doctor_month WHERE unit_key=${lit(unit)} AND ((month_start >= '${b.lo}' AND month_start < '${b.hi}') OR (month_start >= '${c.lo}' AND month_start < '${c.hi}')) GROUP BY 1),
r AS (SELECT j.*, ROUND(ip_cmp - ip_base, 1) ip_change, ROUND(op_cmp - op_base, 1) op_change,
  ROW_NUMBER() OVER (ORDER BY ip_cmp - ip_base, op_cmp - op_base) fall, ROW_NUMBER() OVER (ORDER BY ip_cmp - ip_base DESC, op_cmp - op_base DESC) gain FROM j)
SELECT CASE WHEN fall <= ${top} THEN 'fall' ELSE 'gain' END AS side, doctor, department, op_base, op_cmp, op_change, ip_base, ip_cmp, ip_change, billed_base, billed_cmp, admitted_base, admitted_cmp, op_to_ip_base_pct, op_to_ip_cmp_pct, advised_base, advised_cmp
FROM r WHERE fall <= ${top} OR gain <= ${Math.ceil(top / 2)} ORDER BY ip_change`;
}

/** Department totals for a period, or compare period against base (monthly averages). */
export function specialtySql(args: Args): string {
  const b = span(args);
  const units = inList(unitKeys(args.units, false));
  const cti = args.payor === "CTI";
  const op = cti ? "cti_consults" : "consults";
  const ip = cti ? "cti_admissions" : "admissions";
  const top = Math.min(40, Math.max(3, Number(args.top ?? 15)));
  if (!args.compare_from)
    return `SELECT department, SUM(${op}) AS consults, SUM(headline_billed) AS headline_billed, SUM(${ip}) AS admissions, SUM(headline_admitted) AS headline_admitted, ${u1(b)} AS op_to_ip_pct,
  SUM(advised) AS advised, ROUND(100.0 * SUM(advice_converted) / NULLIF(SUM(advised), 0), 1) AS advised_conv_pct, SUM(advice_open) AS open_leads
FROM cc_ai.specialty_month WHERE unit_key IN (${units}) AND month_start >= '${b.lo}' AND month_start < '${b.hi}'
GROUP BY 1 ORDER BY 2 DESC LIMIT ${top}`;
  const c = span(args, "compare_from", "compare_to");
  const nb = monthsBetween(b.f, b.t);
  const nc = monthsBetween(c.f, c.t);
  return `WITH j AS (SELECT department, ${avgOver(op, b, nb)} op_base, ${avgOver(op, c, nc)} op_cmp, ${avgOver(ip, b, nb)} ip_base, ${avgOver(ip, c, nc)} ip_cmp,
  ${u1(b)} op_to_ip_base_pct, ${u1(c)} op_to_ip_cmp_pct, ${avgOver("advised", b, nb)} advised_base, ${avgOver("advised", c, nc)} advised_cmp
FROM cc_ai.specialty_month WHERE unit_key IN (${units}) AND ((month_start >= '${b.lo}' AND month_start < '${b.hi}') OR (month_start >= '${c.lo}' AND month_start < '${c.hi}')) GROUP BY 1)
SELECT department, op_base, op_cmp, ROUND(op_cmp - op_base, 1) op_change, ip_base, ip_cmp, ROUND(ip_cmp - ip_base, 1) ip_change, op_to_ip_base_pct, op_to_ip_cmp_pct, advised_base, advised_cmp
FROM j ORDER BY ABS(ip_cmp - ip_base) DESC, ABS(op_cmp - op_base) DESC LIMIT ${top}`;
}

/** SLM lead outcomes from the daily slm_month table (Command Center counting). */
export function slmSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const m = args.by_month === true;
  const g = m
    ? "unit_key, slm, TO_CHAR(month_start, 'YYYY-MM')"
    : "unit_key, slm";
  return `SELECT unit_key AS unit, slm${m ? ", TO_CHAR(month_start, 'YYYY-MM') AS month" : ""}, SUM(advised) AS advised, SUM(converted) AS converted, SUM(lost) AS lost,
  SUM(aged_out) AS aged_out, SUM(not_counted) AS not_counted, SUM(open_leads) AS open_leads, ROUND(100.0 * SUM(converted) / NULLIF(SUM(advised), 0), 1) AS converted_pct
FROM cc_ai.slm_month WHERE unit_key IN (${units}) AND month_start >= '${lo}' AND month_start < '${hi}'
GROUP BY ${g} ORDER BY 1, ${m ? "2, 3" : "3 DESC"}`;
}

/** One doctor (name contains the words given) month by month at a unit, from the daily doctor table. */
export function doctorTrendSql(args: Args): string {
  const unit = String(args.unit ?? "");
  if (!UNIT_KEYS.includes(unit)) throw new ToolInputError("Unknown unit.");
  const { lo, hi } = span(args);
  const name = String(args.doctor ?? "")
    .toUpperCase()
    .replace(/^DR[. ]*/, "")
    .replace(/[^A-Z]/g, "");
  if (name.length < 3)
    throw new ToolInputError("Give at least 3 letters of the doctor's name.");
  return `SELECT doctor, department, TO_CHAR(month_start, 'YYYY-MM') AS month, consults, cti_consults, headline_billed, admissions, cti_admissions, headline_admitted,
  ROUND(100.0 * headline_admitted / NULLIF(headline_billed, 0), 1) AS op_to_ip_pct, advised, advice_converted, advice_lost, advice_open
FROM cc_ai.doctor_month WHERE unit_key=${lit(unit)} AND REGEXP_REPLACE(UPPER(doctor), '[^A-Z]', '') LIKE ${lit(`%${name}%`)} AND month_start >= '${lo}' AND month_start < '${hi}' ORDER BY doctor, month_start`;
}

/** The personal part of the start context: who the user is, their profile, notes and recent questions. */
async function aboutYou(ctx: DataContext): Promise<string> {
  const [profile, all] = await Promise.all([
    ctx.memory.getProfile(ctx.userId),
    ctx.memory.list(ctx.userId),
  ]);
  const mine = all.filter((e) => e.author === ctx.userId);
  const notes = mine.filter((e) => e.kind === "personal").slice(0, 5);
  const asked = mine.filter((e) => e.kind === "query").slice(0, 5);
  const lines = [
    // am-demo-mcp: the demo sentence when schema is cc_demo
    `About you: ${ctx.displayName ?? ctx.userId} (${ctx.userId}). ${ctx.schema === "cc_demo" ? "Demo data: patient IDs are invented and every figure is altered." : ctx.schema === "cc_ai_m" ? "UHIDs are shown hashed (the same patient always has the same code); line-level billing needs Analyst access." : "Analyst access: real UHIDs and billing lines."}`,
    profile && Object.keys(profile).length
      ? `Profile: ${Object.entries(profile)
          .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
          .join("; ")}. Tailor answers to it.`
      : "No profile yet: as you learn the user's role, units and what they care about, save it with update_profile.",
    ...(notes.length ? ["Your notes:", ...notes.map(show)] : []),
    ...(asked.length
      ? [
          "You asked recently:",
          ...asked.map((e) => `- ${e.at.slice(0, 10)}: ${e.text}`),
        ]
      : []),
  ];
  return lines.join("\n");
}

const show = (e: MemoryEntry) =>
  `[${e.id}] ${e.kind}${e.kind === "team" && e.status && e.status !== "approved" ? ` (${e.status})` : ""}${e.topic ? ` · ${e.topic}` : ""} · ${e.at.slice(0, 10)} · ${e.author}: ${e.text}${e.sql ? `\n  SQL: ${e.sql.slice(0, 400)}` : ""}`;

export async function callDataTool(
  name: string,
  rawArgs: unknown,
  ctx: DataContext,
): Promise<string> {
  const args = (rawArgs ?? {}) as Args;
  /** Runs and presents; a long query answers with a ticket for get_result instead of timing out. */
  const answer = async (sql: string, fmt: string) => {
    if (!ctx.run)
      throw new ToolInputError("The data warehouse is not connected yet.");
    if (ctx.schema === "cc_ai_m" && /\bbilling\b/i.test(sql))
      throw new ToolInputError(
        "Line-level billing is available to analysts only. Ask an admin for Analyst access, or ask for totals another way.",
      );
    if (ctx.schema === "cc_ai_m" && ANALYST_ONLY.test(sql))
      throw new ToolInputError(
        "Clinical notes, prescription reads, procedures and SLM comments are available to analysts only (owner, 4 Dec 2026). Ask an admin for Analyst access.",
      );
    const scoped = scopeFor(ctx, sql); // am-scope
    try {
      return present(await ctx.run(forSchema(scoped, ctx.schema)), fmt);
    } catch (e) {
      if (e instanceof StillRunning)
        return `Still running. Call get_result with ticket "${e.id}|${fmt}" in about 10 seconds.`;
      if (e instanceof SqlRejected) throw new ToolInputError(e.message);
      throw e;
    }
  };
  switch (name) {
    case "get_context": {
      const topic = String(args.topic ?? "start");
      if (topic === "team") {
        const team = (await ctx.memory.list(ctx.userId))
          .filter((e) => e.kind === "team" && isShared(e))
          .slice(0, 20);
        return team.length
          ? team.map(show).join("\n")
          : "No team notes yet. Use remember(scope team) to add one.";
      }
      const text = (ctx.topics ?? TOPICS)[topic]; // am-demo-mcp: demo topics in demo mode
      if (!text) throw new ToolInputError(`Unknown topic ${topic}.`);
      if (topic !== "start") return text;
      return `${text}

${await aboutYou(ctx)}`;
    }
    case "recall": {
      const q = String(args.question ?? "").trim();
      if (!q) throw new ToolInputError("question is empty.");
      const hits = rank(
        await ctx.memory.list(ctx.userId),
        q,
        typeof args.topic === "string" && args.topic ? args.topic : undefined,
      );
      return hits.length
        ? hits.map(show).join("\n")
        : "Nothing saved on this yet.";
    }
    case "remember": {
      const text = String(args.text ?? "").trim();
      const topic = String(args.topic ?? "")
        .trim()
        .toLowerCase();
      if (!text || text.length > 1500)
        throw new ToolInputError("text must be 1–1,500 characters.");
      const team = args.scope === "team";
      const e = await ctx.memory.add({
        kind: team ? "team" : "personal",
        topic: topic.slice(0, 40),
        text,
        author: ctx.userId,
        ...(team ? { status: ctx.admin ? "approved" : "pending" } : {}),
      });
      return `Saved [${e.id}] (${!team ? "only for you" : e.status === "approved" ? "shared with the team" : "proposed to the team: shared once an admin approves it; until then only you see it"}).`;
    }
    case "review_notes": {
      if (!ctx.admin)
        throw new ToolInputError("Only admins review team notes.");
      if (args.action === "list") {
        const waiting = await ctx.memory.pending();
        return waiting.length
          ? waiting.map(show).join("\n")
          : "No team notes are waiting.";
      }
      const id = String(args.id ?? "");
      if (!id) throw new ToolInputError("Give the note's id.");
      const done = await ctx.memory.review(
        id,
        args.action === "approve" ? "approved" : "rejected",
        ctx.userId,
      );
      return done
        ? `[${done.id}] ${done.status}.`
        : "No team note with that id.";
    }
    case "forget": {
      const r = await ctx.memory.remove(ctx.userId, String(args.id ?? ""));
      return r === "deleted"
        ? "Deleted."
        : r === "not_yours"
          ? "Only the person who saved a note can delete it."
          : "No note with that id.";
    }
    case "query_data": {
      let sql: string;
      try {
        sql = checkCcAiSql(args.sql);
      } catch (e) {
        if (e instanceof SqlRejected) throw new ToolInputError(e.message);
        throw e;
      }
      const question = String(args.question ?? "")
        .trim()
        .slice(0, 300);
      if (question)
        await ctx.memory
          .add({
            kind: "query",
            topic: "query",
            text: question,
            author: ctx.userId,
            sql,
          })
          .catch(() => undefined);
      return answer(sql, `csv:${Number(args.max_rows ?? DEFAULT_ROWS)}`);
    }
    case "op_to_ip":
      return answer(opToIpSql(args), `csv:${MAX_ROWS}`);
    case "volume_trend":
      return answer(volumeSql(args), `csv:${MAX_ROWS}`);
    case "pipeline":
      return answer(pipelineSql(args), "csv:500");
    case "doctor_impact":
      return answer(doctorImpactSql(args), "csv:60");
    case "specialty_compare":
      return answer(specialtySql(args), "csv:60");
    case "slm_performance":
      return answer(
        args.followup === true ? followupSql(args) : slmSql(args),
        "csv:300",
      );
    case "doctor_trend":
      return answer(doctorTrendSql(args), "csv:200");
    case "update_profile": {
      const patch: Record<string, string | string[]> = {};
      for (const k of ["role", "interests", "answer_style"] as const)
        if (typeof args[k] === "string" && String(args[k]).trim())
          patch[k] = String(args[k]).trim();
      if (Array.isArray(args.focus_units))
        patch.focus_units = unitKeys(args.focus_units, false);
      if (!Object.keys(patch).length)
        throw new ToolInputError("Give at least one field to save.");
      const saved = await ctx.memory.setProfile(ctx.userId, patch);
      return `Saved to your profile: ${JSON.stringify(saved)}`;
    }
    case "lead_detail": {
      if (ctx.schema === "cc_ai_m")
        throw new ToolInputError(
          "Patient-level follow-up, comments and clinical notes are available to analysts only (owner, 4 Dec 2026).",
        );
      const out: string[] = [];
      for (const part of leadDetailSql(args))
        out.push(`## ${part.title}\n${await answer(part.sql, "csv:30")}`);
      return out.join("\n\n");
    }
    case "kpi_summary":
      return answer(kpiSummarySql(args), "csv:100");
    case "get_result": {
      const [id, ...fmt] = String(args.ticket ?? "").split("|");
      if (!ctx.resume || !id)
        throw new ToolInputError("No query to collect for that ticket.");
      if (ctx.principal !== undefined && !ctx.principal?.unitKeys.length)
        throw new ScopeRefused("no_units", NO_UNITS); // am-scope
      try {
        return present(await ctx.resume(id), fmt.join("|") || "csv:200");
      } catch (e) {
        if (e instanceof StillRunning)
          return "Still running. Call get_result with the same ticket in about 10 seconds.";
        if (e instanceof SqlRejected) throw new ToolInputError(e.message);
        throw e;
      }
    }
    default:
      throw new ToolInputError(`Unknown tool ${name}`);
  }
}
