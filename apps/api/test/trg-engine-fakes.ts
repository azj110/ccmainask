// Lane trg-engine test ground: a fake FigureSource (no Redshift), fake targets and system events.
// Every figure is synthetic; no patient data.
import type { MetricsUnit } from "../src/octa/data/engine.js";
import type {
  ScopeTargets,
  TargetSource,
} from "../src/octa/whatsapp/triggers/bands.js";
import type {
  FigureSource,
  MatrixRow,
  ReadFilters,
} from "../src/octa/whatsapp/triggers/figures.js";
import type { SystemSource } from "../src/octa/whatsapp/triggers/figures-source.js";
import { UNITS } from "../src/octa/units.js";

export type Counts = {
  billed?: number;
  captured?: number;
  /** Billed rows with a capture on the recon key (owner decision 2026-12-01); defaults to captured. */
  matched?: number;
  advised?: number;
  admitted?: number;
  hisAdm?: number;
  pipeline?: number;
  stale?: number;
  lost?: number;
};
const rate = (n: number, d: number) => ({
  value: d ? Math.round((n / d) * 10000) / 100 : null,
  status: d ? "available" : "no-data",
  numerator: n,
  denominator: d,
});

/** A unit as loadMetrics returns it, from plain counts, the engine's own formulas for U1/U4/U5. */
export function metricsUnit(
  key: string,
  c: Counts,
  base: "op" | "advised",
): MetricsUnit {
  const billed = c.billed ?? 0;
  const captured = c.captured ?? 0;
  const matched = c.matched ?? captured;
  const advised = c.advised ?? 0;
  const admitted = c.admitted ?? 0;
  return {
    key,
    label: UNITS.find((u) => u.key === key)?.label ?? key,
    metrics: {
      U3: { value: billed, status: "available" },
      U4: rate(matched, billed),
      U5: rate(advised, base === "advised" ? captured : billed),
      U1:
        base === "advised"
          ? rate(admitted, advised)
          : rate(c.hisAdm ?? 0, billed),
      U8: { value: c.lost ?? 0, status: "available" },
      U16: {
        value: null,
        status: "no-source",
        reason: "No billing feed rows in selected period",
      },
    },
    facts: {
      billed,
      conversionBilled: billed,
      matched,
      conversionMatched: matched,
      captured,
      advised,
      admitted,
      hisAdm: c.hisAdm ?? 0,
      pipeline: c.pipeline ?? 0,
      stale: c.stale ?? 0,
      lost: c.lost ?? 0,
    },
  };
}

type Window = { from: string; to: string };
export type FakeData = {
  /** Counts per unit for a window; units not returned are absent from the read. */
  units: (w: Window, f: ReadFilters) => Record<string, Counts>;
  matrix?: (w: Window, f: ReadFilters, head: string) => MatrixRow[];
  problem?: (w: Window) => string | null;
};

export function fakeSource(data: FakeData) {
  const calls = { units: 0, matrix: 0 };
  const source: FigureSource = {
    async units({ from, to, filters, unitKeys }) {
      calls.units++;
      const w = { from, to };
      const problem = data.problem?.(w) ?? null;
      const counts = data.units(w, filters);
      return {
        problem,
        units: unitKeys
          .filter((k) => counts[k])
          .map((k) => metricsUnit(k, counts[k]!, filters.base)),
      };
    },
    async matrix({ from, to, filters, unitKeys }) {
      calls.matrix++;
      const w = { from, to };
      return {
        problem: data.problem?.(w) ?? null,
        rows: data.matrix?.(w, filters, unitKeys[0]!) ?? [],
      };
    },
    async clusters() {
      return Object.fromEntries(UNITS.map((u) => [u.key, u.cluster]));
    },
  };
  return { source, calls };
}

export const fixedTargets = (t: Partial<ScopeTargets> = {}): TargetSource => ({
  async forUnits() {
    return {
      targets: {},
      bands: { on: 1, watch: 0.9 },
      approved: true,
      ...t,
    };
  },
});

export const fakeSystem = (over: Partial<SystemSource> = {}): SystemSource => ({
  feeds: async () => [],
  failedMessages: async () => 0,
  templateProblems: async () => [],
  ...over,
});

export const row = (
  department: string,
  doctor: string,
  c: Omit<Counts, "pipeline" | "stale">,
): MatrixRow => ({
  department,
  doctor,
  billed: c.billed ?? 0,
  captured: c.captured ?? 0,
  matched: c.matched ?? c.captured ?? 0,
  advised: c.advised ?? 0,
  admitted: c.admitted ?? 0,
  lost: c.lost ?? 0,
  hisAdm: c.hisAdm ?? 0,
});
