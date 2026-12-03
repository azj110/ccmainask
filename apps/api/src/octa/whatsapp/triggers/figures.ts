import type { MetricsUnit } from "../../data/engine.js";
import { poolMetrics } from "../../data/payload.js";
import { CLUSTERS, UNITS, UNIT_BY_KEY } from "../../units.js";
import type { Window } from "./periods.js";
import {
  COUNT_ONLY,
  KPIS,
  LEVELS,
  type Figure,
  type Filters,
  type Kpi,
  type Level,
  type Scope,
  type ScopeRef,
} from "./schema.js";

/**
 * Lane trg-engine: the figures a trigger reads, by level and period (PRD T4, gaps 3, 4).
 *
 * Nothing here defines a KPI. Every figure is one the app already computes:
 * - group / cluster / hospital: `loadMetrics` (data/engine.ts) for every unit in one read, pooled with
 *   the Command Center's own `poolMetrics` (data/payload.ts): numerators and denominators summed, never
 *   percentages averaged, COPC rolled into Banjara, units without a billing feed left out as on screen;
 * - department / doctor: the Conversion page's department and doctor table (sections.ts matrixSql,
 *   reached through its exported `groupMatrixSql`), one read per hospital.
 * A KPI the app cannot compute at a level is unavailable there (KPI_LEVELS), never estimated.
 */

export type ReadFilters = {
  specialty: Filters["specialtyGroup"];
  payor: Filters["payor"];
  base: "op" | "advised";
};

/** One department × doctor row of the Conversion page's table, for one hospital. */
export type MatrixRow = {
  department: string;
  doctor: string;
  billed: number | null;
  captured: number | null;
  /** Billed rows with a capture on the recon key: Compliance's numerator (owner, 2026-12-01). */
  matched: number | null;
  advised: number | null;
  admitted: number | null;
  lost: number | null;
  hisAdm: number | null;
};
type MatrixSum = Omit<MatrixRow, "department" | "doctor">;

/** `problem`: why the read cannot be trusted (stale_data, read_incomplete, read_failed); null when fine. */
export type UnitsRead = { units: MetricsUnit[]; problem: string | null };
export type MatrixRead = { rows: MatrixRow[]; problem: string | null };

/** The raw reads. figures-source.ts has the real one; tests inject a fake. */
export type FigureSource = {
  units(req: {
    from: string;
    to: string;
    filters: ReadFilters;
    unitKeys: string[];
  }): Promise<UnitsRead>;
  /** A hospital and the units that roll into it (COPC with Banjara), read together as on screen. */
  matrix(req: {
    from: string;
    to: string;
    filters: ReadFilters;
    unitKeys: string[];
  }): Promise<MatrixRead>;
  /** unit → cluster, Settings' assignment winning (platform/users.ts clusterAssignments). */
  clusters(): Promise<Record<string, string>>;
};

export type ScopeFigure = Figure & { reason?: string };

// ---------- what each KPI is, per grain ----------

type Parts = { n: number | null; d: number | null; reason?: string };
const none = (reason: string): Parts => ({ n: null, d: null, reason });
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** A rate metric's counts, as loadMetrics set them; anything else is unavailable with its reason. */
const metric =
  (id: string) =>
  (u: MetricsUnit): Parts => {
    const m = u.metrics[id];
    if (!m) return none("no_data");
    if (
      ["available", "no-data"].includes(m.status) &&
      num(m.numerator) !== null &&
      num(m.denominator) !== null
    )
      return { n: m.numerator!, d: m.denominator! };
    return none(m.reason ?? m.status);
  };
const countMetric =
  (id: string) =>
  (u: MetricsUnit): Parts => {
    const m = u.metrics[id];
    return m?.status === "available" && num(m.value) !== null
      ? { n: m.value as number, d: null }
      : none(m?.reason ?? "no_data");
  };
const fact =
  (n: string, d?: string) =>
  (u: MetricsUnit): Parts => {
    const top = num(u.facts[n]);
    const bottom = d ? num(u.facts[d]) : null;
    if (top === null || (d && bottom === null)) return none("no_data");
    return { n: top, d: bottom };
  };
