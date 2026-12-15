import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { OVERVIEW_LINES } from "../src/octa/data/overview.js";
import {
  createSectionLoader,
  overviewDoctorSql,
  overviewDrillCaptureSql,
  overviewDrillRatesSql,
  overviewDrillUnits,
  overviewRatesSql,
  overviewSql,
  overviewTrendWindows,
} from "../src/octa/data/sections.js";

// Command Center's doctor drill-down (owner request 2026-12-07): Main KPIs hospital → specialty →
// doctor, and the CONGO table's specialty → doctor, read only when a row is opened.
const filter = {
  from: "2026-11-01",
  to: "2026-11-08",
  unitKeys: ["hitech", "banjara", "copc"],
  payor: "All" as const,
  casemix: "All" as const,
  base: "advised" as const,
};
const cur = [{ key: "cur", from: "2026-11-01", to: "2026-11-08" }];
type Row = Record<string, unknown>;

describe("drill statements", () => {
  it("adds one group column to the parent's statement: department, or doctor within one department", () => {
    const parent = overviewRatesSql(filter, cur);
    const depts = overviewDrillRatesSql(filter, cur, {});
    const docs = overviewDrillRatesSql(filter, cur, {
      department: "Cardiology",
    });
    expect(depts.sql).toContain("COALESCE(m.department,'(unmapped)') k");
    expect(docs.sql).toContain("COALESCE(m.doctor,'(unmapped)') k");
    // The department is bound, and narrows bills, admissions and leads alike.
    const at = docs.values.indexOf("Cardiology") + 1;
    expect(at).toBeGreaterThan(0);
    expect(
      docs.sql.split(`COALESCE(m.department,'(unmapped)')=$${at}::varchar`),
    ).toHaveLength(4);
    expect(depts.sql).not.toContain("Cardiology");
    // The same rules as the hospital row: start day, ER rule, non-admitting specialties.
    for (const part of [
      "JOIN live v ON v.fam=s.fam",
      "x.eligible=1",
      "headline_admissions x JOIN live v",
    ])
      expect(depts.sql).toContain(part);
    expect(parent.sql).toContain("x.eligible=1");
    // An admission is put under its admitting doctor, by the hospital's doctor master.
    expect(depts.sql).toContain(
      "LEFT JOIN visit_map m ON m.doc_unit=x.doc_unit AND m.k=LOWER(REGEXP_REPLACE(TRIM(x.doctorname),' +',' '))",
    );
  });

  it("keeps a doctor's pre-cut-over captures with no bill, so capture's rows add up", () => {
    const q = overviewDrillCaptureSql(filter, ["banjara"], cur, {});
    expect(q.sql).toContain("UNION ALL SELECT unit_key,k,p,0,pre_matched");
    expect(q.sql).not.toContain("LEFT JOIN c ON");
    // Banjara's own bills only: COPC is not read under Banjara IP.
    expect(q.values).not.toContain("copc");
  });

  it("reads one CONGO line's departments by doctor, with the specialty row's counts", () => {
    const line = OVERVIEW_LINES.find((l) => l.key === "neurosurgery")!;
    const q = overviewDoctorSql(filter, cur, line.labels);
    for (const label of line.labels) expect(q.values).toContain(label);
    expect(q.values).not.toContain("cardiology");
    expect(q.sql).toContain("COALESCE(m.doctor,'(unmapped)') doctor");
    // The same columns as overviewSql, doctor beside department.
    const parent = overviewSql(filter, cur).sql;
    for (const col of [
      "billed",
      '"matched"',
      "captured",
      "advised",
      "admitted",
      "his_adm",
    ]) {
      expect(parent).toContain(`SUM(${col})`);
      expect(q.sql).toContain(`SUM(${col})`);
    }
    const caseMix = overviewDoctorSql(
      { ...filter, casemix: "Medical" },
      cur,
      line.labels,
    );
    expect(caseMix.sql).toContain("NULL::int his_adm");
  });

  it("narrows to one table row's hospitals: COPC in Banjara, Vizag's pair together, capture on its own", () => {
    expect(overviewDrillUnits(filter.unitKeys, "banjara", false)).toEqual([
      "banjara",
      "copc",
    ]);
    expect(overviewDrillUnits(filter.unitKeys, "banjara", true)).toEqual([
      "banjara",
    ]);
    expect(overviewDrillUnits(filter.unitKeys, "copc", true)).toEqual(["copc"]);
    expect(overviewDrillUnits(filter.unitKeys, "copc", false)).toEqual([]);
    expect(
      overviewDrillUnits(
        ["vizag-healthcity", "vizag-ramnagar", "indore"],
        "vizag",
        false,
      ),
    ).toEqual(["vizag-healthcity", "vizag-ramnagar"]);
    // Never a hospital outside the selection the route already checked.
    expect(overviewDrillUnits(["hitech"], "nampally", false)).toEqual([]);
  });
});

