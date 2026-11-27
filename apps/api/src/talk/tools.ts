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
      "Command Center KPIs for one unit, or all the user's units pooled, for a date range: compliance, admission advice, OP to IP, PET/CT/MRI, pharmacy, lab, plus OPD, admissions, lost, pipeline. Each with previous period, numerator and denominator.",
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
      "One KPI for every unit the user may see, side by side, current and previous period. Use for rankings and league tables.",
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
