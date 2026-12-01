import { describe, expect, it, vi } from "vitest";
import {
  bestInClass,
  BIC_MIN_CAPTURED,
  createSectionLoader,
  deptEconomics,
  OPPORTUNITY_DAYS,
  specialtyPeerRate,
} from "../src/octa/data/sections.js";
import type { DataFilter } from "../src/octa/data/engine.js";
import { groupMatrixSql } from "../src/octa/data/sections.js";

// Synthetic rows only: what each section read is given, never a real figure.
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-18",
  unitKeys: ["hitech", "nampally"],
  payor: "All",
  casemix: "All",
  base: "op",
};
type Rows = Record<string, unknown>[];
const row = (over: Record<string, unknown>) => ({
  department: "Cardiology",
  doctor: "Synthetic A",
  billed: 200,
  captured: 100,
  // Billed rows with a capture on the recon key (owner decision 2026-12-01).
  matched: 90,
  emr: 10,
  advised: 20,
  admitted: 10,
  lost: 2,
  revenue_l: 5,
  revenue_known: 10,
  his_adm: 16,
  ...over,
});
const current: Rows = [
  row({}),
  // B has more captures (100) than bills (50): only 40 of the 50 bills have one.
  row({
    doctor: "Synthetic B",
    billed: 50,
    matched: 40,
    his_adm: 0,
    admitted: 0,
  }),
  row({ department: "Dermatology", doctor: "Synthetic C", his_adm: null }),
];
const prior: Rows = [row({ billed: 100, his_adm: 10 })];
const econ: Rows = [
  {
    arpd_unit: "hi-tech",
    department: "Cardiology",
    billed: 300,
    captured: 240,
    advised: 48,
    admitted: 36,
    price: 200000,
  },
  {
    arpd_unit: "namapally",
    department: "Cardiology",
    billed: 100,
    captured: 60,
    advised: 12,
    admitted: 6,
    price: 100000,
  },
  {
    arpd_unit: "hi-tech",
    department: "Dermatology",
    billed: 500,
    captured: 400,
    advised: 4,
    admitted: 0,
    price: null,
  },
];
function loader() {
  const source = vi.fn(async (sql: string, values: unknown[]) => {
    if (sql.includes("price FROM u")) return econ;
    if (sql.includes(" his_adm FROM u "))
      return values.includes("2026-02-01") ? prior : current;
    if (sql.includes("never_called"))
      return [{ surgical: 1, medical: 2, never_called: 0 }];
    return [];
  });
  return { source, load: createSectionLoader(source) };
}

describe("Flash: OP to IP per doctor", () => {
  it("divides HIS admissions by OPD billed for MTD and the same days last month", async () => {
    const r = await loader().load("reports", filter);
    const flash = (r.patch.reports as { flash: unknown[][] }).flash;
    const a = flash.find((x) => x[1] === "Synthetic A")!;
    expect(a.slice(9, 12)).toEqual([8, 10, -2]);
    // No HIS admission row last month: no LMTD, so no MoM Var either.
    const b = flash.find((x) => x[1] === "Synthetic B")!;
    expect(b.slice(9, 12)).toEqual([0, null, null]);
    // HIS admissions blank is not a zero.
    expect(flash.find((x) => x[1] === "Synthetic C")![9]).toBeNull();
  });
  it("shows no OP to IP where OPD volume is masked", async () => {
    const r = await loader().load("reports", filter, { maskOpdVolume: true });
    const flash = (r.patch.reports as { flash: unknown[][] }).flash;
    expect(
      flash.every((x) => x[9] === null && x[10] === null && x[11] === null),
    ).toBe(true);
  });
});

describe("Conversion: HIS admissions on the rows and the filtered cards", () => {
  it("fills Cardiology's doctors with billed, HIS admissions and OP to IP", async () => {
    const r = await loader().load("conversion", filter);
    const cv = (r.patch.db as { conversion: Record<string, unknown[][]> })
      .conversion;
    // Compliance % is matched ÷ billed: 90 / 200 = 45, beside 100 captured.
    expect(cv.cardiologyDoctors![0]).toEqual([
      "Synthetic A",
      200,
      16,
      8,
      100,
      45,
      20,
      20,
      10,
      50,
    ]);
    expect(cv.depts!.find((d) => d[0] === "Cardiology")!.slice(1, 4)).toEqual([
      250, 16, 6.4,
    ]);
  });
  it("counts HIS admissions and OP to IP for a selected department", async () => {
    const r = await loader().load("conversion", filter, {
      cardFilter: { department: "Cardiology" },
    });
    expect(r.cards).toMatchObject({
      billed: 250,
      hisAdm: 16,
      opip: 6.4,
      revenue: null,
    });
  });
});

