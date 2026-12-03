import { CLUSTERS, UNITS } from "../octa/units.js";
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
import { rank, type MemoryEntry, type MemoryStore } from "./memory.js";
import { TOPICS, TOPIC_KEYS } from "./rulebook.js";
import { ToolInputError } from "./tools.js";
import { COMPLIANCE_CUTOVER } from "../octa/data/capture-keys.js";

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
  description: "Unit keys, a cluster or all.",
};
/** One unit key; checked on the server, so the list is not repeated in every tool (token budget). */
const ONE_UNIT = { type: "string", maxLength: 40, description: "Unit key" };
const EXCLUDE_ARG = {
  type: "array",
  items: { type: "string", maxLength: 40 },
  maxItems: 10,
  description:
    'Leave out specialties whose name contains any of these words, e.g. ["ONCOLOGY"]; applies to consults and admissions.',
};

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export const DATA_TOOLS: ToolDef[] = [
  {
    name: "get_context",
    description:
      "Command Center's rules and definitions, one topic at a time. Call topic 'start' once per chat. Topics: start, units, payor, conversion, leads, kpis, data (the SQL views), team (latest team notes).",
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
      "Save a rule, decision, finding or preference so later chats know it. scope 'team' is shared with everyone at once; 'me' is only for this user. One fact per note, with dates where it matters.",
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
      "OP to IP by unit and consult month. analysis 2 (default): consult patients admitted within window_days, any payor, ER only with a consult in 45 days. analysis 1: CTI admissions in the consult's specialty. Flags incomplete windows.",
    inputSchema: {
      type: "object",
      properties: {
        units: UNIT_ARG,
        from_month: MONTH,
        to_month: MONTH,
        analysis: { type: "integer", enum: [1, 2] },
        window_days: { type: "integer", enum: [21, 30, 45, 60, 90] },
        payor: { type: "string", enum: ["CTI", "All"] },
        exclude_specialties: EXCLUDE_ARG,
      },
      required: ["units", "from_month", "to_month"],
      additionalProperties: false,
    },
  },
  {
    name: "volume_trend",
    description:
      "OPD or admission volumes by unit, monthly or 3-month periods from from_month, with CAGR (quarters) or change (months).",
    inputSchema: {
      type: "object",
      properties: {
        units: UNIT_ARG,
        from_month: MONTH,
        to_month: MONTH,
        measure: { type: "string", enum: ["opd", "admissions"] },
        payor: { type: "string", enum: ["All", "CTI", "Non-CTI"] },
        grain: { type: "string", enum: ["month", "quarter"] },
        exclude_specialties: EXCLUDE_ARG,
      },
      required: ["units", "from_month", "to_month", "measure"],
      additionalProperties: false,
    },
  },
  {
    name: "pipeline",
    description:
      "OCTA advice outcomes by unit and consult month (Command Center counting: duplicates out): advised, converted, lost, aged out, closed not counted, open. Optionally split by slm, doctor or department.",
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
      "Root cause by doctor: monthly consults, admissions, advised and 90-day conversion, compare vs base period; biggest falls and gains, with joined / left.",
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
    "Headline KPIs for any dates and units, fast: OPD billed, captured, compliance %, advised, advice %, OCTA converted %, admissions, OP to IP %. Prefer over get_kpis. Compliance as the dashboard: captures before 1 Dec 2026, matched billed visits from then.",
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
    "One doctor month by month at a unit (partial name ok): consults, conversion, admissions, advice outcomes.",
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
    "Specialty performance: consults, admissions, 90-day conversion, OCTA advised and converted by specialty. With compare_from/to: compare vs base, biggest falls and gains.",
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
    "SLM performance: advised, converted / lost / open %, patients worked and within 24 h, open never worked, calls, median hours to first action and days to admission. by month optional.",
  inputSchema: {
    type: "object",
    properties: {
      units: UNIT_ARG,
      from_month: MONTH,
      to_month: MONTH,
      by_month: { type: "boolean" },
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

export type DataContext = {
  userId: string;
  /** The signed-in user's name, for the personal part of the context. */
  displayName?: string;
  memory: MemoryStore;
  run: Runner | null;
  resume?: Resumer;
  /**
   * "cc_ai" for analysts (real UHIDs); "cc_ai_m" for everyone else: the same objects with hashed
   * UHIDs and no line-level billing (owner, 4 Dec 2026).
   */
  schema?: "cc_ai" | "cc_ai_m";
};

/** Points SQL written for cc_ai at the user's schema. */
export function forSchema(sql: string, schema: string | undefined): string {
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

/** Unit keys from units, clusters or 'all'; for conversion COPC folds into Banjara. */
export function unitKeys(raw: unknown, conversion: boolean): string[] {
  const list = Array.isArray(raw) ? raw.map(String) : [];
  if (!list.length) throw new ToolInputError("Give at least one unit.");
  const keys = new Set<string>();
  for (const x of list) {
    if (x === "all") UNITS.forEach((u) => keys.add(u.key));
    else if (CLUSTERS.some((c) => c.key === x))
      UNITS.filter((u) => u.cluster === x).forEach((u) => keys.add(u.key));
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

/** " AND specialty NOT LIKE '%ONCOLOGY%' ..." for the given words (letters, spaces, & . / - only). */
export function excludeSpecialties(raw: unknown, col = "specialty"): string {
  const words = Array.isArray(raw) ? raw.map(String) : [];
  return words
    .map((w) => w.trim().toUpperCase())
    .filter(Boolean)
    .map((w) => {
      if (!/^[A-Z &./-]{2,40}$/.test(w))
        throw new ToolInputError(
          `exclude_specialties: "${w}" is not a specialty word.`,
        );
      return ` AND ${col} NOT LIKE ${lit(`%${w}%`)}`;
    })
    .join("");
}

export function opToIpSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, true));
  const win = Number(args.window_days ?? 90);
  const cti = (args.payor ?? "CTI") === "CTI";
  const ex = excludeSpecialties(args.exclude_specialties);
  const consultPayor = `${cti ? " AND payor_group='CTI'" : ""}${ex}`;
  const adm = `SELECT conversion_unit_key u, uhid, admission_date ad, is_er, er_with_consult, specialty, payor_group FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND conversion_unit_key IN (${units}) AND admission_date >= '${lo}' AND admission_date < DATEADD(day, ${win}, '${hi}'::date)${ex}`;
  // A unit's first OPD-feed month is part of a month (Banjara, COPC, Malakpet, Musheerabad: late May 2026).
  // A unit's first OPD-feed month is part of a month (Banjara, COPC, Malakpet, Musheerabad: late May 2026).
  const feed = `(SELECT conversion_unit_key fu, MIN(visit_date) fv FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) GROUP BY 1) feed`;
  const statusOf = (u: string, m: string) =>
    `CASE WHEN feed.fv > ${m} THEN 'partial month: OPD feed starts ' || TO_CHAR(feed.fv, 'DD Mon YYYY') WHEN DATEADD(day, ${win}, LAST_DAY(${m})) <= asof.admission_through THEN 'complete' ELSE 'window open' END AS window_status`;
  const joins = (u: string) =>
    ` LEFT JOIN ${feed} ON feed.fu=${u} CROSS JOIN cc_ai.refresh_log asof`;
  const status = statusOf("d.u", "d.m");
  const analysis = Number(args.analysis ?? 2) === 1 ? 1 : 2;
  // Fast path: the daily cohort table holds Analysis 2 (CTI, all payors) and Analysis 1 (CTI) at 30 and 90 days.
  if (!ex && (win === 30 || win === 90) && (analysis === 2 || cti))
    return `SELECT unit, TO_CHAR(consult_month, 'YYYY-MM') AS month, consults, patients, converted, ROUND(100.0 * converted / NULLIF(patients, 0), 2) AS pct_of_patients, ROUND(100.0 * converted / NULLIF(consults, 0), 2) AS pct_of_consults, ${statusOf("cohort.unit", "cohort.consult_month")}
FROM cc_ai.cohort${joins("cohort.unit")} WHERE unit IN (${units}) AND analysis=${analysis} AND payor='${cti ? "CTI" : "All"}' AND window_days=${win} AND consult_month >= '${lo}' AND consult_month < '${hi}' ORDER BY 1, 2`;
  if (Number(args.analysis ?? 2) === 1)
    return `WITH c AS (SELECT conversion_unit_key u, DATE_TRUNC('month', visit_date) m, uhid, visit_date d, specialty FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${consultPayor}),
a AS (${adm}),
spec AS (SELECT DISTINCT u, specialty FROM a WHERE payor_group='CTI'),
ci AS (SELECT c.* FROM c JOIN spec s ON s.u=c.u AND s.specialty=c.specialty),
d AS (SELECT u, m, COUNT(*) consults, COUNT(DISTINCT uhid) patients FROM ci GROUP BY 1, 2),
n AS (SELECT ci.u, ci.m, COUNT(DISTINCT ci.uhid) converted FROM ci JOIN a ON a.u=ci.u AND a.uhid=ci.uhid AND a.specialty=ci.specialty AND a.payor_group='CTI' AND a.ad BETWEEN ci.d AND DATEADD(day, ${win}, ci.d) GROUP BY 1, 2)
SELECT d.u AS unit, TO_CHAR(d.m, 'YYYY-MM') AS month, d.consults, d.patients, COALESCE(n.converted, 0) AS converted, ROUND(100.0 * COALESCE(n.converted, 0) / d.consults, 2) AS pct_of_consults, ROUND(100.0 * COALESCE(n.converted, 0) / d.patients, 2) AS pct_of_patients, ${status}
FROM d LEFT JOIN n ON n.u=d.u AND n.m=d.m${joins("d.u")} ORDER BY 1, 2`;
  return `WITH c AS (SELECT conversion_unit_key u, DATE_TRUNC('month', visit_date) m, uhid, visit_date d FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${consultPayor}),
d AS (SELECT u, m, COUNT(*) consults, COUNT(DISTINCT uhid) patients FROM c GROUP BY 1, 2),
a AS (${adm}),
ok AS (SELECT u, uhid, ad FROM a WHERE is_er=0 OR er_with_consult=1),
n AS (SELECT c.u, c.m, COUNT(DISTINCT c.uhid) converted FROM c JOIN ok ON ok.u=c.u AND ok.uhid=c.uhid AND ok.ad BETWEEN c.d AND DATEADD(day, ${win}, c.d) GROUP BY 1, 2)
SELECT d.u AS unit, TO_CHAR(d.m, 'YYYY-MM') AS month, d.consults, d.patients, COALESCE(n.converted, 0) AS converted, ROUND(100.0 * COALESCE(n.converted, 0) / d.patients, 2) AS pct_of_patients, ROUND(100.0 * COALESCE(n.converted, 0) / d.consults, 2) AS pct_of_consults, ${status}
FROM d LEFT JOIN n ON n.u=d.u AND n.m=d.m${joins("d.u")} ORDER BY 1, 2`;
}

export function volumeSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const payor = String(args.payor ?? "All");
  const p = `${payor === "All" ? "" : ` AND payor_group=${lit(payor)}`}${excludeSpecialties(args.exclude_specialties)}`;
  return args.measure === "admissions"
    ? `SELECT unit_key AS unit, TO_CHAR(admission_date, 'YYYY-MM') AS month, COUNT(*) AS n FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND unit_key IN (${units}) AND admission_date >= '${lo}' AND admission_date < '${hi}'${p} GROUP BY 1, 2 ORDER BY 1, 2`
    : `SELECT unit_key AS unit, TO_CHAR(visit_date, 'YYYY-MM') AS month, COUNT(*) AS n FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${p} GROUP BY 1, 2 ORDER BY 1, 2`;
}

const pct = (v: number) =>
  `${v >= 0 ? "+" : ""}${(Math.round(v * 1000) / 10).toFixed(1)}%`;

/** Months or calendar quarters (monthly average), with CAGR per quarter or first-to-last change. */
export function volumeReport(
  table: Table,
  grain: string,
  start?: string,
): string {
  const byUnit = new Map<string, [string, number][]>();
  for (const [u, m, n] of table.rows)
    byUnit.set(String(u), [
      ...(byUnit.get(String(u)) ?? []),
      [String(m), Number(n)],
    ]);
  const lines: string[] = [];
  for (const [u, months] of byUnit) {
    let points: [string, number][] = months;
    if (grain === "quarter") {
      // Three-month periods counted from the first month asked for (Dec–Feb, Mar–May, ...).
      const q = new Map<string, [string, number[]]>();
      const first = start ?? months[0]?.[0] ?? "";
      for (const [m, n] of months) {
        const i = Math.floor((monthsBetween(first, m) - 1) / 3);
        const [from, vals] = q.get(String(i)) ?? [m, []];
        q.set(String(i), [from, [...vals, n]]);
      }
      points = [...q.values()].map(([from, v]) => [
        `${from}+${v.length}mo`,
        Math.round(v.reduce((a, b) => a + b, 0) / v.length),
      ]);
    }
    const first = points[0]?.[1] ?? 0;
    const last = points[points.length - 1]?.[1] ?? 0;
    const growth =
      points.length < 2 || !first
        ? "growth: n/a"
        : grain === "quarter"
          ? `CAGR ${pct((last / first) ** (1 / (points.length - 1)) - 1)} per quarter`
          : `change ${pct(last / first - 1)} (${points[0][0]} → ${points[points.length - 1][0]})`;
    lines.push(
      `${u}: ${points.map(([k, v]) => `${k} ${v}`).join(" | ")} · ${growth}`,
    );
  }
  return lines.join("\n") || "No rows.";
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
  const payor = String(args.payor ?? "All");
  const pg = payor === "All" ? "" : ` AND payor_group=${lit(payor)}`;
  const visitPayor =
    payor === "All"
      ? ""
      : ` JOIN (SELECT unit_key, uhid, visit_date, MIN(payor_group) payor_group FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date BETWEEN '${from}' AND '${to}' GROUP BY 1, 2, 3) v ON v.unit_key=a.unit_key AND v.uhid=a.uhid AND v.visit_date=a.consult_date AND v.payor_group=${lit(payor)}`;
  return `WITH o AS (SELECT unit_key u, COUNT(*) opd_billed, SUM(CASE WHEN visit_date >= '${COMPLIANCE_CUTOVER}' THEN is_captured ELSE 0 END) matched_visits FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1),
c AS (SELECT a.unit_key u, SUM(CASE WHEN a.consult_date < '${COMPLIANCE_CUTOVER}' THEN a.counts_as_capture ELSE 0 END) captured_pre, SUM(a.admission_advised) advised, SUM(CASE WHEN a.admission_advised=1 AND a.octa_converted=1 THEN 1 ELSE 0 END) converted FROM cc_ai.advice a${visitPayor} WHERE a.is_duplicate=0 AND a.unit_key IN (${units}) AND a.consult_date BETWEEN '${from}' AND '${to}' GROUP BY 1),
ad AS (SELECT unit_key u, COUNT(*) admissions FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND unit_key IN (${units}) AND admission_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1)
SELECT o.u AS unit, o.opd_billed, o.matched_visits + COALESCE(c.captured_pre, 0) AS captured, ROUND(100.0 * (o.matched_visits + COALESCE(c.captured_pre, 0)) / NULLIF(o.opd_billed, 0), 1) AS compliance_pct,
COALESCE(c.advised, 0) AS advised, ROUND(100.0 * COALESCE(c.advised, 0) / NULLIF(o.matched_visits + COALESCE(c.captured_pre, 0), 0), 1) AS advice_pct,
COALESCE(c.converted, 0) AS octa_converted, ROUND(100.0 * COALESCE(c.converted, 0) / NULLIF(c.advised, 0), 1) AS advised_conversion_pct,
COALESCE(ad.admissions, 0) AS admissions, ROUND(100.0 * COALESCE(ad.admissions, 0) / NULLIF(o.opd_billed, 0), 1) AS op_to_ip_pct
FROM o LEFT JOIN c ON c.u=o.u LEFT JOIN ad ON ad.u=o.u ORDER BY 1`;
}

/** How a finished table is shown; travels in a get_result ticket so any Lambda can finish it. */
function present(table: Table, fmt: string): string {
  const [kind, a, b] = fmt.split(":");
  if (kind === "volume")
    return volumeReport(table, a ?? "month", b || undefined);
  return compact(table, Number(a) || DEFAULT_ROWS);
}

export function pipelineSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const by = String(args.by ?? "none");
  const col = by === "none" ? "" : `${by}, `;
  return `SELECT unit_key AS unit, TO_CHAR(consult_date, 'YYYY-MM') AS month, ${col}COUNT(*) AS advised,
SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) AS converted, SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) AS lost,
SUM(CASE WHEN lead_outcome='Aged out' THEN 1 ELSE 0 END) AS aged_out, SUM(CASE WHEN lead_outcome='Closed, not counted as lost' THEN 1 ELSE 0 END) AS closed_not_counted,
SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) AS open_leads, ROUND(100.0 * SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) / COUNT(*), 1) AS converted_pct
FROM cc_ai.advice WHERE admission_advised=1 AND is_duplicate=0 AND unit_key IN (${units}) AND consult_date >= '${lo}' AND consult_date < '${hi}'
GROUP BY 1, 2${by === "none" ? "" : ", 3"} ORDER BY 1, 2${by === "none" ? "" : ", 4 DESC"}`;
}

export function doctorImpactSql(args: Args): string {
  const unit = String(args.unit ?? "");
  if (!UNIT_KEYS.includes(unit)) throw new ToolInputError("Unknown unit.");
  const b = span(args, "base_from", "base_to");
  const c = span(args, "compare_from", "compare_to");
  const nb = monthsBetween(b.f, b.t);
  const nc = monthsBetween(c.f, c.t);
  const top = Math.min(20, Math.max(3, Number(args.top ?? 10)));
  const cti = (args.payor ?? "CTI") === "CTI";
  const op = cti ? "cti_consults" : "consults";
  const ip = cti ? "cti_admissions" : "admissions";
  const avg = (col: string, p: "b" | "c") =>
    `ROUND(SUM(CASE WHEN month_start >= '${(p === "b" ? b : c).lo}' AND month_start < '${(p === "b" ? b : c).hi}' THEN ${col} ELSE 0 END) / ${p === "b" ? nb : nc}.0, 1)`;
  return `WITH j AS (SELECT m.doctor_key, MAX(m.doctor) doctor, MAX(m.specialty) specialty,
  ${avg(op, "b")} op_base, ${avg(op, "c")} op_cmp, ${avg(ip, "b")} ip_base, ${avg(ip, "c")} ip_cmp,
  ${avg("advised", "b")} advised_base, ${avg("advised", "c")} advised_cmp,
  ROUND(100.0 * SUM(CASE WHEN month_start >= '${b.lo}' AND month_start < '${b.hi}' THEN cti_converted_90 ELSE 0 END) / NULLIF(SUM(CASE WHEN month_start >= '${b.lo}' AND month_start < '${b.hi}' THEN cti_patients ELSE 0 END), 0), 1) conv90_base_pct
FROM cc_ai.doctor_month m WHERE m.unit_key=${lit(unit)} AND ((month_start >= '${b.lo}' AND month_start < '${b.hi}') OR (month_start >= '${c.lo}' AND month_start < '${c.hi}')) GROUP BY 1),
r AS (SELECT j.*, ROUND(ip_cmp - ip_base, 1) ip_change, ROUND(op_cmp - op_base, 1) op_change,
  ROW_NUMBER() OVER (ORDER BY ip_cmp - ip_base, op_cmp - op_base) fall, ROW_NUMBER() OVER (ORDER BY ip_cmp - ip_base DESC, op_cmp - op_base DESC) gain FROM j)
SELECT CASE WHEN fall <= ${top} THEN 'fall' ELSE 'gain' END AS side, r.doctor, r.specialty, op_base, op_cmp, op_change, ip_base, ip_cmp, ip_change, advised_base, advised_cmp, conv90_base_pct,
  CASE WHEN d.last_consult_month < '${c.lo}' THEN 'no consults since ' || TO_CHAR(d.last_consult_month, 'Mon YYYY') WHEN d.first_consult_month >= '${c.lo}' THEN 'new from ' || TO_CHAR(d.first_consult_month, 'Mon YYYY') ELSE '' END AS status
FROM r LEFT JOIN cc_ai.doctor d ON d.unit_key=${lit(unit)} AND d.doctor_key=r.doctor_key
WHERE fall <= ${top} OR gain <= ${Math.ceil(top / 2)} ORDER BY ip_change`;
}

/** Specialty totals for a period, or compare period against base (monthly averages). */
export function specialtySql(args: Args): string {
  const b = span(args);
  const units = inList(unitKeys(args.units, false));
  const cti = (args.payor ?? "CTI") === "CTI";
  const op = cti ? "cti_consults" : "consults";
  const ip = cti ? "cti_admissions" : "admissions";
  const top = Math.min(40, Math.max(3, Number(args.top ?? 15)));
  const conv = (lo: string, hi: string) =>
    `ROUND(100.0 * SUM(CASE WHEN month_start >= '${lo}' AND month_start < '${hi}' THEN cti_converted_90 ELSE 0 END) / NULLIF(SUM(CASE WHEN month_start >= '${lo}' AND month_start < '${hi}' THEN cti_patients ELSE 0 END), 0), 1)`;
  if (!args.compare_from)
    return `SELECT specialty, SUM(${op}) AS consults, SUM(${ip}) AS admissions, ${conv(b.lo, b.hi)} AS conv90_pct,
  SUM(advised) AS advised, ROUND(100.0 * SUM(advice_converted) / NULLIF(SUM(advised), 0), 1) AS advised_conv_pct, SUM(advice_open) AS open_leads
FROM cc_ai.specialty_month WHERE unit_key IN (${units}) AND month_start >= '${b.lo}' AND month_start < '${b.hi}'
GROUP BY 1 ORDER BY 2 DESC LIMIT ${top}`;
  const c = span(args, "compare_from", "compare_to");
  const nb = monthsBetween(b.f, b.t);
  const nc = monthsBetween(c.f, c.t);
  const avg = (col: string, x: { lo: string; hi: string }, n: number) =>
    `ROUND(SUM(CASE WHEN month_start >= '${x.lo}' AND month_start < '${x.hi}' THEN ${col} ELSE 0 END) / ${n}.0, 1)`;
  return `WITH j AS (SELECT specialty, ${avg(op, b, nb)} op_base, ${avg(op, c, nc)} op_cmp, ${avg(ip, b, nb)} ip_base, ${avg(ip, c, nc)} ip_cmp,
  ${avg("advised", b, nb)} advised_base, ${avg("advised", c, nc)} advised_cmp, ${conv(b.lo, b.hi)} conv90_base_pct, ${conv(c.lo, c.hi)} conv90_cmp_pct
FROM cc_ai.specialty_month WHERE unit_key IN (${units}) AND ((month_start >= '${b.lo}' AND month_start < '${b.hi}') OR (month_start >= '${c.lo}' AND month_start < '${c.hi}')) GROUP BY 1)
SELECT specialty, op_base, op_cmp, ROUND(op_cmp - op_base, 1) op_change, ip_base, ip_cmp, ROUND(ip_cmp - ip_base, 1) ip_change, advised_base, advised_cmp, conv90_base_pct, conv90_cmp_pct
FROM j ORDER BY ABS(ip_cmp - ip_base) DESC, ABS(op_cmp - op_base) DESC LIMIT ${top}`;
}

/** SLM work and outcomes from the daily slm_month table. */
export function slmSql(args: Args): string {
  const { lo, hi } = span(args);
  const units = inList(unitKeys(args.units, false));
  const m = args.by_month === true;
  const g = m
    ? "unit_key, slm, TO_CHAR(month_start, 'YYYY-MM')"
    : "unit_key, slm";
  return `SELECT unit_key AS unit, slm${m ? ", TO_CHAR(month_start, 'YYYY-MM') AS month" : ""}, SUM(patients) AS patients, SUM(advised) AS advised,
  ROUND(100.0 * SUM(converted) / NULLIF(SUM(advised), 0), 1) AS converted_pct, ROUND(100.0 * SUM(lost) / NULLIF(SUM(advised), 0), 1) AS lost_pct,
  SUM(open_leads) AS open_leads, SUM(open_never_worked) AS open_never_worked,
  ROUND(100.0 * SUM(patients_worked) / NULLIF(SUM(patients), 0), 1) AS worked_pct, ROUND(100.0 * SUM(worked_within_24h) / NULLIF(SUM(patients), 0), 1) AS worked_24h_pct,
  SUM(calls) AS calls, ROUND(SUM(median_hours_to_first_action * patients_worked) / NULLIF(SUM(CASE WHEN median_hours_to_first_action IS NOT NULL THEN patients_worked END), 0), 0) AS hours_to_first_action,
  ROUND(SUM(median_days_to_admit * converted) / NULLIF(SUM(CASE WHEN median_days_to_admit IS NOT NULL THEN converted END), 0), 1) AS days_to_admit
FROM cc_ai.slm_month WHERE unit_key IN (${units}) AND month_start >= '${lo}' AND month_start < '${hi}'
GROUP BY ${g} ORDER BY 1, ${m ? "2, 3" : "4 DESC"}`;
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
  return `SELECT doctor, specialty, TO_CHAR(month_start, 'YYYY-MM') AS month, consults, cti_consults, cti_patients, cti_converted_90,
  ROUND(100.0 * cti_converted_90 / NULLIF(cti_patients, 0), 1) AS conv90_pct, admissions, cti_admissions, advised, advice_converted, advice_lost, advice_open
FROM cc_ai.doctor_month WHERE unit_key=${lit(unit)} AND doctor_key LIKE ${lit(`%${name}%`)} AND month_start >= '${lo}' AND month_start < '${hi}' ORDER BY doctor, month_start`;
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
    `About you: ${ctx.displayName ?? ctx.userId} (${ctx.userId}). ${ctx.schema === "cc_ai_m" ? "UHIDs are shown hashed (the same patient always has the same code); line-level billing needs Analyst access." : "Analyst access: real UHIDs and billing lines."}`,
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
  `[${e.id}] ${e.kind}${e.topic ? ` · ${e.topic}` : ""} · ${e.at.slice(0, 10)} · ${e.author}: ${e.text}${e.sql ? `\n  SQL: ${e.sql.slice(0, 400)}` : ""}`;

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
    try {
      return present(await ctx.run(forSchema(sql, ctx.schema)), fmt);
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
          .filter((e) => e.kind === "team")
          .slice(0, 20);
        return team.length
          ? team.map(show).join("\n")
          : "No team notes yet. Use remember(scope team) to add one.";
      }
      const text = TOPICS[topic];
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
      const e = await ctx.memory.add({
        kind: args.scope === "team" ? "team" : "personal",
        topic: topic.slice(0, 40),
        text,
        author: ctx.userId,
      });
      return `Saved [${e.id}] (${e.kind === "team" ? "shared with the team" : "only for you"}).`;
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
      return answer(
        volumeSql(args),
        `volume:${String(args.grain ?? "month") === "quarter" ? "quarter" : "month"}:${month(args.from_month, "from_month")}`,
      );
    case "pipeline":
      return answer(pipelineSql(args), "csv:500");
    case "doctor_impact":
      return answer(doctorImpactSql(args), "csv:60");
    case "specialty_compare":
      return answer(specialtySql(args), "csv:60");
    case "slm_performance":
      return answer(slmSql(args), "csv:300");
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
    case "kpi_summary":
      return answer(kpiSummarySql(args), "csv:100");
    case "get_result": {
      const [id, ...fmt] = String(args.ticket ?? "").split("|");
      if (!ctx.resume || !id)
        throw new ToolInputError("No query to collect for that ticket.");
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
