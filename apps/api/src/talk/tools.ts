import { DEFINITIONS, DEFINITION_KEYS } from "./definitions.js";

/** A read through the dashboard's own route as the signed-in user. */
export type Read = (path: string) => Promise<{ status: number; body: unknown }>;

export class SessionExpired extends Error {}
export class ToolInputError extends Error {}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const round = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : v;

/** Cells built on fewer than this many patients show as "<5", never the number. */
const MIN_CELL = 5;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAYOR = ["All", "CTI", "Non-CTI"];
const CASEMIX = ["All", "Medical", "Surgical"];
const BASE = ["op", "advised"];
const PERIOD = ["MoM", "QoQ", "YoY", "off"];
/** Counts read from each unit's metrics, beside the ten KPI cards. */
const COUNTS: Record<string, string> = {
  U3: "OPD billed",
  U2: "Admissions",
  U8: "Lost",
  U7: "Pipeline (open, 0–89 days)",
  U6: "Pipeline per SLM",
};

const filterSchema = {
  from: {
    type: "string",
    description: "Start date YYYY-MM-DD. Default: 1st of this month.",
  },
  to: { type: "string", description: "End date YYYY-MM-DD. Default: today." },
  payor: { type: "string", enum: PAYOR, description: "Default All." },
  casemix: { type: "string", enum: CASEMIX, description: "Default All." },
  base: {
    type: "string",
    enum: BASE,
    description:
      "op = against OPD billed (default); advised = against advised leads.",
  },
  period: {
    type: "string",
    enum: PERIOD,
    description: "Comparison period. Default MoM.",
  },
};

export const TOOLS = [
  {
    name: "my_units",
    description:
      "Hospitals (units) and clusters this user may see, and their role. Call first if a unit name is unclear.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_kpis",
    description:
      "The dashboard's own KPI cards for one unit or pooled, incl. PET/CT/MRI, pharmacy, lab, lost, pipeline, with previous period. Can be slow; prefer kpi_summary.",
    inputSchema: {
      type: "object",
      properties: {
        unit: {
          type: "string",
          description: "Unit id from my_units. Omit for all units pooled.",
        },
        ...filterSchema,
      },
      additionalProperties: false,
    },
  },
  {
    name: "compare_units",
    description:
      "The dashboard's one KPI for every unit, current vs previous period. Can be slow; prefer kpi_summary.",
    inputSchema: {
      type: "object",
      properties: {
        kpi: {
          type: "string",
          enum: [
            "compliance",
            "advrate",
            "opip",
            "pet",
            "ct",
            "mri",
            "pharm",
            "lab",
            "admissions",
            "opd",
          ],
          description: "Which KPI to compare.",
        },
        ...filterSchema,
      },
      required: ["kpi"],
      additionalProperties: false,
    },
  },
  {
    name: "define",
    description: `What a figure means and how Command Center computes it. Terms: ${DEFINITION_KEYS.join(", ")}.`,
    inputSchema: {
      type: "object",
      properties: { term: { type: "string", enum: DEFINITION_KEYS } },
      required: ["term"],
      additionalProperties: false,
    },
  },
] as const;

export const INSTRUCTIONS =
  "Command Center: CARE Hospitals OPD-to-admission figures, the same numbers as the Command Center dashboard. " +
  "State only numbers these tools return; never estimate or compute a new rate yourself beyond simple differences. " +
  "Always say the unit, the dates and the base (OP or advised). Where a figure is 'Not available', say so and give the reason. " +
  "Use define when asked what a figure means, and get_rules to show the rules. " +
  "Two modes: Command Center rules (the tools above) and, for analysts, Analyst mode (query_data) which follows only the analyst's own rules: call get_rules(mode analyst) first and, if none are set, ask for them before any query. Patient name, phone, age and address are never available.";

