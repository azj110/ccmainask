import { describe, expect, it } from "vitest";
import {
  createSectionLoader,
  momGrid,
  pricedValue,
  unpricedNote,
} from "../src/octa/data/sections.js";
import { lateRequests } from "../src/octa/data/late.js";
import type { DataFilter } from "../src/octa/data/engine.js";

const filter: DataFilter = {
  from: "2026-11-01",
  to: "2026-11-19",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};

describe("pipeline value totals the priced leads (K16)", () => {
  const rows = [
    { department: "Cardiology", leads: 4, value_l: 2, unpriced: 0 },
    { department: "Urology", leads: 3, value_l: null, unpriced: 3 },
    { department: "Dermatology", leads: 1, value_l: null, unpriced: 1 },
  ];
  it("sums what has an ARPD and names what it leaves out", () => {
    expect(pricedValue(rows)).toEqual({
      valueL: 2,
      unpriced: 4,
      departments: ["Dermatology", "Urology"],
      note: "Excludes 4 open leads in departments with no ARPD (Dermatology, Urology)",
    });
  });
  it("is no figure when no open lead is priced, and ₹0 with no open lead", () => {
    expect(pricedValue(rows.slice(1)).valueL).toBeNull();
    expect(pricedValue([]).valueL).toBe(0);
    expect(pricedValue([]).note).toBeNull();
    expect(unpricedNote(1, ["Urology"])).toBe(
      "Excludes 1 open lead in a department with no ARPD (Urology)",
    );
  });
});

describe("the Reports page's month-on-month grid", () => {
  const current = [
    {
      department: "Cardiology",
      doctor: "Dr A",
      billed: 100,
      captured: 80,
      // Billed rows with a capture on the recon key (owner decision 2026-12-01).
      matched: 75,
      advised: 10,
      admitted: 6,
      his_adm: 8,
      lost: 2,
      revenue_l: 1.5,
      revenue_known: 3,
    },
    {
      department: "Urology",
      doctor: "Dr B",
      billed: 0,
      captured: 0,
      matched: 0,
      advised: 0,
      admitted: 0,
      his_adm: 0,
      lost: 0,
      revenue_l: null,
      revenue_known: 0,
    },
    {
      department: "Urology",
      doctor: "Dr C",
      billed: 50,
      captured: 40,
      matched: 40,
      advised: 5,
      admitted: 2,
      his_adm: 3,
      lost: 1,
      revenue_l: null,
      revenue_known: 0,
    },
  ];
  const months = [
    {
      ym: "2026-03",
      department: "Cardiology",
      doctor: "Dr A",
      advised: 7,
      admitted: 5,
    },
    {
      ym: "2026-11",
      department: "Cardiology",
      doctor: "Dr A",
      advised: 10,
      admitted: 6,
    },
  ];
  const open = new Map([
    [
      "Cardiology|Dr A",
      {
        leads: 4,
        value: 2.345,
        challenges: [
          ["Financial", 3],
          ["No challenge marked", 1],
        ] as (readonly [string, number])[],
      },
    ],
    [
      "Urology|Dr C",
      {
        leads: 3,
        value: null,
        challenges: [["No challenge marked", 3]] as (readonly [
          string,
          number,
        ])[],
      },
    ],
  ]);
  const grid = (over: Partial<Parameters<typeof momGrid>[0]> = {}) =>
    momGrid({
      current,
      months,
      open,
      to: "2026-11-19",
      maskOpdVolume: false,
      caseMix: false,
      valueNote: null,
      ...over,
    });
  it("keeps the tracker's 28 columns, nine months ending at the window", () => {
    const { momHeaders, momData } = grid();
    expect(momHeaders).toHaveLength(28);
    expect(momHeaders[2]).toBe("Mar 26 Adv-Adm");
    expect(momHeaders[10]).toBe("Nov 26 Adv-Adm");
    expect(momData[0]).toHaveLength(28);
  });
  it("fills every month from the monthly read; a month without leads is 0-0", () => {
    const a = grid().momData[0]!;
    expect(a[2]).toBe("7-5");
    expect(a[3]).toBe("0-0");
    expect(a[10]).toBe("10-6");
    expect(a[11]).toBe("10-6");
  });
  it("fills billed, compliance, HIS admissions, OP to IP, pipeline and revenue", () => {
    const a = grid().momData[0]!;
    // Compliance % is matched ÷ billed: 75 / 100 = 0.75, beside the 80 captured.
    expect(a.slice(12, 25)).toEqual([
      100, 80, 0.75, 10, 0.125, 6, 8, 0.08, 4, 0.4, 2.35, 2, 0.2,
    ]);
    expect(a[25]).toBeNull();
    expect(a[26]).toBe(150000);
    expect(a[27]).toBe("Financial: 3 · No challenge marked: 1");
  });
  it("leaves a rate with nothing to divide blank, and no open lead a real zero", () => {
    const b = grid().momData[1]!;
    expect(b[14]).toBeNull();
    expect(b[19]).toBeNull();
    expect(b[20]).toBe(0);
    expect(b[22]).toBe(0);
    expect(b[26]).toBe(0);
    expect(b[27]).toBeNull();
  });
  it("keeps unpriced value and unrecorded revenue blank, and says why", () => {
    const c = grid({ valueNote: "Excludes 3 open leads" });
    expect(c.momData[2]![22]).toBeNull();
    expect(c.momData[2]![26]).toBeNull();
    expect(c.momNotes[22]).toContain("Excludes 3 open leads");
    expect(c.momNotes[25]).toMatch(/^Not available/);
    expect(c.momNotes[26]).toContain("revenue");
  });
  it("blanks the months, never zeros them, when the monthly read fails", () => {
    const g = grid({ months: null });
    expect(g.momData[0]!.slice(2, 11)).toEqual(Array(9).fill(null));
    expect(g.momNotes[2]).toMatch(/failed/);
  });
  it("shows no OPD volume or rate on it under the mask, and no billed rate under a case mix", () => {
    const masked = grid({ maskOpdVolume: true }).momData[0]!;
    expect([masked[12], masked[14], masked[19]]).toEqual([null, null, null]);
    const mix = grid({ caseMix: true }).momData[0]!;
    expect(mix[14]).toBeNull();
  });
  it("is the Reports section's own: no later engine read overwrites it", () => {
    expect(lateRequests("op", "admin").map((r) => r.part)).not.toContain("mom");
  });
});