const sum = (m: MatrixSum, key: keyof MatrixSum): number | null => m[key];
const mRate =
  (n: keyof MatrixSum, d: keyof MatrixSum) =>
  (m: MatrixSum): Parts =>
    sum(m, n) === null || sum(m, d) === null
      ? none("no_data")
      : { n: sum(m, n), d: sum(m, d) };
const mCount =
  (n: keyof MatrixSum) =>
  (m: MatrixSum): Parts =>
    sum(m, n) === null ? none("no_data") : { n: sum(m, n), d: null };

type KpiDef = {
  label: string;
  goodDir: "up" | "down";
  /** The base a rate is read on, when the KPI fixes it (Advised → IP, OP → IP). */
  base?: "op" | "advised";
  unit: (u: MetricsUnit) => Parts;
  /** Department / doctor: from the Conversion page's table; absent = not at that level. */
  matrix?: (m: MatrixSum, f: ReadFilters) => Parts;
};

const NOT_AT_LEVEL =
  "The app has no department or doctor figure for this KPI yet, so it is not offered there";

export const KPI_DEF: Record<Kpi, KpiDef> = {
  compliance: {
    label: "Compliance %",
    goodDir: "up",
    unit: metric("U4"),
    // Owner decision 2026-12-01: matched ÷ billed. Both are counted on the bill, so under CTI or
    // Non-CTI they split on the bill's payor, as the unit's Compliance % does.
    matrix: (m) => mRate("matched", "billed")(m),
  },
  advice: {
    label: "Admission advice %",
    goodDir: "up",
    unit: metric("U5"),
    // engine.ts U5: advised over captured on the advised base, over OPD billed on the OP base.
    matrix: (m, f) =>
      f.base === "advised"
        ? mRate("advised", "captured")(m)
        : mRate("advised", "billed")(m),
  },
  advip: {
    label: "Advised → IP %",
    goodDir: "up",
    base: "advised",
    unit: metric("U1"),
    matrix: (m) => mRate("admitted", "advised")(m),
  },
  opip: {
    label: "OP → IP %",
    goodDir: "up",
    base: "op",
    unit: metric("U1"),
    matrix: (m) => mRate("hisAdm", "billed")(m),
  },
  opp: { label: "OPP conversion %", goodDir: "up", unit: metric("G2") },
  petct: { label: "PET-CT conversion %", goodDir: "up", unit: metric("U15") },
  ct: { label: "CT conversion %", goodDir: "up", unit: metric("U16") },
  mri: { label: "MRI conversion %", goodDir: "up", unit: metric("U17") },
  lab: {
    label: "Lab conversion %",
    goodDir: "up",
    unit: fact("labNumerator", "labDenominator"),
  },
  pharmacy: {
    label: "Pharmacy conversion %",
    goodDir: "up",
    unit: metric("U14"),
  },
  linac: {
    label: "LINAC conversion %",
    goodDir: "up",
    unit: fact("linacNumerator", "linacDenominator"),
  },
  opd_billed: {
    label: "OPD billed",
    goodDir: "up",
    unit: countMetric("U3"),
    matrix: (m) => mCount("billed")(m),
  },
  captured: {
    label: "Captured",
    goodDir: "up",
    unit: fact("captured"),
    matrix: (m) => mCount("captured")(m),
  },
  advised: {
    label: "Advised",
    goodDir: "up",
    unit: fact("advised"),
    matrix: (m) => mCount("advised")(m),
  },
  admitted: {
    label: "Admitted (advised leads)",
    goodDir: "up",
    unit: fact("admitted"),
    matrix: (m) => mCount("admitted")(m),
  },
  pipeline: { label: "Open pipeline", goodDir: "down", unit: fact("pipeline") },
  stale: { label: "Stale leads", goodDir: "down", unit: fact("stale") },
  lost: {
    label: "Lost leads",
    goodDir: "down",
    unit: fact("lost"),
    matrix: (m) => mCount("lost")(m),
  },
};

const MATRIX_LEVELS: Level[] = ["department", "doctor"];
/** What the builder offers: a KPI × level pair the engine computes honestly, else the reason. */
export const KPI_LEVELS: Record<
  Kpi,
  Record<Level, { ok: true } | { ok: false; reason: string }>
