import { describe, expect, it } from "vitest";
import {
  createMetricsLoader,
  headlineDepartmentSql,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { k21Admitting } from "../src/octa/data/cohort.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";
import { bootApp, type Payload } from "./octa-interactions-harness.js";

// Owner decisions from the review meeting of 1-2 Dec 2026, on the real statements over SQLite.
const filter: DataFilter = {
  from: "2026-10-01",
  to: "2026-10-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const fixture = () => {
  const f = metricFixture("2026-11-02");
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ["HITECH", "OP B", "B", "Neurology", "Dr B", "Raw B", "NEURO"],
    ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
  ]);
  f.insert("arpd", [
    ["Hi-Tech", "cardiology", 200000],
    ["Hi-Tech", "neurology", 100000],
  ]);
  f.insert("opd_captured_ultimate", [
    // In the dates: two open (one CTI, one not), one won, one lost. Dr B: one open, Non-CTI.
    leadRow("hitech", "A", "a1", { date: "2026-10-05", payor: "Insurance" }),
    leadRow("hitech", "A", "a2", { date: "2026-10-06", payor: "Aarogyasri" }),
    leadRow("hitech", "A", "a3", { date: "2026-10-07", converted: 1 }),
    leadRow("hitech", "A", "a4", {
      date: "2026-10-08",
      lost: 1,
      reason: "LAMA",
    }),
    leadRow("hitech", "B", "b1", { date: "2026-10-09" }),
    // Captured, not advised: never pipeline.
    leadRow("hitech", "B", "b2", { date: "2026-10-10", advised: 0 }),
    // Open, but advised before the dates: the total as on today only.
    leadRow("hitech", "A", "old", { date: "2026-09-20" }),
  ]);
  return f;
};
type Conversion = {
  periodPipeline: {
    rows: unknown[][];
    leads: number;
    value: number | null;
    lostValue: number | null;
  };
  depts: unknown[][];
};

describe("the pipeline for the picked dates", () => {
  it("is advised − converted − lost of the dates' own leads, priced by ARPD", async () => {
    const f = fixture();
    const r = await createSectionLoader(f.source)("conversion", filter);
    f.close();
    const cv = (r.patch.db as { conversion: Conversion }).conversion;
    expect(r.available).toContain("periodPipeline");
    // a1, a2 and b1: advised 5, converted 1, lost 1.
    expect(cv.periodPipeline.leads).toBe(3);
    const advised = cv.depts.reduce((n, d) => n + Number(d[7] ?? 0), 0);
    const admitted = cv.depts.reduce((n, d) => n + Number(d[9] ?? 0), 0);
    const lost = cv.depts.reduce((n, d) => n + Number(d[11] ?? 0), 0);
    expect(advised - admitted - lost).toBe(cv.periodPipeline.leads);
    // Two cardiology leads at ₹2 L and one neurology lead at ₹1 L; the lost one at ₹2 L.
    expect(cv.periodPipeline.value).toBeCloseTo(5);
    expect(cv.periodPipeline.lostValue).toBeCloseTo(2);
  });

  it("splits by CTI / Non-CTI on the lead's own payor, and ranks doctors", async () => {
    const f = fixture();
    const r = await createSectionLoader(f.source)("conversion", filter);
    f.close();
    const rows = (r.patch.db as { conversion: Conversion }).conversion
      .periodPipeline.rows;
    const of = (group: string) =>
      rows.filter((x) => x[2] === group).reduce((n, x) => n + Number(x[3]), 0);
    expect(of("CTI")).toBe(1);
    expect(of("Non-CTI")).toBe(2);
    const { run } = bootApp((p: Payload) => {
      p.db.conversion.periodPipeline = { rows };
    });
    expect(run("convPipelineSplit(convPeriodRows())")).toEqual([
      { label: "CTI", leads: 1, valueL: 2 },
      { label: "Non-CTI", leads: 2, valueL: 3 },
    ]);
    const top = run("convTopDoctors(convPeriodRows(),'volume')");
    expect(top.map((d: { doctor: string }) => d.doctor)).toEqual([
      "Dr A",
      "Dr B",
    ]);
    expect(top[0]).toMatchObject({ leads: 2, valueL: 4 });
    // By value the order holds here; a cheaper doctor with more leads would rank below.
    run(
      "DB.conversion.periodPipeline.rows.push(['Neurology','Dr C','Non-CTI',3,0.3,0,0,null,0])",
    );
    expect(
      run("convTopDoctors(convPeriodRows(),'value')").map(
        (d: { doctor: string }) => d.doctor,
      ),
    ).toEqual(["Dr A", "Dr B", "Dr C"]);
    expect(
      run("convTopDoctors(convPeriodRows(),'volume')").map(
        (d: { doctor: string }) => d.doctor,
      ),
    ).toEqual(["Dr C", "Dr A", "Dr B"]);
  });

  it("narrows with the page's department filter, and the filtered tiles agree", async () => {
    const f = fixture();
    const r = await createSectionLoader(f.source)("conversion", filter, {
      cardFilter: { department: "Cardiology" },
    });
    f.close();
    expect(r.cards).toMatchObject({ periodPipeline: 2, lost: 1 });
    expect(r.cards!.periodPipelineValueL).toBeCloseTo(4);
    expect(r.cards!.lostValueL).toBeCloseTo(2);
  });

  it("is the Conversion section's read only: the Pipeline page reads its own funnel", async () => {
    const f = fixture();
    const r = await createSectionLoader(f.source)("pipeline", filter);
    f.close();
    expect(r.available).not.toContain("periodPipeline");
    expect(r.unavailable).not.toHaveProperty("periodPipeline");
    expect(
      (r.patch.db as { pipeline: Record<string, unknown> }).pipeline,
    ).not.toHaveProperty("period");
    expect(f.statements.some((s) => s.sql.includes(" open_leads,"))).toBe(
      false,
    );
  });
});

