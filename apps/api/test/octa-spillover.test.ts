import { describe, expect, it } from "vitest";
import type { DataFilter } from "../src/octa/data/engine.js";
import {
  createSectionLoader,
  spilloverMonths,
} from "../src/octa/data/sections.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

// KPI sheet K18 on synthetic rows: last month's advice, admitted in the selected month.
const HOSPITAL = UNIT_BY_KEY.get("hitech")!.admission;
const window = (from: string, to: string): DataFilter => ({
  from,
  to,
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
});
const fixture = () => {
  const f = metricFixture("2026-11-19");
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
  ]);
  const converted = (uhid: string, date: string) =>
    leadRow("hitech", "A", uhid, { date, converted: 1 });
  f.insert("opd_captured_ultimate", [
    converted("s1", "2026-10-20"), // admitted 5 Nov: spillover into November
    converted("s2", "2026-11-02"), // admitted 6 Nov: same month, not spillover
    converted("s3", "2026-09-25"), // admitted 3 Nov: two months back
    converted("s4", "2026-10-28"), // admitted 30 Oct: before November
    converted("s5", "2026-10-15"), // no admission found: not counted
    converted("s6", "2026-10-10"), // admitted at another hospital
    converted("s7", "2026-10-12"), // first admission 14 Oct; the 4 Nov one is a later stay
    converted("s8", "2026-09-20"), // admitted 16 Oct: spillover into October
    leadRow("hitech", "A", "s9", { date: "2026-10-21" }), // advised, not converted
  ]);
  const admission = (uhid: string, date: string, facility = HOSPITAL) => [
    facility,
    date,
    "OP",
    uhid,
    "OP A",
    "CARDIO",
    null,
  ];
  f.insert("admission_report", [
    admission("s1", "2026-11-05"),
    admission("s2", "2026-11-06"),
    admission("s3", "2026-11-03"),
    admission("s4", "2026-10-30"),
    admission("s6", "2026-11-04", "CARE Hospital Banjara Hills"),
    admission("s7", "2026-10-14"),
    admission("s7", "2026-11-04"),
    admission("s8", "2026-10-16"),
    admission("s9", "2026-11-07"),
  ]);
  return f;
};
type Conversion = {
  spillover: number | null;
  depts: unknown[][];
  deptDoctors: Record<string, unknown[][]>;
};
const conversion = async (filter: DataFilter) => {
  const f = fixture();
  try {
    const r = await createSectionLoader(f.source)("conversion", filter);
    return (r.patch.db as { conversion: Conversion }).conversion;
  } finally {
    f.close();
  }
};

describe("Spillover admissions (K18)", () => {
  it("counts last month's converted advice admitted in the selected month, by department and doctor", async () => {
    const c = await conversion(window("2026-11-01", "2026-11-19"));
    expect(c.spillover).toBe(1);
    const cardiology = c.depts.find((d) => d[0] === "Cardiology")!;
    expect(cardiology[16]).toBe(1);
    expect(c.deptDoctors.Cardiology![0]![0]).toBe("Dr A");
    expect(c.deptDoctors.Cardiology![0]![12]).toBe(1);
  });
  it("compares each admission with the month before its own across a window of two months", async () => {
    const c = await conversion(window("2026-10-15", "2026-11-19"));
    // s8 (September advice, October admission) and s1 (October advice, November admission).
    expect(c.spillover).toBe(2);
  });
  it("splits a window into its calendar months, each with the month before", () => {
    expect(spilloverMonths("2026-10-15", "2026-11-19")).toEqual([
      ["2026-10-15", "2026-10-31", "2026-09-01", "2026-09-30"],
      ["2026-11-01", "2026-11-19", "2026-10-01", "2026-10-31"],
    ]);
    expect(spilloverMonths("2026-01-01", "2026-01-31")).toEqual([
      ["2026-01-01", "2026-01-31", "2025-12-01", "2025-12-31"],
    ]);
  });
});