async function read(readFn: Read, path: string): Promise<Json> {
  const { status, body } = await readFn(path);
  if (status === 401) throw new SessionExpired();
  if (status === 403)
    throw new ToolInputError(
      `Not allowed for your role or units (${String(obj(body).error ?? "forbidden")}).`,
    );
  if (status === 400)
    throw new ToolInputError(
      `Invalid request (${String(obj(body).error ?? "invalid")}).`,
    );
  if (status !== 200) throw new Error(`Command Center returned ${status}`);
  return obj(body);
}

function query(args: Json, unit?: string): string {
  const q = new URLSearchParams({ detail: "core" });
  const pick = (name: string, allowed?: string[]) => {
    const v = args[name];
    if (v === undefined || v === null || v === "") return;
    if (typeof v !== "string") throw new ToolInputError(`${name} must be text`);
    if (allowed && !allowed.includes(v))
      throw new ToolInputError(`${name} must be one of ${allowed.join(", ")}`);
    if ((name === "from" || name === "to") && !DATE.test(v))
      throw new ToolInputError(`${name} must be YYYY-MM-DD`);
    q.set(name, v);
  };
  pick("from");
  pick("to");
  pick("payor", PAYOR);
  pick("casemix", CASEMIX);
  pick("base", BASE);
  pick("period", PERIOD);
  if (unit) q.set("unit", unit);
  return `/api/octa/payload?${q.toString()}`;
}

const small = (d: unknown) => typeof d === "number" && d > 0 && d < MIN_CELL;

function condense(payload: Json) {
  const meta = obj(payload.meta);
  const scope = obj(payload.scope);
  const cards = arr(payload.cmdKpis).map(obj);
  const kpis = cards.map((c) => {
    const hidden = small(c.denominator);
    const hiddenBefore = small(c.previousDenominator);
    return {
      kpi: c.key,
      label: c.label,
      value: hidden ? "<5 base" : round(c.currentValue),
      previous: hiddenBefore ? "<5 base" : round(c.previousValue),
      numerator: hidden ? null : c.numerator,
      denominator: hidden ? "<5" : c.denominator,
      ...(c.target !== null && c.target !== undefined
        ? { target: round(c.target) }
        : {}),
      ...(c.status !== "available" ? { status: c.status } : {}),
      ...(c.reason ? { reason: c.reason } : {}),
      ...(c.note ? { note: c.note } : {}),
    };
  });
  const metrics = obj(meta.metrics);
  const counts = Object.fromEntries(
    Object.entries(metrics).map(([unitKey, m]) => [
      unitKey,
      Object.fromEntries(
        Object.entries(COUNTS).map(([id, label]) => {
          const v = obj(obj(m)[id]);
          const value =
            v.status === "available" || v.status === "partial"
              ? typeof v.value === "number"
                ? round(v.value)
                : (v.numerator ?? null)
              : `Not available${v.reason ? `: ${String(v.reason)}` : ""}`;
          return [label, value];
        }),
      ),
    ]),
  );
  const window = obj(meta.window);
  return {
    period: window.label ?? null,
    comparedWith: cards[0]?.comparisonLabel ?? null,
    units: arr(scope.units).map((u) => obj(u).name),
    filters: meta.filters ?? null,
    note: "Rates are percentages, as on the dashboard.",
    kpis,
    countsByUnit: counts,
    dataAsOf: meta.asOf ?? null,
    freshness: meta.freshness ?? [],
    caveats: meta.notes ?? [],
  };
}

async function units(readFn: Read) {
  const shell = await read(readFn, "/api/octa/payload?detail=shell");
  const scope = obj(shell.scope);
  return {
    role: scope.role ?? null,
    clusters: arr(scope.clusters)
      .map(obj)
      .map((c) => c.label ?? c.name ?? c),
    units: arr(scope.units)
      .map(obj)
      .map((u) => ({ unit: u.unitId, name: u.name, services: u.services })),
  };
}

const KPI_COUNT: Record<string, string> = {
  admissions: "Admissions",
  opd: "OPD billed",
};

