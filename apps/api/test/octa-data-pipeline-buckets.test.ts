import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import {
  leadRow,
  metricFixture,
  statementGrid,
} from "./fixtures/metric-sqlite.js";
import { buildPayload } from "../src/octa/data/payload.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech", "raipur"],
  payor: "All",
  casemix: "All",
  base: "advised",
  doctor: "Doctor A",
};
const profile = { unitKeys: filter.unitKeys, role: "admin" } as Parameters<
  typeof buildPayload
>[2];
// Owner-approved bands of the 0–89 day pipeline (90+ is Lost).
const labels = [
  "0–7 days",
  "8–14 days",
  "15–30 days",
  "31–60 days",
  "61–89 days",
];

it("propagates K28 buckets and strictly over-30 count per unit, not the home-unit counts", async () => {
  const result = await createMetricsLoader(async (sql, params) =>
    statementGrid(sql, params).unitKeys.map((unit_key) => ({
      unit_key,
      pipeline: unit_key === "hitech" ? 10 : 20,
      pipeline_age_0_7: unit_key === "hitech" ? "1" : "11",
      pipeline_age_8_14: "2",
      pipeline_age_15_30: "3",
      pipeline_age_31_60: "4",
      pipeline_age_61_90: "3",
      pipeline_over_30: "7",
      stale: "9",
      unpriced: 0,
      pipeline_value_l: 2,
    })),
  )(filter);
  const payload = buildPayload(result, filter, profile, "MoM", "2026-11-02");
  // Two units selected: the page reads pooled counts.
  const buckets = [
    [labels[0], 12],
    [labels[1], 4],
    [labels[2], 6],
    [labels[3], 8],
    [labels[4], 6],
  ];
  expect(payload.db.pipeline.ageBuckets).toEqual(buckets);
  expect(payload.db.pipeline.stale).toMatchObject({ count: 18, over1mo: 14 });
  for (const unit of result.units) {
    const expected = [
      [labels[0], unit.key === "raipur" ? 11 : 1],
      [labels[1], 2],
      [labels[2], 3],
      [labels[3], 4],
      [labels[4], 3],
    ];
    for (const id of ["C6", "U7", "D4"])
      expect(unit.metrics[id].value).toMatchObject({
        ageBuckets: expected,
        over30: 7,
      });
    expect(payload.units[unit.label].ruleInput.ageBuckets).toEqual(expected);
    expect(payload.units[unit.label].ruleInput).toMatchObject({
      staleN: 9,
      over1moN: 7,
    });
  }
  expect(payload.meta.unavailable).not.toHaveProperty("pipelineAgeBuckets");
});

it("uses calendar days for D-19 >=14 and D-52 boundaries; calls never reset age", async () => {
  // Execute the emitted aggregate on synthetic calendar ages from one fixed day.
  // This is NOT full Redshift execution or live numeric reconciliation.
  const today = "2026-11-02";
  const f = metricFixture(today);
  const db = f.db;
  const dated = (age: number) => {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - age);
    return d.toISOString().slice(0, 10);
  };
  try {
    // A Pipeline page doctor: these leads are advised before the 1 Dec 2026 cut-over (cohort.pipelineLead).
    f.insert("doc", [
      ["HITECH", "Doctor A", "Doctor A", "Cardiology", "Dr A", "c", "c"],
    ]);
    f.insert(
      "opd_captured_ultimate",
      [-1, 0, 1, 2, 7, 8, 13, 14, 15, 30, 31, 60, 61, 89, 90, 91].map((age) =>
        leadRow("hitech", "Doctor A", String(age + 100), { date: dated(age) }),
      ),
    );
    let core = "";
    const { facts } = (
      await createMetricsLoader(async (sql, params) => {
        if (sql.includes("scan AS")) core = sql;
        return f.source(sql, params);
      })({ ...filter, unitKeys: ["hitech"] })
    ).units[0];
    expect(facts).toMatchObject({
      pipeline: 13,
      olderOpen: 2,
      // Bands: 0, 1, 2, 7 | 8, 13, 14 | 15, 30 | 31, 60 | 61, 89.
      pipelineAge0To7: 4,
      pipelineAge8To14: 3,
      pipelineAge0To14: 7,
      pipelineAge15To30: 2,
      pipelineAge31To60: 2,
      pipelineAge61To90: 2,
      pipelineOver30: 4,
      stale: 7,
    });
    expect(core).toContain("cons_date::date > current_date-90");
    expect(core).toMatch(/c\.doctor=\$\d+/);
    expect(core).not.toMatch(/last_activity|call_date/i);
    // Timestamp time-of-day must not admit calendar day 90 or a future date.
    const predicate =
      "date(cons_date) > date('2026-11-02', '-90 days') AND date(cons_date) BETWEEN '1900-01-01' AND date('2026-11-02')";
    db.exec("CREATE TABLE dates (cons_date TEXT)");
    const dateInsert = db.prepare("INSERT INTO dates VALUES (?)");
    for (const date of [
      "2026-08-04 00:00:00",
      "2026-08-04 23:59:59",
      "2026-08-05 00:00:00",
      "2026-11-02 23:59:59",
      "2026-11-03 00:00:00",
    ])
      dateInsert.run(date);
    expect(
      db
        .prepare(`SELECT cons_date FROM dates WHERE ${predicate}`)
        .all()
        .map((r) => r.cons_date),
    ).toEqual(["2026-08-05 00:00:00", "2026-11-02 23:59:59"]);
  } finally {
    db.close();
  }
});

