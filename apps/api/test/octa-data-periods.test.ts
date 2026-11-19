import { expect, it } from "vitest";
import {
  createMetricsLoader as billedLoader,
  type DataFilter,
  type AggregateSource,
} from "../src/octa/data/engine.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));
// The injected runner returns the same aggregate fixture for each bound window. Window binds are
// read from the emitted windows relation; statements without one (labels) pass through.
const periodSource =
  (source: AggregateSource): AggregateSource =>
  async (sql, p) => {
    const windows = [
      ...sql.matchAll(
        /SELECT (\d+)::integer period_id,\$(\d+)::date f,\$(\d+)::date t/g,
      ),
    ];
    if (!windows.length) return source(sql, p);
    const rows = [];
    for (const [, id, from, to] of windows)
      for (const row of await source(sql, [
        p[Number(from) - 1],
        p[Number(to) - 1],
      ]))
        rows.push({ ...row, period_id: Number(id) });
    return rows;
  };
const filter: DataFilter = {
  from: "2024-03-30",
  to: "2024-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const row = {
  billed: 100,
  conversion_billed: 100,
  captured: 80,
  advised: 40,
  admitted: 30,
  pipeline: 12,
  slms: 2,
  master_source_rows: 10,
  pet_advised: 20,
  pet_converted: 10,
};
it("returns 13 real months and clamped custom comparison windows with bounded reads", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const load = createMetricsLoader(async (sql, params) => {
    calls.push({ sql, params });
    return periodSource(async () => [row])(sql, params);
  });
  expect((await load(filter)).periods).toBeUndefined();
  calls.length = 0;
  const result = await load(filter, true);
  const periods = result.periods!;
  expect(periods.months).toHaveLength(13);
  expect(periods.months[0]).toMatchObject({
    from: "2023-03-01",
    to: "2023-03-31",
  });
  expect(periods.months[11]).toMatchObject({
    from: "2024-02-01",
    to: "2024-02-29",
  });
  expect(periods.months[12]).toMatchObject({
    from: "2024-03-01",
    to: "2024-03-31",
  });
  expect(periods.previous.MoM).toMatchObject({
    from: "2024-02-29",
    to: "2024-02-29",
  });
  expect(periods.previous.QoQ).toMatchObject({
    from: "2023-12-30",
    to: "2023-12-31",
  });
  expect(periods.previous.YoY).toMatchObject({
    from: "2023-03-30",
    to: "2023-03-31",
  });
  expect(calls).toHaveLength(6);
  expect(result.units[0].facts.pipeline).toBe(12);
  for (const period of [
    ...periods.months,
    ...Object.values(periods.previous),
  ]) {
    expect(period.units[0].metrics.C6).toMatchObject({
      value: null,
      status: "unavailable",
    });
    expect(period.units[0].facts.pipeline).toBeNull();
    expect(period.units[0].metrics.C10.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ pipeline: null })]),
    );
  }
  const grouped = calls.filter((q) => q.sql.includes("windows AS ("));
  // Four fact tables and OPP/LINAC/USG's read.
  expect(grouped).toHaveLength(5);
  // Current window plus 13 months and 3 comparisons, all in one read.
  for (const q of grouped) {
    expect(q.sql.match(/::integer period_id/g)).toHaveLength(17);
    expect(q.sql).toContain("GROUP BY");
    const binds = [...q.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.max(...binds)).toBe(q.params.length);
    expect(new Set(binds).size).toBe(q.params.length);
    expect(q.params.every((p) => !Array.isArray(p))).toBe(true);
  }
});
it("preserves February month-end, leap years, year transitions and caps the last bucket", async () => {
  const load = createMetricsLoader(periodSource(async () => [row]));
  const leap = (
    await load({ ...filter, from: "2024-02-29", to: "2024-02-29" }, true)
  ).periods!;
  expect(leap.previous.MoM).toMatchObject({
    from: "2024-01-31",
    to: "2024-01-31",
  });
  expect(leap.previous.YoY).toMatchObject({
    from: "2023-02-28",
    to: "2023-02-28",
  });
  const partial = (
    await load({ ...filter, from: "2025-01-05", to: "2025-01-15" }, true)
  ).periods!;
  expect(partial.months[12]).toMatchObject({
    from: "2025-01-01",
    to: "2025-01-15",
  });
  expect(partial.previous.MoM).toMatchObject({
    from: "2024-12-05",
    to: "2024-12-15",
  });
});
it("retains numeric evidence for weighted rates, including zero, without inventing missing feeds", async () => {
  const result = await createMetricsLoader(
    periodSource(async (_, p) => [
      {
        ...row,
        pet_converted: p[0] === "2024-02-01" ? 1 : 45,
        pet_advised: p[0] === "2024-02-01" ? 10 : 90,
      },
    ]),
  )(filter, true);
  const rates = result
    .periods!.months.slice(11)
    .map((p) => p.units[0].metrics.G3);
  expect(rates.map((r) => [r.numerator, r.denominator])).toEqual([
    [1, 10],
    [45, 90],
  ]);
  expect(
    (rates.reduce((s, r) => s + r.numerator!, 0) /
      rates.reduce((s, r) => s + r.denominator!, 0)) *
      100,
  ).toBe(46);
  const zero = (
    await createMetricsLoader(async () => [{ ...row, advised: 0 }])(filter)
  ).units[0].metrics.G1;
  expect(zero).toEqual({
    value: null,
    status: "no-data",
    reason: "Zero denominator",
    numerator: 30,
    denominator: 0,
  });
  const absent = (
    await createMetricsLoader(
      periodSource(async () => [{ ...row, master_source_rows: 0 }]),
    )(filter, true)
  ).periods!.months[0].units[0].metrics.G3;
  expect(absent).toEqual({
    value: null,
    status: "no-source",
    reason: "No billing feed rows in selected period",
  });
  const missing = (await createMetricsLoader(async () => [{}])(filter)).units[0]
    .metrics.G1;
  expect(missing.numerator).toBeUndefined();
  expect(missing.status).toBe("unavailable");
});
it("preserves source failure, unsupported filters and authorized scope in every period", async () => {
  let calls = 0;
  const load = createMetricsLoader(async (_, params) => {
    calls++;
    expect(params).not.toContain("banjaracopc");
    throw new Error("private source message");
  });
  const result = await load(filter, true);
  expect(calls).toBe(6);
  expect(
    result.periods!.months.every(
      (p) => p.units[0].metrics.G1.status === "unavailable",
    ),
  ).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private source message");
});

it("does not mistake a missing/null window identifier for a confirmed first-month aggregate", async () => {
  for (const period_id of [undefined, null, "", -1, 16]) {
    const result = await createMetricsLoader(async () => [
      { ...row, period_id },
    ])(filter, true);
    expect(result.periods!.months[0].units[0].metrics.G1.status).toBe(
      "unavailable",
    );
  }
});
it("isolates grouped matrix/service failures without losing healthy core periods", async () => {
  const result = await createMetricsLoader(async (sql, p) => {
    if (sql.includes("care.master"))
      throw new Error("private aggregate failure");
    return periodSource(async () => [{ ...row, lost: 0, reason: 7 }])(sql, p);
  })(filter, true);
  for (const period of [
    ...result.periods!.months,
    ...Object.values(result.periods!.previous),
  ]) {
    expect(period.units[0].metrics.G1.value).toBe(75);
    expect(period.units[0].metrics.G3.status).toBe("unavailable");
    expect(period.units[0].metrics.U11.status).toBe("unavailable");
  }
  expect(JSON.stringify(result)).not.toContain("private aggregate failure");
});
