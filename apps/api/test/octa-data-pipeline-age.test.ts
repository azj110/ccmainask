import { describe, expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { buildPayload } from "../src/octa/data/payload.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
  doctor: "Doctor A",
};
const profile = { unitKeys: filter.unitKeys, role: "admin" } as Parameters<
  typeof buildPayload
>[2];

describe("current pipeline average lead age", () => {
  it("aggregates calendar-day age over the shared scoped snapshot and maps every summary consumer", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const result = await createMetricsLoader(async (sql, params) => {
      queries.push({ sql, params });
      // Synthetic aggregate, NOT Redshift/PBI execution evidence.
      return [
        {
          pipeline: 2,
          pipeline_avg_age: "7.5",
          unpriced: 0,
          pipeline_value_l: 2,
        },
      ];
    })(filter);
    expect(queries[0].sql).toContain(
      "AVG((current_date-cons_date::date)::float) FROM p) pipeline_avg_age",
    );
    const snapshot = queries[0].sql.split("p AS (")[1].split("price_doc AS")[0];
    expect(snapshot).toContain("cons_date::date > current_date-90");
    expect(snapshot).toContain("cons_date::date <= current_date");
    expect(snapshot).toContain("doctor=$9");
    expect(snapshot).not.toMatch(/\$[12]::date/);
    expect(queries[0].params[8]).toBe("Doctor A");
    expect(result.units[0].facts.pipelineAvgAge).toBe(7.5);
    for (const id of ["C6", "U7", "D4"])
      expect(result.units[0].metrics[id].value).toMatchObject({ avgAge: 7.5 });
    const p = buildPayload(result, filter, profile, "MoM", "2026-11-02");
    expect(p.db.pipeline.avgAge).toBe(7.5);
    expect(p.db.pipeline.slmTotal.avgAge).toBe(7.5);
  });

  it.each([null, undefined, "", "bad", "Infinity"])(
    "preserves missing/empty age %s rather than manufacturing zero",
    async (age) => {
      const result = await createMetricsLoader(async () => [
        { pipeline: 0, pipeline_avg_age: age },
      ])(filter);
      expect(result.units[0].facts.pipelineAvgAge).toBeNull();
      const p = buildPayload(result, filter, profile, "MoM", "2026-11-02");
      expect(p.db.pipeline.avgAge).toBeNull();
      expect(p.db.pipeline.slmTotal.avgAge).toBeNull();
    },
  );

  it("retains a genuine same-day zero and fails closed for unsupported payor or source failure", async () => {
    const load = createMetricsLoader(async () => [
      { pipeline: 1, pipeline_avg_age: 0 },
    ]);
    expect((await load(filter)).units[0].facts.pipelineAvgAge).toBe(0);
    expect(
      (await load({ ...filter, payor: "CTI" })).units[0].facts.pipelineAvgAge,
    ).toBeNull();
    const failed = await createMetricsLoader(async () => {
      throw new Error("unavailable");
    })(filter);
    expect(failed.units[0].facts.pipelineAvgAge).toBeNull();
  });
});
