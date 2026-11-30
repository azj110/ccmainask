import type express from "express";
import { z } from "zod";
import { CLUSTERS, UNITS, UNIT_BY_KEY } from "../../units.js";
import type { WaTools } from "../tools.js";
import { runBacktest } from "./engine-backtest.js";
import { readDataRefresh } from "./engine-refresh.js";
import { engineDeps, evaluate } from "./engine.js";
import {
  FigureReader,
  KPI_DEF,
  KPI_LEVELS,
  isCountOnly,
  scopeUnits,
} from "./figures.js";
import { trgHooks } from "./hooks.js";
import { addMonths, istDay, monthEnd } from "./periods.js";
import {
  DEFAULTS,
  FIELD_SOURCES,
  KPIS,
  LEVELS,
  ROLE_REFS,
  SPECIALTY_GROUPS,
  type Level,
} from "./schema.js";

/**
 * Lane trg-engine (docs/whatsapp/TRIGGERS-API.md "Builder helpers"): Figures by level and period,
 * condition evaluation, persistence, min base, scheduler tick and data-refreshed runs, backtest, scope
 * pickers. Installs trgHooks.engine when this file loads.
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */

const LEVEL_LABEL: Record<Level, string> = {
  group: "Group",
  cluster: "Cluster",
  unit: "Hospital",
  department: "Specialty (department)",
  doctor: "Doctor",
};
const PERIODS = [
  ["yesterday", "Yesterday"],
  ["week_to_date", "This week so far"],
  ["last_week", "Last closed week"],
  ["month_to_date", "This month so far"],
  ["last_month", "Last closed month"],
  ["quarter_to_date", "This quarter so far (financial year)"],
  ["last_quarter", "Last closed quarter (financial year)"],
  ["rolling", "Rolling days"],
  ["custom", "Chosen dates"],
] as const;
const COMPARES = [
  ["none", "Nothing (the value itself)"],
  ["target", "The approved target"],
  ["band", "Status band (On / Watch / Off track)"],
  ["period", "Another period (previous, or same period last year)"],
  ["custom_period", "Chosen comparison dates"],
  ["group_average", "Group average"],
  ["cluster_average", "Cluster average"],
] as const;
const OPERATORS = [
  ["above", "Above"],
  ["below", "Below"],
  ["between", "Between"],
  ["rose_by", "Rose by at least"],
  ["fell_by", "Fell by at least"],
  ["changed_by", "Changed by at least"],
  ["crossed", "Crossed (only when it crosses)"],
  ["entered_band", "Entered a band"],
  ["left_band", "Left a band"],
  ["top_n", "In the top N"],
  ["bottom_n", "In the bottom N"],
  ["no_data", "Has no data"],
] as const;

/** Doctors are listed hospital by hospital, so the picker asks for a few hospitals at a time. */
const DOCTOR_UNITS_MAX = 3;

/**
 * Names for the builder's pickers. Departments and doctors come from the data (last closed month's
 * department table); unmapped doctors and departments are not offered.
 */
export async function scopes(
  level: Level,
  units: "all" | string[],
): Promise<{ key: string; label: string; unitKey?: string }[]> {
  const chosen = scopeUnits(units);
  if (level === "unit")
    return chosen.map((k) => ({
      key: k,
      label: UNIT_BY_KEY.get(k)!.label,
      unitKey: k,
    }));
  if (level === "group") return [{ key: "group", label: "Whole group" }];
  const reader = new FigureReader(engineDeps.source);
  if (level === "cluster") {
    const clusters = await reader.clusters();
    return CLUSTERS.filter((c) =>
      chosen.some((k) => clusters[k] === c.key),
    ).map((c) => ({ key: c.key, label: c.label }));
  }
  const today = istDay(new Date());
  const start = addMonths(`${today.slice(0, 8)}01`, -1);
  const read = await reader.read(
    level,
    {
      from: start,
      to: monthEnd(start),
      label: "last month",
      range: "",
      days: 0,
      running: false,
      empty: false,
    },
    { specialty: "All", payor: "All", base: "advised" },
    { ids: "all", units, mode: "each" },
  );
  if (read.problem) throw new Error(`scopes ${read.problem}`);
  const out = new Map<
    string,
    { key: string; label: string; unitKey?: string }
  >();
  for (const e of read.entries) {
    if (e.skip) continue;
    if (level === "department") {
      const key = e.ref.department!.trim().toLowerCase();
      if (!out.has(key)) out.set(key, { key, label: e.ref.department! });
    } else {
      const key = `${e.ref.unitKey}|${e.ref.doctor!.trim().toLowerCase()}`;
      out.set(key, { key, label: e.ref.label, unitKey: e.ref.unitKey! });
    }
  }
  return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
}

// Installed at load: the scheduler, Test now and backtest reach the engine through trgHooks only.
trgHooks.engine = {
  evaluate,
  backtest: (trigger, days) => runBacktest(trigger, days),
  scopes,
};

const scopeQuery = z
  .object({
    level: z.enum(LEVELS),
    units: z
      .string()
      .max(1200)
      .optional()
      .transform((s) =>
        !s || s === "all"
          ? ("all" as const)
          : [...new Set(s.split(",").map((u) => u.trim()))],
      )
      .refine(
        (u) => u === "all" || u.every((k) => UNIT_BY_KEY.has(k)),
        "Unknown hospital",
      ),
  })
  .strict()
  .refine(
    (q) =>
      q.level !== "doctor" ||
      (q.units !== "all" && q.units.length <= DOCTOR_UNITS_MAX),
    {
      message: `Choose up to ${DOCTOR_UNITS_MAX} hospitals to list their doctors`,
      path: ["units"],
    },
  );

export function engineRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;
  router.get(
    "/trigger-options",
    ctx.guarded(async (_req, res) => {
      res.json({
        kpis: KPIS.map((key) => ({
          key,
          label: KPI_DEF[key].label,
          forms: isCountOnly(key) ? ["count"] : ["pct", "count"],
          levels: LEVELS.filter((l) => KPI_LEVELS[key][l].ok),
          unavailable: Object.fromEntries(
            LEVELS.flatMap((l) => {
              const a = KPI_LEVELS[key][l];
              return a.ok ? [] : [[l, a.reason]];
            }),
          ),
        })),
        levels: LEVELS.map((key) => ({
          key,
          label: LEVEL_LABEL[key],
          minBase: DEFAULTS.minBase[key],
        })),
        periods: PERIODS.map(([kind, label]) => ({ kind, label })),
        compares: COMPARES.map(([kind, label]) => ({ kind, label })),
        operators: OPERATORS.map(([op, label]) => ({ op, label })),
        specialtyGroups: SPECIALTY_GROUPS,
        roles: ROLE_REFS,
        fieldSources: FIELD_SOURCES,
        units: UNITS.map((u) => ({ key: u.key, label: u.label })),
      });
    }),
  );
  router.get(
    "/trigger-scopes",
    ctx.guarded(async (req, res) => {
      const q = tools.parse(scopeQuery, req.query, res);
      if (!q) return;
      try {
        res.json({ scopes: await trgHooks.engine.scopes(q.level, q.units) });
      } catch {
        res.status(503).json({
          error: "source_unavailable",
          message: "The names could not be read just now. Try again shortly.",
        });
      }
    }),
  );
  router.get(
    "/data-refresh",
    ctx.guarded(async (_req, res) => {
      const r = await readDataRefresh();
      res.json({ lastRefreshAt: r?.at ?? null, stamp: r?.stamp ?? null });
    }),
  );
}
