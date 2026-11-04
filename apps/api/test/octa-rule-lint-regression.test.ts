import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const source = readFileSync("apps/web/public/octa/octa-rules.js", "utf8");
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function engine(commonjs = false) {
  const context = createContext(
    commonjs ? { module: { exports: {} } } : { self: {} },
  );
  runInContext(source, context);
  return commonjs ? context.module.exports : context.self.OCTARules;
}
const fixture = JSON.parse(
  readFileSync("scripts/octa-mock/fixture.json", "utf8"),
);
const base = (
  Object.values(fixture.units)[0] as { ruleInput: Record<string, unknown> }
).ruleInput;

// Captured from reviewed 17c1fba before the behavior-neutral lint cleanup.
it("preserves family text, all six combos and browser/CommonJS evaluation outputs", () => {
  const browser = engine();
  const commonjs = engine(true);
  const outputs = [];
  const combos = new Set<string>();
  for (let mask = 0; mask < 32; mask++) {
    for (const falling of [false, true]) {
      const data = {
        ...base,
        billed: 1000,
        captured: mask & 1 ? 950 : 400,
        advisedN: mask & 2 ? (mask & 1 ? 130 : 55) : 10,
        trackedAdmits: 60,
        hisAdmits: 120,
        convPct: 0.5,
        complianceSeries: falling ? [95, 90, 80, 60] : [80, 80, 80, 80],
        complianceLabels: ["A", "B", "C", "D"],
        advIPSeries: falling
          ? [80, 70, 60, mask & 4 ? 75 : 20]
          : [60, 60, 60, mask & 4 ? 75 : 20],
        pipelineOpenN: 100,
        staleN: mask & 8 ? 60 : 5,
        over1moN: 3,
        estimateYes: mask & 16 ? 5 : 80,
        challenges: mask & 16 ? [["Not marked", 40]] : [],
        services: { OPP: 0.08, PET: 0.005, CT: 0.04, MRI: 0.025, PHARM: 0.65 },
      };
      const out = browser.evaluate(data);
      expect(JSON.stringify(commonjs.evaluate(data))).toBe(JSON.stringify(out));
      expect(out.metrics.notMarkedN).toBe(mask & 16 ? 40 : 0);
      for (const rule of out.fired)
        if (rule.family === "combo") combos.add(rule.ruleId);
      expect(Object.keys(out.states)).toHaveLength(browser.FAMILIES.length);
      outputs.push(out);
    }
  }
  expect([...combos].sort()).toEqual([
    "X-01",
    "X-02",
    "X-03",
    "X-04",
    "X-05",
    "X-06",
  ]);
  expect(hash(browser.outcomeMatrix())).toBe(
    "18c7c2c8f9f2b7a914162f9c90b6af7e320b08c9e53ee226edca3eac5baa3cd5",
  );
  expect(hash(JSON.stringify(outputs))).toBe(
    "76f7c4fe2c79995fdb35de7dcafd14cc67a326fa087fd6c4c33d97c6c5c81b6e",
  );
  expect(browser.validateCoverage().gaps).toEqual([]);
});
