import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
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
const labels = ["0–14 days", "15–30 days", "31–60 days", "61–89 days"];

it("propagates D-52 buckets and strictly over-30 count per unit, not the home-unit counts", async () => {
  const result = await createMetricsLoader(async (_, params) => [
    {
      pipeline: params[3] === "hitech" ? 10 : 20,
      pipeline_age_0_14: params[3] === "hitech" ? "1" : "11",
      pipeline_age_15_30: "2",
      pipeline_age_31_60: "3",
      pipeline_age_61_90: "4",
      pipeline_over_30: "7",
      stale: "9",
      unpriced: 0,
      pipeline_value_l: 2,
    },
  ])(filter);
  const payload = buildPayload(result, filter, profile, "MoM", "2026-11-02");
  // Two units selected: the page reads pooled counts.
  const buckets = labels.map((label, i) => [label, i === 0 ? 12 : (i + 1) * 2]);
  expect(payload.db.pipeline.ageBuckets).toEqual(buckets);
  expect(payload.db.pipeline.stale).toMatchObject({ count: 18, over1mo: 14 });
  for (const unit of result.units) {
    const expected = labels.map((label, i) => [
      label,
      i === 0 && unit.key === "raipur" ? 11 : i + 1,
    ]);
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
  let core = "";
  await createMetricsLoader(async (sql) => {
    if (sql.includes(" p AS")) core = sql;
    return [];
  })({ ...filter, unitKeys: ["hitech"] });
  const snapshot = core.split("p AS (")[1].split("price_doc AS")[0];
  expect(snapshot).toContain("cons_date::date > current_date-90");
  expect(snapshot).toContain("cons_date::date <= current_date");
  expect(snapshot).toContain("doctor=$9");
  expect(snapshot).not.toMatch(/\$[12]::date|last_activity|call_date/i);
  expect(core).toContain("current_date-cons_date::date>=14) stale");
  // Execute the emitted aggregate predicates on synthetic integer calendar ages.
  // This is NOT full Redshift execution or live numeric reconciliation.
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE p (age_days INTEGER)");
    const insert = db.prepare("INSERT INTO p VALUES (?)");
    for (const age of [
      -1, 0, 1, 2, 7, 8, 13, 14, 15, 30, 31, 60, 61, 89, 90, 91,
    ])
      insert.run(age);
    const counts: Record<string, number> = {};
    for (const match of core.matchAll(
      /\(SELECT COUNT\(\*\) FROM p WHERE (current_date-cons_date::date[^)]*)\) (pipeline_age_\w+|pipeline_over_30|stale)/g,
    )) {
      const predicate = match[1].replaceAll(
        "current_date-cons_date::date",
        "age_days",
      );
      counts[match[2]] = Number(
        db
          .prepare(
            `SELECT COUNT(*) n FROM p WHERE age_days >= 0 AND age_days < 90 AND (${predicate})`,
          )
          .get()!.n,
      );
    }
    expect(counts).toEqual({
      pipeline_age_0_14: 7,
      pipeline_age_15_30: 2,
      pipeline_age_31_60: 2,
      pipeline_age_61_90: 2,
      pipeline_over_30: 4,
      stale: 7,
    });
    // Timestamp time-of-day must not admit calendar day 90 or a future date.
    const lower = snapshot.match(
      /cons_date::date > current_date-90 AND cons_date::date <= current_date/,
    )![0];
    const predicate = lower
      .replaceAll("cons_date::date", "date(cons_date)")
      .replaceAll("current_date-90", "date('2026-11-02', '-90 days')")
      .replaceAll("current_date", "date('2026-11-02')");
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
        pipeline_age_0_14: missing,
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

it("retains real empty-cohort zeros and fails closed on source failure, unsupported payor and COPC masking", async () => {
  const zero = {
    pipeline: 0,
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
    await load({ ...filter, payor: "CTI" }),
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
