import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const context = createContext({});
runInContext(
  readFileSync(
    new URL("../../web/public/octa/octa-rules.js", import.meta.url),
    "utf8",
  ),
  context,
);
const rules = context.OCTARules;
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
    "utf8",
  ),
);
const base = Object.values(fixture.units)[0] as {
  ruleInput: Record<string, unknown>;
};
const input = (overrides: Record<string, unknown> = {}) => ({
  ...base.ruleInput,
  pipelineOpenN: 100,
  // Day 14 is stale but shares the first bucket with fresh leads.
  ageBuckets: [
    ["0–14 days", 70],
    ["15–30 days", 10],
    ["31–60 days", 10],
    ["61–89 days", 10],
  ],
  staleN: 40,
  over1moN: 20,
  ...overrides,
});

it("uses explicit stale and over-30 counts, never label-derived totals", () => {
  const result = rules.evaluate(input());
  expect(result.metrics).toMatchObject({
    staleN: 40,
    staleShare: 0.4,
    over1moN: 20,
  });
  expect(result.states.stale.band).toBe("CRITICAL");
  expect(
    rules.evaluate(
      input({
        ageBuckets: [
          ["14 d – 1 mo", 999],
          ["> 1 month", 999],
        ],
      }),
    ).metrics,
  ).toMatchObject({ staleN: 40, staleShare: 0.4, over1moN: 20 });
});

it.each([null, undefined, NaN, Infinity])(
  "does not infer freshness from missing stale count %s",
  (staleN) => {
    const result = rules.evaluate(input({ staleN }));
    expect(result.metrics.staleN).toBeNull();
    expect(result.metrics.staleShare).toBeNull();
    expect(result.states.stale).toMatchObject({
      band: "MISSING",
      data: "MISSING",
    });
    expect(
      result.fired.find((r: { family: string }) => r.family === "stale")
        .severity,
    ).toBe("DQ");
  },
);

it("preserves observed zeros, unavailable over-30 and zero-denominator ratios", () => {
  expect(
    rules.evaluate(input({ staleN: 0, over1moN: 0 })).metrics,
  ).toMatchObject({ staleN: 0, staleShare: 0, over1moN: 0 });
  const missing = rules.evaluate(input({ over1moN: null }));
  expect(missing.metrics.over1moN).toBeNull();
  expect(
    missing.fired.find((r: { family: string }) => r.family === "stale").detail,
  ).toContain("Not available");
  for (const pipelineOpenN of [0, null, undefined, NaN, Infinity]) {
    expect(
      rules.evaluate(input({ staleN: 0, pipelineOpenN })).states.stale.band,
    ).toBe("MISSING");
  }
});

it("adapts home aggregates directly without recovering stale from the first age bucket", () => {
  const db = structuredClone(fixture.db);
  db.pipeline.stale = { count: 40, over1mo: 20, pct: 40 };
  expect(rules.fromDashboardDB(db)).toMatchObject({ staleN: 40, over1moN: 20 });
  db.pipeline.stale = { count: null, over1mo: null, pct: null };
  expect(rules.fromDashboardDB(db)).toMatchObject({
    staleN: null,
    over1moN: null,
  });
});

it("does not silently sum a missing unit stale count as zero", () => {
  const result = rules.evaluateGroup([
    { name: "Observed", data: input() },
    { name: "Unavailable", data: input({ staleN: null }) },
  ]);
  expect(result.aggregates.staleN).toBeNull();
  expect(result.aggregates.staleShare).toBeNull();
  expect(
    rules.evaluateGroup([{ name: "Zero", data: input({ staleN: 0 }) }])
      .aggregates,
  ).toMatchObject({ staleN: 0, staleShare: 0 });
});
