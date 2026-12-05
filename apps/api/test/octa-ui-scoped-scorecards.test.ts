import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const assets = new URL("../../web/public/octa/", import.meta.url);
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
    "utf8",
  ),
);

function boot() {
  const p = structuredClone(fixture);
  p.config.targetApproved = false;
  p.cmdKpis = []; // Root/home cards must not supply another scope's cards.
  const card = (label: string, value: number | null) => ({
    key: "opip",
    label,
    series: [1, value],
    target: null,
    targetApproved: false,
    nav: "goService('opip')",
    adv: {
      label: label + " advised",
      series: [2, value == null ? null : value + 1],
      target: null,
      targetApproved: false,
    },
  });
  const template = p.units[p.scope.homeUnit];
  p.scope.units = ["A", "B", "C"].map((name) => ({ name, services: [] }));
  p.scope.homeUnit = "B";
  p.scope.homeCluster = "East";
  p.scope.clusters = [
    { name: "East", units: ["A", "B"] },
    { name: "West", units: ["C"] },
  ];
  p.units = Object.fromEntries(
    p.scope.units.map(({ name }: { name: string }, i: number) => [
      name,
      {
        ...structuredClone(template),
        cmdKpis: [card(name, 10 + i)],
        kpiSeries: { opip: [3, 20 + i] },
        matrix: { opip: { op: [0.1, 0.5, 0.9][i], adv: [0.2, 0.6, 1][i] } },
      },
    ]),
  );
  p.scopes = {
    Group: {
      cmdKpis: [card("Group pooled", 31)],
      kpiSeries: { opip: [4, 37] },
      matrix: { opip: { op: 0.37, adv: 0.47 } },
    },
    East: {
      cmdKpis: [card("East pooled", 61)],
      kpiSeries: { opip: [5, 67] },
      matrix: { opip: { op: 0.67, adv: 0.77 } },
    },
    West: {
      cmdKpis: [card("West pooled", null)],
      kpiSeries: { opip: [6, null] },
      matrix: { opip: { op: null, adv: null } },
    },
  };
  // ponytail: text-only DOM; executes the full renderer, not layout/browser behavior.
  const nodes = new Map<
    string,
    { innerHTML: string; value: string; classList: object }
  >();
  const document = {
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    getElementById(id: string) {
      if (!nodes.has(id))
        nodes.set(id, {
          innerHTML: "",
          value: "",
          classList: { add() {}, remove() {}, toggle() {} },
        });
      return nodes.get(id)!;
    },
  };
  // The services' own scoped logic is checked here, so they are shown (owner hid them for the first
  // release, 2026-12-05: octa-app.js SERVICES_RELEASED).
  const context = createContext({
    document,
    console,
    OCTA_PAYLOAD: p,
    OCTA_FORCE_SERVICES: true,
  });
  context.window = context;
  runInContext(readFileSync(new URL("octa-app.js", assets), "utf8"), context);
  return { p, context, document };
}

it("renders server-scoped cards, selected-unit series and basis-specific matrix without averaging", () => {
  const { context, document } = boot();
  runInContext(
    "BASIS='op'; renderCommand(); renderGroup(); renderCluster();",
    context,
  );
  const unit = document.getElementById("view-command").innerHTML;
  expect(unit).toContain('class="k-lbl">B');
  expect(unit).toContain('class="k-val">21.00%');
  const group = document.getElementById("view-group").innerHTML;
  expect(group).toContain("Group pooled");
  expect(group).toContain('class="k-val">37.00%');
  const cluster = document.getElementById("view-cluster").innerHTML;
  expect(cluster).toContain("East pooled");
  expect(cluster).toContain('class="k-val">67.00%');
  expect(group).not.toContain('class="k-k">Target');
  expect(group).toContain("No target");
  runInContext("BASIS='adv'; renderGroup(); renderCluster();", context);
  expect(document.getElementById("view-group").innerHTML).toContain(
    'class="k-val">32.00%',
  );
  // The matrix stays on Insights, on the basis picked.
  runInContext("gstate.persona='group'; renderInsights();", context);
  expect(document.getElementById("view-insights").innerHTML).toContain(
    "<td>47.00%</td>",
  );
});

it("keeps unavailable scope data unavailable and zero distinct, never falling back to another scope", () => {
  const { p, context, document } = boot();
  runInContext("BASIS='op'; ACTIVE_CLUSTER='West'; renderCluster();", context);
  let html = document.getElementById("view-cluster").innerHTML;
  expect(html).toContain("West pooled");
  expect(html).toContain('class="k-val">Not available');
  expect(html).not.toContain("East pooled");
  p.scopes.West.kpiSeries.opip = [null, 0];
  p.scopes.West.matrix.opip.op = 0;
  runInContext("renderCluster()", context);
  html = document.getElementById("view-cluster").innerHTML;
  expect(html).toContain('class="k-val">0.00%');
  delete p.scopes.West;
  runInContext("renderCluster()", context);
  expect(document.getElementById("view-cluster").innerHTML).not.toContain(
    "pooled",
  );
});

it("does not use historical points as missing matrix actuals or share another cluster's service eligibility", () => {
  const { p, context, document } = boot();
  p.scopes.East.matrix.opip.op = null;
  p.scopes.East.cmdKpis.push({
    key: "pet",
    label: "PET scoped",
    series: [7, 8],
    target: null,
  });
  p.scope.units[2].services = ["PET-CT"];
  runInContext("BASIS='op'; renderCluster()", context);
  const html = document.getElementById("view-cluster").innerHTML;
  runInContext("gstate.persona='cluster'; renderInsights()", context);
  const row = document
    .getElementById("view-insights")
    .innerHTML.split('id="cx-opip"')[1]!
    .split("</tr>")[0]!;
  expect(row).not.toContain("<td>67.00%</td>");
  expect(html).toContain('class="k-val">67.00%');
  expect(html).not.toContain("PET scoped");
  p.scope.units[0].services = ["PET-CT"];
  runInContext("renderCluster()", context);
  expect(document.getElementById("view-cluster").innerHTML).toContain(
    "PET scoped",
  );
});