> = Object.fromEntries(
  KPIS.map((kpi) => [
    kpi,
    Object.fromEntries(
      LEVELS.map((level) => [
        level,
        MATRIX_LEVELS.includes(level) && !KPI_DEF[kpi].matrix
          ? { ok: false, reason: NOT_AT_LEVEL }
          : { ok: true },
      ]),
    ),
  ]),
) as never;

export const isCountOnly = (kpi: Kpi) => COUNT_ONLY.includes(kpi);
/** The base a KPI is read on: fixed by the KPI (Advised → IP, OP → IP), else the condition's basis. */
export const readFilters = (kpi: Kpi, filters: Filters): ReadFilters => ({
  specialty: filters.specialtyGroup,
  payor: filters.payor,
  base: KPI_DEF[kpi].base ?? filters.basis,
});

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * A scope's figure. Rates: value = n ÷ d in percent, base = d. A rate's count form: value = n, base = d.
 * Counts: value = the count, base = the scope's OPD billed (the minimum base is about the scope's size).
 */
function figureFrom(
  parts: Parts,
  billed: Parts,
  kpi: Kpi,
  form: "pct" | "count",
): ScopeFigure {
  if (isCountOnly(kpi))
    return {
      value: parts.n,
      numerator: parts.n,
      denominator: null,
      base: billed.n,
      ...(parts.n === null ? { reason: parts.reason ?? "no_data" } : {}),
    };
  const { n, d } = parts;
  if (n === null || d === null)
    return {
      value: null,
      numerator: n,
      denominator: d,
      base: d,
      reason: parts.reason ?? "no_data",
    };
  if (form === "count")
    return { value: n, numerator: n, denominator: d, base: d };
  return d === 0
    ? {
        value: null,
        numerator: n,
        denominator: d,
        base: d,
        reason: "zero_denominator",
      }
    : { value: round2((n / d) * 100), numerator: n, denominator: d, base: d };
}

// ---------- scopes ----------

export type ScopeEntry = {
  ref: ScopeRef;
  /** The units behind the scope: targets, cluster and group averages follow them. */
  unitKeys: string[];
  /** Set: the scope is not checked, with this reason (unmapped_doctor, unmapped_department). */
  skip?: string;
  unit?: MetricsUnit;
  matrix?: MatrixSum;
};
export type LevelRead = { entries: ScopeEntry[]; problem: string | null };

export function figureOf(
  entry: ScopeEntry,
  kpi: Kpi,
  form: "pct" | "count",
  filters: ReadFilters,
): ScopeFigure {
  const def = KPI_DEF[kpi];
  if (entry.matrix) {
    if (!def.matrix)
      return {
        value: null,
        numerator: null,
        denominator: null,
        base: null,
        reason: "not_at_level",
      };
    return figureFrom(
      def.matrix(entry.matrix, filters),
      mCount("billed")(entry.matrix),
      kpi,
      form,
    );
  }
  if (entry.unit)
    return figureFrom(
      def.unit(entry.unit),
      countMetric("U3")(entry.unit),
      kpi,
      form,
    );
  return {
    value: null,
    numerator: null,
    denominator: null,
    base: null,
    reason: "no_data",
  };
}

const slug = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const unitLabel = (k: string) => UNIT_BY_KEY.get(k)?.label ?? k;
/** "all" or the chosen units, in the app's order, unknown keys dropped. */
export const scopeUnits = (units: Scope["units"]): string[] =>
  UNITS.map((u) => u.key).filter((k) => units === "all" || units.includes(k));
/** The hospital whose department table holds a unit: COPC's rows are read with Banjara's. */
const familyHead = (k: string) => UNIT_BY_KEY.get(k)?.conversionInto ?? k;
const familyOf = (head: string) =>
  UNITS.filter((u) => u.key === head || u.conversionInto === head).map(
    (u) => u.key,
  );

const MATRIX_NUMBERS: (keyof MatrixSum)[] = [
  "billed",
  "captured",
  "matched",
  "advised",
  "admitted",
  "lost",
  "hisAdm",
];
const zero = (): MatrixSum => ({
  billed: 0,
  captured: 0,
  matched: 0,
  advised: 0,
  admitted: 0,
  lost: 0,
  hisAdm: 0,
});
/** Counts add up; one unknown makes the total unknown, never a smaller number. */
const addInto = (into: MatrixSum, row: MatrixSum) => {
  for (const k of MATRIX_NUMBERS)
    into[k] = into[k] === null || row[k] === null ? null : into[k]! + row[k]!;
  return into;
};

