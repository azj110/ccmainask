import { statementGrid } from "./fixtures/metric-sqlite.js";
import { describe, expect, it } from "vitest";
import { buildPayload, poolMetrics } from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import {
  createMetricsLoader as billedLoader,
  type DataFilter,
  type MetricsResult,
} from "../src/octa/data/engine.js";
import type { EffectiveConfiguration } from "../src/octa/platform/configuration.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));

// Synthetic aggregates only.
const counts: Record<string, Record<string, number>> = {
  hitech: { billed: 1000, captured: 900, advised: 100, admitted: 80, lost: 5 },
  nampally: { billed: 10, captured: 5, advised: 10, admitted: 1, lost: 2 },
};
const leadTotals = (c: (typeof counts)[string]) => ({
  billed: c.billed,
  conversion_billed: c.billed,
  captured: c.captured,
  advised: c.advised,
  admitted: c.admitted,
  his_adm: c.admitted,
  lost: c.lost,
  aged_out: 0,
  pipeline: c.advised,
  older_open: 1,
  pipeline_avg_age: 10,
  pipeline_age_0_14: c.advised,
  pipeline_age_15_30: 0,
  pipeline_age_31_60: 0,
  pipeline_age_61_90: 0,
  pipeline_over_30: 0,
  slms: 1,
  stale: 0,
  unpriced: 0,
  pipeline_value_l: 1,
  medical: 0,
  surgical: 0,
  revenue_l: 1,
});
const source = async (sql: string, params: unknown[]) =>
  statementGrid(sql, params).unitKeys.flatMap((unit_key) =>
    unitRows(sql, unit_key).map((row) => ({ unit_key, ...row })),
  );
const unitRows = (sql: string, key: string): Record<string, unknown>[] => {
  const c = counts[key === "hitech" ? "hitech" : "nampally"]!;
  if (sql.includes("scan AS"))
    return [
      {
        ...leadTotals(c),
        department: "Cardiology",
        doctor: "Synthetic A",
        bi_department: "Cardiology",
        bi_doctor: "Synthetic A",
        captured: c.captured,
        matrix_advised: c.advised,
        matrix_admitted: c.admitted,
        matrix_lost: c.lost,
      },
      {
        reason: "Move to Another Hospital",
        lost_reason_rows: c.lost,
        row_count: 0,
      },
    ];
  if (sql.includes("master_source_rows"))
    return [
      {
        master_source_rows: 10,
        ...Object.fromEntries(
          ["pet", "ct", "mri", "pharmacy", "lab"].flatMap((s) => [
            [`${s}_rows`, 1],
            [`${s}_advised`, s === "pet" ? c.advised : 10],
            [`${s}_converted`, s === "pet" ? c.admitted : 5],
            [`${s}_visits`, 10],
            [`${s}_billed`, 5],
          ]),
        ),
      },
    ];
  return [leadTotals(c)];
};
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech", "nampally"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const profile = (role = "cxo", pages?: string[]) =>
  ({
    role,
    unitKeys: filter.unitKeys,
    patientDetail: true,
    exportAndEmail: true,
    admin: false,
    ...(pages ? { pages } : {}),
  }) as Parameters<typeof buildPayload>[2];
const load = (f = filter, periods = false): Promise<MetricsResult> =>
  createMetricsLoader(source)(f, periods);
const config = (
  unitKey: string,
  capabilities: { pet?: boolean; linac?: boolean },
) =>
  ({
    unitKey,
    page: "command-center",
    targets: {},
    statusBands: {},
    capabilities: {
      pet: { value: capabilities.pet ?? null },
      linac: { value: capabilities.linac ?? null },
    },
  }) as unknown as EffectiveConfiguration;