describe("the Reports section reads its month-on-month grid", () => {
  it("returns the grid with the Flash report, with the gap of the priced value stated", async () => {
    const seen: string[] = [];
    const source = async (sql: string) => {
      seen.push(sql);
      if (sql.includes(" his_adm FROM u "))
        return [
          {
            department: "Cardiology",
            doctor: "Dr A",
            billed: 100,
            captured: 80,
            advised: 10,
            admitted: 6,
            lost: 2,
            his_adm: 8,
            revenue_l: null,
            revenue_known: 0,
          },
        ];
      if (sql.includes(" band,COUNT(*) leads,"))
        return [
          {
            department: "Cardiology",
            doctor: "Dr A",
            challenge: "(blank)",
            leads: 4,
            value_l: 2,
            unpriced: 0,
          },
          {
            department: "Urology",
            doctor: "Dr U",
            challenge: "Financial",
            leads: 3,
            value_l: null,
            unpriced: 3,
          },
        ];
      if (sql.includes(" ym,"))
        return [
          {
            ym: "2026-04",
            department: "Cardiology",
            doctor: "Dr A",
            advised: 9,
            admitted: 7,
          },
        ];
      return [];
    };
    const r = await createSectionLoader(source)("reports", filter);
    const reports = r.patch.reports as {
      flash: unknown[][];
      momData: unknown[][];
      flashValueNote: string;
    };
    expect(r.available).toEqual(["reportsFlash", "reportsMom"]);
    expect(reports.momData[0]![3]).toBe("9-7");
    expect(reports.momData[0]![27]).toBe("No challenge marked: 4");
    expect(reports.flash[0]![6]).toBe(2);
    expect(reports.flashValueNote).toBe(
      "Excludes 3 open leads in a department with no ARPD (Urology)",
    );
    const monthly = seen.find((q) => q.includes(" ym,"))!;
    expect(monthly).toContain("DATEADD(month,-8,");
  });
});

describe("the SLM report's Prescription capture (%)", () => {
  const source = async (sql: string) => {
    if (sql.includes("SUM(is_open)"))
      return [
        { slm: "S1", department: "Ortho", doctor: "Dr X", captured: 30 },
        { slm: "S1", department: "Ortho", doctor: "Dr Y", captured: 10 },
        { slm: "S2", department: "Ortho", doctor: "Dr Y", captured: 5 },
        { slm: "S2", department: "Ortho", doctor: "Dr Z", captured: 0 },
      ].map((r) => ({
        advised: 1,
        won: 0,
        lost: 0,
        pipeline: 0,
        pipeline_window: 0,
        ...r,
      }));
    if (sql.includes(" his_adm FROM u "))
      return [
        { department: "Ortho", doctor: "Dr X", billed: 20 },
        { department: "Ortho", doctor: "Dr Y", billed: 20 },
        { department: "Ortho", doctor: "Dr Z", billed: 50 },
      ];
    return [];
  };
  it("divides an SLM's captures by the OPD billed of the doctors they are on", async () => {
    const r = await createSectionLoader(source)("slm", filter);
    const slm = (
      r.patch.db as {
        slm: { report: unknown[][]; reportTotal: { rxCap: number | null } };
      }
    ).slm;
    // S1: 40 captured over Dr X and Dr Y's 40 billed; S2: 5 over Dr Y's 20 (Dr Z has no capture).
    expect(slm.report.map((row) => [row[0], row[9]])).toEqual([
      ["S1", 100],
      ["S2", 25],
    ]);
    expect(slm.reportTotal.rxCap).toBe(112.5);
  });
  it("shows none under a case mix filter, which OPD billed has no field for", async () => {
    const r = await createSectionLoader(source)("slm", {
      ...filter,
      casemix: "Surgical",
    });
    const slm = (r.patch.db as { slm: { report: unknown[][] } }).slm;
    expect(slm.report.every((row) => row[9] === null)).toBe(true);
  });
});
