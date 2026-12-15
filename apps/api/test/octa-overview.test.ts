import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  OVERVIEW_LINES,
  overviewLineOf,
  overviewPriorMonth,
} from "../src/octa/data/overview.js";
import {
  createSectionLoader,
  overviewRatesSql,
  overviewSql,
  overviewTrendWindows,
  ownCaptureSql,
  SECTION_PAGES,
} from "../src/octa/data/sections.js";
import {
  admissionInsight,
  adviceInsight,
  complianceInsight,
} from "../src/octa/data/insights.js";
import { narrowSql } from "../src/octa/data/specialty.js";

// Command Center (review 2026-11-25): main KPIs by hospital month on month, and the CONGO and other
// specialties by hospital, are all that is under the hero cards.
const filter = {
  from: "2026-11-01",
  to: "2026-11-08",
  unitKeys: ["hitech", "banjara", "copc"],
  payor: "All" as const,
  casemix: "All" as const,
  base: "advised" as const,
};
type Read = { sql: string; values: unknown[] };
const rate = (
  fam: string,
  p: string,
  n: (number | null)[],
): Record<string, unknown> => ({
  fam,
  p,
  billed: n[0],
  admitting: n[1],
  his: n[2],
  no_er: n[3],
  captured: n[4],
  advised: n[5],
  admitted: n[6],
  admitting_er: n[7] ?? null,
});
const rates = [
  rate("hitech", "cur", [2171, 1749, 213, 102, 2161, 249, 183, 140]),
  rate("hitech", "m0", [9819, 8739, 1012, 591, 9781, 1088, 833, 650]),
  rate("banjara", "cur", [100, 90, null, null, 0, 0, 0]),
];
/** Answers each statement with the rows of its own windows, as Redshift would. */
const source = (
  specialties: Record<string, unknown>[],
  own: Record<string, unknown>[] = [],
) => {
  const reads: Read[] = [];
  const query = vi.fn(async (sql: string, values: unknown[]) => {
    reads.push({ sql, values });
    const all = sql.includes(" no_er")
      ? rates
      : sql.includes("own AS (")
        ? own
        : specialties;
    return all.filter((r) => values.includes(r.p));
  });
  return { query, reads };
};

describe("specialty lines", () => {
  it("shows the sheet's CONGO lines in its order, and counts a label once", () => {
    expect(
      OVERVIEW_LINES.filter((l) => l.group === "congo").map((l) => l.label),
    ).toEqual([
      "Cardiology",
      "Cardiothoracic & Vascular Surgery",
      "Orthopaedics",
      "Neurology",
      "Neurosurgery",
      "Gastroenterology",
      "Medical Oncology",
      "Surgical Oncology",
    ]);
    const labels = OVERVIEW_LINES.flatMap((l) => l.labels);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.every((x) => x === x.toLowerCase())).toBe(true);
  });

  it("reads each hospital's own spelling of a specialty, and no other department", () => {
    expect(overviewLineOf("Neuro Surgery")).toBe("neurosurgery");
    expect(overviewLineOf("Neurosurgery")).toBe("neurosurgery");
    expect(overviewLineOf("Gen. Surgery/Sur. Gastroenterology")).toBe(
      "general-gastro",
    );
    expect(overviewLineOf("General Surgery/ Surgical Gastroentrology")).toBe(
      "general-gastro",
    );
    expect(overviewLineOf("Hpb Surgery And Liver Transplant")).toBe("hpb");
    for (const other of [
      "Vascular & Endovascular Surgery",
      "Haemato Oncology",
      "Radiation Oncology",
      "Paediatric Cardiology",
      "(unmapped)",
    ])
      expect(overviewLineOf(other)).toBeNull();
  });
});

