import { BILL_PAYOR } from "../src/octa/data/cohort.js";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { UNIT_BY_KEY, UNITS } from "../src/octa/units.js";
import {
  createMetricsLoader as billedLoader,
  METRIC_IDS,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const aggregate = {
  billed: 100,
  captured: 80,
  // Billed rows with a capture on the recon key: compliance's numerator (owner, 2026-12-01).
  capture_matched: 70,
  advised: 40,
  admitted: 30,
  his_adm: 35,
  revenue_l: 12,
  lost: 8,
  aged_out: 3,
  pipeline: 10,
  pipeline_value_l: 7,
  unpriced: 0,
  slms: 2,
  stale: 4,
  surgical: 20,
  medical: 10,
  master_source_rows: 100,
  pet_rows: 3,
  ct_rows: 5,
  mri_rows: 7,
  pet_advised: 10,
  pet_converted: 2,
  ct_advised: 10,
  ct_converted: 3,
  mri_advised: 10,
  mri_converted: 4,
  pharmacy_visits: 90,
  pharmacy_billed: 45,
  pharmacy_advised: 20,
  pharmacy_converted: 10,
};
describe("OCTA metric engine", () => {
  it("matches the authoritative ledger and returns all eleven unit shells without fabricating missing feeds", async () => {
    const csv = readFileSync(
      new URL("../../../docs/product_truth/metric_spec.csv", import.meta.url),
      "utf8",
    ).replace(/^\uFEFF/, "");
    const ids = [...csv.matchAll(/^([FGCUDX]\d+),/gm)].map((m) => m[1]);
    expect(METRIC_IDS).toEqual(ids);
    const queries: { sql: string; params: unknown[] }[] = [];
    // Every unit now has a billing feed; Raipur stands in for one that does not, so the no-feed
    // shell stays covered.
    const raipurDef = UNIT_BY_KEY.get("raipur")!;
    const raipurMaster = raipurDef.master;
    raipurDef.master = null;
    const result = await createMetricsLoader(async (sql, params) => {
      queries.push({ sql, params });
      return [{ ...aggregate, conversion_billed: 200 }];
    })({ ...filter, unitKeys: UNITS.map((u) => u.key) }).finally(() => {
      raipurDef.master = raipurMaster;
    });
    expect(result.units.map((u) => u.key)).toEqual(UNITS.map((u) => u.key));
    expect(
      result.units.every((u) => Object.keys(u.metrics).length === 56),
    ).toBe(true);
    const raipur = result.units.find((u) => u.key === "raipur")!;
    expect(raipur.metrics.G3).toMatchObject({
      value: null,
      status: "no-source",
    });
    expect(raipur.metrics.C8.value).toBe(12); // Revenue is captured-lead, NOT master.
    expect(
      queries
        .filter((q) => q.sql.includes("care.master"))
        .every(
          (q) =>
            !q.params.includes(UNITS.find((u) => u.key === "raipur")!.captured),
        ),
    ).toBe(true);
    const banjara = result.units.find((u) => u.key === "banjara")!;
    expect(banjara.facts.billed).toBe(100);
    expect(banjara.facts.conversionBilled).toBe(200);
    const copc = result.units.find((u) => u.key === "copc")!;
    expect(copc.metrics.G1).toMatchObject({ value: null, status: "rolled-up" });
    expect(copc.facts.billed).toBe(100);
    expect(copc.facts.advised).toBeNull();
    expect(
      queries.find((q) => q.params.includes("banjaraip"))?.params,
    ).toContain("banjaracopc");
  });
  it("never widens an authorized unit selection for a rollup", async () => {
    const params: unknown[][] = [];
    const result = await createMetricsLoader(async (_, p) => {
      params.push(p);
      return [aggregate];
    })({ ...filter, unitKeys: ["banjara"] });
    expect(params.flat()).not.toContain("banjaracopc");
    expect(result.units[0].metrics.G1.status).toBe("rolled-up");
  });
  it("rejects malformed filters before touching a source", async () => {
    let calls = 0;
    const load = createMetricsLoader(async () => {
      calls++;
      return [];
    });
    for (const change of [
      { from: "2026-02-30" },
      { from: "bad" },
      { to: "2025-01-01" },
      { unitKeys: [] },
      { unitKeys: ["unknown"] },
      { unitKeys: ["hitech", "hitech"] },
      { doctor: "" },
      { base: "bogus" },
      { payor: "bogus" },
      { casemix: "bogus" },
    ]) {
      await expect(
        load({ ...filter, ...change } as DataFilter),
      ).rejects.toThrow(/Invalid/);
    }
    expect(calls).toBe(0);
  });
  it("binds doctor input as a value and leaves pipeline independent of report dates", async () => {
    const doctor = "x'; DROP TABLE care.doc; --";
    const queries: { sql: string; params: unknown[] }[] = [];
    await createMetricsLoader(async (sql, params) => {
      queries.push({ sql, params });
      return [aggregate];
    })({ ...filter, doctor });
    expect(queries.every((q) => !q.sql.includes(doctor))).toBe(true);
    expect(
      queries
        .filter((q) => !q.sql.includes("label_profile"))
        .every((q) => q.params.includes(doctor)),
    ).toBe(true);
    const sql = queries.find((q) => q.sql.includes("scan AS"))!.sql;
    // The open range joins no window, so report dates cannot reach the pipeline.
    const open = sql.split("'open'::varchar")[1].split("scan AS")[0];
    expect(open).not.toContain("windows");
    expect(sql).toContain("kind='open' AND cons_date::date > current_date-90");
    expect(sql).toContain("rank_in_concat=1");
    expect(sql).toContain("'purnika','sachin'");
    expect(sql).toContain("admission_rev");
  });
  it("preserves zero-denominator, missing source, and partial-price distinctions", async () => {
    const zero = (
      await createMetricsLoader(async () => [
        { ...aggregate, billed: 0, advised: 0, unpriced: 2 },
      ])(filter)
    ).units[0];
    expect(zero.metrics.G1).toMatchObject({ value: null, status: "no-data" });
    expect(zero.metrics.C6.status).toBe("partial");
    expect(zero.facts.pipelineValueL).toBe(7);
    expect(zero.facts.unpriced).toBe(2);
    const missing = (await createMetricsLoader(async () => [{}])(filter))
      .units[0];
    expect(missing.metrics.G1.value).toBeNull();
    expect(missing.facts.billed).toBeNull();
    const fail = (
      await createMetricsLoader(async () => {
        throw new Error("secret patient data");
      })(filter)
    ).units[0];
    expect(fail.metrics.C3.status).toBe("unavailable");
    expect(JSON.stringify(fail)).not.toContain("secret patient");
  });
  it("filters payor at the source and does not pretend case-mix denominators were filtered", async () => {
    const statements: string[] = [];
    const payor = await createMetricsLoader(async (sql) => {
      statements.push(sql);
      return [aggregate];
    })({ ...filter, payor: "CTI" });
    expect(payor.units[0].metrics.G1.value).toBe(75);
    const text = statements.join("\n");
    for (const leg of [
      "o.comptype",
      BILL_PAYOR,
      "ct.t",
      'm."company type"',
    ].slice(0, 3))
      expect(text).toContain(leg);
    const lead = (
      await createMetricsLoader(async () => [aggregate])({
        ...filter,
        casemix: "Surgical",
      })
    ).units[0];
    expect(lead.metrics.G1.value).toBe(75);
    expect(lead.metrics.C2.value).toBeNull();
    expect(lead.facts.billed).toBeNull();
    const op = (
      await createMetricsLoader(async () => [aggregate])({
        ...filter,
        casemix: "Surgical",
        base: "op",
      })
    ).units[0];
    expect(op.metrics.G3.value).toBeNull();
  });
  it("uses bill rows for imaging and visit-pair windows for pharmacy", async () => {
    const op = (
      await createMetricsLoader(async () => [aggregate])({
        ...filter,
        base: "op",
      })
    ).units[0];
    expect(op.metrics.G3.value).toBe(3);
    expect(op.metrics.G4.value).toBe(5);
    expect(op.metrics.G5.value).toBe(7);
    expect(op.metrics.G6.value).toBe(50);
    // K20 on the OP base: HIS admissions over OPD billed (35 / 100); K21 (X4) has no headline facts here.
    expect(op.metrics.G1).toMatchObject({
      value: 35,
      numerator: 35,
      denominator: 100,
    });
    expect(op.metrics.X4.value).toBeNull();
    const advised = (await createMetricsLoader(async () => [aggregate])(filter))
      .units[0];
    expect(advised.metrics.G3.value).toBe(20);
    expect(advised.metrics.G6.value).toBe(50);
  });
  it("returns grouped department/doctor aggregates instead of a misleading scalar matrix", async () => {
    const result = await createMetricsLoader(async (sql) =>
      sql.includes("scan AS")
        ? [
            {
              ...aggregate,
              department: "Cardiology",
              doctor: "Doctor A",
              bi_department: "Cardiology",
              bi_doctor: "Doctor A",
              captured: 80,
              matrix_advised: 40,
              matrix_admitted: 30,
              matrix_lost: 8,
            },
          ]
        : [aggregate],
    )(filter);
    expect(result.units[0].metrics.U12).toMatchObject({
      status: "available",
      value: [
        {
          department: "Cardiology",
          doctor: "Doctor A",
          captured: 80,
          advised: 40,
          admitted: 30,
          lost: 8,
          conversionPct: 75,
        },
      ],
    });
  });
  it("builds pooled cluster leagues and unit comparisons from authorized aggregates", async () => {
    const result = await createMetricsLoader(async () =>
      ["hitech", "raipur"].map((unit_key) => ({
        ...aggregate,
        unit_key,
        advised: unit_key === "hitech" ? 40 : 60,
        admitted: 30,
      })),
    )({ ...filter, unitKeys: ["hitech", "raipur"] });
    expect(result.units[0].metrics.G7).toMatchObject({
      status: "available",
      value: [
        { cluster: "hyderabad", rank: 1, conversionPct: 75 },
        { cluster: "outside-hyderabad", rank: 2, conversionPct: 50 },
      ],
    });
    expect(result.units[0].metrics.C10).toMatchObject({
      status: "available",
      value: [
        { key: "hitech", conversionPct: 75 },
        { key: "raipur", conversionPct: 50 },
      ],
    });
  });
  it("does not label malformed reason rows as available and isolates service failure", async () => {
    const result = await createMetricsLoader(async (sql) => {
      if (sql.includes("care.master"))
        throw new Error("sensitive database message");
      return [{ ...aggregate, reason: 7, lost_reason_rows: 1 }];
    })(filter);
    const u = result.units[0];
    expect(u.metrics.U11).toMatchObject({ value: null, status: "unavailable" });
    expect(u.metrics.G3).toMatchObject({ value: null, status: "unavailable" });
    expect(u.metrics.C8.value).toBe(12);
    expect(JSON.stringify(result)).not.toContain("sensitive");
  });
  it("preserves every ledger ID and computes numeric facts and safe rates from aggregates", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const load = createMetricsLoader(async (sql, params) => {
      queries.push({ sql, params });
      return [aggregate];
    });
    const result = await load(filter);
    expect(METRIC_IDS).toHaveLength(56);
    expect(Object.keys(result.units[0].metrics)).toEqual(METRIC_IDS);
    expect(result.units[0].metrics.G1).toEqual({
      value: 75,
      status: "available",
      numerator: 30,
      denominator: 40,
    });
    // Compliance = matched ÷ billed = 70 / 100, not captured ÷ billed (80 / 100).
    expect(result.units[0].metrics.C4).toMatchObject({
      value: 70,
      numerator: 70,
      denominator: 100,
    });
    expect(result.units[0].metrics.C8.value).toBe(12);
    expect(result.units[0].facts).toMatchObject({
      billed: 100,
      captured: 80,
      advised: 40,
      admitted: 30,
      hisAdm: 35,
      revenueL: 12,
      pipeline: 10,
      pipelineValueL: 7,
      lost: 8,
      agedOut: 3,
    });
    expect(queries.length).toBeGreaterThan(0);
    expect(
      queries
        .filter((q) => !q.sql.includes("label_profile"))
        .every(
          (q) => q.params.includes(filter.from) && q.params.includes(filter.to),
        ),
    ).toBe(true);
    expect(queries.every((q) => !q.sql.includes(filter.from))).toBe(true);
  });
  it("shows no revenue, not ₹0, while converted leads have none billed yet", async () => {
    const pending = await createMetricsLoader(async () => [
      { ...aggregate, revenue_l: 0, revenue_converted: 30, revenue_known: 0 },
    ])(filter);
    expect(pending.units[0].facts.revenueL).toBeNull();
    expect(pending.units[0].metrics.C8.value ?? null).toBeNull();
    // Some revenue landed: the figure stands, partial as it is.
    const partial = await createMetricsLoader(async () => [
      { ...aggregate, revenue_l: 12, revenue_converted: 30, revenue_known: 20 },
    ])(filter);
    expect(partial.units[0].facts.revenueL).toBe(12);
  });
  it("uses HIS admissions for admission volume, not converted advised leads", async () => {
    const result = await createMetricsLoader(async () => [aggregate])(filter);
    expect(result.units[0].metrics.C2.value).toBe(35);
  });
  it("uses scalar binds compatible with Redshift and binds every supplied parameter", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    await createMetricsLoader(async (sql, params) => {
      queries.push({ sql, params });
      return [aggregate];
    })(filter);
    for (const { sql, params } of queries) {
      expect(sql).not.toMatch(/ANY\s*\(/i);
      const used = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      expect(Math.max(...used)).toBe(params.length);
      expect(new Set(used).size).toBe(params.length);
      expect(params.every((p) => !Array.isArray(p))).toBe(true);
    }
  });
});
