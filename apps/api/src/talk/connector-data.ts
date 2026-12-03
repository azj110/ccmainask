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
  items: {
    type: "string",
    enum: [...UNIT_KEYS, ...CLUSTERS.map((c) => c.key), "all"],
  },
  description:
    "Unit keys, or a cluster (hyderabad, andhra-pradesh, odisha, central), or all.",
};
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
      "OP to IP by unit and consult month, computed on the server. analysis 2 (default): unique consult patients admitted at the unit within window_days (any payor; ER only with a non-Emergency consult 0–45 days before). analysis 1: CTI admissions in the consult's specialty ÷ consults in admitting specialties. Says whether each month's window is complete.",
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
      "OPD consult or admission volumes by unit, by month or by 3-month period from from_month (monthly average), with growth: CAGR per period for quarters, first-to-last change for months. Admissions leave out OPP and dialysis.",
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
      "Which doctors moved a unit's numbers: consults and admissions per month by doctor, compare period against base period, biggest falls and gains.",
    inputSchema: {
      type: "object",
      properties: {
        unit: { type: "string", enum: UNIT_KEYS },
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
    "Command Center's headline KPIs for any dates, fast: OPD billed, captured, compliance %, advised, advice %, OCTA converted and advised conversion %, admissions (OPP and dialysis out) and OP to IP % on the OP base, by unit. Use instead of get_kpis/compare_units for custom dates or many units. Compliance is Command Center's formula before 1 Dec 2026 (captured ÷ billed, can pass 100%); from 1 Dec Command Center counts billed visits with a matching capture, which this tool does not yet apply.",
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
  name: "get_result",
  description:
    "Collect a long query that answered 'still running' (pass its ticket). Wait a few seconds between tries.",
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
  memory: MemoryStore;
  run: Runner | null;
  resume?: Resumer;
};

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
  const adm = `SELECT conversion_unit_key u, uhid, admission_date ad, is_er, specialty, payor_group FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND conversion_unit_key IN (${units}) AND admission_date >= '${lo}' AND admission_date < DATEADD(day, ${win}, '${hi}'::date)${ex}`;
  // A unit's first OPD-feed month is part of a month (Banjara, COPC, Malakpet, Musheerabad: late May 2026).
  const status = `CASE WHEN (SELECT MIN(visit_date) FROM cc_ai.opd_visit f WHERE f.conversion_unit_key=d.u) > d.m THEN 'partial month: OPD feed starts ' || TO_CHAR((SELECT MIN(visit_date) FROM cc_ai.opd_visit f WHERE f.conversion_unit_key=d.u), 'DD Mon YYYY') WHEN DATEADD(day, ${win}, LAST_DAY(d.m)) <= (SELECT MAX(admission_date) FROM cc_ai.admission) THEN 'complete' ELSE 'window open' END AS window_status`;
  if (Number(args.analysis ?? 2) === 1)
    return `WITH c AS (SELECT conversion_unit_key u, DATE_TRUNC('month', visit_date) m, uhid, visit_date d, specialty FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${consultPayor}),
a AS (${adm}),
spec AS (SELECT DISTINCT u, specialty FROM a WHERE payor_group='CTI'),
ci AS (SELECT c.* FROM c JOIN spec s ON s.u=c.u AND s.specialty=c.specialty),
d AS (SELECT u, m, COUNT(*) consults, COUNT(DISTINCT uhid) patients FROM ci GROUP BY 1, 2),
n AS (SELECT ci.u, ci.m, COUNT(DISTINCT ci.uhid) converted FROM ci JOIN a ON a.u=ci.u AND a.uhid=ci.uhid AND a.specialty=ci.specialty AND a.payor_group='CTI' AND a.ad BETWEEN ci.d AND DATEADD(day, ${win}, ci.d) GROUP BY 1, 2)
SELECT d.u AS unit, TO_CHAR(d.m, 'YYYY-MM') AS month, d.consults, d.patients, COALESCE(n.converted, 0) AS converted, ROUND(100.0 * COALESCE(n.converted, 0) / d.consults, 2) AS pct_of_consults, ROUND(100.0 * COALESCE(n.converted, 0) / d.patients, 2) AS pct_of_patients, ${status}
FROM d LEFT JOIN n ON n.u=d.u AND n.m=d.m ORDER BY 1, 2`;
  return `WITH c AS (SELECT conversion_unit_key u, DATE_TRUNC('month', visit_date) m, uhid, visit_date d FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${units}) AND visit_date >= '${lo}' AND visit_date < '${hi}'${consultPayor}),
d AS (SELECT u, m, COUNT(*) consults, COUNT(DISTINCT uhid) patients FROM c GROUP BY 1, 2),
a AS (${adm}),
er_ok AS (SELECT DISTINCT a.u, a.uhid, a.ad FROM a JOIN cc_ai.opd_visit o ON o.conversion_unit_key=a.u AND o.uhid=a.uhid AND o.specialty NOT LIKE '%EMERGENCY%' AND o.visit_date BETWEEN DATEADD(day, -45, a.ad) AND a.ad WHERE a.is_er=1),
ok AS (SELECT u, uhid, ad FROM a WHERE is_er=0 UNION SELECT u, uhid, ad FROM er_ok),
n AS (SELECT c.u, c.m, COUNT(DISTINCT c.uhid) converted FROM c JOIN ok ON ok.u=c.u AND ok.uhid=c.uhid AND ok.ad BETWEEN c.d AND DATEADD(day, ${win}, c.d) GROUP BY 1, 2)
SELECT d.u AS unit, TO_CHAR(d.m, 'YYYY-MM') AS month, d.consults, d.patients, COALESCE(n.converted, 0) AS converted, ROUND(100.0 * COALESCE(n.converted, 0) / d.patients, 2) AS pct_of_patients, ROUND(100.0 * COALESCE(n.converted, 0) / d.consults, 2) AS pct_of_consults, ${status}
FROM d LEFT JOIN n ON n.u=d.u AND n.m=d.m ORDER BY 1, 2`;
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
  return `WITH o AS (SELECT unit_key u, COUNT(*) opd_billed FROM cc_ai.opd_visit WHERE unit_key IN (${units}) AND visit_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1),
c AS (SELECT a.unit_key u, COUNT(*) captured, SUM(a.admission_advised) advised, SUM(CASE WHEN a.admission_advised=1 AND a.octa_converted=1 THEN 1 ELSE 0 END) converted FROM cc_ai.advice a${visitPayor} WHERE a.is_duplicate=0 AND a.unit_key IN (${units}) AND a.consult_date BETWEEN '${from}' AND '${to}' GROUP BY 1),
ad AS (SELECT unit_key u, COUNT(*) admissions FROM cc_ai.admission WHERE is_dialysis=0 AND is_opp=0 AND unit_key IN (${units}) AND admission_date BETWEEN '${from}' AND '${to}'${pg} GROUP BY 1)
SELECT o.u AS unit, o.opd_billed, COALESCE(c.captured, 0) AS captured, ROUND(100.0 * COALESCE(c.captured, 0) / NULLIF(o.opd_billed, 0), 1) AS compliance_pct,
COALESCE(c.advised, 0) AS advised, ROUND(100.0 * COALESCE(c.advised, 0) / NULLIF(c.captured, 0), 1) AS advice_pct,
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
SUM(CASE WHEN lead_outcome='Open' THEN 1 ELSE 0 END) AS open_leads, ROUND(100.0 * SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) / COUNT(*), 1) AS converted_pct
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
  const p = (args.payor ?? "CTI") === "CTI" ? " AND payor_group='CTI'" : "";
  const period = (col: string) =>
    `CASE WHEN ${col} >= '${b.lo}' AND ${col} < '${b.hi}' THEN 'b' WHEN ${col} >= '${c.lo}' AND ${col} < '${c.hi}' THEN 'c' END`;
  const where = (col: string) =>
    `((${col} >= '${b.lo}' AND ${col} < '${b.hi}') OR (${col} >= '${c.lo}' AND ${col} < '${c.hi}'))`;
  return `WITH o AS (SELECT doctor, MAX(specialty) spec, SUM(CASE WHEN ${period("visit_date")}='b' THEN 1 ELSE 0 END) / ${nb}.0 op_base, SUM(CASE WHEN ${period("visit_date")}='c' THEN 1 ELSE 0 END) / ${nc}.0 op_cmp FROM cc_ai.opd_visit WHERE unit_key=${lit(unit)}${p} AND ${where("visit_date")} GROUP BY 1),
a AS (SELECT doctor, MAX(specialty) spec, SUM(CASE WHEN ${period("admission_date")}='b' THEN 1 ELSE 0 END) / ${nb}.0 ip_base, SUM(CASE WHEN ${period("admission_date")}='c' THEN 1 ELSE 0 END) / ${nc}.0 ip_cmp FROM cc_ai.admission WHERE unit_key=${lit(unit)} AND is_dialysis=0 AND is_opp=0${p} AND ${where("admission_date")} GROUP BY 1),
j AS (SELECT COALESCE(o.doctor, a.doctor) doctor, COALESCE(a.spec, o.spec) specialty, ROUND(COALESCE(op_base, 0), 1) op_base, ROUND(COALESCE(op_cmp, 0), 1) op_cmp, ROUND(COALESCE(ip_base, 0), 1) ip_base, ROUND(COALESCE(ip_cmp, 0), 1) ip_cmp, ROUND(COALESCE(ip_cmp, 0) - COALESCE(ip_base, 0), 1) ip_change, ROUND(COALESCE(op_cmp, 0) - COALESCE(op_base, 0), 1) op_change FROM o FULL OUTER JOIN a ON a.doctor=o.doctor),
r AS (SELECT j.*, ROW_NUMBER() OVER (ORDER BY ip_change, op_change) fall, ROW_NUMBER() OVER (ORDER BY ip_change DESC, op_change DESC) gain FROM j)
SELECT CASE WHEN fall <= ${top} THEN 'fall' ELSE 'gain' END AS side, doctor, specialty, op_base, op_cmp, op_change, ip_base, ip_cmp, ip_change FROM r WHERE fall <= ${top} OR gain <= ${Math.ceil(top / 2)} ORDER BY ip_change`;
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
    try {
      return present(await ctx.run(sql), fmt);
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
      return text;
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