describe("overview windows and statements", () => {
  it("compares the dates with the full month before, across a year end too", () => {
    expect(overviewPriorMonth("2026-11-08")).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(overviewPriorMonth("2026-01-31")).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    const w = overviewTrendWindows(filter);
    expect(w).toHaveLength(14);
    expect(w[1]).toEqual({ key: "lm", from: "2026-10-01", to: "2026-10-08" });
    expect(w[2]).toEqual({ key: "m0", from: "2026-10-01", to: "2026-10-31" });
    expect(w[10]).toEqual({ key: "m8", from: "2026-02-01", to: "2026-02-28" });
    expect(w.at(-1)).toEqual({
      key: "m11",
      from: "2025-11-01",
      to: "2025-11-30",
    });
  });

  it("binds every value, reads only the units in scope, and pools COPC with Banjara", () => {
    const q = overviewSql(filter, [
      { key: "prev", from: "2026-10-01", to: "2026-10-31" },
      { key: "cur", from: "2026-11-01", to: "2026-11-08" },
    ]);
    expect(q.sql).not.toMatch(/'hitech'|'2026-11-01'|'cardiology'/);
    const used = [...q.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.max(...used)).toBe(q.values.length);
    expect(new Set(used).size).toBe(q.values.length);
    expect(q.values).not.toContain("nampally");
    expect(q.values).toContain("CARE Hospital COPC");
    expect(q.values).not.toContain("CARE Hospital,Nampally");
    // COPC's hospital row carries Banjara's key, never its own.
    expect(q.values).not.toContain("copc");
    expect(q.sql).toContain("<>'DIALYSIS'");
    expect(q.sql).not.toMatch(/\bEXISTS\s*\(/i);
    const o = ownCaptureSql(
      filter,
      ["banjara", "copc"],
      overviewTrendWindows(filter),
    );
    const usedOwn = [...o.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(new Set(usedOwn).size).toBe(o.values.length);
  });

  it("counts without ER and without non-admitting by the Conversion page's rules (owner, 2026-12-02)", () => {
    const q = overviewRatesSql(filter, overviewTrendWindows(filter));
    const used = [...q.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(new Set(used).size).toBe(q.values.length);
    // ER is an admission with an ER number (as Power BI reads it); the 45-day lookback on the same
    // UHID and department, advised, decides which of them are OP conversions.
    expect(q.sql).toContain("x.ernumber FROM care.admission_report x");
    expect(q.sql).toContain("JOIN hscope s ON LOWER(TRIM(e.location))=s.loc");
    expect(q.sql).toContain("e.admission=1");
    expect(q.sql).toContain("a.a_date-45 AND a.a_date");
    expect(q.sql).toContain(
      "COUNT(CASE WHEN x.eligible=1 THEN x.registrationno END) no_er",
    );
    expect(q.sql).toContain(") admitting_er FROM headline_admissions");
    expect(q.sql).toContain("NOT IN ('OPP','DIALYSIS')");
    expect(q.sql).toContain("<>'DIALYSIS'");
    // A hospital counts from the first day it has both feeds, on both sides of the division.
    expect(q.sql).toContain("o.date::date>=v.d");
    expect(q.sql).toContain("x.admissiondate::date>=v.d");
    expect(q.values).toEqual(
      expect.arrayContaining(["dietitian", "interventional radiology"]),
    );
    // Not K21's list: ophthalmology and radiation oncology stay in the sheet's OPD.
    expect(q.values).not.toContain("ophthalmology");
    expect(q.values).not.toContain("radiation oncology");
    // Admissions are narrowed by the admitting doctor's specialty, as on the Conversion page.
    expect(q.sql).toContain("headline_specialty");
    expect(q.values).not.toContain("copc");
    const cti = overviewRatesSql({ ...filter, payor: "CTI" }, [
      { key: "cur", from: "2026-11-01", to: "2026-11-08" },
    ]);
    expect(cti.sql).toContain("company_type ct");
  });

  it("leaves admissions out under a case mix filter, which they cannot be narrowed by", () => {
    const q = overviewSql({ ...filter, casemix: "Surgical" }, [
      { key: "cur", from: "2026-11-01", to: "2026-11-08" },
    ]);
    expect(q.sql).toContain("NULL::int his_adm");
    expect(q.sql).not.toContain("care.admission_report");
  });
});

describe("overview section", () => {
  const row = (
    fam: string,
    department: string,
    p: string,
    n: number[],
  ): Record<string, unknown> => ({
    fam,
    department,
    p,
    billed: n[0],
    captured: n[1],
    advised: n[2],
    admitted: n[3],
    his_adm: n[4],
    // Billed rows with a capture on the recon key: Capture %'s numerator (owner, 2026-12-01).
    matched: n[5],
  });
  const rows = [
    row("hitech", "Neuro Surgery", "prev", [360, 371, 66, 56, 56, 340]),
    row("banjara", "Cardiology", "cur", [724, 694, 24, 16, 67, 690]),
    row(
      "banjara",
      "Vascular & Endovascular Surgery",
      "cur",
      [9, 9, 9, 9, 9, 9],
    ),
  ];
  const own = [
    {
      unit_key: "banjara",
      p: "cur",
      billed: 1526,
      matched: 1250,
      captured: 1308,
    },
    { unit_key: "copc", p: "cur", billed: 3110, matched: 2480, captured: 2547 },
    { unit_key: "copc", p: "m0", billed: 0, matched: 0, captured: 0 },
  ];

  it("shows Vizag's two hospitals as one row, counts added before the rate", async () => {
    const vizag = {
      ...filter,
      unitKeys: ["vizag-healthcity", "vizag-ramnagar", "indore"],
    };
    const vRates = [
      rate("vizag-healthcity", "cur", [1000, 800, 60, 40, 900, 90, 30, 50]),
      rate("vizag-ramnagar", "cur", [500, 400, 30, 20, 100, 10, 10, 25]),
      rate("indore", "cur", [200, 100, 10, 5, 100, 10, 5, 6]),
    ];
    const vOwn = [
      {
        unit_key: "vizag-healthcity",
        p: "cur",
        billed: 1000,
        matched: 700,
        captured: 900,
      },
      {
        unit_key: "vizag-ramnagar",
        p: "cur",
        billed: 500,
        matched: 200,
        captured: 100,
      },
    ];
    const vSpec = [
      row("vizag-healthcity", "Cardiology", "cur", [100, 90, 9, 3, 4, 80]),
      row("vizag-ramnagar", "Cardiology", "cur", [
        50,
        10,
        1,
        1,
        null as unknown as number,
        5,
      ]),
      row("vizag-healthcity", "Cardiology", "prev", [80, 70, 7, 2, 3, 60]),
    ];
    const query = vi.fn(async (sql: string, values: unknown[]) => {
      const all = sql.includes(" no_er")
        ? vRates
        : sql.includes("own AS (")
          ? vOwn
          : vSpec;
      return all.filter((r) => values.includes(r.p));
    });
    const r = await createSectionLoader(query)("overview", vizag, {});
    const o = r.patch.overview as {
      specialties: {
        units: { key: string; label: string }[];
        rows: unknown[][];
      };
      rates: Record<string, Record<string, Record<string, number | null>>>;
    };
    expect(Object.keys(o.rates.advice!).sort()).toEqual(["indore", "vizag"]);
    // (90 + 10) / (900 + 100), not the average of 10% and 10%.
    expect(o.rates.advice!.vizag!.cur).toBeCloseTo(10, 2);
    expect(o.rates.opipEr!.vizag!.cur).toBeCloseTo(6, 2);
    // (700 + 200) / (1000 + 500).
    expect(o.rates.compliance!.vizag!.cur).toBeCloseTo(60, 2);
    expect(o.specialties.units).toEqual([
      { key: "vizag", label: "Vizag" },
      { key: "indore", label: "Indore" },
    ]);
    expect(
      o.specialties.rows.find((x) => x[0] === "vizag" && x[3] === "cur"),
    ).toEqual([
      "vizag",
      "cardiology",
      "Cardiology",
      "cur",
      150,
      100,
      10,
      4,
      4,
      85,
    ]);
  });

  it("is a section page and returns the lines' rows by hospital", async () => {
    expect(SECTION_PAGES).toContain("overview");
    const s = source(rows, own);
    const r = await createSectionLoader(s.query)("overview", filter, {});
    expect(r.status).toBe("available");
    const o = r.patch.overview as {
      specialties: { units: { key: string }[]; rows: unknown[][] };
      rates: Record<string, Record<string, Record<string, number | null>>>;
    };
    const at = (metric: string, unit: string, p: string) =>
      o.rates[metric]![unit]![p];
    expect(at("advice", "hitech", "m0")).toBeCloseTo(11.12, 2);
    expect(at("conversion", "hitech", "m0")).toBeCloseTo(76.56, 2);
    expect(at("opipEr", "hitech", "m0")).toBeCloseTo(10.31, 2);
    expect(at("opipNoEr", "hitech", "cur")).toBeCloseTo(5.83, 2);
    expect(at("opipNoEr", "hitech", "m0")).toBeCloseTo(6.76, 2);
    // Without non-admitting specialties, ER kept (owner, 2026-12-02): 140 / 1749, 650 / 8739.
    expect(at("opipAdmitting", "hitech", "cur")).toBeCloseTo(8.0, 2);
    expect(at("opipAdmitting", "hitech", "m0")).toBeCloseTo(7.44, 2);
    // No admission row, or nothing to divide, is no figure, never 0%.
    for (const metric of [
      "opipEr",
      "opipNoEr",
      "opipAdmitting",
      "advice",
      "conversion",
    ])
      expect(at(metric, "banjara", "cur")).toBeNull();
    // Matched ÷ billed: 2480 / 3110 = 79.74%, where captured ÷ billed read 2547 / 3110 = 81.9%.
    expect(at("compliance", "copc", "cur")).toBeCloseTo(79.74, 2);
    expect(at("compliance", "copc", "m0")).toBeNull();
    expect(o.specialties.units.map((u) => u.key)).toEqual([
      "hitech",
      "banjara",
    ]);
    expect(
      [...o.specialties.rows].sort((a, b) =>
        String(a).localeCompare(String(b)),
      ),
    ).toEqual([
      // matched last, after HIS admissions.
      ["banjara", "cardiology", "Cardiology", "cur", 724, 694, 24, 16, 67, 690],
      [
        "hitech",
        "neurosurgery",
        "Neuro Surgery",
        "prev",
        360,
        371,
        66,
        56,
        56,
        340,
      ],
    ]);
  });

  it("reads the picked dates first, and the full months in statements any date in the month shares", async () => {
    const readsFor = async (from: string, to: string) => {
      const s = source(rows, own);
      await createSectionLoader(s.query)(
        "overview",
        { ...filter, from, to },
        {},
      );
      return s.reads.map((r) => JSON.stringify([r.sql, r.values]));
    };
    const a = await readsFor("2026-11-10", "2026-11-23"),
      b = await readsFor("2026-11-18", "2026-11-18");
    expect(a).toHaveLength(6);
    expect(b).toHaveLength(6);
    for (const i of [0, 1, 2]) expect(a[i]).not.toBe(b[i]);
    expect(a.slice(3)).toEqual(b.slice(3));
    // A month to date sets its specialties against the same dates last month (LMTD, review
    // 2026-12-02), not the whole of last month; the trend's full months stay shared.
    const mtd = await readsFor("2026-11-01", "2026-11-23");
    expect(mtd[3]).not.toBe(b[3]);
    expect(mtd[3]).toContain("2026-10-01");
    expect(mtd[3]).toContain("2026-10-23");
    expect(mtd.slice(4)).toEqual(b.slice(4));
  });

  it("shows a viewer without COPC no OPD volume and nothing of COPC's own", async () => {
    const r = await createSectionLoader(source(rows, own).query)(
      "overview",
      { ...filter, unitKeys: ["banjara", "copc"] },
      { maskOpdVolume: true },
    );
    const o = r.patch.overview as {
      specialties: { rows: unknown[][] };
      rates: { compliance: Record<string, unknown> };
    };
    for (const x of o.specialties.rows) {
      expect(x.slice(4, 6)).toEqual([null, null]);
      expect(x[9]).toBeNull();
    }
    expect(Object.keys(o.rates.compliance)).toEqual(["banjara"]);
  });

  it("says why COPC alone has only its own capture", async () => {
    const copc = source(rows, own);
    const r = await createSectionLoader(copc.query)(
      "overview",
      { ...filter, unitKeys: ["copc"] },
      {},
    );
    expect(copc.reads).toHaveLength(2);
    expect(r.unavailable.overviewSpecialties).toContain("Banjara");
    expect(r.unavailable.overviewRates).toContain("Banjara");
    expect(Object.keys((r.patch.overview as { rates: object }).rates)).toEqual([
      "compliance",
    ]);
  });

  it("keeps what loaded and names the part that failed, and compares both windows or neither", async () => {
    const s = source(rows, own);
    let n = 0;
    const query = vi.fn(async (sql: string, values: unknown[]) => {
      // The months' statements fail; the picked dates' stand.
      if (++n > 3) throw new Error("busy");
      return s.query(sql, values);
    });
    const r = await createSectionLoader(query)("overview", filter, {});
    expect(r.unavailable).toEqual({
      overviewSpecialties: "Not available",
      overviewRates: "Not available",
      overviewCapture: "Not available",
    });
    const o = r.patch.overview as {
      specialties?: unknown;
      rates: Record<string, Record<string, Record<string, number>>>;
    };
    expect(o.specialties).toBeUndefined();
    expect(o.rates.advice!.hitech!.cur).toBeCloseTo(11.52, 2);
    expect(o.rates.advice!.hitech!.m0).toBeUndefined();
  });
});

/* ---- the page ---- */
const HOSPITALS = [
  ["Hitech City", "hitech"],
  ["Banjara Hills", "banjara"],
  ["COPC Banjara", "copc"],
  ["Nampally", "nampally"],
] as const;
function page(role: string, names: string[], setup = "") {
  const p = JSON.parse(readFileSync("scripts/octa-mock/fixture.json", "utf8"));
  const base = p.scope.units[0];
  const one = p.units[Object.keys(p.units)[0]!];
  const held = HOSPITALS.filter(([n]) => names.includes(n));
  p.scope.units = held.map(([name, unitId]) => ({ ...base, name, unitId }));
  p.scope.homeUnit = held[0]![0];
  p.scope.homeCluster = "Hyderabad";
  p.scope.clusters = [
    {
      name: "Hyderabad",
      units: ["Hitech City", "Banjara Hills", "COPC Banjara"],
    },
    { name: "Central", units: ["Nampally"] },
  ];
  p.units = Object.fromEntries(held.map(([n]) => [n, structuredClone(one)]));
  p.meta.window = { from: "2026-11-01", to: "2026-11-08" };
  p.meta.monthLabels = [
    "Nov 25",
    "Dec 25",
    "Jan 26",
    "Feb 26",
    "Mar 26",
    "Apr 26",
    "May 26",
    "Jun 26",
    "Jul 26",
    "Aug 26",
    "Sept 26",
    "Oct 26",
    "Nov 26",
  ];
  const spec = (key: string, line: string, dept: string, n: number) => [
    [key, line, dept, "prev", n, n, 10, 5, 20],
    [key, line, dept, "cur", n / 2, n / 4, 0, 0, 3],
  ];
  p.overview = {
    specialties: {
      windows: [
        { key: "prev", from: "2026-10-01", to: "2026-10-31" },
        { key: "cur", from: "2026-11-01", to: "2026-11-08" },
      ],
      units: held
        .filter(([, k]) => k !== "copc")
        .map(([label, key]) => ({ key, label })),
      lines: OVERVIEW_LINES.map(({ key, label, group, by }) => ({
        key,
        label,
        group,
        by,
      })),
      rows: held
        .filter(([, k]) => k !== "copc")
        .flatMap(([, k]) => [
          ...spec(k, "cardiology", "Cardiology", 400),
          ...spec(k, "surg-gastro", "Surgical Gastroentrology", 80),
        ]),
    },
    rates: Object.fromEntries(
      Object.entries({
        compliance: { cur: 99.5, lm: 94.9, m0: 99.6 },
        advice: { cur: 5.9, lm: 10.3, m0: 11.1 },
        conversion: { cur: 73.5, lm: 74, m0: 76.6 },
        opipEr: { cur: 9.8, lm: 10.1, m0: 11 },
        opipNoEr: { cur: 5.8, lm: 6.4, m0: 8.2 },
      }).map(([metric, v]) => [
        metric,
        Object.fromEntries(
          held.map(([, key]) => [
            key,
            metric !== "compliance"
              ? v
              : key === "banjara"
                ? { cur: 85.7, lm: 96.6, m0: 97.3 }
                : key === "copc"
                  ? { cur: 81.9, lm: 96.5, m0: 97.4 }
                  : v,
          ]),
        ),
      ]),
    ),
  };
  const node = () => ({
    innerHTML: "",
    textContent: "",
    value: "",
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild() {},
    prepend() {},
    setAttribute() {},
    getContext: () => ({}),
  });
  const nodes = new Map<string, ReturnType<typeof node>>();
  const lists: [string, Record<string, unknown>][] = [];
  const loads: string[] = [];
  const context = createContext({
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: node,
      getElementById(id: string) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id)!;
      },
    },
    OCTA_PAYLOAD: p,
    // These tests check the services too; the first client release hides them (octa-app.js).
    OCTA_FORCE_SERVICES: true,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
  });
  context.window = context;
  context.OCTA_PROFILE = { role, patientDetail: true };
  context.OCTA = {
    permitted: () => true,
    loadSection: (x: string) => void loads.push(x),
  };
  context.octaList = (kind: string, scope: Record<string, unknown>) =>
    void lists.push([kind, scope]);
  for (const file of ["octa-rules.js", "octa-app.js"])
    runInContext(readFileSync("apps/web/public/octa/" + file, "utf8"), context);
  runInContext(
    "Object.assign(window,{octaList:window.octaList});" + setup,
    context,
  );
  const html = (view: string) => {
    runInContext(
      view === "command"
        ? "renderCommand()"
        : view === "cluster"
          ? "ACTIVE_CLUSTER='Hyderabad';renderCluster()"
          : "renderGroup()",
      context,
    );
    return nodes.get("view-" + view)!.innerHTML;
  };
  return { html, lists, loads, run: (js: string) => runInContext(js, context) };
}
const everyone = HOSPITALS.map(([n]) => n);
// What is under the cards.
const tab = (html: string) =>
  html.slice(html.indexOf('<div class="home-tables">'));