const listLabel = (labels: string[]) =>
  labels.length <= 4
    ? `${labels.join(" + ")} combined`
    : `${labels.slice(0, 3).join(" + ")} and ${labels.length - 3} more combined`;

/**
 * Reads figures for a trigger run. One raw read per (period, filters) — and per hospital for the
 * department table — however many triggers and conditions ask; kept for the run only (PRD gap 3).
 */
export class FigureReader {
  private memo = new Map<string, Promise<unknown>>();
  constructor(readonly source: FigureSource) {}

  private once<T>(key: unknown[], read: () => Promise<T>): Promise<T> {
    const k = JSON.stringify(key);
    if (!this.memo.has(k))
      this.memo.set(
        k,
        read().catch((): unknown =>
          // A read that throws is a failed read for every scope it covers, never a zero.
          ({ units: [], rows: [], problem: "read_failed" }),
        ),
      );
    return this.memo.get(k) as Promise<T>;
  }
  /** Reads made so far this run (tests check the sharing). */
  get reads(): number {
    return this.memo.size;
  }
  clusters(): Promise<Record<string, string>> {
    return this.once(["clusters"], async () => {
      try {
        return await this.source.clusters();
      } catch {
        return Object.fromEntries(UNITS.map((u) => [u.key, u.cluster]));
      }
    });
  }
  /** Every unit at once: shared by every trigger, level and average on this period and filter. */
  allUnits(w: Window, filters: ReadFilters): Promise<UnitsRead> {
    return this.once(["units", w.from, w.to, filters], () =>
      this.source.units({
        from: w.from,
        to: w.to,
        filters,
        unitKeys: UNITS.map((u) => u.key),
      }),
    );
  }
  matrixOf(w: Window, filters: ReadFilters, head: string): Promise<MatrixRead> {
    // The department table does not depend on the base (matrixSql reads no base), so both share it.
    const key = { specialty: filters.specialty, payor: filters.payor };
    return this.once(["matrix", w.from, w.to, key, head], () =>
      this.source.matrix({
        from: w.from,
        to: w.to,
        filters,
        unitKeys: familyOf(head),
      }),
    );
  }

  private pool(read: UnitsRead, keys: string[]): MetricsUnit | undefined {
    const units = keys
      .map((k) => read.units.find((u) => u.key === k))
      .filter((u): u is MetricsUnit => !!u);
    if (!units.length) return undefined;
    return units.length === 1 ? units[0] : poolMetrics(units as never);
  }

