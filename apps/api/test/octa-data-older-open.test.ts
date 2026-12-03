import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { buildPayload } from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";
const filter: DataFilter = {
  from: "2026-10-01",
  to: "2026-10-31",
  unitKeys: ["hitech"],
  doctor: "Synthetic Doctor",
  payor: "All",
  casemix: "All",
  base: "advised",
};
const profile = {
  unitKeys: filter.unitKeys,
  role: "unit-user",
  pages: ["pipeline"],
} as Parameters<typeof buildPayload>[2];
it("keeps older source-open separate across summary, payload, projection and doctor metrics", async () => {
  const result = await createMetricsLoader(async () => [
    { pipeline: 1, older_open: "2", lost: 3 },
  ])(filter);
  expect(result.units[0].facts.olderOpen).toBe(2);
  for (const id of ["C6", "U7", "D4"])
    expect(result.units[0].metrics[id].value).toMatchObject({
      volume: 1,
      olderOpen: 2,
    });
  const p = buildPayload(result, filter, profile, "MoM", "2026-11-02");
  expect(p.db.pipeline).toMatchObject({ vol: 1, olderOpen: 2 });
  expect(p.units["Hitech City"].ruleInput).toMatchObject({
    pipelineOpenN: 1,
    olderOpenN: 2,
  });
  expect(p.db.conversion.leadLost.vol).toBe(3);
  expect(
    buildPagePayload(result, filter, profile, "MoM", "2026-11-02").db.pipeline
      .olderOpen,
  ).toBe(2);
  expect(
    buildPagePayload(
      result,
      filter,
      { ...profile, pages: ["compliance"] },
      "MoM",
      "2026-11-02",
    ).db.pipeline.olderOpen,
  ).toBeNull();
});
it.each([null, undefined, "", "bad", 0])(
  "preserves older-open absence versus zero (%s)",
  async (value) => {
    const result = await createMetricsLoader(async () => [
      { pipeline: 0, older_open: value },
    ])(filter);
    expect(
      buildPayload(result, filter, profile, "MoM", "2026-11-02").db.pipeline
        .olderOpen,
    ).toBe(value === 0 ? 0 : null);
  },
);
it("executes emitted age/status predicates on synthetic day 89/90/91, future and Lost rows", async () => {
  // The summary runs its emitted SQL over the same synthetic rows the drill predicates see below.
  const f = metricFixture("2026-11-02");
  // A Pipeline page doctor: these leads are advised before the 1 Dec 2026 cut-over (cohort.pipelineLead).
  f.insert("doc", [
    [
      "HITECH",
      "Synthetic Doctor",
      "Synthetic Doctor",
      "Cardiology",
      "Dr S",
      "c",
      "c",
    ],
  ]);
  f.insert("opd_captured_ultimate", [
    leadRow("hitech", "Synthetic Doctor", "1", { date: "2026-08-05 23:59:59" }),
    leadRow("hitech", "Synthetic Doctor", "2", { date: "2026-08-04 23:59:59" }),
    leadRow("hitech", "Synthetic Doctor", "3", { date: "2026-08-03" }),
    leadRow("hitech", "Synthetic Doctor", "4", { date: "2026-11-03" }),
    leadRow("hitech", "Synthetic Doctor", "5", { date: "2026-08-04", lost: 1 }),
    leadRow("hitech", "Synthetic Doctor", "6", { date: "2026-09-03", lost: 1 }),
    leadRow("hitech", "Synthetic Doctor", "7", {
      date: "2026-08-03",
      converted: 1,
    }),
  ]);
  const { facts } = (await createMetricsLoader(f.source)(filter)).units[0];
  f.close();
  expect(facts.pipeline).toBe(1);
  expect(facts.olderOpen).toBe(2);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      'CREATE TABLE c (id TEXT, cons_date TEXT, admission INTEGER, "admission converted" INTEGER, "admission lost" INTEGER)',
    );
    const insert = db.prepare("INSERT INTO c VALUES (?, ?, 1, ?, ?)");
    for (const [id, date, converted, lost] of [
      ["open89", "2026-08-05 23:59:59", 0, 0],
      ["open90", "2026-08-04 23:59:59", 0, 0],
      ["open91", "2026-08-03", 0, 0],
      ["future", "2026-11-03", 0, 0],
      ["lost90", "2026-08-04", 0, 1],
      ["expired60", "2026-09-03", 0, 1],
      ["converted91", "2026-08-03", 1, 0],
    ] as const)
      insert.run(id, date, converted, lost);
    const ids = (predicate: string) =>
      db
        .prepare(
          `SELECT id FROM c WHERE ${predicate.replaceAll("c.", "").replaceAll("cons_date::date", "date(cons_date)").replaceAll("current_date-90", "date('2026-11-02', '-90 days')").replaceAll("current_date", "date('2026-11-02')")} ORDER BY id`,
        )
        .all()
        .map((r) => r.id);
    for (const [kind, expected] of [
      ["pipeline", ["open89"]],
      ["olderOpen", ["open90", "open91"]],
    ] as const) {
      let drill = "";
      let params: unknown[] = [];
      const result = await createDrillLoader(async (sql, p) => {
        drill = sql;
        params = p;
        return [{ uhid: "masked", name: "masked", bucket: null }];
      })(filter, kind, 1, 100, false);
      expect(drill).toContain('c."admission lost"=0');
      expect(drill).toContain("c.doctor=$2");
      expect(params.slice(0, 3)).toEqual(["hitech", "Synthetic Doctor", "All"]);
      expect(params).not.toContain(filter.from);
      const datePredicate = drill.match(
        /AND (c.cons_date::date .*?) AND c.admission=1/,
      )![1];
      expect(
        ids(
          `${datePredicate} AND admission=1 AND "admission converted"=0 AND "admission lost"=0`,
        ),
      ).toEqual(expected);
      expect(result.rows).toMatchObject([
        { name: null, uhid: null, bucket: null },
      ]);
    }
  } finally {
    db.close();
  }
});

it("fails closed for empty/failed source and restricted rollup scope", async () => {
  const load = createMetricsLoader(async () => [
    { pipeline: 1, older_open: 2 },
  ]);
  for (const result of [
    await load({ ...filter, unitKeys: ["copc"] }),
    await load({ ...filter, unitKeys: ["banjara"] }),
    await createMetricsLoader(async () => [])(filter),
    await createMetricsLoader(async () => {
      throw Error("synthetic");
    })(filter),
  ])
    expect(result.units[0].facts.olderOpen).toBeNull();
  expect(
    (
      await createDrillLoader(async () => {
        throw Error("synthetic");
      })({ ...filter, payor: "CTI" }, "olderOpen", 1, 100, false)
    ).status,
  ).toBe("unavailable");
});
