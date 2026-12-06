import { describe, expect, it } from "vitest";
import { PLANTED, synthetic } from "../../scripts/action-mcp/synthetic.js";
import { asOfDay, unitDayStatus } from "./reference-tools.js";

describe("reference feed threshold on the synthetic data", () => {
  it("finds exactly the planted missing feed day in all 90 days of both units", () => {
    const data = synthetic();
    const incomplete: string[] = [];
    for (const unit of data.units)
      for (const day of data.days)
        if (!unitDayStatus(data, unit.unitKey, day, "t").complete)
          incomplete.push(`${unit.unitKey}/${day}`);
    expect(incomplete).toEqual([
      `${PLANTED.missingFeedDay.unitKey}/${PLANTED.missingFeedDay.day}`,
    ]);
  });

  it("has no baseline (floor null) in the first four weeks", () => {
    const data = synthetic();
    const s = unitDayStatus(data, "syn-north", data.days[0]!, "t");
    expect(s.feeds.opd.floor).toBeNull();
  });

  it("reads 'yesterday' in IST", () => {
    expect(asOfDay(new Date("2026-12-01T04:30:00Z"))).toBe("2026-11-30");
    expect(asOfDay(new Date("2026-11-30T19:00:00Z"))).toBe("2026-11-30");
  });
});
