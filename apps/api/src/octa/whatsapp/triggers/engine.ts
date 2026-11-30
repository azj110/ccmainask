import { randomBytes } from "node:crypto";
import { deps, queryAll } from "../../platform/store.js";
import {
  kpiStatusOf,
  settingsTargets,
  type Band,
  type ScopeTargets,
  type TargetSource,
} from "./bands.js";
import { readDataRefresh } from "./engine-refresh.js";
import {
  FigureReader,
  KPI_DEF,
  KPI_LEVELS,
  figureOf,
  readFilters,
  type FigureSource,
  type LevelRead,
  type ReadFilters,
  type ScopeEntry,
  type ScopeFigure,
} from "./figures.js";
import {
  realFigureSource,
  realSystemSource,
  type SystemSource,
} from "./figures-source.js";
import { TRG_KEYS } from "./keys.js";
import {
  comparedWindow,
  istDay,
  resolvePeriod,
  windowText,
  type Window,
} from "./periods.js";
import {
  DEFAULTS,
  type Condition,
  type ConditionGroup,
  type ConditionResult,
  type RunResult,
  type ScopeRef,
  type ScopeVerdict,
  type TriggerVersion,
} from "./schema.js";

/**
 * Lane trg-engine: IF and FOR evaluation (PRD T3, T4). Reads figures, compares, applies persistence and
 * the minimum base, and returns verdicts. It sends nothing. Data safety (T3.5): a scope whose data is
 * stale, failed, missing or too small is "not_checked" with a reason, never "fired" and never "clear".
 */

/** Swapped by tests; the defaults read through the app's own paths. */
export const engineDeps: {
  source: FigureSource;
  system: SystemSource;
  targets: () => TargetSource;
} = {
  source: realFigureSource,
  system: realSystemSource,
  targets: () => settingsTargets(),
};

// ---------- per scope state (TRG_KEYS.state) ----------

export type CondState = {
  value: number | null;
  compared: number | null;
  band?: Band;
};
export type ScopeState = {
  values: Record<string, CondState>;
  /** One entry per checked run, newest last (persistence). */
  history: { at: string; day: string; ok: boolean }[];
  lastVerdict?: ScopeVerdict["verdict"];
  at?: string;
};
export type StateStore = {
  load(
    triggerId: string,
  ): Promise<Map<string, { state: ScopeState; version: number }>>;
  save(
    triggerId: string,
    scopeKey: string,
    state: ScopeState,
    version: number,
  ): Promise<boolean>;
};
const HISTORY_KEPT = 60;

export const dynamoState: StateStore = {
  async load(triggerId) {
    const items = await queryAll(TRG_KEYS.state(triggerId), "");
    return new Map(
      items.map((i) => [
        i.sk,
        { state: i.state as ScopeState, version: Number(i.version ?? 0) },
      ]),
    );
  },
  async save(triggerId, scopeKey, state, version) {
    return deps.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: TRG_KEYS.state(triggerId),
          sk: scopeKey,
          version: version + 1,
          state,
          updatedAt: deps.now().toISOString(),
        },
        ifVersion: version,
      },
    ]);
  },
};

/** For backtests: state carried from day to day in memory, never written. */
export function memoryState(): StateStore {
  const rows = new Map<string, { state: ScopeState; version: number }>();
  return {
    async load() {
      return new Map(
        [...rows].map(([k, v]) => [k, structuredClone(v)] as const),
      );
    },
    async save(_t, key, state, version) {
      rows.set(key, { state: structuredClone(state), version: version + 1 });
      return true;
    },
  };
}

export type EvalContext = {
  reader: FigureReader;
  targets: TargetSource;
  state: StateStore;
  system: SystemSource;
  /** Stamp to report on runs; undefined = read the data-refreshed record. */
  dataStamp?: string | null;
};
export const newContext = (over: Partial<EvalContext> = {}): EvalContext => ({
  reader: new FigureReader(engineDeps.source),
  targets: engineDeps.targets(),
  state: dynamoState,
  system: engineDeps.system,
  ...over,
});

// ---------- one condition ----------

type Leaf = {
  cond: Condition;
  filters: ReadFilters;
  cur: Window;
  partner: Window | null;
  now: LevelRead | null;
  before: LevelRead | null;
  blocked?: string;
  /** top_n / bottom_n: scope key → position (0 = best) among every scope at the level. */
  ranks?: Map<string, number>;
};
type Checked = ConditionResult & { band?: Band };

const round2 = (v: number) => Math.round(v * 100) / 100;
const minBaseOf = (t: TriggerVersion) =>
  t.minBase ?? DEFAULTS.minBase[t.scope.level];
