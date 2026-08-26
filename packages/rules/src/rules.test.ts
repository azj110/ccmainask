import { describe, expect, it } from "vitest";
import {
  evaluateTarget,
  eligibleAggregationUnits,
  evaluateQuality,
  visibleServiceCapability,
} from "./index.js";

describe("foundational rules", () => {
  it("treats null target as not configured instead of zero", () => {
    expect(evaluateTarget({ actual: 3, target: null })).toEqual({
      configured: false,
      status: "not_configured",
    });
  });

  it("shows service capability only through eligible units", () => {
    const units = [
      { unitId: "u1", serviceEnabled: true, eligible: true },
      { unitId: "u2", serviceEnabled: false, eligible: false },
    ];

    expect(visibleServiceCapability("unit", [units[0]])).toBe(true);
    expect(visibleServiceCapability("unit", [units[1]])).toBe(false);
    expect(visibleServiceCapability("cluster", units)).toBe(true);
    expect(eligibleAggregationUnits(units)).toEqual(["u1"]);
  });

  it("suppresses judgement for missing feed and small denominators", () => {
    expect(evaluateQuality({ feedAvailable: false, denominator: 100 })).toEqual(
      {
        status: "unavailable",
        suppressJudgement: true,
        reason: "missing_feed",
      },
    );
    expect(evaluateQuality({ feedAvailable: true, denominator: 19 })).toEqual({
      status: "partial",
      suppressJudgement: true,
      reason: "denominator_below_20",
    });
  });
});
