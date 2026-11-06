import { describe, expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { buildPayload } from "../src/octa/data/payload.js";
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "op",
};
const profile = {
  role: "unit-user",
  unitKeys: ["hitech"],
  patientDetail: false,
  exportAndEmail: false,
  admin: false,
};
const aggregate = {
  billed: 100,
  conversion_billed: 100,
  captured: 80,
  lead_captured: 80,
  headline_billed: 100,
  advised: 40,
  admitted: 30,
  his_adm: 35,
  revenue_l: 12,
  pipeline: 10,
  unpriced: 0,
  pipeline_value_l: 7,
  slms: 2,
  lost: 8,
  stale: 4,
  surgical: 20,
  medical: 10,
};
describe("review regressions", () => {
  it("keeps the doctor advised/captured ratio distinct from OP-based unit advisory and uses canonical card values", async () => {
    const result = await createMetricsLoader(async () => [aggregate])(filter);
    expect(result.units[0].metrics.D3.value).toBe(50);
    expect(result.units[0].metrics.U5.value).toBe(40);
    expect(
      buildPayload(result, filter, profile, "MoM", "2026-11-02").db.conversion
        .cards.advPct,
    ).toBe(40);
  });
  it("uses the same bounded >90-day snapshot cohort in summary and drill", async () => {
    const sql: string[] = [];
    await createMetricsLoader(async (q) => {
      sql.push(q);
      return [aggregate];
    })(filter);
    await createDrillLoader(async (q) => {
      sql.push(q);
      return [];
    })(filter, "pipeline", 1, 10, false);
    const summary = sql.find((q) => q.includes("scan AS"))!;
    const drill = sql.at(-1)!;
    expect(summary).toContain("cons_date::date > current_date-90");
    expect(drill).toContain("cons_date::date > current_date-90");
    expect(drill).toContain("cons_date::date <= current_date");
    // Upper bound of the summary is the open range's end.
    expect(summary).toMatch(/'open'::varchar,\$\d+::date,current_date/);
  });
  it("does not turn a missing billing-period feed into a zero service conversion", async () => {
    const result = await createMetricsLoader(async () => [
      {
        ...aggregate,
        master_source_rows: 0,
        pet_rows: 0,
        ct_rows: 0,
        mri_rows: 0,
      },
    ])(filter);
    expect(result.units[0].metrics.G3.value).toBeNull();
    expect(result.units[0].metrics.G3.status).toBe("no-source");
  });
  it("reports complete source failure without fabricated zeroes and includes every v21 top-level key", async () => {
    const result = await createMetricsLoader(async () => {
      throw new Error("private failure");
    })(filter);
    const p = buildPayload(result, filter, profile, "MoM", "2026-11-02");
    expect(p.meta.sourceStatus).toBe("source_unavailable");
    expect(p.db.compliance.billed).toBeNull();
    expect(p.db.pipeline.fullDetail).toEqual([]);
    expect(Object.keys(p).sort()).toEqual(
      [
        "meta",
        "scope",
        "db",
        "cmdKpis",
        "cmdMom",
        "focus",
        "diag",
        "advised",
        "opp",
        "linac",
        "deptEcon",
        "metricOwners",
        "metricInsights",
        "reports",
        "units",
        "scopes",
        "config",
        "settings",
        "doctor",
      ].sort(),
    );
    expect(JSON.stringify(p)).not.toContain("private failure");
    expect(p.meta.metrics.hitech.G1.status).toBe("source_unavailable");
  });
});
