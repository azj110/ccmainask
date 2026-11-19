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
  it("renders v21's columns as Not available until matrixPlan is filled", () => {
    const { run } = bootApp(three);
    const empty = run("buildKpiMatrix(getGroup().units, 'Group')") as string;
    const row = empty.split('class="matrix-row"')[1]!;
    expect(row.match(/Not available/g)!.length).toBeGreaterThanOrEqual(5);
    const filled =
      run(`P.config.matrixPlan = { Group: { compliance: { [BASIS]: {
        budgetMtd: 0.95, budgetYtd: 0.9, actualYtd: 0.8, landing: 0.82 } } } };
      buildKpiMatrix(getGroup().units, 'Group')`) as string;
    const line = filled.split('class="matrix-row"')[1]!;
    expect(line).toContain("95.00%");
    expect(line).toContain("90.00%");
    expect(line).toContain("82.00%");
    // Owner: a difference of rates reads as %, at 2 dp, never "pts".
    expect(line).toMatch(/[▲▼] 10.00%/);
    expect(line).not.toContain("pts");
  });
  it("ranks clusters on a Group tile, worst first, each opening its units", () => {
    const { run } = bootApp(three);
    const html = run(
      "BASIS='adv'; mxClusterTable(MATRIX_KPIS.find((k) => k.key === 'compliance'), getGroup().units)",
    ) as string;
    expect(html.indexOf("West")).toBeLessThan(html.indexOf("East"));
    expect(html).toContain("toggleMxCluster");
    expect(html).toContain("drillUnitMetric(");
  });
  it("keeps an opened row open through a re-render (D-43)", () => {
    const { run } = bootApp(three);
    const html = run(
      "MX_OPEN.compliance = 'units'; buildKpiMatrix(getGroup().units, 'Group')",
    ) as string;
    expect(html).toMatch(/id="mrow-compliance" style="display:"/);
  });
  it("shows no extra summary block on Group or Cluster", () => {
    const { run, node } = bootApp(three);
    run("ACTIVE_CLUSTER='East'; renderGroup(); renderCluster()");
    expect(node("view-group").innerHTML).not.toContain("HIS admissions");
    expect(node("view-cluster").innerHTML).not.toContain("HIS admissions");
  });
  it("routes a Group tile to clusters and a Cluster tile to units", () => {
    const { run, node } = bootApp(three);
    run("ACTIVE_CLUSTER='East'; renderGroup(); renderCluster()");
    expect(node("view-group").innerHTML).toContain("openClusterRank(");
    expect(node("view-cluster").innerHTML).toContain("openMatrixKpi(");
    expect(node("view-cluster").innerHTML).not.toContain("openClusterRank(");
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
  it("names diagnostics needs in words", () => {
    const { run } = bootApp();
    expect(run("rulesNeedLabel('ADVISED_NORM_LOW')")).toBe(
      "IP advised norm — lower bound",
    );
    expect(run("rulesNeedLabel('STALE_WARN')")).toBe(
      "Stale lead bands (amber)",
    );
  });
});