const leavesOf = (g: ConditionGroup): Condition[] =>
  g.items.flatMap((i) => ("kpi" in i ? [i] : i.items));
const usesPeriod = (c: Condition) =>
  c.compare.kind === "period" || c.compare.kind === "custom_period";

function change(
  value: number,
  compared: number,
  unit: "points" | "percent" | "count",
): number | null {
  if (unit === "percent")
    return compared === 0
      ? null
      : round2(((value - compared) / Math.abs(compared)) * 100);
  return round2(value - compared);
}

/** Ranks every scope at the level by its value, or by its change when compared with something. */
async function rankLeaf(
  leaf: Leaf,
  trigger: TriggerVersion,
  ctx: EvalContext,
): Promise<Map<string, number>> {
  const { cond, filters } = leaf;
  const all = {
    ids: "all" as const,
    units: trigger.scope.units,
    mode: "each" as const,
  };
  const now = await ctx.reader.read(
    trigger.scope.level,
    leaf.cur,
    filters,
    all,
  );
  const before =
    leaf.partner && !leaf.partner.empty
      ? await ctx.reader.read(trigger.scope.level, leaf.partner, filters, all)
      : null;
  const min = minBaseOf(trigger);
  const scored: { key: string; score: number }[] = [];
  for (const e of now.entries) {
    if (e.skip) continue;
    const f = figureOf(e, cond.kpi, cond.form, filters);
    if (f.value === null || (min > 0 && (f.base ?? -1) < min)) continue;
    let score = f.value;
    if (before) {
      const b = before.entries.find((x) => x.ref.key === e.ref.key);
      const bf = b ? figureOf(b, cond.kpi, cond.form, filters) : null;
      if (bf?.value == null) continue;
      score = f.value - bf.value;
    }
    scored.push({ key: e.ref.key, score });
  }
  const top = cond.operator.op === "top_n";
  scored.sort(
    (a, b) =>
      (top ? b.score - a.score : a.score - b.score) || (a.key < b.key ? -1 : 1),
  );
  return new Map(scored.map((s, i) => [s.key, i]));
}

async function compareValue(
  leaf: Leaf,
  trigger: TriggerVersion,
  entry: ScopeEntry,
  targets: ScopeTargets,
  ctx: EvalContext,
): Promise<{ compared: number | null; reason?: string }> {
  const { cond, filters } = leaf;
  const min = minBaseOf(trigger);
  switch (cond.compare.kind) {
    case "none":
      return { compared: null };
    case "target":
    case "band": {
      const t =
        cond.form === "pct" ? (targets.targets[cond.kpi] ?? null) : null;
      return t === null
        ? { compared: null, reason: "no_target" }
        : { compared: t };
    }
    case "period":
    case "custom_period": {
      if (!leaf.partner || leaf.partner.empty)
        return { compared: null, reason: "no_compare_data" };
      if (leaf.before?.problem)
        return { compared: null, reason: leaf.before.problem };
      const b = leaf.before?.entries.find((x) => x.ref.key === entry.ref.key);
      const f: ScopeFigure | null = b
        ? figureOf(b, cond.kpi, cond.form, filters)
        : null;
      if (!f || f.value === null)
        return { compared: null, reason: "no_compare_data" };
      if (min > 0 && (f.base === null || f.base < min))
        return { compared: null, reason: "below_min_base" };
      return { compared: f.value };
    }
    case "group_average":
    case "cluster_average": {
      const avg = await ctx.reader.average(
        cond.compare.kind === "group_average" ? "group" : "cluster",
        trigger.scope.level,
        leaf.cur,
        filters,
        entry,
      );
      if (!avg.entry)
        return { compared: null, reason: avg.reason ?? "no_compare_data" };
      const f = figureOf(avg.entry, cond.kpi, cond.form, filters);
      return f.value === null
        ? { compared: null, reason: "no_compare_data" }
        : { compared: f.value };
    }
  }
}