/** Answers each statement with the rows of its windows, and records what it read. */
function fake(rows: { rates?: Row[]; capture?: Row[]; doctors?: Row[] }) {
  const reads: { sql: string; values: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, values: unknown[]) => {
    reads.push({ sql, values });
    const all = sql.includes(" no_er")
      ? (rows.rates ?? [])
      : sql.includes("own AS (")
        ? (rows.capture ?? [])
        : (rows.doctors ?? []);
    return all.filter((r) => values.includes(r.p));
  });
  return { query, reads };
}
const rate = (fam: string, k: string, p: string, n: number[]): Row => ({
  fam,
  k,
  p,
  billed: n[0],
  admitting: n[1],
  his: n[2],
  no_er: n[3],
  admitting_er: n[4],
  captured: n[5],
  advised: n[6],
  admitted: n[7],
});

describe("Main KPIs drill", () => {
  it("adds counts (Vizag's pair too) and then divides, biggest OPD first, unmapped last", async () => {
    const vizag = {
      ...filter,
      unitKeys: ["vizag-healthcity", "vizag-ramnagar", "indore"],
    };
    const s = fake({
      rates: [
        rate(
          "vizag-healthcity",
          "Cardiology",
          "cur",
          [100, 100, 10, 6, 8, 90, 9, 6],
        ),
        rate(
          "vizag-ramnagar",
          "Cardiology",
          "cur",
          [300, 300, 20, 10, 12, 10, 1, 1],
        ),
        rate(
          "vizag-healthcity",
          "(unmapped)",
          "cur",
          [900, 900, 9, 0, 0, 0, 0, 0],
        ),
        rate(
          "vizag-healthcity",
          "Dermatology",
          "cur",
          [50, 0, 0, 0, 0, 40, 0, 0],
        ),
        rate("vizag-healthcity", "Cardiology", "m0", [0, 0, 5, 0, 0, 0, 0, 0]),
      ],
    });
    const r = await createSectionLoader(s.query)("overview", vizag, {
      overviewDrill: { table: "kpi", hospital: "vizag", part: "rates" },
    });
    expect(r.available).toEqual(["overviewDrill"]);
    const d = r.patch.overviewDrill as {
      part: string;
      rows: {
        name: string;
        rates: Record<string, Record<string, number | null>>;
      }[];
    };
    expect(d.part).toBe("rates");
    expect(d.rows.map((x) => x.name)).toEqual([
      "Cardiology",
      "Dermatology",
      "(unmapped)",
    ]);
    const cardio = d.rows[0]!.rates;
    // (9 + 1) / (90 + 10), not the mean of 10% and 10%; (10 + 20) / (100 + 300).
    expect(cardio.advice!.cur).toBeCloseTo(10, 5);
    expect(cardio.conversion!.cur).toBeCloseTo(70, 5);
    expect(cardio.opipEr!.cur).toBeCloseTo(7.5, 5);
    expect(cardio.opipNoEr!.cur).toBeCloseTo(4, 5);
    expect(cardio.opipAdmitting!.cur).toBeCloseTo(5, 5);
    // Admissions with no OPD bill of his own: nothing to divide by, a dash, never a figure.
    expect(cardio.opipEr!.m0).toBeNull();
    // Dermatology is non-admitting: no admitting bills, no rate without it.
    expect(d.rows[1]!.rates.opipNoEr!.cur).toBeNull();
    // Only the row's hospitals are read, the trend's two parts as the table reads them.
    expect(s.reads).toHaveLength(2);
    for (const q of s.reads) {
      expect(q.values).not.toContain("indore");
      expect(q.values).toContain("vizag-ramnagar");
    }
    expect(s.reads[0]!.values).toContain("lm");
    expect(s.reads[1]!.values).toContain("m11");
    // No OPD volume leaves: rates only.
    expect(JSON.stringify(d)).not.toContain("billed");
  });

  it("reads a specialty's doctors for one department, and capture on the hospital's own bills", async () => {
    const s = fake({
      capture: [
        {
          unit_key: "banjara",
          k: "Dr A",
          p: "cur",
          billed: 200,
          matched: 150,
          captured: 160,
        },
        {
          unit_key: "banjara",
          k: "Dr B",
          p: "cur",
          billed: 0,
          matched: 4,
          captured: 4,
        },
      ],
    });
    const r = await createSectionLoader(s.query)("overview", filter, {
      overviewDrill: {
        table: "kpi",
        hospital: "banjara",
        part: "capture",
        department: "Cardiology",
      },
    });
    const d = r.patch.overviewDrill as {
      department: string;
      rows: {
        name: string;
        rates: Record<string, Record<string, number | null>>;
      }[];
    };
    expect(d.department).toBe("Cardiology");
    expect(d.rows[0]).toEqual({
      name: "Dr A",
      rates: { compliance: { cur: 75 } },
    });
    expect(d.rows[1]!.rates.compliance!.cur).toBeNull();
    for (const q of s.reads) {
      expect(q.values).toContain("Cardiology");
      expect(q.sql).toContain("COALESCE(m.doctor,'(unmapped)') k");
    }
  });

  it("shows a viewer without COPC nothing of COPC's own capture, and refuses a hospital outside the page", async () => {
    const s = fake({});
    const load = createSectionLoader(s.query);
    const copc = await load("overview", filter, {
      maskOpdVolume: true,
      overviewDrill: { table: "kpi", hospital: "copc", part: "capture" },
    });
    expect(copc.unavailable.overviewDrill).toContain("OPD volume");
    const other = await load("overview", filter, {
      overviewDrill: { table: "kpi", hospital: "nampally", part: "rates" },
    });
    expect(other.unavailable.overviewDrill).toContain("not in this selection");
    expect(s.reads).toHaveLength(0);
    expect(copc.patch).toEqual({});
  });

  it("names the read that failed, without a figure", async () => {
    const r = await createSectionLoader(async () => {
      throw new Error("busy");
    })("overview", filter, {
      overviewDrill: { table: "kpi", hospital: "hitech", part: "rates" },
    });
    expect(r.unavailable).toEqual({ overviewDrill: "Not available" });
    expect(r.patch).toEqual({});
  });
});

