import { BILL_PAYOR } from "../src/octa/data/cohort.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  createSectionLoader,
  conversionGap,
} from "../src/octa/data/sections.js";
import type { DataFilter } from "../src/octa/data/engine.js";

const filter: DataFilter = {
  from: "2026-03-10",
  to: "2026-03-31",
  unitKeys: ["hitech", "nampally"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
type Rows = Record<string, unknown>[];
const matrix: Rows = [
  {
    department: "Cardiology",
    doctor: "Synthetic A",
    billed: "100",
    captured: "80",
    // Billed rows with a capture on the recon key (owner decision 2026-12-01).
    matched: "70",
    emr: "20",
    advised: "10",
    admitted: "5",
    lost: "2",
  },
  {
    department: "Cardiology",
    doctor: "Synthetic B",
    billed: "50",
    captured: "50",
    matched: "45",
    emr: "0",
    advised: "0",
    admitted: "0",
    lost: "0",
  },
];
const route = (sql: string): Rows => {
  // The Conversion tabs' own read: one unit, one doctor, every service.
  if (sql.includes(" linac_dept,"))
    return [
      {
        unit_key: "hitech",
        department: "Cardiology",
        doctor: "Synthetic A",
        linac_dept: 1,
        captured: 100,
        ...Object.fromEntries(
          ["pet", "ct", "mri", "usg", "lab", "pharm", "linac", "opp"].flatMap(
            (id) => [
              [id, { ct: 20, usg: 6, opp: 4 }[id] ?? 0],
              [`${id}_conv`, { ct: 5, usg: 3 }[id] ?? 0],
              [`${id}_base`, { ct: 20, usg: 6, opp: 4 }[id] ?? 0],
            ],
          ),
        ),
      },
    ];
  if (sql.includes(" proc_name,"))
    return [{ proc_name: "Synthetic procedure", advised: 4, converted: 0 }];
  if (sql.includes(" coordinator,"))
    return [
      {
        coordinator: "Synthetic Coordinator",
        department: "Cardiology",
        doctor: "Synthetic A",
        captured: 40,
      },
    ];
  if (sql.includes(" inorganic,"))
    return [
      {
        ym: "2026-02",
        advised: 8,
        open_leads: 5,
        done: 3,
        attempted: 1,
        never: 1,
        converted: 2,
        inorganic: 1,
        done_window: 0,
        converted_window: 0,
        inorganic_window: 0,
        calls_on_inorganic_window: 0,
      },
      {
        ym: "2026-03",
        advised: 10,
        open_leads: 6,
        done: 4,
        attempted: 2,
        never: 0,
        converted: 4,
        inorganic: 3,
        done_window: 4,
        converted_window: 4,
        inorganic_window: 3,
        calls_on_inorganic_window: 7,
      },
    ];
  if (sql.includes("SUM(is_open)"))
    return [
      {
        slm: "Synthetic SLM",
        captured: 80,
        advised: 10,
        won: 5,
        lost: 2,
        pipeline: 4,
        pipeline_window: 3,
      },
    ];
  if (sql.includes(" band,COUNT(*) leads,"))
    return [
      {
        slm: "Synthetic SLM",
        department: "Cardiology",
        doctor: "Synthetic A",
        challenge: "Synthetic challenge",
        leads: 4,
        value_l: 2,
        unpriced: 0,
      },
      {
        slm: "Other SLM",
        department: "Cardiology",
        doctor: "Synthetic B",
        challenge: "Synthetic challenge",
        leads: 6,
        value_l: null,
        unpriced: 6,
      },
    ];
  if (sql.includes(") slm,") && !sql.includes("SUM(is_open)"))
    return [
      {
        slm: "Synthetic SLM",
        department: "Cardiology",
        doctor: "Synthetic A",
        leads: 4,
        value_l: 2,
        avg_age: 20,
        estimate_yes: 1,
        stale: 3,
        stale_value_l: 1.5,
        stale_avg_age: 25,
      },
      {
        slm: "Other SLM",
        department: "Cardiology",
        doctor: "Synthetic B",
        leads: 6,
        value_l: null,
        avg_age: 2,
        estimate_yes: 0,
        stale: 0,
        stale_value_l: null,
        stale_avg_age: null,
      },
    ];
  if (sql.includes(" challenge,"))
    return [{ challenge: "Synthetic challenge", leads: 10 }];
  if (sql.includes("SUM(is_open)"))
    return [
      {
        slm: "Synthetic SLM",
        captured: 80,
        advised: 10,
        won: 5,
        lost: 2,
        pipeline: 4,
      },
    ];
  if (sql.includes(" service,")) return [{ service: "Synthetic", leads: 3 }];
  if (sql.includes(" opip,"))
    return [
      {
        department: "Cardiology",
        doctor: "Synthetic A",
        captured: 100,
        opip: 10,
        admitted: 5,
        ct: 20,
        mri: 0,
        pet: 0,
        pharm: 0,
        lab: 0,
      },
    ];
  return matrix;
};
const loader = (fail?: (sql: string) => boolean) => {
  const source = vi.fn(async (sql: string) => {
    if (fail?.(sql)) throw new Error("synthetic source failure");
    return route(sql);
  });
  return { source, load: createSectionLoader(source) };
};

// Columns the sections may read, from redshift_catalog.json (checked 2026-07-30).
const CATALOG: Record<string, string[]> = {
  // care.call_center_data, from information_schema.columns on 2026-11-09 (relay job cc-1-columns).
  call_center_data:
    "uhid location department doctor admissiontype assigned date disposition activity_date lead_disposition call_disposition last_activity_date".split(
      " ",
    ),
  opd_captured_ultimate:
    "cons_date department doctor uhid admissiontype admission ctscan lab mri petct pharmacy followupdate assigned location challenge lead_lost_reason estimate note estimatevalue last_activity_date servicename estimate_payors rank_in_concat name".split(
      " ",
    ),
};

describe("page tables come from one grouped statement per table (items 4, 5, 9)", () => {
  it("serves all units from the same statement count as one unit", async () => {
    for (const section of [
      "compliance",
      "conversion",
      "advised",
      "pipeline",
      "slm",
      "reports",
    ] as const) {
      const all = loader();
      await all.load(section, filter);
      const one = loader();
      await one.load(section, { ...filter, unitKeys: ["hitech"] });
      expect(all.source.mock.calls.length).toBe(one.source.mock.calls.length);
      // Conversion reads six: the table, K18 spillover, case mix, the pipeline the table's
      // as-on-today columns come from, the pipeline for the dates and OP to IP's variants by
      // department (review 2026-12-02; the lead source chart left the page), and every lead lost as
      // on today for the Lost card (review 2026-12-03).
      expect(all.source.mock.calls.length).toBeLessThanOrEqual(7);
    }
  });
  it("binds every value and scopes only the selected units", async () => {
    const { source, load } = loader();
    await load("pipeline", filter);
    const [sql, params] = source.mock.calls[0] as unknown as [
      string,
      unknown[],
    ];
    expect(params).toEqual(
      expect.arrayContaining(["HITECH CITY", "hitech", "NAMPALLY", "nampally"]),
    );
    expect(params).not.toContain("raipur");
    expect(sql).not.toContain("hitech'");
    expect(sql).toContain("rank_in_concat=1");
    expect(sql).toContain('"admission lost"=0');
    expect(sql).toContain("cons_date::date > current_date-90");
    expect(sql).not.toContain(filter.from);
  });
  it("never reports a dated cohort for the pipeline snapshot", async () => {
    const { source, load } = loader();
    await load("pipeline", filter);
    const calls = source.mock.calls as unknown as [string, unknown[]][];
    // The page's own funnel (owner-approved mockup, 2026-12-02) reads the dates for when a lead was
    // advised, and tags each lead with them rather than dropping the others; the snapshot tables don't.
    const [focus, rest] = [
      calls.filter(([sql]) => sql.includes(" pf_period,")),
      calls.filter(([sql]) => !sql.includes(" pf_period,")),
    ];
    expect(focus).toHaveLength(1);
    expect(focus[0]![1]).toEqual(
      expect.arrayContaining([filter.from, filter.to]),
    );
    expect(focus[0]![0]).toMatch(
      /CASE WHEN c\.cons_date::date BETWEEN \$\d+::date AND \$\d+::date THEN 1 ELSE 0 END pf_period/,
    );
    for (const [, params] of rest) expect(params).not.toContain(filter.from);
  });
});

describe("compliance", () => {
  it("fills departments, doctors, coordinators and the EMR split from source rows", async () => {
    const { load } = loader();
    const r = await load("compliance", filter, {
      targets: { compliance: 0.95 },
    });
    expect(r.status).toBe("available");
    const c = (r.patch.db as { compliance: Record<string, unknown> })
      .compliance;
    // [name, billed, captured, emr, matched]: matched 70 + 45.
    expect(c.depts).toEqual([["Cardiology", 150, 130, 20, 115]]);
    expect(c.deptDoctors).toEqual({
      Cardiology: [
        ["Synthetic A", 100, 80, 20, 70],
        ["Synthetic B", 50, 50, 0, 45],
      ],
    });
    expect(c.emrOctaSplit).toEqual({ octa: 110, emr: 20 });
    expect(c.coordinators).toEqual([
      ["Synthetic Coordinator", "Cardiology", "Synthetic A", 100, 40],
    ]);
  });
  it("does not expose reconciliation, which has no validated source", async () => {
    const { load } = loader();
    const r = await load("compliance", filter);
    const c = (r.patch.db as { compliance: Record<string, unknown> })
      .compliance;
    expect(c).not.toHaveProperty("recon");
    expect(r.available).not.toContain("reconciliation");
  });
  it("treats a null 'captured by' as EMR, the PBIP rule, and the source's 'EMR .' too", async () => {
    const { source, load } = loader();
    await load("compliance", filter);
    const sql = source.mock.calls.map((c) => c[0]).join("\n");
    const emr = `(l."captured by" IS NULL OR UPPER(TRIM(l."captured by")) IN ('EMR','EMR.','EMR .'))`;
    // The split card, the coordinator label and the monthly split all read the same rule.
    expect(sql).toContain(`SUM(CASE WHEN ${emr} AND`);
    expect(sql).toContain(`WHEN ${emr} THEN 'EMR'`);
    expect(sql.split(emr).length - 1).toBeGreaterThanOrEqual(3);
  });
  it("draws the three monthly trends from two grouped statements, 13 months to the window's end", async () => {
    const trend = (sql: string): Rows | null =>
      !sql.includes("COUNT(*) base,")
        ? null
        : sql.includes(" emr FROM leads")
          ? [
              // A month with captures: 30 of 200 never billed, 50 of them from the EMR.
              { ym: "2026-03", base: 200, n: 30, captured: 200, emr: 50 },
              { ym: "2026-02", base: 100, n: 0, captured: 100, emr: 0 },
            ]
          : [
              { ym: "2026-03", base: 300, n: 120 },
              { ym: "2025-03", base: 10, n: 4 },
            ];
    const source = vi.fn(async (sql: string) => trend(sql) ?? route(sql));
    const r = await createSectionLoader(source)("compliance", filter);
    const t = (
      r.patch.db as { compliance: { trend: Record<string, unknown[]> } }
    ).compliance.trend;
    const blank = Array.from({ length: 13 }, () => null);
    // Months with no row read as no figure; a real zero stays zero.
    expect(t.octaShare).toEqual([...blank.slice(0, 11), 100, 75]);
    expect(t.capNotBilled).toEqual([...blank.slice(0, 11), 0, 30]);
    expect(t.billedNotCap).toEqual([4, ...blank.slice(0, 11), 120]);
    expect(r.available).toEqual(
      expect.arrayContaining([
        "trendOctaShare",
        "trendCapNotBilled",
        "trendBilledNotCap",
      ]),
    );
    const sql = source.mock.calls
      .map((c) => c[0])
      .filter((s) => s.includes("COUNT(*) base,"));
    expect(sql).toHaveLength(2);
    // Date-bounded to the 12 months before the window's month, and the K05/K07 same-day key.
    for (const s of sql) {
      expect(s).toContain("DATEADD(month,-12,DATE_TRUNC('month',");
      // UHID + date + doctor; the department is not compared (owner request 2026-12-05).
      expect(s).toMatch(/\.uhid=.*\.d=.*\.doc=/);
      expect(s).not.toMatch(/\.dep=/);
    }
  });
  it("leaves billed-not-captured blank under a case mix, and a failed read blanks only its charts", async () => {
    const mixed = loader();
    const r = await mixed.load("compliance", { ...filter, casemix: "Medical" });
    expect(r.unavailable.trendBilledNotCap).toBe(
      "billed visits carry no case mix; set Case mix to All",
    );
    expect(
      mixed.source.mock.calls.some(
        (c) =>
          c[0].includes("COUNT(*) base,") && !c[0].includes(" emr FROM leads"),
      ),
    ).toBe(false);
    const failing = loader((sql) => sql.includes(" emr FROM leads"));
    const f = await failing.load("compliance", filter);
    expect(f.unavailable.trendOctaShare).toBe("Not available");
    expect(f.unavailable.trendCapNotBilled).toBe("Not available");
    expect(f.available).toContain("complianceDepartments");
  });
});

describe("pipeline", () => {
  it("fills SLM rows, estimates, challenges and the stale list", async () => {
    const { load } = loader();
    const r = await load("pipeline", filter);
    const p = (r.patch.db as { pipeline: Record<string, unknown> }).pipeline;
    expect(p.estimate).toEqual({ yes: 1, no: 9 });
    expect(p.challenges).toEqual([["Synthetic challenge", 10]]);
    expect(p.slmRows).toEqual([
      // Value share of the priced total (K16); the unpriced row keeps no value and no share.
      ["Synthetic SLM", "Cardiology", "Synthetic A", 4, 40, 2, 100, 20, null],
      ["Other SLM", "Cardiology", "Synthetic B", 6, 60, null, null, 2, null],
    ]);
    expect(p.staleHot).toEqual([
      ["Synthetic SLM", "Synthetic A", "Cardiology", 3, 1.5, 25],
    ]);
  });
  it("leaves unpriced stale leads out of the sum, as NULL, never as zero", async () => {
    const { source, load } = loader();
    await load("pipeline", filter);
    const sql = source.mock.calls
      .map(([s]) => s)
      .find((s) => s.includes(">=14"))!;
    expect(sql).toMatch(/>=14 THEN ar\.price END\)/);
    expect(sql).not.toMatch(/THEN ar\.price ELSE 0/);
  });
  it("keeps an unpriced row's value unknown rather than zero", async () => {
    const { load } = loader();
    const r = await load("pipeline", filter);
    const rows = (r.patch.db as { pipeline: { slmRows: unknown[][] } }).pipeline
      .slmRows;
    expect(rows[1]![5]).toBeNull();
  });
});

describe("SLM, Reports and Advised", () => {
  it("builds the SLM report with the window's own pipeline beside today's", async () => {
    const { load } = loader();
    const r = await load("slm", filter);
    const s = (r.patch.db as { slm: Record<string, unknown> }).slm;
    expect(s.report).toEqual([
      ["Synthetic SLM", 80, 10, 5, 50, 2, 20, 4, 40, null, 3],
    ]);
    expect(s).toMatchObject({
      reportTotal: {
        advised: 10,
        won: 5,
        wonPct: 50,
        pipe: 4,
        pipePct: 40,
        pipeWindow: 3,
      },
    });
    expect(r.available).toEqual(
      expect.arrayContaining(["slmReport", "slmCallCoverage", "slmConverted"]),
    );
  });
  it("fills call coverage and the organic split by month from the call-centre feed", async () => {
    const { source, load } = loader();
    const r = await load("slm", filter);
    const s = (r.patch.db as { slm: Record<string, unknown> }).slm as {
      callCoverage: Record<string, (number | null)[] | string[]>;
      converted: Record<string, unknown>;
    };
    // 13 months ending at the window's month; months with no advised lead stay null, never 0.
    expect(s.callCoverage.labels).toHaveLength(13);
    expect(s.callCoverage.labels[12]).toBe("Mar 26");
    expect(s.callCoverage.done.slice(11)).toEqual([3, 4]);
    expect(s.callCoverage.done[10]).toBeNull();
    // Shares of the leads being worked (4 done + 0 not attempted + 2 attempted), as the SLM PBIP.
    expect(s.callCoverage.donePct[12]).toBeCloseTo(66.67, 1);
    expect(s.callCoverage.naPct[12]).toBe(0);
    expect(s.callCoverage.ancPct[12]).toBeCloseTo(33.33, 1);
    expect(s.callCoverage.notAttempted.slice(11)).toEqual([1, 0]);
    expect(s.callCoverage.attemptedNC.slice(11)).toEqual([1, 2]);
    expect(s.converted.inorganic.slice(11)).toEqual([1, 3]);
    expect(s.converted.organic.slice(11)).toEqual([1, 1]);
    // KPI sheet K38: calls before admission on the window's inorganic conversions (7) per such
    // conversion (3), 1 dp.
    expect(s.converted.fuPerConv).toBe(2.3);
    const sql = source.mock.calls
      .map((c) => c[0] as string)
      .find((q) => q.includes(" inorganic,"))!;
    expect(sql).toContain("care.call_center_data");
    expect(sql).toContain("'Rescheduled Call'");
    expect(sql).toContain("'Wrong Number'");
    expect(sql).toContain("calls_on_inorganic_window");
    // K36: a completed call counts only when it came before the HIS admission.
    expect(sql).toContain("care.admission_report");
    expect(sql).toContain("r.call_at<a.ad");
  });
  it("blanks only call coverage and the organic split when the call-centre read fails", async () => {
    const source = vi.fn(async (sql: string) => {
      if (sql.includes(" inorganic,")) throw new Error("Synthetic failure");
      return route(sql);
    });
    const r = await createSectionLoader(source)("slm", filter);
    expect(r.status).toBe("partial");
    expect(r.unavailable).toEqual({
      slmCallCoverage: "Not available",
      slmConverted: "Not available",
    });
    expect(
      (r.patch.db as { slm: Record<string, unknown> }).slm,
    ).not.toHaveProperty("callCoverage");
  });
  it("builds the Flash report with last month's window for LMTD", async () => {
    const { source, load } = loader();
    const r = await load("reports", filter);
    const flash = (r.patch.reports as { flash: unknown[][] }).flash;
    expect(flash[0]).toEqual([
      "Cardiology",
      "Synthetic A",
      100,
      10,
      5,
      4,
      2,
      50,
      50,
      // No HIS admissions in these synthetic rows: OP to IP and its MoM Var have nothing to divide.
      null,
      null,
      null,
      2,
      20,
    ]);
    // A doctor with no open leads has a real zero pipeline.
    expect(flash[1]![5]).toBe(6);
    const windows = source.mock.calls.map(
      (c) => (c as unknown as [string, unknown[]])[1],
    );
    expect(windows.some((p) => p.includes("2026-02-10"))).toBe(true);
    expect(windows.some((p) => p.includes("2026-02-28"))).toBe(true);
  });
  it("gives every Conversion tab its own funnel, report rows and per-unit notes", async () => {
    const { load } = loader();
    const r = await load("advised", filter);
    const detail = (
      r.patch.advised as { detail: Record<string, Record<string, unknown>> }
    ).detail;
    expect(Object.keys(detail).sort()).toEqual(
      [
        "ct",
        "lab",
        "linac",
        "mri",
        "opip",
        "opp",
        "pet",
        "pharm",
        "usg",
      ].sort(),
    );
    expect(detail.ct!.funnel).toEqual({
      captured: 100,
      advised: 20,
      fulfilled: 5,
      fulfilledBase: 20,
    });
    // [dept, doctor, captured, advised, advised %, converted % of base, BIC, converted, base]
    expect((detail.ct!.deptDoc as unknown[][])[0]).toEqual([
      "Cardiology",
      "Synthetic A",
      100,
      20,
      20,
      25,
      null,
      5,
      20,
    ]);
    expect(detail.usg!.funnel).toMatchObject({ advised: 6, fulfilled: 3 });
    expect(detail.usg!.fulfilledLabel).toBe("Billed");
    // OPP converts on the unit's mark: a unit that never marks one says so.
    expect(detail.opp!.fulfilledLabel).toBe("Converted");
    expect(detail.opp!.funnel).toMatchObject({ advised: 4, fulfilled: 0 });
    expect(detail.opp!.unitNotes).toEqual([
      "No OPP advice captured in these dates at Nampally.",
      expect.stringContaining("No OPP conversion marked by Hitech City"),
    ]);
    expect(detail.opp!.procedures).toEqual([["Synthetic procedure", 4, 0]]);
    // A unit with no Radiation Oncology department has no LINAC; one with it but no advice says so.
    expect(detail.linac!.unitNotes).toEqual([
      "Unit has no LINAC: Nampally.",
      "No LINAC (Radiation Oncology) advice captured in these dates at Hitech City.",
    ]);
    expect(detail.opip!.topProc).toEqual([["Synthetic", "Advised leads", 3]]);
  });
  it("keeps the five billed services on the older reads when the tabs' read fails", async () => {
    const { load } = loader((sql) => sql.includes(" linac_dept,"));
    const r = await load("advised", filter);
    const detail = (
      r.patch.advised as { detail: Record<string, Record<string, unknown>> }
    ).detail;
    expect(Object.keys(detail).sort()).toEqual(
      ["ct", "lab", "mri", "opip", "pet", "pharm"].sort(),
    );
    expect(r.unavailable).toHaveProperty("conversionServices");
    // Columns 6 and 8: the department's best in class (20 or more captured), rate and doctor.
    expect((detail.ct!.deptDoc as unknown[][])[0]).toEqual([
      "Cardiology",
      "Synthetic A",
      100,
      20,
      20,
      null,
      20,
      null,
      "Synthetic A",
    ]);
  });
});

describe("COPC held for conversion only", () => {
  it("shows no OPD count in the conversion or Flash tables", async () => {
    const options = { maskOpdVolume: true };
    const conversion = await loader().load("conversion", filter, options);
    const depts = (
      conversion.patch.db as { conversion: { depts: unknown[][] } }
    ).conversion.depts;
    expect(depts[0]![1]).toBeNull();
    expect(depts[0]![6]).toBeNull();
    expect(depts[0]![7]).toBe(10);
    const reports = await loader().load("reports", filter, options);
    const flash = (reports.patch.reports as { flash: unknown[][] }).flash;
    expect(flash[0]![2]).toBeNull();
    expect(flash[0]![3]).toBe(10);
  });
});

describe("one failed query blanks only its own tables (item 8)", () => {
  it("keeps compliance departments when coordinators fail", async () => {
    const { load } = loader((sql) => sql.includes(" coordinator,"));
    const r = await load("compliance", filter);
    expect(r.status).toBe("partial");
    expect(r.available).toEqual(
      expect.arrayContaining(["complianceDepartments", "emrOctaSplit"]),
    );
    expect(r.unavailable).toMatchObject({
      coordinators: "Not available",
    });
    expect(
      (r.patch.db as { compliance: Record<string, unknown> }).compliance,
    ).not.toHaveProperty("coordinators");
  });
  it("keeps estimates and SLM rows when challenges fail, and reverse", async () => {
    const a = await loader((sql) => sql.includes(" challenge,")).load(
      "pipeline",
      filter,
    );
    expect(a.unavailable).toEqual({
      pipelineChallenges: "Not available",
    });
    const b = await loader(
      (sql) =>
        sql.includes(") slm,") &&
        !sql.includes("SUM(is_open)") &&
        !sql.includes(" band,COUNT(*) leads,"),
    ).load("pipeline", filter);
    expect(Object.keys(b.unavailable).sort()).toEqual([
      "pipelineAssignments",
      "pipelineEstimates",
    ]);
    expect(b.available).toEqual(expect.arrayContaining(["pipelineChallenges"]));
    expect(b.available).not.toContain("pipelineAssignments");
  });
  it("reports source_unavailable with no invented rows when everything fails", async () => {
    const r = await loader(() => true).load("slm", filter);
    expect(r).toMatchObject({ status: "source_unavailable", patch: {} });
    const sensitive = JSON.stringify(r);
    expect(sensitive).not.toContain("synthetic source failure");
  });
  it("filters a payor at the source and does not read for a partial COPC cohort", async () => {
    const { source, load } = loader();
    const cti = await load("pipeline", { ...filter, payor: "CTI" });
    expect(cti.status).not.toBe("source_unavailable");
    expect(String(source.mock.calls[0]?.[0])).toContain(BILL_PAYOR);
    source.mockClear();
    const banjara = { ...filter, unitKeys: ["banjara"] };
    expect(conversionGap(banjara)).toMatch(/COPC/);
    expect((await load("slm", banjara)).status).toBe("source_unavailable");
    expect(source).not.toHaveBeenCalled();
    expect(
      conversionGap({ ...filter, unitKeys: ["banjara", "copc"] }),
    ).toBeNull();
  });
});

it("reads only columns named in the Redshift catalog snapshot", () => {
  // The lost rule lives in cohort.ts (lostLead), which sections reads through.
  const code = ["sections.ts", "cohort.ts"]
    .map((file) =>
      readFileSync(
        new URL(`../src/octa/data/${file}`, import.meta.url),
        "utf8",
      ),
    )
    .join("\n");
  for (const column of [
    "challenge",
    "estimate",
    "servicename",
    "assigned",
    "lead_lost_reason",
  ]) {
    expect(CATALOG.opd_captured_ultimate).toContain(column);
    expect(code).toContain(column);
  }
  // Blocked sources must not appear at all. call_center_data was mapped from the SLM PBIP on 2026-11-09.
  expect(code).not.toMatch(/care\.opp\b|care\.flash_report/i);
  for (const column of ["uhid", "doctor", "date", "disposition"])
    expect(CATALOG.call_center_data).toContain(column);
});
