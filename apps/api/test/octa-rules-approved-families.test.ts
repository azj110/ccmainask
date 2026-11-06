import { describe, expect, it } from "vitest";
import { rulesEngine } from "./octa-interactions-harness.js";

type Rule = {
  family: string;
  severity: string;
  headline: string;
  detail: string;
  ruleId: string;
};

const data = {
  billed: 1000,
  captured: 700,
  advisedN: 40,
  trackedAdmits: 10,
  hisAdmits: 60,
  convPct: 0.25,
  opipWithER: 0.05,
  pipelineOpenN: 200,
  pipelineValueL: 300,
  pipelineWindowN: 50,
  staleN: 120,
  over1moN: 30,
  estimateYes: 10,
  challenges: [
    ["No decision yet", 80],
    ["Surgery date set", 20],
  ],
  pockets: [],
  deptConv: [],
  reconCapNotBilled: { n: 5, valueL: 2 },
  reconBilledNotCap: { n: 900 },
  overCaptureRows: [],
  complianceSeries: [80, 75, 70],
  complianceLabels: ["A", "B", "C"],
  advIPSeries: [40, 30, 25],
  lost: { n: 40, valueL: null, byDeptSample: ["X", "X", "Y"] },
  slmReport: [
    { name: "S1", advised: 30, wonPct: 60 },
    { name: "S2", advised: 30, wonPct: 10 },
  ],
  inorganicShare: 0.3,
  fuPerConv: 2,
  neverAttSeriesPct: [10, 20, 30],
  neverAttN: 30,
  neverAttTotal: 100,
  neverAttERShare: 0.1,
  services: { OPP: 0.01, PET: 0.001, CT: 0.001, MRI: 0.001, PHARM: 0.1 },
};
const allTargets = {
  COMPLIANCE_TARGET: 0.9,
  COMPLIANCE_RED: 0.6,
  COMPLIANCE_EXCELLENT: 0.95,
  ADVISED_NORM_LOW: 0.1,
  ADVISED_NORM_HIGH: 0.2,
  CONVM_RED: 0.2,
  CONVM_OK: 0.5,
  CONVM_EXCELLENT: 0.8,
  ATTRIB_RED: 0.2,
  ATTRIB_OK: 0.5,
  ATTRIB_EXCELLENT: 0.8,
  OPIP_BAND_LOW: 0.1,
  OPIP_BAND_HIGH: 0.2,
  STALE_RED: 0.5,
  STALE_WARN: 0.2,
  STALE_EXCELLENT: 0.05,
  EST_RED: 0.1,
  EST_WARN: 0.3,
  EST_EXCELLENT: 0.8,
  ESTIMATE_SLA_H: 48,
  TAG_RED: 0.4,
  TAG_WARN: 0.7,
  TAG_EXCELLENT: 0.9,
  TAGGING_SLA_H: 24,
  ESCALATION_AGE: 14,
  NA_RED: 0.25,
  NA_WARN: 0.1,
  NA_EXCELLENT: 0.02,
  ER_ORIGIN_DOMINANCE: 0.4,
  LEAK_RED_L: 1,
  MISSED_RED_N: 500,
  COACH_RED: 3,
  COACH_WARN: 2,
  COACH_EVEN: 1.2,
  LOSTC_RED: 0.5,
  LOSTC_WARN: 0.3,
  ORG_WARN: 0.5,
  ORG_EXCELLENT: 0.9,
  SVC_TARGET_OPP: 0.05,
  SVC_TARGET_PET: 0.05,
  SVC_TARGET_CT: 0.05,
  SVC_TARGET_MRI: 0.05,
  SVC_TARGET_PHARM: 0.5,
  AVG_REALISATION_L: 1,
};