describe("Command Center: capture-gap opportunity inputs", () => {
  it("rolls each department up from its units, OPD-weighting the ARPD", () => {
    const e = deptEconomics(econ);
    expect(e.Cardiology).toEqual({
      opd3mo: 400,
      captured: 300,
      advised: 60,
      admitted: 42,
      adv: 0.2,
      conv: 0.7,
      arpd: 175000,
      arpdMissing: [],
    });
    // No ARPD: the counts stay, the price is absent, never a sample.
    expect(e.Dermatology).toMatchObject({
      opd3mo: 500,
      arpd: null,
      arpdMissing: ["hi-tech"],
    });
  });
  it("sends the economics and the window's departments, over 90 days to the window's end", async () => {
    const { source, load } = loader();
    const r = await load("command", filter);
    expect(r.available).toContain("deptEcon");
    expect(Object.keys(r.patch.deptEcon as object).sort()).toEqual([
      "Cardiology",
      "Dermatology",
    ]);
    expect(r.patch.deptEconWindow).toEqual({
      from: "2025-12-19",
      to: "2026-03-18",
      days: OPPORTUNITY_DAYS,
    });
    const call = source.mock.calls.find(([sql]) =>
      sql.includes("price FROM u"),
    )!;
    expect(call[1]).toEqual(
      expect.arrayContaining(["2025-12-19", "2026-03-18"]),
    );
    const depts = (r.patch.db as { compliance: { depts: unknown[][] } })
      .compliance.depts;
    // [name, billed, captured, emr, matched]: matched 90 + 40.
    expect(depts.find((d) => d[0] === "Cardiology")).toEqual([
      "Cardiology",
      250,
      200,
      20,
      130,
    ]);
  });
  it("reads nothing for it where OPD volume is masked", async () => {
    const { source, load } = loader();
    const r = await load("command", filter, { maskOpdVolume: true });
    expect(r.unavailable.deptEcon).toBeTruthy();
    expect(r.patch.deptEcon).toEqual({});
    expect(
      source.mock.calls.some(([sql]) => sql.includes("price FROM u")),
    ).toBe(false);
  });
});

describe("Advised: best in class", () => {
  it(`needs ${BIC_MIN_CAPTURED} captured, then takes the highest advised share`, () => {
    const rows = [
      { department: "Cardiology", doctor: "Few", captured: 5, ct: 5 },
      { department: "Cardiology", doctor: "Steady", captured: 40, ct: 10 },
      { department: "Neuro", doctor: "Top", captured: 20, ct: 8 },
      { department: "Neuro", doctor: "(unmapped)", captured: 90, ct: 80 },
    ];
    expect(bestInClass(rows, "ct")).toEqual({
      doctor: "Top",
      department: "Neuro",
      rate: 40,
    });
    expect(bestInClass(rows.slice(0, 1), "ct")).toBeNull();
  });
});

describe("Doctor page: How You Compare", () => {
  const rows = [
    row({
      doctor: "Dr Self",
      advised: 10,
      admitted: 9,
      billed: 100,
      his_adm: 9,
    }),
    row({
      doctor: "Dr Peer",
      advised: 30,
      admitted: 15,
      billed: 300,
      his_adm: 30,
    }),
    row({
      doctor: "Dr Other",
      advised: 10,
      admitted: 5,
      billed: 100,
      his_adm: 0,
    }),
    row({ department: "Neuro", doctor: "Dr Alone" }),
  ];
  it("pools the specialty across the units read without him, on the base's rate", () => {
    expect(specialtyPeerRate(rows, "dr self", "advised")).toEqual({
      value: 50,
      status: "available",
    });
    expect(specialtyPeerRate(rows, "Dr Self", "op")).toEqual({
      value: 7.5,
      status: "available",
    });
  });
  it("is hidden under two doctors, and refuses a doctor with no single specialty", () => {
    expect(specialtyPeerRate(rows, "Dr Alone", "advised")).toMatchObject({
      value: null,
      reason: "Fewer than two doctors in specialty cohort",
    });
    const split = [...rows, row({ department: "Neuro", doctor: "Dr Self" })];
    expect(specialtyPeerRate(split, "Dr Self", "advised").value).toBeNull();
    expect(specialtyPeerRate(rows, "Dr Nobody", "advised").value).toBeNull();
  });
});

describe("How you compare: the viewer's units only (owner decision 2026-11-19)", () => {
  const base: DataFilter = {
    from: "2026-11-01",
    to: "2026-11-15",
    unitKeys: ["hitech"],
    payor: "All",
    casemix: "All",
    base: "advised",
  };
  it("reads peers from the viewer's authorized units, never every unit", () => {
    const viewer = groupMatrixSql({
      ...base,
      peerUnitKeys: ["hitech", "nampally"],
    });
    const units = (v: unknown[]) => JSON.stringify(v);
    expect(units(viewer.values)).toContain("NAMPALLY");
    expect(units(viewer.values)).not.toMatch(/Bhubaneswar|Indore|Raipur/i);
    // Without a viewer scope, only the units read: still never the whole group.
    const own = groupMatrixSql(base);
    expect(units(own.values)).not.toContain("NAMPALLY");
  });
});
