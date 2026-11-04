import { describe, expect, it } from "vitest";
import {
  buildComplianceDemo,
  buildConversionDemo,
  buildPipelineDemo,
  buildTrendSeries,
  DEMO_TARGETS,
} from "./demo-data.js";

const STATE = { unit: "HITECH", from: "2026-08-01", to: "2026-08-27" };

describe("demo-data", () => {
  it("is deterministic for the same unit and period", () => {
    expect(buildConversionDemo(STATE)).toEqual(buildConversionDemo(STATE));
    expect(buildComplianceDemo(STATE)).toEqual(buildComplianceDemo(STATE));
  });

  it("varies when the unit or period changes", () => {
    expect(buildConversionDemo(STATE).billed).not.toBe(
      buildConversionDemo({ ...STATE, unit: "KOCHI" }).billed,
    );
    expect(buildConversionDemo(STATE).billed).not.toBe(
      buildConversionDemo({ ...STATE, from: "2026-07-01" }).billed,
    );
  });

  it("keeps the conversion funnel internally consistent", () => {
    const demo = buildConversionDemo(STATE);
    expect(demo.captured).toBeLessThanOrEqual(demo.billed);
    expect(demo.advised).toBeLessThanOrEqual(demo.captured);
    expect(demo.converted + demo.lost + demo.pipeline).toBe(demo.advised);
    expect(demo.opp.filledInHouse + demo.opp.filledOutside).toBe(
      demo.opp.rxIssued,
    );
  });

  it("builds six trend points with shares up to 100", () => {
    const points = buildTrendSeries(STATE, "OPD Billed", 10000, false);
    expect(points).toHaveLength(6);
    expect(Math.max(...points.map((point) => point.share))).toBe(100);
  });

  it("provides targets for the overview metric inventory", () => {
    expect(DEMO_TARGETS.U1).toBeTruthy();
    expect(DEMO_TARGETS.U2).toBeTruthy();
    expect(DEMO_TARGETS.U3).toBeTruthy();
  });

  it("keeps pipeline slm rows summing near the headline volume", () => {
    const demo = buildPipelineDemo(STATE);
    const sum = demo.slmRows.reduce((total, row) => total + row.volume, 0);
    expect(Math.abs(sum - demo.volume)).toBeLessThanOrEqual(
      demo.slmRows.length,
    );
  });
});