export async function callTool(
  name: string,
  rawArgs: unknown,
  readFn: Read,
): Promise<unknown> {
  const args = obj(rawArgs);
  switch (name) {
    case "my_units":
      return units(readFn);
    case "get_kpis": {
      const unit = typeof args.unit === "string" ? args.unit : undefined;
      return condense(await read(readFn, query(args, unit)));
    }
    case "compare_units": {
      const kpi = String(args.kpi ?? "");
      const scope = await units(readFn);
      const list = scope.units.map((u) => String(u.unit));
      const rows: unknown[] = [];
      let period: unknown = null,
        comparedWith: unknown = null;
      for (let i = 0; i < list.length; i += 3) {
        const batch = await Promise.all(
          list.slice(i, i + 3).map(async (unit) => {
            const c = condense(await read(readFn, query(args, unit)));
            period ??= c.period;
            comparedWith ??= c.comparedWith;
            const name = scope.units.find((u) => u.unit === unit)?.name;
            if (KPI_COUNT[kpi]) {
              const byUnit = Object.values(c.countsByUnit)[0] as
                | Json
                | undefined;
              return { unit: name, value: byUnit?.[KPI_COUNT[kpi]!] ?? null };
            }
            const card = c.kpis.find((k) => k.kpi === kpi);
            return card
              ? {
                  unit: name,
                  value: card.value,
                  previous: card.previous,
                  numerator: card.numerator,
                  denominator: card.denominator,
                  ...(card.reason ? { reason: card.reason } : {}),
                }
              : { unit: name, value: "Not available" };
          }),
        );
        rows.push(...batch);
      }
      return { kpi, period, comparedWith, rows };
    }
    case "define": {
      const term = String(args.term ?? "");
      const text = DEFINITIONS[term];
      if (!text)
        throw new ToolInputError(
          `Unknown term. Use one of ${DEFINITION_KEYS.join(", ")}`,
        );
      return { term, definition: text };
    }
    default:
      throw new ToolInputError(`Unknown tool ${name}`);
  }
}

// --- am-feedgate ---
// Feed completeness (US-0.4, US-0.5): the data_status tool and the one warning line on answers that cover an
// incomplete unit-day. Scope goes through the contracts' ScopeCheck; a stub until am-scope merges.
import {
  CHECKED_DAYS,
  DEFAULT_FLOOR_PCT,
  UNCHECKED_WARNING,
  addDays,
  argsRange,
  argsUnits,
  feedWarningLine,
  istDay,
  stubPrincipal,
  stubScopeCheck,
  type FeedGate,
} from "../action/feed-gate.js";
import { UNIT_BY_KEY } from "../octa/units.js";

/**
 * Kept to a name and one line: the tool list rides on every request and the non-admin list was already within
 * 152 characters of the 12,000 budget (talk-connector test). Arguments (units, from, to) are checked in code.
 */
export const DATA_STATUS_TOOL = {
  name: "data_status",
  description:
    // am-admin-gaps: op run previews Run detection now for one unit and day (confirm_write runs it); the talk
    // list has 3 characters of its 12,000 left, so the text is terse.
    "Data complete per unit-day (14d)? units[],from,to. op:run,units[1],day: detect",
  inputSchema: { type: "object" },
} as const;
export const FEEDGATE_TOOL_NAMES = new Set(["data_status"]);

export type FeedgateContext = {
  readFn: Read;
  userId: string;
  /** null when cc_ai is not configured on this server. */
  gate: FeedGate | null;
  now?: () => Date;
};

/** The caller's units from the dashboard's own scope read, through the ScopeCheck contract. */
async function scopedUnits(
  ctx: FeedgateContext,
  requested: readonly string[] | "all",
) {
  const scope = await units(ctx.readFn);
  const principal = stubPrincipal(
    ctx.userId,
    scope.units.map((u) => String(u.unit)),
  );
  return stubScopeCheck(principal, requested);
}

const THRESHOLD = `A unit-day is incomplete when any feed has no rows, or a feed is under its floor: ${DEFAULT_FLOOR_PCT}% (a setting) of its average for that weekday over the 4 weeks before.`;