describe("Command Center tables", () => {
  it("gives a unit head only his hospital, and the leaders every hospital in scope", () => {
    const unit = tab(page("unit-head", ["Hitech City"]).html("command"));
    expect(unit).toContain("Hitech City");
    for (const other of ["Banjara Hills", "Nampally"])
      expect(unit).not.toContain(other);
    const cluster = tab(page("cluster-head", everyone).html("cluster"));
    expect(cluster).toContain("Banjara Hills");
    expect(cluster).not.toContain("Nampally");
    const group = page("cxo", everyone);
    expect(tab(group.html("group"))).toContain("Nampally");
    group.run("HOME_UI.cluster='Central'");
    const tables = tab(group.html("group"));
    expect(tables).toContain("drillUnit('Nampally')");
    expect(tables).not.toContain("drillUnit('Hitech City')");
  });

  it("heads the first table with the dates, the same dates last month, then months newest first", () => {
    const html = tab(page("cxo", everyone).html("group"));
    const heads = [
      ...html
        .slice(html.indexOf("ov-mom"), html.indexOf("</thead>"))
        .matchAll(/<th scope="col"[^>]*>([^<]+)</g),
    ].map((m) => m[1]);
    expect(heads.slice(0, 6)).toEqual([
      "Metric",
      "Unit",
      // This month to date (review 2026-12-02): MTD and LMTD, the dates in each head's title.
      "MTD",
      "LMTD",
      "Oct 26",
      "Sept 26",
    ]);
    expect(heads.at(-1)).toBe("Nov 25");
    expect(heads).toHaveLength(16);
  });

  it("colours green at or above target, amber up to 10% below, red further below; an approved target replaces the benchmark (owner, 2026-12-05)", () => {
    const p = page("unit-head", ["Hitech City"]);
    const mom = (h: string) =>
      h.slice(h.indexOf("ov-mom"), h.indexOf("</table>", h.indexOf("ov-mom")));
    const html = mom(p.html("command"));
    expect(html).toContain("Benchmark 95.00% and above");
    expect(html).toMatch(/ov-now ov-ok">99\.50%/);
    // 94.90% is under 95% but at least 90% of it: amber.
    expect(html).toMatch(/ov-lm ov-amber">94\.90%/);
    p.run(
      "P.config.effective={hitech:{'command-center':{targets:{COMPLIANCE_TARGET:{value:1,approval:'approved'}}}}}",
    );
    const set = mom(p.html("command"));
    expect(set).toContain("Target 100.00% and above");
    expect(set).toMatch(/ov-now ov-amber">99\.50%/);
    p.run(
      "P.config.effective={hitech:{'command-center':{targets:{COMPLIANCE_TARGET:{value:1.2,approval:'approved'}}}}}",
    );
    // 99.50% of a 120% target is under 108% (90% of it): red.
    expect(mom(p.html("command"))).toMatch(/ov-now ov-red">99\.50%/);
  });

  it("shows without ER by the Conversion page's rule, and says when that read failed", () => {
    const p = page("unit-head", ["Hitech City"]);
    const last = (h: string) => {
      const mom = h.slice(
        h.indexOf("ov-mom"),
        h.indexOf("</table>", h.indexOf("ov-mom")),
      );
      return mom.slice(mom.indexOf("OP to IP % without ER"));
    };
    const html = tab(p.html("command"));
    expect(last(html)).toContain("45 days before");
    expect(html).toContain("OP to IP % without non-admitting specialties");
    expect(last(html)).toMatch(/ov-now ov-red">5\.80%/);
    expect(last(html)).toMatch(/ov-ok">8\.20%/);
    p.run(
      "for (const k of ['advice','conversion','opipEr','opipNoEr']) delete P.overview.rates[k];P.meta.unavailable={overviewRates:{status:'source_unavailable',reason:'Not available'}}",
    );
    const failed = tab(p.html("command"));
    expect(last(failed)).not.toContain("%</td>");
    expect(failed).toContain("some figures did not load");
    expect(failed).toContain("ovRetry()");
  });

  it("gives COPC its own capture row and counts the rest with Banjara Hills", () => {
    const html = tab(page("cluster-head", everyone).html("cluster"));
    const mom = html.slice(html.indexOf("ov-mom"), html.indexOf("</table>"));
    const [capture, ...rest] = mom.split('<tr class="ov-first">').slice(1);
    expect(capture).toContain("81.90%");
    expect(capture).toContain("85.70%");
    // Capture alone is split, both names blue links to Banjara Hills (owner 2026-12-07).
    expect(capture).toMatch(/drillUnit\('Banjara Hills'\)">Banjara IP</);
    expect(capture).toMatch(/drillUnit\('Banjara Hills'\)">Banjara COPC</);
    expect(rest.join("")).not.toContain("COPC");
    expect(rest[0]).toMatch(/">Banjara Hills<\/button><\/th>/);
    // Banjara Hills' own page still shows COPC beside it.
    const own = tab(
      page("unit-head", ["Banjara Hills", "COPC Banjara"]).html("command"),
    );
    expect(own).toContain("Banjara COPC");
    expect(own).toContain("Banjara IP");
  });

  it("adds each specialty up across hospitals, and divides the totals", () => {
    const html = tab(page("cluster-head", everyone).html("cluster"));
    const total = html.slice(html.indexOf("Cardiology total"));
    const row = total.slice(0, total.indexOf("</tr>"));
    expect(row).toMatch(/>800</);
    expect(row).toContain("50.00%");
    // No advice in the dates is no rate, not 0%.
    expect(row).toContain("—");
    expect(row).not.toContain("<button");
    expect(html).toContain("General and GI surgery by hospital");
  });

  it("opens the patients behind a count, for its own hospital, department and dates", () => {
    const p = page("unit-head", ["Hitech City"]);
    const html = tab(p.html("command"));
    const at = Number(/ovOpen\((\d+)\)/.exec(html)![1]);
    p.run("window.ovOpen(" + at + ")");
    expect(p.lists[0]![0]).toBe("billedVisits");
    expect(p.lists[0]![1]).toMatchObject({
      unit: "Hitech City",
      deptLabel: "Cardiology",
      from: "2026-10-01",
      to: "2026-10-31",
    });
    p.run("OCTA_PROFILE.patientDetail=false");
    expect(tab(p.html("command"))).not.toContain("ovOpen(");
  });

  it("asks for the specialty read once it is missing, and offers Retry when it fails", () => {
    const p = page("unit-head", ["Hitech City"], "delete P.overview;");
    expect(tab(p.html("command"))).toContain("Loading the specialty figures");
    expect(p.loads).toContain("overview");
    p.run(
      "P.meta.unavailable={overviewSpecialties:{status:'source_unavailable',reason:'Not available'}}",
    );
    expect(tab(p.html("command"))).toContain("ovRetry()");
  });

  it("is read only with the Command Center page", () => {
    const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
    expect(runtime).toContain(
      '(view === "overview" && !!me?.pages?.includes("command-center"))',
    );
  });
});

/* ---- review 2026-11-25: cards, Insights, filters ---- */
const cards = (p: ReturnType<typeof page>, view = "command") => {
  const html = p.html(view);
  return html.slice(0, html.indexOf('<div class="home-tables">'));
};
const CARD = `
  P.meta.today = "2026-11-08";
  for (const u of Object.values(P.units)) {
    u.cmdKpis = [{ key: "compliance", label: "Compliance %", nav: "go('compliance')", currentValue: 80, previousValue: 90,
      numerator: 80, denominator: 100, previousNumerator: 180, previousDenominator: 200, emrNow: 20, emrPrevious: 40,
      comparisonLabel: "x", target: 95, targetApproved: true, statusBands: { on: 100, watch: 90 } }];
    u.kpiSeries = { compliance: [1,2,3,4,5,6,7,8,9,70,71,72,80] };
    u.kpiCounts = {
      compliance: { n: Array(13).fill(80), d: Array(13).fill(100), lm: { n: 180, d: 200 } },
      emr: { n: Array(13).fill(20), d: Array(13).fill(100), lm: { n: null, d: null } },
      mri: { n: Array(13).fill(10), d: Array(13).fill(40), lm: { n: 5, d: 20 } },
    };
    u.cmdKpis.push({ key: "mri", label: "Advised to MRI %", currentValue: 50, previousValue: 25, numerator: 10, denominator: 20, previousNumerator: 5, previousDenominator: 20 });
  }
  P.config.targetApproved = true;
`;
describe("hero cards (review 2026-11-25)", () => {
  it("show a rate or the count behind it, the target as the count it asks for", () => {
    const p = page("unit-head", ["Hitech City"], CARD);
    expect(cards(p)).toContain('class="k-val">80.00%');
    p.run("HOME_UI.num=true");
    const html = cards(p);
    expect(html).toContain('80 <small class="k-of">of 100</small>');
    expect(html).toContain("▼ 100 vs last month");
    expect(html).toContain('class="k-v">95<');
    expect(html).toContain('class="k-lbl">Compliance <span');
    expect(html).not.toContain("80.00%");
  });
  it("split Compliance by source, with no target for one source", () => {
    const p = page("unit-head", ["Hitech City"], CARD + "HOME_UI.src='emr';");
    let html = cards(p);
    expect(html).toContain("Compliance % · EMR");
    expect(html).toContain('class="k-val">20.00%');
    expect(html).not.toContain('class="k-k">Target');
    p.run("HOME_UI.src='vision'");
    html = cards(p);
    expect(html).toContain("Compliance % · Vision AI");
    expect(html).toContain('class="k-val">60.00%');
    // Counts withheld from the viewer are no figure, never a zero.
    p.run("for (const c of P.units['Hitech City'].cmdKpis) c.emrNow = null");
    expect(cards(p)).toContain('class="k-val">Not available');
  });
  it("draw the last three completed months, never the running one", () => {
    const p = page("unit-head", ["Hitech City"], CARD);
    const trend = p.run(
      "JSON.stringify(kpiTrend([1,2,3,4,5,6,7,8,9,70,71,72,80]))",
    );
    expect(JSON.parse(trend)).toMatchObject({
      points: [70, 71, 72],
      labels: ["Aug", "Sept", "Oct"],
    });
    // A whole month is a completed one.
    p.run("P.meta.window={from:'2026-10-01',to:'2026-10-31'}");
    expect(
      JSON.parse(p.run("JSON.stringify(kpiTrend([70,71,72,80]).points)")),
    ).toEqual([71, 72, 80]);
  });
  it("draw quarters for QoQ and twelve months for YoY (owner request 2026-12-05)", () => {
    const p = page("unit-head", ["Hitech City"], CARD);
    const labels = JSON.parse(p.run("JSON.stringify(P.meta.monthLabels)"));
    expect(labels).toHaveLength(13);
    p.run("gstate.period='YoY'");
    const yoy = JSON.parse(
      p.run("JSON.stringify(kpiTrend([1,2,3,4,5,6,7,8,9,10,11,12,80]))"),
    );
    expect(yoy.points).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    p.run("gstate.period='QoQ'");
    // A quarter's rate is its summed counts, never the average of its months' rates.
    const q = JSON.parse(
      p.run(
        "JSON.stringify(kpiTrend([], {n:[1,1,1,1,1,1,1,1,1,9,1,1,5], d:[2,2,2,2,2,2,2,2,2,10,2,10,10]}))",
      ),
    );
    // Nov 25 .. Nov 26 with Nov 26 running: Q4 26 so far is October alone.
    expect(q.labels).toEqual(["Q2 26", "Q3 26", "Q4 (Oct)"]);
    expect(q.points[0]).toBe(50);
    // Jul-Sept: 11 of 14, not the mean of 50%, 90% and 50%.
    expect(q.points[1]).toBeCloseTo(78.571, 2);
    expect(q.points[2]).toBe(10);
    // Data that begins mid-quarter draws the months it has, and says which.
    const late = JSON.parse(
      p.run(
        "JSON.stringify(kpiTrend([], {n:[null,null,null,null,null,null,null,null,null,1,3,1,1], d:[null,null,null,null,null,null,null,null,null,2,4,2,2]}))",
      ),
    );
    expect(late.labels).toEqual(["Q3 (Aug–Sept)", "Q4 (Oct)"]);
    // Aug-Sept: 4 of 6; Oct: 1 of 2.
    expect(late.points[0]).toBeCloseTo(66.667, 2);
    expect(late.points[1]).toBe(50);
    // Counts: the sum of a quarter's months.
    const c = JSON.parse(
      p.run(
        "JSON.stringify(kpiTrend([], {n:[1,1,1,1,1,1,1,1,1,1,1,1,1]}).points)",
      ),
    );
    expect(c).toEqual([3, 3, 1]);
    p.run("gstate.period='MoM'");
    expect(
      JSON.parse(
        p.run(
          "JSON.stringify(kpiTrend([1,2,3,4,5,6,7,8,9,70,71,72,80]).points)",
        ),
      ),
    ).toEqual([70, 71, 72]);
  });
  it("name capture's two sources and the advice card in words", () => {
    const p = page("unit-head", ["Hitech City"], CARD);
    expect(p.run("cardInfo('compliance')")).toContain(
      "captured via Vision AI plus EMR ÷ OPD billed in HIS",
    );
    expect(readFileSync("apps/api/src/octa/data/payload.ts", "utf8")).toContain(
      '"Admission advice %"',
    );
  });
});

describe("the KPI table's service (review 2026-11-25)", () => {
  it("reads a service's advice and conversion from the counts behind its card", () => {
    const p = page("unit-head", ["Hitech City"], CARD + "setOvService('mri');");
    const html = tab(p.html("command"));
    expect(html).toContain("MRI advice of captured prescriptions");
    // 20 advised of 80 captured; 10 of 20 done; 10 of 100 billed.
    expect(html).toMatch(/ov-now">25\.00%/);
    expect(html).toMatch(/ov-now">50\.00%/);
    expect(html).toMatch(/ov-now">10\.00%/);
    expect(html).not.toContain("Advice to IP conversion");
    p.run("BASIS='op'");
    const op = tab(p.html("command"));
    expect(op).toContain("OP to MRI conversion");
    expect(op).not.toContain("MRI advice of captured");
  });
  it("offers the services the old table did", () => {
    const html = tab(page("unit-head", ["Hitech City"], CARD).html("command"));
    for (const s of [
      "Admission",
      "PET-CT",
      "CT",
      "MRI",
      "USG",
      "Lab",
      "Pharmacy",
    ])
      expect(html).toContain(">" + s + "</button>");
  });
});

describe("Insights: the three specialties (review 2026-11-25)", () => {
  const row = (dept: string, doctor: string, base: number, out: number) => ({
    dept,
    doctor,
    base,
    out,
  });
  const econ = {
    Orthopaedics: {
      opd3mo: 1000,
      captured: 800,
      adv: 0.1,
      conv: 0.5,
      arpd: 100000,
    },
  };
  it("counts admitting specialties only, two doctors each, at the capacity gap's own formula", () => {
    const out = complianceInsight(
      [
        row("Orthopaedics", "Dr A", 100, 60),
        row("Orthopaedics", "Dr B", 100, 80),
        row("Orthopaedics", "Dr C", 100, 90),
        row("Dermatology", "Dr D", 1000, 0),
        row("Endocrinology", "Dr E", 1000, 0),
        row("(unmapped)", "(unmapped)", 1000, 0),
        row("Cardiology", "Dr F", 100, 99),
      ],
      0.95,
      econ,
    );
    expect(out.map((x) => x.dept)).toEqual(["Orthopaedics"]);
    const x = out[0]!;
    expect(x.docs.map((d) => d.name)).toEqual(["Dr A", "Dr B"]);
    expect(x.gapN).toBe(55);
    // (95% − 76.67%) × 1000 OPD × 10% advised × 50% converted × ₹1,00,000
    expect(x.opp).toBeCloseTo(
      (0.95 - 230 / 300) * 1000 * 0.1 * 0.5 * 100000,
      3,
    );
  });
  it("holds advice against the organization's average, never the best hospital", () => {
    const out = adviceInsight(
      [row("Orthopaedics", "Dr A", 100, 5)],
      [
        { unit: "hitech", dept: "Orthopaedics", captured: 100, advised: 5 },
        { unit: "nampally", dept: "Orthopaedics", captured: 100, advised: 15 },
      ],
      ["hitech"],
      econ,
    );
    expect(out[0]!.bench).toBeCloseTo(10, 6);
    expect(out[0]!.gapN).toBe(5);
    // A hospital above the average owes nothing.
    expect(
      adviceInsight(
        [row("Orthopaedics", "Dr A", 100, 15)],
        [
          { unit: "hitech", dept: "Orthopaedics", captured: 100, advised: 5 },
          {
            unit: "nampally",
            dept: "Orthopaedics",
            captured: 100,
            advised: 15,
          },
        ],
        ["nampally"],
        econ,
      ),
    ).toEqual([]);
  });
  it("leaves medical specialties out of Admission, and says its value is not decided", () => {
    const out = admissionInsight(
      [
        row("Nephrology", "Dr N", 100, 0),
        row("Paediatrics", "Dr P", 100, 0),
        row("Gastroenterology", "Dr G", 100, 0),
        row("Orthopaedics", "Dr A", 100, 40),
      ],
      0.8,
    );
    expect(out.map((x) => x.dept)).toEqual(["Orthopaedics"]);
    expect(out[0]).toMatchObject({
      gapN: 40,
      opp: null,
      oppWhy: "Logic to be confirmed",
    });
  });
  it("shows the tabs in the order a unit works, the amount with its working, and the HCO action", () => {
    const p = page(
      "unit-head",
      ["Hitech City"],
      `
      window.OCTA.hasProblem = () => false;
      P.insights = { compliance: { now: 80, target: 95, approved: false, rows: [{ dept: "Orthopaedics", val: 80, bench: 95, base: 100, share: 50, gapN: 15, pts: 7.5,
        docs: [{ name: "Dr A", val: 70, base: 60, gapN: 12 }], opp: 6000000, oppWhy: null,
        steps: { gap: 0.15, opd: 400, captures: 60, adv: 0.1, advised: 6, conv: 0.5, admissions: 3, arpd: 200000 } }] } };`,
    );
    const html = p.run(
      "renderInsights(); document.getElementById('view-insights').innerHTML",
    ) as string;
    const at = [
      "Compliance</button>",
      "Advice</button>",
      "Admission</button>",
    ].map((x) => html.indexOf(x));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    expect(html.indexOf("Unit impact")).toBeLessThan(
      html.indexOf("Revenue opportunity"),
    );
    expect(html).toContain("₹60.0 L");
    expect(html).toContain(
      "Gap 15.00% × 400 OPD billed in 90 days = 60 more captured",
    );
    expect(html).toContain("benchmark 95.00%");
    expect(html).toContain("Inform HCO");
    expect(html).toContain("More insights are on the way");
    expect(html).not.toContain("Performance Matrix");
    // A read that failed says so, with its own Retry.
    const failed = p.run(
      "delete P.insights; P.meta.unavailable={insightCompliance:{reason:'Not available'}}; renderInsights(); document.getElementById('view-insights').innerHTML",
    ) as string;
    expect(failed).toContain("insightsRetry()");
  });
  it("tells each hospital's HCO the specialty, and no other hospital's figures or doctors", () => {
    const p = page(
      "cxo",
      everyone,
      "gstate.persona='group'; P.insights={compliance:{now:80,target:95,approved:false,rows:[{dept:'Orthopaedics',val:80,bench:95,base:100,share:50,gapN:15,pts:7.5,docs:[{name:'Dr A',val:70,base:60,gapN:12}],opp:null,oppWhy:null,steps:null}]}};",
    );
    const [units, line] = JSON.parse(
      p.run(
        "var sent; window.emailAllHco=(...a)=>{sent=a}; informHcos(0); JSON.stringify(sent)",
      ) as string,
    );
    expect(units).toContain("Nampally");
    expect(line).toBe("Focus specialty for compliance: Orthopaedics");
  });
  it("is the Command Center's page, with or without a tick of its own", () => {
    const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
    expect(runtime).toContain(
      '(v === "insights" && me?.pages?.includes("command-center"))',
    );
    expect(SECTION_PAGES).toContain("insights");
  });
});

describe("Specialty filter (review 2026-11-25)", () => {
  it("narrows the tables a statement counts from, and leaves its look-ups whole", () => {
    const sql =
      "WITH v AS (SELECT MIN(o.comptype) END t FROM care.opvisit o GROUP BY 1) SELECT COUNT(*) FROM care.opd_captured_ultimate c JOIN care.opvisit o ON o.r=c.r LEFT JOIN care.admission_report a ON TRIM(a.registrationno)=c.r";
    expect(narrowSql(sql, "All")).toBe(sql);
    const out = narrowSql(sql, "CONGO");
    expect(out).toContain("END t FROM care.opvisit o GROUP");
    expect(out).toContain("LEFT JOIN care.admission_report a ON TRIM");
    expect(out).toContain(
      "(SELECT spx.* FROM care.opd_captured_ultimate spx WHERE",
    );
    expect(out).toContain("JOIN (SELECT spx.* FROM care.opvisit spx WHERE");
    expect(out).toContain("'cardiology'");
    // Admitting and Non-admitting are one list, kept and left out: together they are All.
    const a = narrowSql("SELECT 1 FROM care.opvisit o", "Admitting"),
      n = narrowSql("SELECT 1 FROM care.opvisit o", "Non-admitting");
    expect(a.replace(" NOT IN ", " IN ")).toBe(n);
  });
  it("is on every page with filters, and asked for only when it is not All", () => {
    const body = readFileSync("apps/web/public/octa/body.html", "utf8");
    for (const s of ["All", "CONGO", "Admitting", "Non-admitting"])
      expect(body).toContain(`setSeg('specialty','${s}',this)`);
    const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
    expect(runtime).toContain(
      'if (q.get("specialty") === "All") q.delete("specialty");',
    );
    const p = page("unit-head", ["Hitech City"]);
    expect(p.run("gstate.specialty")).toBe("All");
  });
});

describe("the page's header and filters (review 2026-11-25)", () => {
  const body = readFileSync("apps/web/public/octa/body.html", "utf8");
  const css = readFileSync("apps/web/public/octa/octa.css", "utf8");
  it("carries the client's name with a slot for its logo, and nothing about the data's dates", () => {
    expect(body).toContain('id="brand-logo"');
    expect(body).toContain("CARE Hospitals");
    expect(body).toContain("Powered by Prodigy Health");
    for (const gone of ["CARE · OCTA", "foot-stamp", "Snapshot"])
      expect(body).not.toContain(gone);
    expect(css).not.toMatch(/\.masthead \{[^}]*border-top/);
  });
  it("puts Insights between Command Center and Compliance, and keeps the filters in view", () => {
    const nav = [...body.matchAll(/data-view="([a-z]+)"/g)].map((m) => m[1]);
    expect(nav.slice(0, 3)).toEqual(["command", "insights", "compliance"]);
    expect(css).toMatch(/\.gfilters \{\s*position: sticky;/);
  });
  it("never says OCTA in what a user reads", () => {
    for (const file of ["octa-app.js", "runtime.js", "body.html"]) {
      const text = readFileSync("apps/web/public/octa/" + file, "utf8");
      for (const old of [
        "OCTA Command",
        "OCTA Vision",
        "on OCTA",
        "OCTA action",
        "OCTA Rule",
        "EMR vs OCTA",
        "OCTA / EMR",
      ])
        expect(text, file).not.toContain(old);
    }
  });
});
