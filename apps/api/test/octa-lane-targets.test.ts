import { describe, expect, it } from "vitest";
import type { DataFilter } from "../src/octa/data/engine.js";
import { buildPayload } from "../src/octa/data/payload.js";
import {
  approvedTarget,
  bootApp,
  type Payload,
} from "./octa-interactions-harness.js";

/*
 * "Target not working for some cards, showing no target despite the target being set" (owner, 7 Dec).
 * Live v50: every unit holds approved group targets (Compliance 95%, Advised 9%, Advised to IP 80%,
 * OP to IP 11%), yet the Vizag row is listed under its pair's key "vizag" while the saved settings are
 * its members' ("vizag-healthcity", "vizag-ramnagar"). The approved-target read found nothing for
 * "vizag", so Vizag, Outside Hyderabad and All units read no target on every settings-backed card.
 */
const TARGETS = {
  COMPLIANCE_TARGET: 0.95,
  ADVISED_TARGET: 0.09,
  ADVISED_TO_IP_TARGET: 0.8,
  OPIP_TARGET: 0.11,
};
const targets = (values: Record<string, number> = TARGETS) =>
  Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, approvedTarget(v)]),
  );
const HOME = "Contract test unit";

/** The fixture's unit plus Vizag, listed the way payload.ts lists a combined unit. */
function withVizag(
  p: Payload,
  members: Record<string, Record<string, number>> = {
    "vizag-healthcity": TARGETS,
    "vizag-ramnagar": TARGETS,
  },
  unitKeys: string[] | undefined = ["vizag-healthcity", "vizag-ramnagar"],
) {
  p.scope.units.push({
    name: "Vizag",
    unitId: "vizag",
    ...(unitKeys ? { unitKeys } : {}),
    services: [],
    spoc: "",
    opsHead: "",
  });
  p.scope.clusters[0].units.push("Vizag");
  p.units.Vizag = structuredClone(p.units[HOME]);
  p.config.targetApproved = true;
  p.config.effective = {
    [p.scope.units[0].unitId]: { "command-center": { targets: targets() } },
    ...Object.fromEntries(
      Object.entries(members).map(([key, values]) => [
        key,
        { "command-center": { targets: targets(values) } },
      ]),
    ),
  };
}
const read = (run: (code: string) => unknown, code: string) =>
  JSON.parse(JSON.stringify(run(code) ?? null));

describe("approved targets on a combined unit (Vizag)", () => {
  it("reads Vizag's targets from its two members", () => {
    const { run } = bootApp((p) => withVizag(p));
    expect(read(run, "approvedRuleConfig('Vizag')")).toEqual({
      approvedOnly: true,
      ...TARGETS,
    });
  });

  it("hero cards: Vizag's Advised and OP to IP cards take the approved target", () => {
    const { run } = bootApp((p) => withVizag(p));
    run("ACTIVE_UNIT='Vizag'; BASIS='adv';");
    expect(run("cardTargetFromSettings('advrate')")).toBeCloseTo(9);
    expect(run("cardTargetFromSettings('opip')")).toBeCloseTo(80);
    run("BASIS='op';");
    expect(run("cardTargetFromSettings('opip')")).toBeCloseTo(11);
  });

  it("cluster and group cards: a scope holding Vizag keeps the shared approved target", () => {
    const { run } = bootApp((p) => withVizag(p));
    run("ACTIVE_UNIT='All units'; BASIS='adv';");
    expect(run("cardTargetFromSettings('advrate', P.scope.units)")).toBeCloseTo(
      9,
    );
    expect(run("cardTargetFromSettings('opip', P.scope.units)")).toBeCloseTo(
      80,
    );
    expect(read(run, "approvedRuleConfig('', P.scope.units)")).toEqual({
      approvedOnly: true,
      ...TARGETS,
    });
  });

  it("Compliance / Conversion funnel stages read Vizag's approved targets", () => {
    const { run } = bootApp((p) => withVizag(p));
    run("ACTIVE_UNIT='Vizag';");
    expect(run("funnelTarget('COMPLIANCE_TARGET')")).toBeCloseTo(95);
    expect(run("funnelTarget('ADVISED_TARGET')")).toBeCloseTo(9);
    expect(run("funnelTarget('ADVISED_TO_IP_TARGET')")).toBeCloseTo(80);
  });

  it("main KPI table (Overview): approved targets, not the benchmark, for a scope with Vizag", () => {
    const { run } = bootApp((p) => withVizag(p));
    for (const [name, pct] of [
      ["COMPLIANCE_TARGET", 95],
      ["ADVISED_TARGET", 9],
      ["ADVISED_TO_IP_TARGET", 80],
      ["OPIP_TARGET", 11],
    ] as const) {
      const t = read(
        run,
        `ovTarget({ target: '${name}', benchmark: 1 }, P.scope.units)`,
      );
      expect(t.approved).toBe(true);
      expect(t.value).toBeCloseTo(pct);
    }
  });

  it("cluster heat cells and league: Vizag's row has its approved target", () => {
    const { run } = bootApp((p) => withVizag(p));
    expect(run("approvedRuleConfig('Vizag').COMPLIANCE_TARGET")).toBe(0.95);
    expect(run("approvedRuleConfig('Vizag').ADVISED_TO_IP_TARGET")).toBe(0.8);
  });

  it("keeps the rule: members that differ, or one without approval, leave no target", () => {
    const { run } = bootApp((p) =>
      withVizag(p, {
        "vizag-healthcity": TARGETS,
        "vizag-ramnagar": { ...TARGETS, ADVISED_TARGET: 0.1 },
      }),
    );
    const cfg = read(run, "approvedRuleConfig('Vizag')");
    expect(cfg.ADVISED_TARGET).toBeUndefined();
    expect(cfg.COMPLIANCE_TARGET).toBe(0.95);
    const missing = bootApp((p) =>
      withVizag(p, { "vizag-healthcity": TARGETS }),
    );
    expect(
      read(missing.run, "approvedRuleConfig('Vizag')").COMPLIANCE_TARGET,
    ).toBeUndefined();
  });

  it("a member's own unit-scoped value applies as the server resolved it", () => {
    const { run } = bootApp((p) => {
      withVizag(p);
      // normalizeConfiguration already chose unit over cluster over group; equal on both members.
      for (const key of ["vizag-healthcity", "vizag-ramnagar"])
        p.config.effective[key]["command-center"].targets.COMPLIANCE_TARGET = {
          ...approvedTarget(0.9),
          scope: key,
        };
    });
    expect(run("approvedRuleConfig('Vizag').COMPLIANCE_TARGET")).toBe(0.9);
  });
});

