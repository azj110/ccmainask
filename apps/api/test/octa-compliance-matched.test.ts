// Owner decision 2026-12-01 (Ritesh Mittal): prescription capture compliance = matched ÷ OPD billed,
// never above 100%. Matched is the billed visit rows with an OCTA capture on the recon key: unit +
// UHID + date + doctor + department, the bill's doctor and department in OCTA's spelling through
// care.doc. Synthetic rows only; every expected figure is worked out by hand in the comments.
import { afterEach, describe, expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
  type MetricsUnit,
} from "../src/octa/data/engine.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { poolMetrics } from "../src/octa/data/payload.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import {
  coveredBilling,
  leadRow,
  metricFixture,
} from "./fixtures/metric-sqlite.js";

const HITECH = UNIT_BY_KEY.get("hitech")!;
const BANJARA = UNIT_BY_KEY.get("banjara")!;
const COPC = UNIT_BY_KEY.get("copc")!;
const december = (over: Partial<DataFilter> = {}): DataFilter => ({
  from: "2026-12-01",
  to: "2026-12-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
  ...over,
});

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
});

/**
 * Hitech, March 2026. care.doc maps HIS "OP A" to OCTA "A" (Cardiology) and "OP B" to "B"
 * (Neurology); octa_dep is written as the captures write their department ("Raw A", "Raw B").
 *   bill 1: 10 Mar, UHID 1, OP A  captured twice by A that day       -> matched once
 *   bill 2: 10 Mar, UHID 2, OP A  captured that day, but by B        -> another doctor, no match
 *   bill 3: 11 Mar, UHID 3, OP A  captured by A on 12 Mar            -> another date, no match
 *   bill 4: 10 Mar, UHID 4, OP B  captured by B that day             -> matched
 * plus A's captures of UHIDs 5, 6 and 7 with no bill at all.
 * Billed 4. Captured 2 + 1 + 1 + 1 + 3 = 8, twice the bills. Matched 2, so compliance 2 / 4 = 50%.
 */
function hitech() {
  const f = metricFixture("2026-12-31");
  close = f.close;
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ["HITECH", "OP B", "B", "Neurology", "Dr B", "Raw B", "NEURO"],
  ]);
  f.insert("opvisit", [
    [HITECH.opvisit, "2026-12-10", "1", "OP A", "CASH PATIENT"],
    [HITECH.opvisit, "2026-12-10", "2", "OP A", "CASH PATIENT"],
    [HITECH.opvisit, "2026-12-11", "3", "OP A", "CASH PATIENT"],
    [HITECH.opvisit, "2026-12-10", "4", "OP B", "CASH PATIENT"],
  ]);
  const at = (doctor: string, uhid: string, date = "2026-12-10") =>
    leadRow(HITECH.captured, doctor, uhid, { date });
  f.insert("opd_captured_ultimate", [
    at("A", "1"),
    at("A", "1"),
    at("B", "2"),
    at("A", "3", "2026-12-12"),
    at("B", "4"),
    at("A", "5"),
    at("A", "6"),
    at("A", "7"),
  ]);
  return f;
}

describe("compliance is matched ÷ billed", () => {
  it("counts a bill once however many captures it has, and never a capture on another doctor or date", async () => {
    const f = hitech();
    const [unit] = (
      await createMetricsLoader(coveredBilling(f.source))(december(), false)
    ).units;
    expect(unit!.facts).toMatchObject({
      billed: 4,
      captured: 8,
      matched: 2,
      conversionMatched: 2,
    });
    expect(unit!.metrics.U4).toMatchObject({
      numerator: 2,
      denominator: 4,
      value: 50,
    });
  });

  it("stays at or under 100% when captures outnumber bills, and a capture without a bill adds nothing", async () => {
    const f = hitech();
    // Ten more captures of A with no bill: captured 18, matched still 2.
    f.insert(
      "opd_captured_ultimate",
      Array.from({ length: 10 }, (_, i) =>
        leadRow(HITECH.captured, "A", String(100 + i), { date: "2026-12-10" }),
      ),
    );
    const [unit] = (
      await createMetricsLoader(coveredBilling(f.source))(december(), false)
    ).units;
    expect(unit!.facts.captured).toBe(18);
    expect(unit!.metrics.U4).toMatchObject({ numerator: 2, value: 50 });
    // Even when every bill has its capture: bills 2 and 3 now match too, 4 / 4 = 100%, not 19 / 4.
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "A", "2", { date: "2026-12-10" }),
      leadRow(HITECH.captured, "A", "3", { date: "2026-12-11" }),
    ]);
    const [all] = (
      await createMetricsLoader(coveredBilling(f.source))(december(), false)
    ).units;
    expect(all!.facts.captured).toBe(20);
    expect(all!.metrics.U4).toMatchObject({
      numerator: 4,
      denominator: 4,
      value: 100,
    });
  });

  it("sends matched by department and doctor, beside billed, captured and EMR", async () => {
    const f = hitech();
    const r = await createSectionLoader(f.source)("compliance", december());
    const c = (r.patch.db as { compliance: Record<string, unknown> })
      .compliance;
    // Cardiology (A): bills 1-3, matched 1 (bill 1); captured 2 + 1 + 3 = 6 (UHIDs 1, 1, 3, 5, 6, 7).
    // Neurology (B): bill 4, matched 1; captured 2 (UHIDs 2 and 4). No EMR capture.
    expect(c.depts).toEqual([
      ["Cardiology", 3, 6, 0, 1],
      ["Neurology", 1, 2, 0, 1],
    ]);
    expect(c.deptDoctors).toEqual({
      Cardiology: [["Dr A", 3, 6, 0, 1]],
      Neurology: [["Dr B", 1, 2, 0, 1]],
    });
    // Filtered to Cardiology: 1 of 3 bills, 33.3%, though 6 were captured.
    const narrowed = await createSectionLoader(f.source)(
      "compliance",
      december(),
      {
        cardFilter: { department: "Cardiology" },
      },
    );
    expect(narrowed.cards).toMatchObject({
      billed: 3,
      captured: 6,
      matched: 1,
      rate: 33.3,
    });
  });

  it("rolls COPC's matched into Banjara as its billed, and matches a bill only at its own hospital", async () => {
    const f = metricFixture("2026-12-31");
    close = f.close;
    f.insert("doc", [
      ["BANJARA", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ]);
    // Banjara bills UHID 20 (captured at Banjara). COPC bills 21 (captured at COPC) and 22, whose
    // only capture is at Banjara: another unit's capture, so no match.
    f.insert("opvisit", [
      [BANJARA.opvisit, "2026-12-10", "20", "OP A", "CASH PATIENT"],
      [COPC.opvisit, "2026-12-10", "21", "OP A", "CASH PATIENT"],
      [COPC.opvisit, "2026-12-10", "22", "OP A", "CASH PATIENT"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(BANJARA.captured, "A", "20", { date: "2026-12-10" }),
      leadRow(COPC.captured, "A", "21", { date: "2026-12-10" }),
      leadRow(BANJARA.captured, "A", "22", { date: "2026-12-10" }),
    ]);
    const { units } = await createMetricsLoader(coveredBilling(f.source))(
      december({ unitKeys: ["banjara", "copc"] }),
      false,
    );
    const banjara = units.find((u) => u.key === "banjara")!;
    // Own: 1 of 1. With COPC rolled in: bills 20, 21, 22, matched 20 and 21, so 2 / 3 = 66.67%.
    expect(banjara.facts).toMatchObject({
      billed: 1,
      matched: 1,
      conversionBilled: 3,
      conversionMatched: 2,
    });
    expect(banjara.metrics.U4).toMatchObject({
      numerator: 2,
      denominator: 3,
      value: 66.67,
    });
  });
});