describe("CONGO drill", () => {
  const doc = (
    fam: string,
    doctor: string,
    p: string,
    n: (number | null)[],
  ): Row => ({
    fam,
    doctor,
    department: "Cardiology",
    p,
    billed: n[0],
    captured: n[1],
    advised: n[2],
    admitted: n[3],
    his_adm: n[4],
    matched: n[5],
  });
  it("gives the specialty row's columns by doctor, both windows, and doctors add up to the row", async () => {
    const vizag = {
      ...filter,
      unitKeys: ["vizag-healthcity", "vizag-ramnagar"],
    };
    const doctors = [
      doc("vizag-healthcity", "Dr A", "cur", [100, 90, 9, 3, 4, 80]),
      doc("vizag-ramnagar", "Dr A", "cur", [50, 10, 1, 1, 2, 5]),
      doc("vizag-healthcity", "Dr B", "cur", [10, 10, 1, 0, 0, 9]),
      doc("vizag-healthcity", "Dr A", "prev", [80, 70, 7, 2, 3, 60]),
    ];
    const s = fake({ doctors });
    const r = await createSectionLoader(s.query)("overview", vizag, {
      overviewDrill: { table: "congo", hospital: "vizag", line: "cardiology" },
    });
    const d = r.patch.overviewDrill as {
      line: string;
      windows: { key: string }[];
      rows: unknown[][];
    };
    expect(d.line).toBe("cardiology");
    expect(d.windows.map((w) => w.key)).toEqual(["prev", "cur"]);
    expect(d.rows).toContainEqual([
      "Dr A",
      "Cardiology",
      "cur",
      150,
      100,
      10,
      4,
      6,
      85,
    ]);
    // The pooled doctor rows add up to what the specialty row adds up from the same source rows.
    const total = d.rows
      .filter((x) => x[2] === "cur")
      .reduce((n, x) => n + Number(x[3]), 0);
    expect(total).toBe(160);
    expect(s.reads).toHaveLength(2);
  });

  it("masks OPD volume as the specialty row does, and refuses an unknown line", async () => {
    const s = fake({
      doctors: [doc("banjara", "Dr A", "cur", [10, 9, 1, 1, 1, 8])],
    });
    const load = createSectionLoader(s.query);
    const r = await load("overview", filter, {
      maskOpdVolume: true,
      overviewDrill: {
        table: "congo",
        hospital: "banjara",
        line: "cardiology",
      },
    });
    const row = (r.patch.overviewDrill as { rows: unknown[][] }).rows[0]!;
    expect(row.slice(3)).toEqual([null, null, 1, 1, 1, null]);
    const bad = await load("overview", filter, {
      overviewDrill: { table: "congo", hospital: "banjara", line: "nope" },
    });
    expect(bad.unavailable.overviewDrill).toBeDefined();
  });
});