describe("OP to IP without non-admitting specialties, ER kept", () => {
  it("knows K21's admitting departments", () => {
    expect(k21Admitting("Cardiology")).toBe(true);
    expect(k21Admitting("(unmapped)")).toBe(true);
    expect(k21Admitting("Dental")).toBe(false);
    expect(k21Admitting("diabetology")).toBe(false);
    // Emergency stays in K21, as k21Eligible keeps it.
    expect(k21Admitting("Emergency And Acute Care")).toBe(true);
  });

  it("counts an ER admission that K21 leaves out, and no non-admitting one", async () => {
    const f = metricFixture("2026-11-02");
    f.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
      ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
    ]);
    f.insert("opvisit", [
      ["HITECH CITY", "2026-10-02", "1", "OP A"],
      ["HITECH CITY", "2026-10-02", "2", "OP A"],
      ["HITECH CITY", "2026-10-02", "3", "OP D"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow("hitech", "A", "1", { date: "2026-10-02" }),
    ]);
    f.insert("admission_report", [
      // An OPD admission: in both.
      ["CARE Hospital Hi-Tech City", "2026-10-03", "OPD", 1, "OP A", "CARDIO"],
      // An ER admission nobody saw in OPD: out of K21, in the new figure.
      [
        "CARE Hospital Hi-Tech City",
        "2026-10-04",
        "EMERGENCY",
        9,
        "OP A",
        "CARDIO",
      ],
      // A non-admitting specialty's: in neither.
      ["CARE Hospital Hi-Tech City", "2026-10-05", "OPD", 3, "OP D", "DENTAL"],
    ]);
    const result = await createMetricsLoader(f.source)({
      ...filter,
      base: "op",
    });
    const sections = await createSectionLoader(f.source)("conversion", filter);
    f.close();
    const facts = result.units[0]!.facts;
    expect(facts.hisAdm).toBe(3);
    expect(facts.headlineAdmitted).toBe(1);
    expect(facts.admittingAdmitted).toBe(2);
    const v = (
      sections.patch.db as {
        conversion: {
          opipVariants: {
            available: boolean;
            noEr: number;
            admitting: number;
            depts: Record<string, Record<string, number | null>>;
          };
        };
      }
    ).conversion.opipVariants;
    expect(v.available).toBe(true);
    // Cardiology: 2 billed; 1 admission without ER, 2 with.
    expect(v.depts.Cardiology).toMatchObject({ noEr: 50, admitting: 100 });
    // Dental is non-admitting: no figure of either kind, only the overall one.
    expect(v.depts.Dental).toMatchObject({ noEr: null, admitting: null });
    expect(v.noEr).toBe(50);
    expect(v.admitting).toBe(100);
  });
});