describe("compliance cut-over, 1 Dec 2026 (owner decision 2026-12-03)", () => {
  let close = () => {};
  afterEach(() => close());
  it("counts days before 1 Dec the reported way (captured) and days from it as matched, in one figure", async () => {
    const f = metricFixture("2026-12-31");
    close = f.close;
    f.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ]);
    // 30 Nov: two bills, three captures (one with no bill). 1 Dec: two bills, one captured.
    f.insert("opvisit", [
      [HITECH.opvisit, "2026-11-30", "1", "OP A", "CASH PATIENT"],
      [HITECH.opvisit, "2026-11-30", "2", "OP A", "CASH PATIENT"],
      [HITECH.opvisit, "2026-12-01", "3", "OP A", "CASH PATIENT"],
      [HITECH.opvisit, "2026-12-01", "4", "OP A", "CASH PATIENT"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "A", "1", { date: "2026-11-30" }),
      leadRow(HITECH.captured, "A", "2", { date: "2026-11-30" }),
      leadRow(HITECH.captured, "A", "9", { date: "2026-11-30" }),
      leadRow(HITECH.captured, "A", "3", { date: "2026-12-01" }),
    ]);
    const load = (from: string, to: string) =>
      createMetricsLoader(coveredBilling(f.source))(
        december({ from, to }),
        false,
      );
    // November alone: 3 captures over 2 bills, 150%, as reported.
    const nov = (await load("2026-11-30", "2026-11-30")).units[0]!;
    expect(nov.metrics.U4).toMatchObject({
      numerator: 3,
      denominator: 2,
      value: 150,
    });
    // December alone: 1 of 2 bills captured.
    const dec = (await load("2026-12-01", "2026-12-01")).units[0]!;
    expect(dec.metrics.U4).toMatchObject({
      numerator: 1,
      denominator: 2,
      value: 50,
    });
    // Across the day: 3 + 1 over 2 + 2.
    const both = (await load("2026-11-30", "2026-12-01")).units[0]!;
    expect(both.metrics.U4).toMatchObject({
      numerator: 4,
      denominator: 4,
      value: 100,
    });
  });
});

describe("group totals", () => {
  const unit = (key: string, matched: number, billed: number): MetricsUnit => ({
    key,
    label: key,
    metrics: {
      U4: {
        value: Math.round((matched / billed) * 10000) / 100,
        status: "available",
        numerator: matched,
        denominator: billed,
      },
    },
    facts: {
      billed,
      conversionBilled: billed,
      matched,
      conversionMatched: matched,
    },
  });
  it("sum matched and billed, then divide: never an average of the units' rates", () => {
    // Hitech 30 / 40 = 75%, Nampally 10 / 60 = 16.67%. Pooled (30 + 10) / (40 + 60) = 40%, where the
    // average of the two rates would read 45.83%.
    const pooled = poolMetrics([
      unit("hitech", 30, 40),
      unit("nampally", 10, 60),
    ]);
    expect(pooled.metrics.U4).toMatchObject({
      numerator: 40,
      denominator: 100,
      value: 40,
    });
    expect(pooled.facts).toMatchObject({
      matched: 40,
      billed: 100,
      conversionMatched: 40,
      conversionBilled: 100,
    });
  });
});