describe("route and runtime", () => {
  it("takes the drill on the overview section only, and asks only when a row is opened", () => {
    const routes = readFileSync("apps/api/src/octa/data-routes.ts", "utf8");
    expect(routes).toContain(
      'drill: z.enum(["kpi", "congo", "payor"]).optional()',
    );
    expect(routes).toContain('section !== "overview"');
    const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
    expect(runtime).toContain('request(api + "/section/overview?" + q)');
    expect(overviewTrendWindows(filter)).toHaveLength(14);
  });
});

/* ---- the page ---- */
function page(names: [string, string][]) {
  const p = JSON.parse(readFileSync("scripts/octa-mock/fixture.json", "utf8"));
  const base = p.scope.units[0];
  const one = p.units[Object.keys(p.units)[0]!];
  p.scope.units = names.map(([name, unitId]) => ({ ...base, name, unitId }));
  p.scope.homeUnit = names[0]![0];
  p.units = Object.fromEntries(names.map(([n]) => [n, structuredClone(one)]));
  p.meta.window = { from: "2026-11-01", to: "2026-11-08" };
  p.meta.monthLabels = Array.from({ length: 13 }, (_, i) => "M" + i);
  p.overview = {
    specialties: {
      windows: [
        { key: "prev", from: "2026-10-01", to: "2026-10-31" },
        { key: "cur", from: "2026-11-01", to: "2026-11-08" },
      ],
      units: names.map(([label, key]) => ({ key, label })),
      lines: OVERVIEW_LINES.map(({ key, label, group, by }) => ({
        key,
        label,
        group,
        by,
      })),
      rows: names.flatMap(([, k]) => [
        [k, "cardiology", "Cardiology", "prev", 400, 300, 30, 20, 40, 280],
        [k, "cardiology", "Cardiology", "cur", 200, 150, 15, 10, 20, 140],
      ]),
    },
    rates: {
      compliance: Object.fromEntries(names.map(([, k]) => [k, { cur: 90 }])),
      advice: Object.fromEntries(names.map(([, k]) => [k, { cur: 10 }])),
    },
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
  const asked: Record<string, unknown>[] = [];
  const answers = new Map<string, unknown>();
  const lists: [string, Record<string, unknown>][] = [];
  const context = createContext({
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => ({}),
      createElement: node,
      getElementById(id: string) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id)!;
      },
    },
    OCTA_PAYLOAD: p,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
  });
  context.window = context;
  context.OCTA_PROFILE = { role: "cxo", patientDetail: true };
  context.OCTA = {
    permitted: () => true,
    loadSection() {},
    overviewDrill: async (params: Record<string, unknown>) => {
      asked.push(params);
      return { patch: { overviewDrill: answers.get(JSON.stringify(params)) } };
    },
  };
  context.octaList = (kind: string, scope: Record<string, unknown>) =>
    void lists.push([kind, scope]);
  for (const file of ["octa-rules.js", "octa-app.js"])
    runInContext(readFileSync("apps/web/public/octa/" + file, "utf8"), context);
  runInContext("Object.assign(window,{octaList:window.octaList});", context);
  const html = () => {
    runInContext("renderGroup()", context);
    const h = nodes.get("view-group")!.innerHTML;
    return h.slice(h.indexOf('<div class="home-tables">'));
  };
  const click = (h: string, title: RegExp) => {
    const re = new RegExp(
      `title="${title.source}" onclick="ovDrillToggle\\((\\d+)\\)"`,
    );
    const m = re.exec(h);
    if (!m) throw new Error("no control " + title.source);
    runInContext(`ovDrillToggle(${m[1]})`, context);
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    html,
    click,
    asked,
    answers,
    lists,
    settle,
    run: (js: string) => runInContext(js, context),
  };
}