describe("approved-only rule evaluation across all families", () => {
  it("evaluates every family when every threshold is approved and every input exists", () => {
    const rules = rulesEngine();
    const result = rules.evaluate(data, {
      approvedOnly: true,
      ...allTargets,
    });
    for (const f of rules.FAMILIES) {
      expect(result.states[f.id].band, f.id).not.toMatch(/NEUTRAL|MISSING/);
    }
    expect(result.priorities.length).toBeGreaterThan(1);
    expect(result.priorities.length).toBeLessThanOrEqual(5);
    expect(new Set(result.priorities.map((p: Rule) => p.family)).size).toBe(
      result.priorities.length,
    );
    for (const f of result.fired as Rule[]) {
      expect(f.headline + f.detail, f.family).not.toMatch(
        /NaN|undefined|Infinity|\bnull\b|\{\w+\}/,
      );
    }
  });

  it("ranks red before amber in the queue", () => {
    const { priorities } = rulesEngine().evaluate(data, {
      approvedOnly: true,
      ...allTargets,
    });
    const reds = priorities.map((p: Rule) => p.severity === "RED");
    const firstAmber = reds.indexOf(false);
    if (firstAmber !== -1)
      expect(reds.lastIndexOf(true)).toBeLessThan(firstAmber);
    expect(reds.includes(true)).toBe(true);
  });

  it.each(
    Object.keys(allTargets).filter(
      (k) =>
        ![
          "COMPLIANCE_RED",
          "COMPLIANCE_EXCELLENT",
          "AVG_REALISATION_L",
          "ESCALATION_AGE",
          "ER_ORIGIN_DOMINANCE",
        ].includes(k),
    ),
  )(
    "keeps the family using %s neutral when that one target is missing",
    (missing) => {
      const rules = rulesEngine();
      const overrides: Record<string, unknown> = {
        approvedOnly: true,
        ...allTargets,
      };
      delete overrides[missing];
      const result = rules.evaluate(data, overrides);
      const families = (rules.FAMILIES as { id: string }[]).filter(
        (f) =>
          result.states[f.id].missing?.includes(missing) ||
          (missing === "COMPLIANCE_TARGET" && f.id === "compliance"),
      );
      expect(families.length, missing).toBeGreaterThan(0);
      for (const f of families) {
        expect(result.states[f.id].band).toMatch(/NEUTRAL|UNAVAILABLE/);
        expect(result.fired.some((x: Rule) => x.family === f.id)).toBe(false);
        expect(result.priorities.some((x: Rule) => x.family === f.id)).toBe(
          false,
        );
      }
    },
  );

  it("never reads an illustrative default for any family", () => {
    const rules = rulesEngine();
    for (const key of Object.keys(rules.DEFAULT_CONFIG)) {
      Object.defineProperty(rules.DEFAULT_CONFIG, key, {
        get() {
          throw new Error(`Unapproved default read: ${key}`);
        },
      });
    }
    const result = rules.evaluate(data, { approvedOnly: true, ...allTargets });
    expect(result.fired.length).toBeGreaterThan(0);
  });

  it("is entirely neutral with no approved targets, whatever the data says", () => {
    const rules = rulesEngine();
    const result = rules.evaluate(data, { approvedOnly: true });
    expect(result.fired).toEqual([]);
    expect(result.priorities).toEqual([]);
    for (const f of rules.FAMILIES) {
      if (f.id === "compliance") continue;
      expect(result.states[f.id].band, f.id).toBe("NEUTRAL");
    }
  });

  it("does not fabricate a zero from a null input: it raises data quality instead", () => {
    const result = rulesEngine().evaluate(
      { ...data, estimateYes: null, challenges: [], neverAttN: null },
      { approvedOnly: true, ...allTargets },
    );
    for (const family of ["estimates", "tagging", "neverCalled"]) {
      expect(result.states[family].band).toBe("MISSING");
      expect(result.priorities.some((p: Rule) => p.family === family)).toBe(
        false,
      );
      expect(
        result.fired.find((f: Rule) => f.family === family)?.severity,
      ).toBe("DQ");
    }
  });

  it("does not state empty stale pockets when that feed is absent", () => {
    const { fired } = rulesEngine().evaluate(data, {
      approvedOnly: true,
      ...allTargets,
    });
    const stale = fired.find((f: Rule) => f.family === "stale");
    expect(stale.headline).toBe("60% of pipeline is stale");
    expect(stale.headline + stale.detail).not.toMatch(/pocket|₹|—/);
    expect(stale.detail).toContain("120 of 200");
  });

  it("gives no trend or escalation without an approved trend tolerance", () => {
    const withoutEps = rulesEngine().evaluate(data, {
      approvedOnly: true,
      ...allTargets,
    });
    expect(withoutEps.states.conversion.trend).toBe("NO_HISTORY");
    const withEps = rulesEngine().evaluate(data, {
      approvedOnly: true,
      ...allTargets,
      TREND_EPS: 0.03,
    });
    expect(withEps.states.conversion.trend).toBe("WORSENING");
  });

  it("prices compliance in points, never rupees", () => {
    const { fired } = rulesEngine().evaluate(data, {
      approvedOnly: true,
      ...allTargets,
    });
    const compliance = fired.find((p: Rule) => p.family === "compliance");
    expect(compliance.headline + compliance.detail).not.toContain("₹");
  });

  it("keeps the group view per-unit, score-free and clear of heuristics", () => {
    const rules = rulesEngine();
    const cfg = { approvedOnly: true, ...allTargets };
    const units = ["A", "B", "C"].map((name) => ({ name, data, cfg }));
    const result = rules.evaluateGroup(units, cfg);
    expect(
      result.units.every((u: { score: unknown }) => u.score === null),
    ).toBe(true);
    const ids = result.groupFired.map((g: Rule) => g.ruleId);
    expect(ids).toContain("G-01");
    for (const id of ["G-02", "G-03", "G-05"]) expect(ids).not.toContain(id);
    expect(result.priorities.length).toBeLessThanOrEqual(5);
  });

  it("does not fire the group capture rule when any unit lacks its approved target", () => {
    const rules = rulesEngine();
    const cfg = { approvedOnly: true, ...allTargets };
    const units = ["A", "B", "C", "D"].map((name, i) => ({
      name,
      data,
      cfg: i === 3 ? { approvedOnly: true } : cfg,
    }));
    const result = rules.evaluateGroup(units, {});
    expect(result.groupFired.map((g: Rule) => g.ruleId)).not.toContain("G-01");
  });
});
