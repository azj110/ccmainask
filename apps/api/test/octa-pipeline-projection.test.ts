import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import * as payloadModule from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import { statementGrid } from "./fixtures/metric-sqlite.js";
import type { OctaProfile } from "../src/octa/platform-routes.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech", "raipur"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const profile: OctaProfile = {
  role: "unit-head",
  unitKeys: filter.unitKeys,
  admin: false,
  patientDetail: false,
  exportAndEmail: false,
};
// Owner-approved bands (90+ is Lost).
const labels = [
  "0–7 days",
  "8–14 days",
  "15–30 days",
  "31–60 days",
  "61–89 days",
];
const input = (unit: string): Record<string, number | null> => ({
  pipeline: unit === "hitech" ? 10 : 0,
  older_open: unit === "hitech" ? 2 : 0,
  pipeline_age_0_7: unit === "hitech" ? 1 : 0,
  pipeline_age_8_14: unit === "hitech" ? 1 : 0,
  pipeline_age_15_30: unit === "hitech" ? 1 : 0,
  pipeline_age_31_60: unit === "hitech" ? 4 : 0,
  pipeline_age_61_90: unit === "hitech" ? 3 : 0,
  stale: unit === "hitech" ? 9 : 0,
  pipeline_over_30: unit === "hitech" ? 7 : 0,
  unpriced: 0,
});
const project = async (
  pages: string[],
  source = input,
  units = filter.unitKeys,
) => {
  const selected = { ...filter, unitKeys: units };
  const result = await createMetricsLoader(async (sql, params) =>
    statementGrid(sql, params).unitKeys.map((unit_key) => ({
      unit_key,
      ...source(unit_key),
    })),
  )(selected);
  return buildPagePayload(
    result,
    selected,
    { ...profile, pages },
    "MoM",
    "2026-11-02",
  );
};
const rules = createContext({});
runInContext(
  readFileSync(
    new URL("../../web/public/octa/octa-rules.js", import.meta.url),
    "utf8",
  ),
  rules,
);

it("projects five validated home bands and explicit day-14/over-30 counts to the real renderer and rule adapter", async () => {
  const p = await project(["pipeline", "command-center"]);
  expect(p.db.pipeline.ageBuckets).toEqual([
    [labels[0], 1],
    [labels[1], 1],
    [labels[2], 1],
    [labels[3], 4],
    [labels[4], 3],
  ]);
  expect(p.db.pipeline.stale).toMatchObject({ count: 9, over1mo: 7 });
  expect(p.db.pipeline.olderOpen).toBe(2);
  expect(p.units["Hitech City"].ruleInput).toMatchObject({
    staleN: 9,
    over1moN: 7,
    olderOpenN: 2,
  });
  expect(p.units.Raipur.ruleInput).toMatchObject({
    staleN: 0,
    over1moN: 0,
    olderOpenN: 0,
  });
  expect(p.units.Raipur.ruleInput.ageBuckets).toEqual(
    labels.map((label) => [label, 0]),
  );
  const metrics = runInContext("OCTARules", rules).evaluate(
    p.units["Hitech City"].ruleInput,
  ).metrics;
  expect(metrics).toMatchObject({ staleN: 9, staleShare: 0.9, over1moN: 7 });
  expect(runInContext("OCTARules", rules).fromDashboardDB(p.db)).toMatchObject({
    staleN: 9,
    over1moN: 7,
  });
  const nodes = new Map<string, { innerHTML: string }>();
  const element = () => ({
    innerHTML: "",
    getContext: () => ({}),
    classList: { add() {}, remove() {}, toggle() {} },
    style: {},
  });
  const document = {
    getElementById(id: string) {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id)!;
    },
    querySelector() {
      return element();
    },
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const context = createContext({
    document,
    OCTA_PAYLOAD: p,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
    console,
  });
  context.window = context;
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  runInContext("renderPipeline()", context);
  // The page's age chart gave way to the funnel's own days-in-pipeline bands (owner-approved mockup,
  // 2026-12-02); its as-on-today stale card still reads the projected count.
  expect(nodes.get("view-pipeline")!.innerHTML).toContain("9 leads");
});

it("keeps zero distinct from unavailable and rejects malformed bucket values without leaking extra fields", async () => {
  const zero = await project(["pipeline", "command-center"], input, ["raipur"]);
  expect(zero.db.pipeline.ageBuckets).toEqual(
    labels.map((label) => [label, 0]),
  );
  expect(zero.db.pipeline.stale).toMatchObject({ count: 0, over1mo: 0 });
  const missing = await project(["pipeline", "command-center"], (unit) => ({
    ...input(unit),
    pipeline_age_0_7: null,
    stale: null,
    pipeline_over_30: null,
  }));
  expect(missing.db.pipeline.ageBuckets[0]).toEqual([labels[0], null]);
  expect(missing.units["Hitech City"].ruleInput).toMatchObject({
    staleN: null,
    over1moN: null,
  });
  expect(missing.meta.unavailable).toHaveProperty("pipelineAgeBuckets");
  expect(
    runInContext("OCTARules", rules).evaluate(
      missing.units["Hitech City"].ruleInput,
    ).metrics.staleN,
  ).toBeNull();
});

it("does not expose pipeline leaves on denied pages or command-only detail, and narrows to selected units", async () => {
  const denied = await project(["compliance"]);
  expect(denied.db.pipeline.ageBuckets).toEqual(
    labels.map((label) => [label, null]),
  );
  expect(denied.db.pipeline.stale.count).toBeNull();
  expect(denied.units["Hitech City"]).not.toHaveProperty("ruleInput");
  const command = await project(["command-center"], input, ["raipur"]);
  expect(command.db.pipeline.ageBuckets).toEqual(
    labels.map((label) => [label, null]),
  );
  expect(command.db.pipeline.stale.count).toBeNull();
  expect(Object.keys(command.units)).toEqual(["Raipur"]);
  expect(command.units.Raipur.ruleInput).toMatchObject({
    staleN: 0,
    over1moN: 0,
  });
  expect(command.config.engine.approvedOnly).toBe(true);
  expect(command.config.targetApproved).toBe(false);
});

it("allowlists exact bucket labels, finite nonnegative counts and five rows even if full payload is poisoned", async () => {
  const build = payloadModule.buildPayload;
  vi.spyOn(payloadModule, "buildPayload").mockImplementation((...args) => {
    const payload = build(...args);
    if (Object.keys(args[0].units[0]!.facts).length) {
      payload.db.pipeline.ageBuckets = [
        ["0–7 days", -1],
        ["8–14 days", 2],
        ["15–30 days", 2],
        ["31–60 days", 2],
        ["61–89 days", 3],
        ["SYNTHETIC-PHI", 123],
      ];
      payload.units["Hitech City"].ruleInput.ageBuckets = [
        ["SYNTHETIC-PHI", 1],
        ["8–14 days", Infinity],
        ["15–30 days", 1.5],
        ["31–60 days", -2],
        ["61–89 days", 3],
      ];
    }
    return payload;
  });
  try {
    const projected = await project(["pipeline", "command-center"]);
    expect(projected.db.pipeline.ageBuckets).toEqual(
      labels.map((label) => [label, null]),
    );
    expect(projected.units["Hitech City"].ruleInput.ageBuckets).toEqual([
      [labels[0], null],
      [labels[1], null],
      [labels[2], null],
      [labels[3], null],
      [labels[4], 3],
    ]);
    expect(JSON.stringify(projected)).not.toContain("SYNTHETIC-PHI");
  } finally {
    vi.restoreAllMocks();
  }
});