describe("Command Center tables with the drill", () => {
  const two: [string, string][] = [
    ["Hitech City", "hitech"],
    ["Nampally", "nampally"],
  ];
  it("opens a hospital's specialties, then a specialty's doctors, each read once and only when opened", async () => {
    const p = page(two);
    const before = p.html();
    expect(before).toContain('title="Show specialties"');
    expect(p.asked).toHaveLength(0);
    const kpi = { drill: "kpi", hospital: "hitech", drillPart: "rates" };
    p.answers.set(JSON.stringify(kpi), {
      table: "kpi",
      part: "rates",
      rows: [
        { name: "Cardiology", rates: { advice: { cur: 12.5, lm: 10 } } },
        { name: "Dermatology", rates: { advice: { cur: null } } },
      ],
    });
    // The advice metric's Hitech City row.
    const at = before.indexOf("Admission advice of captured prescriptions");
    p.click(before.slice(at), /Show specialties/);
    expect(p.html()).toContain("Loading specialties");
    await p.settle();
    await p.settle();
    let h = p.html();
    expect(p.asked).toEqual([kpi]);
    const block = h.slice(h.indexOf("Admission advice of captured"));
    expect(block).toContain(">Cardiology</th>");
    expect(block).toContain("12.50%");
    // A specialty with no figure in any column for the metric is left out.
    expect(block.slice(0, block.indexOf("Advice to IP"))).not.toContain(
      "Dermatology",
    );
    // The metric's name spans the hospitals and the rows opened under them.
    const span =
      /rowspan="(\d+)"[^>]*><button type="button" class="lnk" onclick="navTo\('advised'\)/.exec(
        h,
      );
    expect(Number(span![1])).toBe(3);
    const docs = { ...kpi, drillDepartment: "Cardiology" };
    p.answers.set(JSON.stringify(docs), {
      rows: [{ name: "Dr Rao", rates: { advice: { cur: 20 } } }],
    });
    p.click(block, /Show doctors/);
    p.html();
    await p.settle();
    await p.settle();
    h = p.html();
    expect(p.asked).toEqual([kpi, docs]);
    expect(h).toContain(">Dr Rao</th>");
    // Open again: no new read.
    p.click(
      h.slice(h.indexOf("Admission advice of captured")),
      /Hide specialties/,
    );
    p.click(
      p.html().slice(p.html().indexOf("Admission advice of captured")),
      /Show specialties/,
    );
    await p.settle();
    expect(p.asked).toHaveLength(2);
  });

  it("opens a CONGO row's doctors with the row's own columns, and a count opens that doctor's patients", async () => {
    const p = page(two);
    const congo = { drill: "congo", hospital: "nampally", line: "cardiology" };
    p.answers.set(JSON.stringify(congo), {
      table: "congo",
      rows: [
        ["Dr Small", "Cardiology", "cur", 50, 40, 5, 4, 6, 35],
        ["Dr Big", "Cardiology", "cur", 150, 110, 10, 6, 14, 105],
        ["Dr Big", "Cardiology", "prev", 400, 300, 30, 20, 40, 280],
      ],
    });
    const h0 = p.html();
    const spec = h0.slice(h0.indexOf("ov-spec"));
    // Hitech's row first, then Nampally's: open Nampally's.
    const ctrls = [
      ...spec.matchAll(
        /title="Show doctors" onclick="ovDrillToggle\((\d+)\)"/g,
      ),
    ];
    p.run(`ovDrillToggle(${ctrls[1]![1]})`);
    p.html();
    await p.settle();
    await p.settle();
    const h = p.html();
    expect(p.asked).toEqual([congo]);
    const t = h.slice(h.indexOf("ov-spec"));
    const big = t.indexOf(">Dr Big</th>"),
      small = t.indexOf(">Dr Small</th>");
    expect(big).toBeGreaterThan(0);
    // Biggest OPD first.
    expect(small).toBeGreaterThan(big);
    const bigRow = t.slice(big, t.indexOf("</tr>", big));
    // Capture % = 105 / 150; doctors add up to the row: 150 + 50 = 200 billed.
    expect(bigRow).toContain("70.00%");
    const at = Number(/ovOpen\((\d+)\)/.exec(bigRow)![1]);
    p.run(`ovOpen(${at})`);
    expect(p.lists[0]![1]).toMatchObject({
      unit: "Nampally",
      deptLabel: "Cardiology",
      doctorLabel: "Dr Big",
    });
  });
});
