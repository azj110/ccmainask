import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
  type AggregateSource,
} from "../src/octa/data/engine.js";
import { buildPayload, poolMetrics } from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import type { OctaProfile } from "../src/octa/platform-routes.js";
import { statementGrid } from "./fixtures/metric-sqlite.js";

const filter: DataFilter = {
  from: "2026-02-01",
  to: "2026-03-15",
  unitKeys: ["hitech", "nampally", "indore"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const profile: OctaProfile = {
  role: "admin",
  admin: true,
  unitKeys: filter.unitKeys,
  patientDetail: false,
  phiExport: false,
};
const source: AggregateSource = async (sql, p) => {
  const { unitKeys, windows } = statementGrid(sql, p);
  return unitKeys.flatMap((unit_key) => {
    const index = unit_key === "hitech" ? 0 : unit_key === "nampally" ? 1 : 2;
    const advised = [10, 30, 60][index];
    return windows.flatMap(({ period_id, from, to }) => {
      const current = from === filter.from && to === filter.to;
      const admitted = current ? [10, 15, 15][index] : [5, 6, 9][index];
      const facts = {
        unit_key,
        period_id,
        billed: advised * 2,
        conversion_billed: advised * 2,
        captured: advised,
        advised,
        admitted,
        his_adm: admitted,
        revenue_l: index + 1,
        lost: 0,
        pipeline: 0,
        older_open: 0,
        unpriced: 0,
        slms: 0,
        stale: 0,
        master_source_rows: 1,
        ct_advised: advised,
        ct_converted: admitted,
      };
      if (!sql.includes("scan AS")) return [facts];
      return [
        {
          ...facts,
          department: "Cardiology",
          doctor: "Synthetic",
          bi_department: "Cardiology",
          bi_doctor: "Synthetic",
          matrix_advised: advised,
          matrix_admitted: admitted,
          matrix_lost: 0,
        },
        // A lost-reason row is a further grain row: zero everywhere but its own count.
        {
          unit_key,
          period_id,
          reason: "Aged out",
          lost_reason_rows: index + 1,
          row_count: 0,
        },
      ];
    });
  });
};
function render(p: ReturnType<typeof buildPayload>) {
  const nodes = new Map<
    string,
    { innerHTML: string; value: string; classList: object }
  >();
  const document = {
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    querySelector(selector: string) {
      return document.getElementById(selector);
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
  const context = createContext({ document, console, OCTA_PAYLOAD: p });
  context.window = context;
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  runInContext(
    "BASIS='adv';renderCommand();renderGroup();renderCluster();",
    context,
  );
  return { document, context };
}
it("takes injected authoritative aggregates through pooled payload and the actual renderer, preserving custom current and period values", async () => {
  const result = await createMetricsLoader(source)(filter, true);
  const payload = buildPayload(result, filter, profile, "QoQ", "2026-03-15");
  const group = payload.scopes.Group;
  expect(group.metrics.U1).toMatchObject({
    numerator: 40,
    denominator: 100,
    value: 40,
  });
  expect(group.matrix.opip.adv).toBe(0.4);
  expect(group.kpiSeries.opip).toEqual(Array(13).fill(20));
  expect(group.cmdKpis.find((c) => c.key === "opip")).toMatchObject({
    currentValue: 40,
    previousValue: 20,
    comparisonLabel: "2025-11-01 – 2025-12-15",
    target: null,
  });
  expect(payload.scopes.Hyderabad.metrics.U1.value).toBe(62.5);
  expect(poolMetrics(result.units).metrics.U11.value).toEqual([
    { reason: "Aged out", count: 6 },
  ]);
  const { document } = render(payload);
  const html = document.getElementById("view-group").innerHTML;
  expect(html).toContain('class="k-val">40.00%');
  // QoQ: the delta in words (owner), %, 2 dp; the exact dates stay on hover.
  expect(html).toContain("▲ 20.00% vs last quarter");
  expect(html).toContain('title="Compared with 2025-11-01 – 2025-12-15"');
  expect(html).not.toContain(" pts");
  expect(html).toContain("<td>40.00%</td>");
  expect(html).toContain("No target");
  expect(html).not.toContain("NaN");
  expect(document.getElementById("view-cluster").innerHTML).toContain(
    'class="k-val">62.50%',
  );
});
it("distinguishes unavailable eligible children from real zero and rejects unauthorized selections", async () => {
  const result = await createMetricsLoader(source)(filter);
  result.units[1].metrics.U1 = {
    value: null,
    status: "no-data",
    numerator: 0,
    denominator: 0,
  };
  expect(poolMetrics(result.units).metrics.U1.value).toBeCloseTo(
    (25 / 70) * 100,
  );
  result.units[1].metrics.U1 = { value: null, status: "unavailable" };
  expect(poolMetrics(result.units).metrics.U1.value).toBeNull();
  expect(() =>
    buildPayload(
      result,
      filter,
      { ...profile, unitKeys: ["hitech"] },
      "MoM",
      "2026-03-15",
    ),
  ).toThrow("Unauthorized");
  const p = buildPayload(
    result,
    { ...filter, unitKeys: ["hitech"] },
    profile,
    "MoM",
    "2026-03-15",
  );
  expect(Object.keys(p.units)).toEqual(["Hitech City"]);
  expect(
    p.scopes.Group.cmdKpis.find((c) => c.key === "opip")?.currentValue,
  ).toBe(100);
});
it("counts COPC OP volume separately, conversion once and incomplete Banjara as unavailable", async () => {
  const f = { ...filter, unitKeys: ["banjara", "copc"] };
  const result = await createMetricsLoader(source)(f);
  const total = poolMetrics(result.units);
  // OPD billed is on the compliance basis: Banjara's figure (conversion_billed) already holds
  // COPC's visits in the source, so the pool leaves COPC out instead of adding it twice.
  expect(total.metrics.U3.value).toBe(120);
  expect(total.metrics.U1).toMatchObject({
    numerator: 15,
    denominator: 60,
    value: 25,
  });
  const missing = await createMetricsLoader(source)({
    ...f,
    unitKeys: ["banjara"],
  });
  expect(poolMetrics(missing.units).metrics.U1.value).toBeNull();
});
it("projects scoped history only onto authorized command consumers, not hidden pages", async () => {
  const result = await createMetricsLoader(source)(filter, true);
  const p = buildPagePayload(
    result,
    filter,
    { ...profile, pages: ["command-center"] },
    "YoY",
    "2026-03-15",
  );
  expect(
    p.scopes.Group.cmdKpis.find((c) => c.key === "opip")?.currentValue,
  ).toBe(40);
  expect(p.scopes.Group.kpiSeries.opip).toEqual(Array(13).fill(20));
  expect(p.scopes.Group.metrics).toEqual({});
  expect(p.db.conversion.cards.admitted).toBeNull();
  expect(render(p).document.getElementById("view-group").innerHTML).toContain(
    'class="k-val">40.00%',
  );
  const denied = buildPagePayload(
    result,
    filter,
    { ...profile, pages: ["pipeline"] },
    "YoY",
    "2026-03-15",
  );
  expect(denied.cmdKpis).toEqual([]);
  expect(denied.scopes.Group.kpiSeries).toBeUndefined();
  expect(denied.scopes.Group.metrics).toEqual({});
  expect(p.scopes.Group.cmdKpis.find((c) => c.key === "opip")?.status).toBe(
    "available",
  );
  const detail = buildPagePayload(
    result,
    filter,
    { ...profile, pages: ["conversion", "compliance", "advised"] },
    "MoM",
    "2026-03-15",
  );
  // Two units selected: page trends read pooled counts, not the first unit.
  expect(detail.db.conversion.trend.advIP).toEqual(Array(13).fill(20));
  expect(detail.advised.detail.opip.trend).toEqual(Array(13).fill(20));
  const { context } = render(p);
  // Row 0 is Compliance on every service; row 1 is that service's own conversion.
  expect(runInContext("cmdMomRows('MRI')[1][1]", context)).toEqual(
    Array(13).fill(null),
  );
  expect(runInContext("cmdMomRows('LAB')[1][1]", context)).toEqual(
    Array(13).fill(null),
  );
});
it("does not turn an absent source into confirmed empty matrix/reasons, but preserves successful zero", async () => {
  const missing = await createMetricsLoader(async () => [])(filter);
  expect(missing.units[0].metrics.U12.status).toBe("unavailable");
  expect(missing.units[0].metrics.U11.status).toBe("unavailable");
  const zero = await createMetricsLoader(async (sql) =>
    sql.includes("scan AS")
      ? [
          {
            billed: 0,
            captured: 0,
            advised: 0,
            admitted: 0,
            lost: 0,
            row_count: 0,
          },
        ]
      : [],
  )(filter);
  expect(zero.units[0].metrics.U12).toMatchObject({
    status: "available",
    value: [],
  });
  expect(zero.units[0].metrics.U11).toMatchObject({
    status: "available",
    value: [],
  });
});
it("keeps nonpercentage distinct-SLM workload unavailable across units and does not omit a lone COPC contribution", async () => {
  const result = await createMetricsLoader(source)(filter);
  result.units.forEach(
    (u) =>
      (u.metrics.U6 = {
        value: 5,
        status: "available",
        numerator: 10,
        denominator: 2,
      }),
  );
  expect(poolMetrics(result.units).metrics.U6.value).toBeNull();
  const orphan = await createMetricsLoader(source)({
    ...filter,
    unitKeys: ["hitech", "copc"],
  });
  expect(poolMetrics(orphan.units).metrics.U1.value).toBeNull();
});
it("renders unequal doctor denominators and zero safely using admitted counts, not rounded percentages", async () => {
  const result = await createMetricsLoader(async (sql, p) =>
    sql.includes("scan AS")
      ? [
          {
            unit_key: "hitech",
            period_id: 0,
            department: "Cardiology",
            doctor: "<img src=x onerror=alert(1)>",
            bi_department: "Cardiology",
            bi_doctor: "<img src=x onerror=alert(1)>",
            captured: 10,
            matrix_advised: 10,
            matrix_admitted: 10,
            matrix_lost: 0,
          },
          {
            unit_key: "hitech",
            period_id: 0,
            department: "Cardiology",
            doctor: "Second",
            bi_department: "Cardiology",
            bi_doctor: "Second",
            captured: 30,
            matrix_advised: 30,
            matrix_admitted: 0,
            matrix_lost: 0,
          },
          {
            unit_key: "hitech",
            period_id: 0,
            department: "Cardiology",
            doctor: "Zero",
            bi_department: "Cardiology",
            bi_doctor: "Zero",
            captured: 0,
            matrix_advised: 0,
            matrix_admitted: 0,
            matrix_lost: 0,
          },
        ]
      : source(sql, p),
  )({ ...filter, unitKeys: ["hitech"] });
  const payload = buildPayload(
    result,
    { ...filter, unitKeys: ["hitech"] },
    profile,
    "MoM",
    "2026-03-15",
  );
  expect(payload.db.conversion.depts[0][10]).toBe(25);
  const { document, context } = render(payload);
  runInContext("renderAdvised();toggleAdvDept('Cardiology')", context);
  const html = document.getElementById("#tbl-adv-dept tbody").innerHTML;
  expect(html).toContain("<td>25.00%</td>");
  expect(html).toContain("Not available");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img");
});
