import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PLANTED,
  SYNTHETIC_SEED,
  daysBetween,
  feedRows,
  makeSynthetic,
  synthetic,
  type AdviceRow,
} from "./synthetic.js";

const digest = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const rate = (rows: AdviceRow[]) =>
  rows.filter((a) => a.lead_outcome === "Converted").length / rows.length;

describe("synthetic dataset", () => {
  const data = synthetic();

  it("is deterministic for one seed and differs for another", () => {
    expect(digest(makeSynthetic(SYNTHETIC_SEED))).toBe(digest(data));
    expect(digest(makeSynthetic(SYNTHETIC_SEED + 1))).not.toBe(digest(data));
  });

  it("has 2 units, 40 doctors, 6 SLMs and 90 days of every table", () => {
    expect(data.units).toHaveLength(2);
    expect(data.doctors).toHaveLength(40);
    expect(data.slms).toHaveLength(6);
    expect(data.days).toHaveLength(90);
    expect(data.days[89]).toBe("2026-11-30");
    for (const table of [
      data.opd_visit,
      data.advice,
      data.octa_call,
      data.lead_notes,
      data.admission,
    ])
      expect(table.length).toBeGreaterThan(500);
  });

  it("plants a leaking specialty", () => {
    const { unitKey, specialty } = PLANTED.leakingSpecialty;
    const here = data.advice.filter(
      (a) => a.unit_key === unitKey && a.department_label === specialty,
    );
    const elsewhere = data.advice.filter(
      (a) => a.unit_key !== unitKey && a.department_label === specialty,
    );
    expect(here.length).toBeGreaterThan(100);
    expect(rate(here)).toBeLessThan(0.5 * rate(elsewhere));
  });

  it("plants a lagging SLM: late first calls and fewer conversions", () => {
    const { slm, unitKey } = PLANTED.laggingSlm;
    const mine = data.advice.filter((a) => a.slm === slm);
    const peers = data.advice.filter(
      (a) => a.unit_key === unitKey && a.slm !== slm,
    );
    const late = (rows: AdviceRow[]) =>
      rows.filter(
        (a) =>
          a.first_call_date !== null &&
          daysBetween(a.consult_date, a.first_call_date) > 2,
      ).length / rows.length;
    expect(late(mine)).toBeGreaterThan(late(peers) + 0.4);
    expect(rate(mine)).toBeLessThan(0.7 * rate(peers));
  });

  it("plants untouched leads: no call at all for one SLM's leads in a week", () => {
    const { slm, fromDay, toDay } = PLANTED.untouchedLeads;
    const week = data.advice.filter(
      (a) =>
        a.slm === slm && a.consult_date >= fromDay && a.consult_date <= toDay,
    );
    expect(week.length).toBeGreaterThan(20);
    expect(week.every((a) => a.first_call_date === null)).toBe(true);
    expect(week.every((a) => a.lead_outcome === "Open")).toBe(true);
    const ids = new Set(week.map((a) => a.lead_id));
    expect(data.octa_call.some((c) => ids.has(c.lead_id))).toBe(false);
  });

  it("plants a missing feed day: one unit and day with no admission rows, other feeds normal", () => {
    const { unitKey, day } = PLANTED.missingFeedDay;
    const rows = feedRows(data, unitKey, day);
    expect(rows.admission).toBe(0);
    expect(rows.opd).toBeGreaterThan(50);
    expect(rows.advice).toBeGreaterThan(0);
    expect(rows.crm).toBeGreaterThan(0);
    for (const d of data.days)
      if (d !== day)
        expect(feedRows(data, unitKey, d).admission).toBeGreaterThan(0);
  });

  it("holds no real names and no patient details: codes only", () => {
    expect(data.doctors.every((d) => /^DR-[NS]\d{2}$/.test(d.doctorKey))).toBe(
      true,
    );
    expect(data.slms.every((s) => /^SLM-[A-F]$/.test(s.slmKey))).toBe(true);
    expect(data.opd_visit.every((v) => /^SYN\d{6}$/.test(v.uhid))).toBe(true);
    const text = JSON.stringify(data);
    for (const key of [
      "name",
      "phone",
      "mobile",
      "address",
      "age",
      "dob",
      "note_text",
    ])
      expect(text.includes(`"${key}":`)).toBe(false);
    expect(text).not.toMatch(/\+?\d{10,}/);
  });
});