async function checkLeaf(
  leaf: Leaf,
  trigger: TriggerVersion,
  ref: ScopeRef,
  entry: ScopeEntry | undefined,
  prior: ScopeState | undefined,
  ctx: EvalContext,
): Promise<Checked> {
  const { cond, filters } = leaf;
  const op = cond.operator;
  const out = (
    passed: boolean | null,
    extra: Partial<Checked> = {},
  ): Checked => ({
    conditionId: cond.id,
    kpi: cond.kpi,
    value: null,
    compared: null,
    change: null,
    passed,
    ...extra,
  });
  if (leaf.blocked) return out(null, { reason: leaf.blocked });
  if (leaf.cur.empty) return out(null, { reason: "period_not_started" });
  if (!leaf.now || leaf.now.problem)
    return out(null, { reason: leaf.now?.problem ?? "read_failed" });
  if (entry?.skip) return out(null, { reason: entry.skip });
  const fig: ScopeFigure = entry
    ? figureOf(entry, cond.kpi, cond.form, filters)
    : {
        value: null,
        numerator: null,
        denominator: null,
        base: null,
        reason: "no_data",
      };
  if (op.op === "no_data")
    return out(fig.value === null, {
      value: fig.value,
      ...(fig.value === null ? { reason: fig.reason ?? "no_data" } : {}),
    });
  if (fig.value === null) return out(null, { reason: fig.reason ?? "no_data" });
  const value = fig.value;
  const min = minBaseOf(trigger);
  if (min > 0 && (fig.base === null || fig.base < min))
    return out(null, { value, reason: "below_min_base" });
  const targets = await ctx.targets.forUnits(entry!.unitKeys);
  const cmp = await compareValue(leaf, trigger, entry!, targets, ctx);
  const compared = cmp.compared;
  const diff = compared === null ? null : round2(value - compared);
  const base = { value, compared, change: diff };
  const missing = (fallback: string) =>
    out(null, { ...base, reason: cmp.reason ?? fallback });
  switch (op.op) {
    case "above":
    case "below": {
      const threshold = op.value ?? compared;
      if (threshold === null || threshold === undefined)
        return missing("needs_compare");
      return out(
        op.op === "above" ? value > threshold : value < threshold,
        base,
      );
    }
    case "between":
      return out(value >= op.low && value <= op.high, base);
    case "rose_by":
    case "fell_by":
    case "changed_by": {
      if (compared === null) return missing("needs_compare");
      const c = change(value, compared, op.unit);
      if (c === null) return out(null, { ...base, reason: "zero_denominator" });
      const passed =
        op.op === "rose_by"
          ? c >= op.amount
          : op.op === "fell_by"
            ? -c >= op.amount
            : Math.abs(c) >= op.amount;
      return out(passed, { ...base, change: c });
    }
    case "crossed": {
      if (compared === null) return missing("needs_compare");
      const before = prior?.values[cond.id];
      if (before?.value == null || before.compared == null)
        return out(false, { ...base, reason: "no_previous_run" });
      const was = before.value >= before.compared;
      const is = value >= compared;
      const passed =
        op.direction === "up"
          ? !was && is
          : op.direction === "down"
            ? was && !is
            : was !== is;
      return out(passed, base);
    }
    case "entered_band":
    case "left_band": {
      const target =
        cond.form === "pct" ? (targets.targets[cond.kpi] ?? null) : null;
      const band = kpiStatusOf(
        value,
        target,
        KPI_DEF[cond.kpi].goodDir,
        targets.bands,
        targets.approved,
      ).key;
      if (band === "neutral")
        return out(null, { ...base, compared: target, reason: "no_target" });
      const was = prior?.values[cond.id]?.band;
      const extra = { ...base, compared: target, band };
      if (!was || was === "neutral")
        return out(false, { ...extra, reason: "no_previous_run" });
      return out(
        op.op === "entered_band"
          ? band === op.band && was !== op.band
          : was === op.band && band !== op.band,
        extra,
      );
    }
    case "top_n":
    case "bottom_n": {
      if (trigger.scope.mode === "combined")
        return out(null, { ...base, reason: "rank_needs_each" });
      const rank = leaf.ranks?.get(ref.key);
      return out(rank !== undefined && rank < op.n, base);
    }
  }
}

// ---------- the trigger ----------

const combine = (join: "and" | "or", rs: (boolean | null)[]) =>
  join === "and"
    ? rs.includes(false)
      ? false
      : rs.includes(null)
        ? null
        : true
    : rs.includes(true)
      ? true
      : rs.includes(null)
        ? null
        : false;
function groupResult(
  g: ConditionGroup,
  byId: Map<string, Checked>,
): boolean | null {
  if (!g.items.length) return null;
  return combine(
    g.join,
    g.items.map((i) =>
      "kpi" in i
        ? byId.get(i.id)!.passed
        : combine(
            i.join,
            i.items.map((c) => byId.get(c.id)!.passed),
          ),
    ),
  );
}