export async function callDataStatus(
  rawArgs: unknown,
  ctx: FeedgateContext,
): Promise<unknown> {
  const args = obj(rawArgs);
  const now = (ctx.now ?? (() => new Date()))();
  const yesterday = addDays(istDay(now), -1);
  const from =
    typeof args.from === "string" ? args.from : addDays(yesterday, -6);
  const to = typeof args.to === "string" ? args.to : yesterday;
  if (!DATE.test(from) || !DATE.test(to) || from > to)
    throw new ToolInputError(
      "from and to must be YYYY-MM-DD, from on or before to",
    );
  const asked = Array.isArray(args.units)
    ? args.units.filter((u): u is string => typeof u === "string")
    : [];
  const scope = await scopedUnits(ctx, asked.length ? asked : "all");
  if (!scope.ok)
    throw new ToolInputError(
      `Not in your units. You may see: ${scope.allowed.join(", ") || "none"}.`,
    );
  if (!ctx.gate)
    return {
      status: null,
      reason: "data status is not available on this server",
    };
  const read = await ctx.gate.read();
  if (!read.ok) return { status: null, reason: read.reason };
  const e = read.evaluation;
  const firstChecked = addDays(e.today, -CHECKED_DAYS);
  const rows = e.statuses.filter(
    (s) => scope.unitKeys.includes(s.unitKey) && s.day >= from && s.day <= to,
  );
  const incomplete = rows.filter((s) => !s.complete);
  return {
    checked: { from, to },
    refresh: { ranToday: e.refreshRanToday, refreshedAt: e.refreshedAt },
    threshold: THRESHOLD,
    units: scope.unitKeys.map((u) => UNIT_BY_KEY.get(u)?.label ?? u),
    completeUnitDays: rows.length - incomplete.length,
    incomplete: incomplete.map((s) => ({
      unit: UNIT_BY_KEY.get(s.unitKey)?.label ?? s.unitKey,
      day: s.day,
      reason: s.reason ?? null,
      feeds: s.feeds,
    })),
    ...(from < firstChecked
      ? {
          notChecked: `Days before ${firstChecked} are not checked: treat them as unknown, not complete.`,
        }
      : {}),
  };
}

const DATED_BY_DEFAULT = new Set(["get_kpis", "compare_units"]);
const DATE_ARGS = [
  "from",
  "to",
  "from_month",
  "to_month",
  "base_from",
  "base_to",
  "compare_from",
  "compare_to",
];

/** US-0.5: adds one warning line to a tool answer whose dates cover an incomplete unit-day. */
export async function withFeedWarning(
  name: string,
  rawArgs: unknown,
  out: unknown,
  ctx: FeedgateContext,
): Promise<unknown> {
  if (!ctx.gate || FEEDGATE_TOOL_NAMES.has(name)) return out;
  const args = obj(rawArgs);
  if (!DATE_ARGS.some((k) => k in args) && !DATED_BY_DEFAULT.has(name))
    return out;
  const now = (ctx.now ?? (() => new Date()))();
  const range = argsRange(args, now);
  if (!range) return out;
  const today = istDay(now);
  // Only the checked window can carry a known gap; older days are not re-read for every answer.
  if (range.to < addDays(today, -CHECKED_DAYS) || range.from >= today)
    return out;
  const all = [...UNIT_BY_KEY.keys()];
  const found = await ctx.gate.incomplete(all, range.from, range.to);
  let line: string | null;
  if (!found.ok) line = UNCHECKED_WARNING;
  else if (!found.statuses.length) return out;
  else {
    const named = argsUnits(args);
    let mine: readonly string[];
    try {
      const scope = await scopedUnits(ctx, "all");
      mine = scope.ok ? scope.unitKeys : [];
    } catch {
      mine = [];
    }
    const keep = named ? named.filter((u) => mine.includes(u)) : mine;
    line = feedWarningLine(
      found.statuses.filter((s) => keep.includes(s.unitKey)),
    );
  }
  if (!line) return out;
  if (typeof out === "string") return `${line}\n${out}`;
  if (out && typeof out === "object" && !Array.isArray(out))
    return { dataWarning: line, ...(out as Json) };
  return { dataWarning: line, result: out };
}
// --- end am-feedgate ---