  async read(
    level: Level,
    w: Window,
    filters: ReadFilters,
    scope: Pick<Scope, "ids" | "units" | "mode">,
  ): Promise<LevelRead> {
    const units = scopeUnits(scope.units);
    const clusters = await this.clusters();
    const ids =
      scope.ids === "all" ? null : new Set(scope.ids.map((i) => slug(i)));
    let entries: ScopeEntry[] = [];
    if (level === "unit" || level === "cluster" || level === "group") {
      const read = await this.allUnits(w, filters);
      if (read.problem) return { entries: [], problem: read.problem };
      const make = (
        ref: Omit<ScopeRef, "level">,
        keys: string[],
      ): ScopeEntry => ({
        ref: { level, ...ref },
        unitKeys: keys,
        unit: this.pool(read, keys),
      });
      if (level === "unit")
        entries = units
          .filter((k) => !ids || ids.has(k))
          .map((k) =>
            make(
              {
                key: `unit:${k}`,
                label: unitLabel(k),
                unitKey: k,
                clusterKey: clusters[k],
              },
              [k],
            ),
          );
      else if (level === "cluster")
        entries = CLUSTERS.filter((c) => !ids || ids.has(c.key))
          .map((c) => ({
            c,
            keys: units.filter((k) => clusters[k] === c.key),
          }))
          .filter(({ keys }) => keys.length)
          .map(({ c, keys }) =>
            make(
              { key: `cluster:${c.key}`, label: c.label, clusterKey: c.key },
              keys,
            ),
          );
      else
        entries = [
          make(
            {
              key: "group",
              label:
                units.length === UNITS.length
                  ? "Whole group"
                  : listLabel(units.map(unitLabel)),
            },
            units,
          ),
        ];
      if (scope.mode === "combined" && entries.length > 1) {
        const keys = [...new Set(entries.flatMap((e) => e.unitKeys))];
        entries = [
          make(
            {
              key: `combined:${level}:${entries.map((e) => e.ref.key.split(":").pop()).join("+")}`,
              label: listLabel(entries.map((e) => e.ref.label)),
            },
            keys,
          ),
        ];
      }
      return { entries, problem: null };
    }
    // Department and doctor: the Conversion page's table, hospital by hospital.
    const heads = [...new Set(units.map(familyHead))];
    for (const head of heads) {
      const read = await this.matrixOf(w, filters, head);
      if (read.problem) return { entries: [], problem: read.problem };
      const groups = new Map<
        string,
        { label: string; department: string; m: MatrixSum }
      >();
      for (const row of read.rows) {
        const name = level === "department" ? row.department : row.doctor;
        const key = slug(name);
        const g = groups.get(key) ?? {
          label: name,
          department: row.department,
          m: zero(),
        };
        addInto(g.m, row);
        groups.set(key, g);
      }
      for (const [key, g] of groups) {
        if (ids && !ids.has(key) && !ids.has(`${head}|${key}`)) continue;
        const unmapped = key === "(unmapped)" || key === "(blank)";
        entries.push({
          ref: {
            level,
            key: `${level}:${head}:${key}`,
            label:
              level === "department"
                ? `${g.label} at ${unitLabel(head)}`
                : `${g.label} (${unitLabel(head)})`,
            unitKey: head,
            clusterKey: clusters[head],
            ...(level === "department"
              ? { department: g.label }
              : { doctor: g.label, department: g.department }),
          },
          unitKeys: familyOf(head),
          matrix: g.m,
          ...(unmapped
            ? {
                skip:
                  level === "doctor"
                    ? "unmapped_doctor"
                    : "unmapped_department",
              }
            : {}),
        });
      }
    }
    if (scope.mode === "combined" && entries.length > 1) {
      const kept = entries.filter((e) => !e.skip);
      entries = [
        {
          ref: {
            level,
            key: `combined:${level}:${kept.map((e) => e.ref.key.split(":").slice(1).join(":")).join("+")}`,
            label: listLabel(kept.map((e) => e.ref.label)),
          },
          unitKeys: [...new Set(kept.flatMap((e) => e.unitKeys))],
          matrix: kept.reduce((m, e) => addInto(m, e.matrix!), zero()),
        },
      ];
    }
    return { entries, problem: null };
  }

  /**
   * The group's or the scope's cluster's pooled figure, on the same grain as the scope: hospitals pool
   * loadMetrics, departments and doctors pool the department table. Null when there is none (a group
   * has no cluster) or the read cannot be trusted.
   */
  async average(
    kind: "group" | "cluster",
    level: Level,
    w: Window,
    filters: ReadFilters,
    entry: ScopeEntry,
  ): Promise<{ entry: ScopeEntry | null; reason?: string }> {
    const clusters = await this.clusters();
    const all = UNITS.map((u) => u.key);
    const cluster =
      entry.ref.clusterKey ??
      (entry.unitKeys.length
        ? [...new Set(entry.unitKeys.map((k) => clusters[k]))].length === 1
          ? clusters[entry.unitKeys[0]!]
          : undefined
        : undefined);
    if (kind === "cluster" && !cluster)
      return { entry: null, reason: "no_cluster" };
    const keys =
      kind === "group" ? all : all.filter((k) => clusters[k] === cluster);
    if (!MATRIX_LEVELS.includes(level)) {
      const read = await this.allUnits(w, filters);
      if (read.problem) return { entry: null, reason: read.problem };
      return {
        entry: { ref: entry.ref, unitKeys: keys, unit: this.pool(read, keys) },
      };
    }
    const m = zero();
    for (const head of [...new Set(keys.map(familyHead))]) {
      const read = await this.matrixOf(w, filters, head);
      if (read.problem) return { entry: null, reason: read.problem };
      for (const row of read.rows) addInto(m, row);
    }
    return { entry: { ref: entry.ref, unitKeys: keys, matrix: m } };
  }
}