describe("approved targets for a viewer without the Command Center page", () => {
  // payload.ts projects configuration only for the viewer's pages; each page carries its own targets.
  const pagesOnly = (p: Payload) => {
    p.config.targetApproved = true;
    p.config.effective = {
      [p.scope.units[0].unitId]: {
        compliance: {
          targets: targets({ COMPLIANCE_TARGET: 0.95 }),
        },
        conversion: {
          targets: targets({
            ADVISED_TARGET: 0.09,
            ADVISED_TO_IP_TARGET: 0.8,
            OPIP_TARGET: 0.11,
          }),
        },
      },
    };
  };
  it("Compliance and Conversion read their page's approved targets", () => {
    const { run } = bootApp(pagesOnly);
    expect(run("funnelTarget('COMPLIANCE_TARGET')")).toBeCloseTo(95);
    expect(run("funnelTarget('ADVISED_TARGET')")).toBeCloseTo(9);
    expect(run("funnelTarget('ADVISED_TO_IP_TARGET')")).toBeCloseTo(80);
    run("BASIS='adv';");
    expect(run("cardTargetFromSettings('advrate')")).toBeCloseTo(9);
  });
});

describe("payload lists the settings units behind each hospital row", () => {
  const filter: DataFilter = {
    from: "2026-11-01",
    to: "2026-11-15",
    unitKeys: ["hitech", "vizag-healthcity", "vizag-ramnagar"],
    payor: "All",
    casemix: "All",
    base: "advised",
  };
  const unit = (key: string, label: string) => ({
    key,
    label,
    facts: {},
    metrics: {},
  });
  const units = [
    unit("hitech", "Hitech City"),
    unit("vizag-healthcity", "Vizag Health City"),
    unit("vizag-ramnagar", "Vizag Ramnagar"),
  ];
  const result = {
    generatedAt: "2026-11-16T00:00:00Z",
    units,
    periods: {
      months: Array.from({ length: 13 }, () => ({ units: [] })),
      previous: {
        MoM: { from: "2026-10-01", to: "2026-10-15", units },
      },
    },
  };
  const config = (unitKey: string) =>
    ({
      unitKey,
      clusterKey: "outside-hyderabad",
      page: "command-center",
      targetApproved: true,
      targets: targets(),
      statusBands: {},
      owners: {},
      capabilities: {},
    }) as never;
  it("gives Vizag its two members, whose settings hold its targets", () => {
    const p = buildPayload(
      result as never,
      filter,
      {
        unitKeys: filter.unitKeys,
        role: "admin",
        pages: ["command-center"],
      } as never,
      "MoM",
      "2026-11-16",
      filter.unitKeys.map(config),
    );
    const vizag = p.scope.units.find((u) => u.unitId === "vizag");
    expect(vizag?.unitKeys).toEqual(["vizag-healthcity", "vizag-ramnagar"]);
    expect(p.scope.units.find((u) => u.unitId === "hitech")?.unitKeys).toEqual([
      "hitech",
    ]);
    // Every key the rows name has its settings in the payload.
    for (const u of p.scope.units)
      for (const key of u.unitKeys)
        expect(p.config.effective[key]?.["command-center"]).toBeDefined();
  });
});