describe("the CONGO table's red cells", () => {
  const setup = () =>
    bootApp((p: Payload) => {
      p.meta.window = { from: "2026-11-01", to: "2026-11-20" };
      p.meta.today = "2026-11-21";
      p.overview = {
        specialties: {
          windows: [
            { key: "prev", from: "2026-10-01", to: "2026-10-20" },
            { key: "cur", from: "2026-11-01", to: "2026-11-20" },
          ],
        },
      };
    });
  const cells = (
    o: Record<string, number>,
    prev: Record<string, number> = o,
  ) => ({
    prev: { matched: 0, his: 0, ...prev },
    cur: { matched: 0, his: 0, ...o },
  });
  it("marks a rate more than 20% under the hospitals' pooled average", () => {
    const { run } = setup();
    const v = cells({ billed: 100, captured: 80, advised: 6, admitted: 3 });
    const avg = { billed: 300, captured: 240, advised: 30, admitted: 15 };
    // Advice 7.5% against an average of 12.5%: 40% below.
    run("var V=" + JSON.stringify(v) + ",A=" + JSON.stringify(avg));
    expect(run("ovFlag(V,'rate','advised','captured',A)")).toMatch(
      /below the average/,
    );
    // Conversion 50% against 50%: not marked.
    expect(run("ovFlag(V,'rate','admitted','advised',A)")).toBeNull();
  });
  it("marks a drop of more than 15% on the previous column, MTD against LMTD counts included", () => {
    const { run } = setup();
    const v = cells(
      { billed: 100, captured: 60, advised: 6, admitted: 3 },
      { billed: 100, captured: 80, advised: 6, admitted: 3 },
    );
    run("var V=" + JSON.stringify(v));
    expect(run("ovFlag(V,'count','captured')")).toMatch(/down more than 15%/);
    expect(run("ovFlag(V,'rate','matched','billed')")).toBeNull();
    // A 10% fall is not marked.
    run("V.cur.captured=72");
    expect(run("ovFlag(V,'count','captured')")).toBeNull();
  });
  it("leaves a row with fewer than 30 OPD billed unmarked", () => {
    const { run } = setup();
    const v = cells(
      { billed: 20, captured: 2, advised: 0, admitted: 0 },
      { billed: 20, captured: 18, advised: 0, admitted: 0 },
    );
    run("var V=" + JSON.stringify(v));
    expect(run("ovFlag(V,'count','captured')")).toBeNull();
  });
  it("heads this month to date MTD and LMTD", () => {
    const { run } = setup();
    expect(run("ovHead('2026-11-01','2026-11-20','cur')")).toBe("MTD");
    expect(run("ovHead('2026-10-01','2026-10-20','prev')")).toBe("LMTD");
    run("P.meta.window={from:'2026-10-01',to:'2026-10-31'}");
    expect(run("ovHead('2026-10-01','2026-10-31','cur')")).toBe("Oct");
  });
});

describe("the trend pop-up", () => {
  it("adds months into complete quarters and gives quarter-on-quarter CAGR", () => {
    const { run } = bootApp();
    const labels = [
      "Jan 26",
      "Feb 26",
      "Mar 26",
      "Apr 26",
      "May 26",
      "Jun 26",
      "Jul 26",
    ];
    run("var Q=convQuarters(" + JSON.stringify(labels) + ")");
    expect(run("Q.map(q=>q.label+':'+q.complete)")).toEqual([
      "Q1 26:true",
      "Q2 26:true",
      "Q3 26:false",
    ]);
    run(
      "var T={advised:[10,10,10,20,20,20,5],captured:[100,100,100,100,100,100,50]}",
    );
    expect(
      run("convTrendValues(T,{n:'advised'},Q,'number')").slice(0, 2),
    ).toEqual([30, 60]);
    expect(
      run("convTrendValues(T,{n:'advised',d:'captured'},Q,'pct')").slice(0, 2),
    ).toEqual([10, 20]);
    const g = run(
      "convGrowth(convTrendValues(T,{n:'advised'},Q,'number'),Q,true)",
    );
    // The part quarter is left out: 30 -> 60 is +100%, one quarter apart.
    expect(g.growth).toBeCloseTo(100);
    expect(g.cagr).toBeCloseTo(100);
    // The history's last month is the picked dates' own: a part month leaves its quarter incomplete.
    // en-GB writes September "Sept".
    expect(
      run(
        "convQuarters(['Jul 26','Aug 26','Sept 26'],true).map(q=>q.label+':'+q.complete)",
      ),
    ).toEqual(["Q3 26:false"]);
    expect(
      run(
        "convQuarters(['Jul 26','Aug 26','Sept 26'],false).map(q=>q.label+':'+q.complete)",
      ),
    ).toEqual(["Q3 26:true"]);
    // One complete quarter is not enough.
    const one = run(
      "convGrowth([30,null,null],[{label:'Q1',complete:true},{label:'Q2',complete:true},{label:'Q3',complete:false}],true)",
    );
    expect(one.cagr).toBeNull();
    expect(one.n).toBe(1);
  });
});

describe("the Conversion report's OP to IP by department", () => {
  const base = {
    from: "2026-11-01",
    to: "2026-11-30",
    payor: "All" as const,
    casemix: "All" as const,
    base: "advised" as const,
  };
  it("counts a COPC admission once when Banjara and COPC are both selected", () => {
    const both = headlineDepartmentSql({
      ...base,
      unitKeys: ["banjara", "copc"],
    });
    const used = [...both.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(new Set(used).size).toBe(both.values.length);
    expect(both.sql).toMatch(
      /FROM headline_admissions WHERE unit_key NOT IN \(\$\d+::varchar\)/,
    );
    expect(both.values.at(-1)).toBe("copc");
    // COPC alone, or Banjara alone, has nothing rolled to leave out.
    for (const keys of [["copc"], ["banjara"], ["hitech"]])
      expect(
        headlineDepartmentSql({ ...base, unitKeys: keys }).sql,
      ).not.toContain("unit_key NOT IN");
  });
});