describe("All units reads pooled data (item 2)", () => {
  it("pools counts into ratios rather than showing the first unit or averaging", async () => {
    const p = buildPayload(
      await load(),
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(p.scope.homeUnit).toBe("All units");
    expect(p.db.compliance.billed).toBe(1010);
    expect(p.db.compliance.captured).toBe(905);
    expect(p.db.conversion.cards.admitted).toBe(81);
    // 81/110, not the mean of 80% and 10%.
    expect(p.db.conversion.cards.convPct).toBeCloseTo((81 / 110) * 100, 6);
    expect(p.cmdKpis.find((c) => c.key === "opip")?.currentValue).toBeCloseTo(
      (81 / 110) * 100,
      2,
    );
    expect(p.db.pipeline.vol).toBe(110);
    expect(p.units["All units"]!.cmdKpis).toEqual(p.cmdKpis);
    // Per-unit entries stay per unit; the scope list holds real units only.
    expect(p.units["Hitech City"]!.ruleInput.advisedN).toBe(100);
    expect(p.scope.units.map((u) => u.name)).toEqual([
      "Hitech City",
      "Nampally",
    ]);
  });
  it("merges one doctor across units by counts and marks a missing unit unavailable, not partial", async () => {
    const result = await load();
    const pooled = poolMetrics(result.units);
    expect(pooled.metrics.U12!.value).toEqual([
      expect.objectContaining({
        doctor: "Synthetic A",
        advised: 110,
        admitted: 81,
        conversionPct: (81 / 110) * 100,
      }),
    ]);
    const missing = {
      ...result,
      units: [
        result.units[0]!,
        { ...result.units[1]!, metrics: {}, facts: {} },
      ],
    };
    const p = buildPayload(missing, filter, profile(), "off", "2026-11-06");
    expect(p.db.compliance.billed).toBeNull();
    expect(p.db.conversion.cards.convPct).toBeNull();
  });
  it("keeps a single selected unit exact and unlabelled as a pool", async () => {
    const one = { ...filter, unitKeys: ["hitech"] };
    const p = buildPayload(
      await load(one),
      one,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(p.scope.homeUnit).toBe("Hitech City");
    expect(p.db.compliance.billed).toBe(1000);
    expect(Object.keys(p.units)).toEqual(["Hitech City"]);
  });
  it("survives the page projection for every role that sees it", async () => {
    const p = buildPagePayload(
      await load(),
      filter,
      profile("unit-user", ["compliance"]),
      "off",
      "2026-11-06",
    );
    expect(p.db.compliance.billed).toBe(1010);
    expect(p.units["All units"]).toBeDefined();
  });
});

describe("the PRD's ten KPI cards (item 3)", () => {
  it("returns exactly ten in PRD order with the Base in the labels", async () => {
    const one = { ...filter, unitKeys: ["hitech"] };
    const p = buildPayload(
      await load(one),
      one,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(p.cmdKpis.map((c) => c.key)).toEqual([
      "compliance",
      "advrate",
      "opip",
      "opp",
      "linac",
      "pet",
      "ct",
      "mri",
      "pharm",
      "lab",
    ]);
    expect(p.cmdKpis.find((c) => c.key === "opip")?.label).toBe(
      "Advised to IP %",
    );
  });
  it("keeps OPP and LINAC explicit without their read: no value, no zero, a stated reason", async () => {
    const one = { ...filter, unitKeys: ["hitech"] };
    const p = buildPagePayload(
      await load(one),
      one,
      profile("unit-head", ["command-center"]),
      "off",
      "2026-11-06",
    );
    for (const key of ["opp", "linac"]) {
      const card = p.cmdKpis.find((c) => c.key === key)!;
      expect(card.currentValue).toBeNull();
      expect(card.status).not.toBe("available");
      expect(card.reason).toMatch(/OPP, LINAC and USG|LINAC|not available/i);
      expect(card.series.every((v) => v === null)).toBe(true);
    }
  });
  it("reads Lab from its source fact for one unit and pools its counts", async () => {
    const one = { ...filter, unitKeys: ["hitech"] };
    const single = buildPayload(
      await load(one),
      one,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(single.cmdKpis.find((c) => c.key === "lab")?.currentValue).toBe(50);
    const pooled = buildPayload(
      await load(),
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    const lab = pooled.cmdKpis.find((c) => c.key === "lab")!;
    // Pooled from counts, as every other rate: never an average of unit percentages.
    const units = (await load()).units;
    const n = units.reduce((a, u) => a + Number(u.facts.labNumerator), 0);
    const d = units.reduce((a, u) => a + Number(u.facts.labDenominator), 0);
    expect(d).toBeGreaterThan(0);
    expect(lab.currentValue).toBeCloseTo((n / d) * 100, 8);
    expect(lab).toMatchObject({ numerator: n, denominator: d });
    // One unit with no counts leaves no total, as for PET, CT and MRI.
    const gap = await load();
    gap.units[1]!.facts.labNumerator = null;
    gap.units[1]!.facts.labDenominator = null;
    gap.units[1]!.facts.labPct = null;
    expect(
      buildPayload(gap, filter, profile(), "off", "2026-11-06").cmdKpis.find(
        (c) => c.key === "lab",
      )!.currentValue,
    ).toBeNull();
  });
  it("shows PET only where configured and pools only PET-enabled units", async () => {
    const result = await load();
    const none = buildPayload(result, filter, profile(), "off", "2026-11-06");
    expect(none.scope.units.flatMap((u) => u.services)).toEqual([]);
    expect(none.advised.services.map((s) => s.id)).not.toContain("pet");
    expect(none.cmdKpis.find((c) => c.key === "pet")?.currentValue).toBeNull();
    const one = buildPayload(result, filter, profile(), "off", "2026-11-06", [
      config("hitech", { pet: true }),
      config("nampally", { pet: false }),
    ]);
    expect(one.scope.units[0]!.services).toEqual(["PET-CT"]);
    expect(one.scope.units[1]!.services).toEqual([]);
    expect(one.advised.services.map((s) => s.id)).toContain("pet");
    // Hitech alone (80/100), not diluted by a unit without PET (81/110).
    expect(one.cmdKpis.find((c) => c.key === "pet")?.currentValue).toBe(80);
    expect(
      one.scopes.Group!.cmdKpis.find((c) => c.key === "pet")?.currentValue,
    ).toBe(80);
  });
});

describe("pages are no longer blocked (item 4)", () => {
  it("does not mark SLM, Reports or Advised unavailable, and fills SLM from the engine", async () => {
    const p = buildPagePayload(
      await load(),
      filter,
      profile("unit-user", ["slm", "reports", "advised"]),
      "off",
      "2026-11-06",
    );
    for (const key of ["slm", "reports", "advised"])
      expect(p.meta.unavailable).not.toHaveProperty(key);
    expect(p.meta.sourceStatus).toBe("partial");
    expect(p.db.slm.cards).toMatchObject({
      captured: 905,
      advised: 110,
      won: 81,
      lost: 7,
      pipe: 110,
    });
    expect(p.db.slm.cards.wonPct).toBeCloseTo((81 / 110) * 100, 6);
    // Owner decision 2026-11-07: open leads as on today over the window's advised, as v21.
    expect(p.db.slm.cards.pipePct).toBeCloseTo((110 / 110) * 100, 6);
    // Call coverage has no validated source: stated, not zero.
    expect(p.meta.unavailable).toHaveProperty("slmCallCoverage");
    expect(p.db.slm.callCoverage.done.every((v) => v === null)).toBe(true);
  });
  it("derives the moved-hospital count from the lost reasons, and null when they are missing", async () => {
    const one = { ...filter, unitKeys: ["hitech"] };
    const result = await load(one);
    const p = buildPayload(result, one, profile(), "off", "2026-11-06");
    expect(p.db.conversion.moveHospital.vol).toBe(5);
    const without = buildPayload(
      {
        ...result,
        units: [
          {
            ...result.units[0]!,
            metrics: {
              ...result.units[0]!.metrics,
              U11: { value: null, status: "unavailable" },
            },
          },
        ],
      },
      one,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(without.db.conversion.moveHospital.vol).toBeNull();
  });
});
