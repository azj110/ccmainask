import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

function engine() {
  const context = createContext({});
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-rules.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  return context.OCTARules;
}

it.each(["group", "unit", "unit-opt-out"])(
  "keeps %s approved-only group evaluations clear of illustrative defaults",
  (mode) => {
    const rules = engine();
    const cfg = { approvedOnly: true, COMPLIANCE_TARGET: 0.9 };
    const units = [
      {
        name: "Below",
        data: { billed: 100, captured: 80 },
        cfg:
          mode === "unit"
            ? cfg
            : mode === "group"
              ? {}
              : { approvedOnly: false },
      },
      {
        name: "Unset",
        data: { billed: 100, captured: 80 },
        cfg: { COMPLIANCE_TARGET: null },
      },
    ];
    // A unit must not downgrade the enclosing approved-only evaluation.
    const result = rules.evaluateGroup(units, mode === "unit" ? {} : cfg);
    expect(result.config).not.toHaveProperty("ADVISED_NORM_LOW");
    expect(result.groupFired).toEqual([]);
    expect(result.aggregates).toEqual({});
    expect(result.units.map((u: { score: unknown }) => u.score)).toEqual([
      null,
      null,
    ]);
    expect(result.priorities).toHaveLength(1);
    expect(result.priorities[0]).toMatchObject({
      unit: "Below",
      family: "compliance",
      severity: "AMBER",
    });
    expect(result.priorities[0]).not.toHaveProperty("atRiskL");
    expect(result.units[1].out.fired).toEqual([]);
    expect(result.units[1].out.states.compliance.band).toBe("UNAVAILABLE");
    expect(
      result.units.every(
        (u: { out: { version: string } }) =>
          u.out.version === "approved-targets",
      ),
    ).toBe(true);
  },
);

it.each([
  { billed: 100, captured: -1 },
  { billed: 100, captured: 101 },
  { billed: 0, captured: 0 },
  { billed: -1, captured: 0 },
  { billed: 100, captured: null },
  { billed: 100, captured: Infinity },
  { billed: Number.MIN_VALUE, captured: Number.MAX_VALUE },
  {},
])("suppresses invalid compliance counts: %j", (data) => {
  const result = engine().evaluate(data, {
    approvedOnly: true,
    COMPLIANCE_TARGET: 0.9,
  });
  expect(result.states.compliance.band).toBe("UNAVAILABLE");
  expect(result.fired).toEqual([]);
  expect(result.priorities).toEqual([]);
  expect(result.metrics.compliancePct).toBeNull();
});

it.each([
  [undefined, "UNAVAILABLE"],
  [null, "UNAVAILABLE"],
  ["0.9", "UNAVAILABLE"],
  [90, "UNAVAILABLE"],
  [-0.1, "UNAVAILABLE"],
  [NaN, "UNAVAILABLE"],
  [Infinity, "UNAVAILABLE"],
  [0, "OK"],
  [0.4, "OK"],
  [0.5, "WARN"],
  [1, "WARN"],
])("uses only the supplied approved target %s", (target, band) => {
  const rules = engine();
  // Fail if any illustrative threshold, risk weight or queue cap is read.
  for (const key of Object.keys(rules.DEFAULT_CONFIG)) {
    Object.defineProperty(rules.DEFAULT_CONFIG, key, {
      get() {
        throw new Error(`Unapproved default read: ${key}`);
      },
    });
  }
  const config = { approvedOnly: true, COMPLIANCE_TARGET: target };
  const data = { billed: 100, captured: 40 };
  const result = rules.evaluate(data, config);
  expect(result.states.compliance.band).toBe(band);
  expect(result.fired).toHaveLength(band === "UNAVAILABLE" ? 0 : 1);
  expect(result.priorities).toHaveLength(band === "WARN" ? 1 : 0);
  if (band === "WARN") expect(result.priorities[0].severity).toBe("AMBER");
  expect(result.confirmations).toEqual([]);
  expect(result.config).toEqual(config);
  const group = rules.evaluateGroup([{ name: "Unit", data }], config);
  expect(group.priorities).toHaveLength(result.priorities.length);
  expect(group.units[0].score).toBeNull();
  expect(group.groupFired).toEqual([]);
});

it("leaves an empty approved-only group unavailable without default targets", () => {
  const result = engine().evaluateGroup([], { approvedOnly: true });
  expect(result.units).toEqual([]);
  expect(result.aggregates).toEqual({});
  expect(result.groupFired).toEqual([]);
  expect(result.priorities).toEqual([]);
  expect(result.config).toEqual({
    approvedOnly: true,
    COMPLIANCE_TARGET: undefined,
  });
});

it("does not promote unapproved sibling or global targets when one unit enables approved-only mode", () => {
  const rules = engine();
  const units = [
    {
      name: "Approved",
      data: { billed: 100, captured: 80 },
      cfg: { approvedOnly: true, COMPLIANCE_TARGET: 0.9 },
    },
    {
      name: "Reference",
      data: { billed: 100, captured: 80 },
      cfg: { COMPLIANCE_TARGET: 0.95 },
    },
  ];
  const result = rules.evaluateGroup(units, { COMPLIANCE_TARGET: 0.99 });
  expect(result.units[0].out.states.compliance.band).toBe("WARN");
  expect(result.units[1].out.states.compliance.band).toBe("UNAVAILABLE");
  expect(result.priorities.map((p: { unit: string }) => p.unit)).toEqual([
    "Approved",
  ]);
  // An unapproved numeric override cannot replace an approved enclosing target.
  units[1].cfg.COMPLIANCE_TARGET = 0.7;
  const enclosing = rules.evaluateGroup(units, {
    approvedOnly: true,
    COMPLIANCE_TARGET: 0.9,
  });
  expect(enclosing.units[1].out.states.compliance.band).toBe("WARN");
});