it.each([null, undefined, "", "bad", "Infinity"])(
  "preserves unavailable buckets/over-30 (%s) instead of zero and marks partial age evidence",
  async (missing) => {
    const result = await createMetricsLoader(async () => [
      {
        pipeline: 1,
        unpriced: 0,
        pipeline_value_l: 2,
        pipeline_age_0_7: missing,
        pipeline_age_8_14: missing,
        pipeline_age_15_30: missing,
        pipeline_age_31_60: missing,
        pipeline_age_61_90: missing,
        pipeline_over_30: missing,
      },
    ])({ ...filter, unitKeys: ["hitech"] });
    expect(result.units[0].metrics.U7.status).toBe("partial");
    const payload = buildPayload(result, filter, profile, "MoM", "2026-11-02");
    expect(payload.db.pipeline.ageBuckets).toEqual(
      labels.map((label) => [label, null]),
    );
    expect(payload.db.pipeline.stale.over1mo).toBeNull();
    expect(payload.meta.unavailable).toHaveProperty("pipelineAgeBuckets");
  },
);

it("retains real empty-cohort zeros and fails closed on source failure and COPC masking", async () => {
  const zero = {
    pipeline: 0,
    pipeline_age_0_7: 0,
    pipeline_age_8_14: 0,
    pipeline_age_0_14: 0,
    pipeline_age_15_30: 0,
    pipeline_age_31_60: 0,
    pipeline_age_61_90: 0,
    pipeline_over_30: 0,
    stale: 0,
    unpriced: 0,
  };
  const load = createMetricsLoader(async () => [zero]);
  const result = await load({ ...filter, unitKeys: ["hitech"] });
  const p = buildPayload(
    result,
    { ...filter, unitKeys: ["hitech"] },
    profile,
    "MoM",
    "2026-11-02",
  );
  expect(p.db.pipeline.ageBuckets).toEqual(labels.map((label) => [label, 0]));
  expect(p.db.pipeline.stale).toEqual({ count: 0, pct: null, over1mo: 0 });
  expect(p.db.pipeline.avgAge).toBeNull();
  const unavailable = [
    await load({ ...filter, unitKeys: ["copc"] }),
    await load({ ...filter, unitKeys: ["banjara"] }),
    await createMetricsLoader(async () => {
      throw new Error("private");
    })(filter),
    await createMetricsLoader(async () => [])(filter),
  ];
  for (const r of unavailable) {
    const payload = buildPayload(r, filter, profile, "MoM", "2026-11-02");
    expect(payload.db.pipeline.ageBuckets).toEqual(
      labels.map((label) => [label, null]),
    );
    expect(payload.db.pipeline.stale.over1mo).toBeNull();
    expect(payload.meta.unavailable).toHaveProperty("pipelineAgeBuckets");
  }
});