/** T3.3: now; N runs in a row; N of the last M days (the latest result of each IST day). */
function persisted(
  trigger: TriggerVersion,
  history: ScopeState["history"],
  today: string,
): boolean {
  const p = trigger.persistence;
  const last = history.at(-1);
  if (!last?.ok) return false;
  if (p.kind === "now") return true;
  if (p.kind === "runs")
    return history.length >= p.n && history.slice(-p.n).every((h) => h.ok);
  const byDay = new Map<string, boolean>();
  for (const h of history) byDay.set(h.day, h.ok);
  const since = new Date(
    Date.parse(`${today}T00:00:00Z`) - (p.m - 1) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  return [...byDay].filter(([day, ok]) => ok && day >= since).length >= p.n;
}

const runIdFor = (asOf: Date) =>
  `run_${asOf.getTime().toString(36)}_${randomBytes(4).toString("hex")}`;

export async function evaluateWith(
  trigger: TriggerVersion,
  opts: { cause: string; asOf?: Date; commit: boolean },
  ctx: EvalContext,
): Promise<RunResult> {
  const asOf = opts.asOf ?? deps.now();
  const stamp =
    ctx.dataStamp === undefined
      ? ((await readDataRefresh().catch(() => null))?.stamp ?? null)
      : ctx.dataStamp;
  const run = (periodLabel: string, verdicts: ScopeVerdict[]): RunResult => ({
    runId: runIdFor(asOf),
    triggerId: trigger.triggerId,
    version: trigger.version,
    at: asOf.toISOString(),
    cause: opts.cause,
    ...(stamp ? { dataStamp: stamp } : {}),
    periodLabel,
    verdicts,
  });
  const prior = await ctx.state.load(trigger.triggerId);
  if (trigger.when.kind === "system")
    return run(
      "now",
      await systemVerdicts(
        trigger,
        trigger.when.event,
        asOf,
        prior,
        opts.commit,
        ctx,
      ),
    );

  const level = trigger.scope.level;
  const leaves: Leaf[] = [];
  for (const cond of leavesOf(trigger.conditions)) {
    const filters = readFilters(cond.kpi, cond.filters);
    const cur = resolvePeriod(cond.period, asOf);
    const partner = usesPeriod(cond)
      ? comparedWindow(cond.period, cond.compare, asOf)
      : null;
    const availability = KPI_LEVELS[cond.kpi][level];
    const leaf: Leaf = {
      cond,
      filters,
      cur,
      partner,
      now: null,
      before: null,
      ...(availability.ok ? {} : { blocked: "not_at_level" }),
    };
    if (!leaf.blocked && !cur.empty) {
      leaf.now = await ctx.reader.read(level, cur, filters, trigger.scope);
      if (partner && !partner.empty)
        leaf.before = await ctx.reader.read(
          level,
          partner,
          filters,
          trigger.scope,
        );
      if (cond.operator.op === "top_n" || cond.operator.op === "bottom_n")
        leaf.ranks = await rankLeaf(leaf, trigger, ctx);
    }
    leaves.push(leaf);
  }
  const periodLabel = [
    ...new Set(
      leaves.map(
        (l) =>
          windowText(l.cur) + (l.partner ? ` vs ${windowText(l.partner)}` : ""),
      ),
    ),
  ].join("; ");

  // Every scope any condition saw, in the order first seen.
  const scopes = new Map<string, ScopeRef>();
  for (const l of leaves)
    for (const e of l.now?.entries ?? [])
      if (!scopes.has(e.ref.key)) scopes.set(e.ref.key, e.ref);
  if (!scopes.size) {
    // Nothing to name scope by scope: say why once, never "clear".
    const reason =
      leaves.find((l) => l.now?.problem)?.now?.problem ??
      leaves.find((l) => l.blocked)?.blocked ??
      (leaves.length && leaves.every((l) => l.cur.empty)
        ? "period_not_started"
        : leaves.length
          ? "no_scopes"
          : "no_conditions");
    return run(periodLabel, [
      {
        scope: {
          level,
          key: `${level}:all`,
          label: "Every chosen scope",
        },
        verdict: "not_checked",
        reason,
        conditions: [],
      },
    ]);
  }

  const today = istDay(asOf);
  const verdicts: ScopeVerdict[] = [];
  for (const [key, ref] of scopes) {
    const before = prior.get(key);
    const results: Checked[] = [];
    for (const leaf of leaves)
      results.push(
        await checkLeaf(
          leaf,
          trigger,
          ref,
          leaf.now?.entries.find((e) => e.ref.key === key),
          before?.state,
          ctx,
        ),
      );
    const byId = new Map(results.map((r) => [r.conditionId, r]));
    const raw = groupResult(trigger.conditions, byId);
    const state: ScopeState = structuredClone(
      before?.state ?? { values: {}, history: [] },
    );
    for (const r of results)
      if (r.passed !== null)
        state.values[r.conditionId] = {
          value: r.value,
          compared: r.compared,
          ...(r.band ? { band: r.band } : {}),
        };
    let verdict: ScopeVerdict["verdict"];
    let reason: string | undefined;
    if (raw === null) {
      verdict = "not_checked";
      reason = results.find((r) => r.passed === null)?.reason ?? "not_checked";
    } else {
      state.history = [
        ...state.history,
        { at: asOf.toISOString(), day: today, ok: raw },
      ].slice(-HISTORY_KEPT);
      verdict = persisted(trigger, state.history, today) ? "fired" : "clear";
    }
    state.lastVerdict = verdict;
    state.at = asOf.toISOString();
    if (opts.commit)
      await ctx.state
        .save(trigger.triggerId, key, state, before?.version ?? 0)
        .catch(() => false);
    verdicts.push({
      scope: ref,
      verdict,
      ...(reason ? { reason } : {}),
      conditions: results.map(({ band: _band, ...r }) => {
        void _band;
        return r;
      }),
    });
  }
  return run(periodLabel, verdicts);
}

// ---------- system events (T2.3) ----------

const TICK_MS = DEFAULTS.tickMinutes * 60_000;

async function systemVerdicts(
  trigger: TriggerVersion,
  event: "data_late" | "message_failed" | "template_problem",
  asOf: Date,
  prior: Map<string, { state: ScopeState; version: number }>,
  commit: boolean,
  ctx: EvalContext,
): Promise<ScopeVerdict[]> {
  const group = (key: string, label: string): ScopeRef => ({
    level: "group",
    key,
    label,
  });
  const verdicts: ScopeVerdict[] = [];
  const keep = async (
    v: ScopeVerdict,
    extra: Partial<ScopeState> = {},
  ): Promise<void> => {
    verdicts.push(v);
    if (!commit) return;
    const before = prior.get(v.scope.key);
    const state: ScopeState = {
      values: {},
      history: [],
      ...before?.state,
      lastVerdict: v.verdict,
      at: asOf.toISOString(),
      ...extra,
    };
    await ctx.state
      .save(trigger.triggerId, v.scope.key, state, before?.version ?? 0)
      .catch(() => false);
  };
  if (event === "data_late") {
    const feeds = await ctx.system.feeds(asOf).catch(() => null);
    if (!feeds) {
      verdicts.push({
        scope: group("feeds", "Data feeds"),
        verdict: "not_checked",
        reason: "read_failed",
        conditions: [],
      });
      return verdicts;
    }
    for (const f of feeds)
      await keep({
        scope: group(
          `feed:${f.feed}`,
          `${f.label} (last day ${f.lastDay ?? "none"})`,
        ),
        verdict: f.late ? "fired" : "clear",
        conditions: [],
      });
    return verdicts;
  }
  if (event === "message_failed") {
    const last = prior.get("messages")?.state.at;
    const since = last ? new Date(last) : new Date(asOf.getTime() - TICK_MS);
    const count = await ctx.system
      .failedMessages(since, asOf)
      .catch(() => null);
    if (count === null) {
      verdicts.push({
        scope: group("messages", "WhatsApp messages"),
        verdict: "not_checked",
        reason: "read_failed",
        conditions: [],
      });
      return verdicts;
    }
    await keep({
      scope: group(
        "messages",
        `${count} WhatsApp message${count === 1 ? "" : "s"} failed since ${since.toISOString()}`,
      ),
      verdict: count > 0 ? "fired" : "clear",
      conditions: [],
    });
    return verdicts;
  }
  const problems = await ctx.system.templateProblems().catch(() => null);
  if (!problems) {
    verdicts.push({
      scope: group("templates", "WhatsApp templates"),
      verdict: "not_checked",
      reason: "read_failed",
      conditions: [],
    });
    return verdicts;
  }
  const seen = new Set<string>();
  for (const p of problems) {
    seen.add(`template:${p.id}`);
    await keep({
      scope: group(
        `template:${p.id}`,
        `${p.name} (${p.status.replace(/_/g, " ")})`,
      ),
      verdict: "fired",
      conditions: [],
    });
  }
  // A template that was a problem and no longer is clears.
  for (const [key, row] of prior)
    if (
      key.startsWith("template:") &&
      !seen.has(key) &&
      row.state.lastVerdict === "fired"
    )
      await keep({
        scope: group(key, "Template back to normal"),
        verdict: "clear",
        conditions: [],
      });
  return verdicts;
}

/** trgHooks.engine.evaluate: one trigger, its own reads. */
export const evaluate = (
  trigger: TriggerVersion,
  opts: { cause: string; asOf?: Date; commit: boolean },
): Promise<RunResult> => evaluateWith(trigger, opts, newContext());
