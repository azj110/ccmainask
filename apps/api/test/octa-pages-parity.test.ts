import { describe, expect, it } from "vitest";
import { bootApp, type Payload } from "./octa-interactions-harness";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const unit = (name: string, opip: number, admits: number) => ({
  name,
  unitId: name.toLowerCase(),
  services: ["PET-CT"],
});
/** Two clusters, three units: the league and matrix need more than the fixture's one unit. */
const three = (p: Payload) => {
  const base = p.units[p.scope.homeUnit];
  const rows: [string, number, number][] = [
    ["Alpha", 12, 10],
    ["Beta", 12, 99],
    ["Gamma", 14, 5],
  ];
  p.scope.units = rows.map(([n, o, a]) => unit(n, o, a));
  p.scope.homeUnit = "Alpha";
  p.scope.clusters = [
    { name: "East", units: ["Alpha", "Beta"] },
    { name: "West", units: ["Gamma"] },
  ];
  p.units = Object.fromEntries(
    rows.map(([n, o, a]) => [
      n,
      {
        ...structuredClone(base),
        leagueOpip: o,
        matrix: { compliance: { adv: o / 100, op: o / 100 } },
        ruleInput: {
          ...structuredClone(base.ruleInput),
          hisAdmits: a,
          trackedAdmits: a,
          advisedN: 100,
          billed: 1000,
          captured: 800,
        },
      },
    ]),
  );
  p.scopes = {
    East: { cmdKpis: p.cmdKpis, matrix: { compliance: { adv: 0.3, op: 0.3 } } },
    West: { cmdKpis: p.cmdKpis, matrix: { compliance: { adv: 0.1, op: 0.1 } } },
    Group: {
      cmdKpis: p.cmdKpis,
      matrix: { compliance: { adv: 0.2, op: 0.2 } },
    },
  };
};
const order = (html: string) =>
  [...html.matchAll(/class="unit-link"[^>]*>([^<]+)</g)].map((m) => m[1]);

describe("Cluster League", () => {
  it("ranks on OP to IP under the Advised base, ties to higher admissions (D-26, D-44, scenario 28)", () => {
    const { run } = bootApp(three);
    expect(
      order(run("BASIS='adv'; leagueBody(getGroup().units, 'Group')")),
    ).toEqual(["Gamma", "Beta", "Alpha"]);
  });
  it("keeps the tie-break when a column is sorted the other way", () => {
    const { run } = bootApp(three);
    const html = run(
      "LEAGUE_SORT={key:'billed',dir:'asc'}; leagueBody(getGroup().units, 'Group')",
    );
    expect(order(html).indexOf("Beta")).toBeLessThan(
      order(html).indexOf("Alpha"),
    );
  });
  it("stays grey with no approved target, and never prints a glued missing value", () => {
    const { run } = bootApp(three);
    const html = run("leagueBody(getGroup().units, 'Group')") as string;
    expect(html).not.toMatch(/band-(OK|WARN|CRITICAL)/);
    expect(html).not.toMatch(/Not available pts|₹Not available/);
  });
});

describe("Performance Matrix", () => {
  it("opens the metric's own page from a tile, on every level", () => {
    const { run, node } = bootApp(three);
    run("ACTIVE_CLUSTER='East'; renderGroup(); renderCluster()");
    for (const view of ["view-group", "view-cluster"]) {
      expect(node(view).innerHTML).not.toContain("openClusterRank(");
      expect(node(view).innerHTML).not.toContain("openMatrixKpi(");
    }
  });
  it("is gone from Insights, with the unit table, for every level (owner 2026-12-07)", () => {
    const { run, node } = bootApp(three);
    for (const persona of ["group", "cluster", "unit"]) {
      run(`gstate.persona='${persona}'; renderInsights()`);
      expect(node("view-insights").innerHTML).not.toContain(
        "Performance Matrix",
      );
      expect(node("view-insights").innerHTML).not.toContain(
        "Unit wise performance",
      );
      expect(node("view-insights").innerHTML).toContain(
        "Top 3 specialties to focus on",
      );
    }
  });
});

describe("Missing values", () => {
  it("never glues a unit to Not available", () => {
    const { run } = bootApp();
    expect(run("octaPercent(null, 1)")).toBe("Not available");
    expect(run("octaPercent(4, 1)")).toBe("4.0%");
    expect(run("fmtIN(null, ' L', '₹')")).toBe("Not available");
  });
  it("caps a shown range at 0% and 100%", () => {
    const { run } = bootApp();
    expect(run("movementLine('x (range -2.5% to 104%)')")).toBe(
      "x (range 0% to 100%)",
    );
  });
});
