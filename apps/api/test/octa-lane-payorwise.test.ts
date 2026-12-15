import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ADMITTED_PAYOR,
  BILL_PAYOR,
  VISIT_PAYOR,
} from "../src/octa/data/cohort.js";
import {
  createSectionLoader,
  PAYOR_GROUP_OF,
  payorwiseRows,
  monthWindows,
  payorwiseSql,
  SECTION_PAGES,
} from "../src/octa/data/sections.js";
import {
  firstLook,
  PAYOR_RELEASED,
  warmPlan,
  warmPlanByScope,
} from "../src/octa/data/figure-warm.js";

// Payor Wise Conversion (owner decision 2026-12-07, CTI_NONCTI workbook): All, CTI and Non-CTI side by
// side, each count by its own payor, one statement grouped by payor group. No live database here.
const filter = {
  from: "2026-12-01",
  to: "2026-12-06",
  unitKeys: ["hitech", "banjara", "copc"],
  payor: "All" as const,
  casemix: "All" as const,
  base: "advised" as const,
};
const cur = [{ key: "cur", from: filter.from, to: filter.to }];
type Row = Record<string, unknown>;
const onLead = (s: string) =>
  s.replaceAll("c.admission_payor", "l.admission_payor");

describe("payorwise statement", () => {
  const { sql } = payorwiseSql(filter, cur, {});
  it("classes each count by its own payor, in one read grouped by payor group", () => {
    // OPD billed by the bill's payor.
    expect(sql).toContain(`${PAYOR_GROUP_OF(VISIT_PAYOR)} g,COUNT(CASE WHEN`);
    // Advised by the lead's OPD bill payor; admitted from advised by the lead's admission payor.
    expect(sql).toContain(`${PAYOR_GROUP_OF(onLead(BILL_PAYOR))} ga`);
    expect(sql).toContain(`${PAYOR_GROUP_OF(onLead(ADMITTED_PAYOR))} gm`);
    expect(sql).toContain(
      "SUM(CASE WHEN z.i=0 THEN advised ELSE 0 END) advised",
    );
    expect(sql).toContain(
      "SUM(CASE WHEN z.i=1 THEN admitted ELSE 0 END) admitted",
    );
    // HIS admissions by the admission's company type, never a CTI filter on any side.
    expect(sql).toContain(
      "LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname))",
    );
    // Each group is a CASE, so every row lands in exactly one: CTI + Non-CTI = All.
    expect(sql.match(/THEN 'CTI' ELSE 'Non-CTI' END/g)).toHaveLength(5);
    // The lead's admission payor is on the lead row: no HIS admission is looked up by UHID for it.
    const lg = sql.slice(sql.indexOf(" lg AS ("), sql.indexOf(" c AS ("));
    expect(lg).not.toContain("admission_report");
    // Ignores the Payor filter: the statement is the same whatever is picked.
    expect(payorwiseSql({ ...filter, payor: "CTI" }, cur, {}).sql).toBe(sql);
  });
  it("keeps dialysis in HIS admissions as per HIS and leaves it out of the app's base", () => {
    const ha = sql.slice(sql.indexOf(" ha AS ("), sql.indexOf(" lg AS ("));
    expect(ha).not.toContain("DIALYSIS");
    const base = sql.slice(
      sql.indexOf(" admission_scope AS ("),
      sql.indexOf(" admission_keys AS ("),
    );
    expect(base).toContain("<>'DIALYSIS'");
    // The visit that only tells a lead's payor is not narrowed by the Specialty filter (specialty.ts).
    expect(sql).toContain("END t FROM care.opvisit o JOIN scope s");
  });
  it("drills by department, then by doctor of one department, and narrows by the page filters", () => {
    const dept = payorwiseSql(filter, cur, { byDepartment: true });
    expect(dept.sql).toContain("COALESCE(m.department,'(unmapped)') k");
    const docs = payorwiseSql(
      filter,
      cur,
      { department: "Cardiology" },
      { doctors: ["Dr A"] },
    );
    expect(docs.sql).toContain("COALESCE(m.doctor,'(unmapped)') k");
    expect(docs.values).toContain("Cardiology");
    expect(docs.values).toContain("Dr A");
    expect(
      docs.sql.match(
        /AND COALESCE\(m\.doctor,'\(unmapped\)'\) IN \(\$\d+::varchar\)/g,
      ),
    ).toHaveLength(4);
  });
  // Owner 2026-12-08: several departments and doctors at once, as on the other pages.
  it("narrows to several departments and doctors at once", () => {
    const many = payorwiseSql(
      filter,
      cur,
      {},
      { departments: ["Cardiology", "Neurology"], doctors: ["Dr A", "Dr B"] },
    );
    expect(
      many.sql.match(
        /AND COALESCE\(m\.department,'\(unmapped\)'\) IN \(\$\d+::varchar,\$\d+::varchar\)/g,
      ),
    ).toHaveLength(4);
    expect(
      many.sql.match(
        /AND COALESCE\(m\.doctor,'\(unmapped\)'\) IN \(\$\d+::varchar,\$\d+::varchar\)/g,
      ),
    ).toHaveLength(4);
    expect(many.values).toEqual(
      expect.arrayContaining(["Cardiology", "Neurology", "Dr A", "Dr B"]),
    );
    // None chosen narrows nothing.
    expect(
      payorwiseSql(filter, cur, {}, { departments: [], doctors: [] }).sql,
    ).toBe(payorwiseSql(filter, cur, {}).sql);
  });
});

const row = (fam: string, k: string, g: string, n: number[]): Row => ({
  fam,
  k,
  p: "cur",
  g,
  billed: n[0],
  admitting: n[1],
  his: n[2],
  no_er: n[3],
  admitting_er: n[4],
  his_all: n[5],
  advised: n[6],
  admitted: n[7],
});

describe("payorwise rows", () => {
  it("All is CTI + Non-CTI; rates are counts added then divided, and may pass 100%", () => {
    const [r] = payorwiseRows(
      [
        row("hitech", "", "CTI", [100, 80, 10, 6, 8, 12, 4, 6]),
        row("hitech", "", "Non-CTI", [300, 200, 20, 10, 15, 25, 30, 9]),
      ],
      () => "hitech",
      false,
    );
    const c = r!.cells;
    expect(c.billed).toEqual([400, 100, 300]);
    expect(c.his_all).toEqual([37, 12, 25]);
    expect(c.his).toEqual([30, 10, 20]);
    expect(c.opipEr).toEqual([7.5, 10, 20 / 3]);
    expect(c.opipAdmitting).toEqual([(23 / 280) * 100, 10, 7.5]);
    expect(c.opipNoEr).toEqual([(16 / 280) * 100, 7.5, 5]);
    expect(c.advice).toEqual([8.5, 4, 10]);
    // Admitted by the admission payor, advised by the bill payor: CTI here is 6 of 4.
    expect(c.conversion).toEqual([(15 / 34) * 100, 150, 30]);
  });
  it("leaves OPD billed blank under the COPC mask and a rate with nothing to divide blank", () => {
    const [r] = payorwiseRows(
      [row("banjara", "", "CTI", [5, 5, 1, 1, 1, 1, 0, 0])],
      () => "x",
      true,
    );
    expect(r!.cells.billed).toEqual([null, null, null]);
    expect(r!.cells.conversion).toEqual([null, null, null]);
    expect(r!.cells.opipEr).toEqual([20, 20, null]);
  });
});

describe("payorwise section", () => {
  const fake = (rows: Row[]) => {
    const reads: string[] = [];
    return {
      reads,
      query: async (sql: string) => {
        reads.push(sql);
        if (sql.includes(" lg AS (")) return rows;
        throw new Error("unexpected statement");
      },
    };
  };
  it("is a section page, read once, with hospital rows and their total", async () => {
    expect(SECTION_PAGES).toContain("payorwise");
    const s = fake([
      row("hitech", "", "CTI", [100, 80, 10, 6, 8, 12, 4, 6]),
      row("hitech", "", "Non-CTI", [300, 200, 20, 10, 15, 25, 30, 9]),
      row("banjara", "", "CTI", [50, 50, 5, 5, 5, 5, 5, 5]),
    ]);
    const r = await createSectionLoader(s.query)("payorwise", filter);
    expect(s.reads).toHaveLength(1);
    expect(r.available).toEqual(["payorwise"]);
    const d = r.patch.payorwise as {
      level: string;
      rows: { key: string; name: string; cells: Record<string, unknown[]> }[];
      total: Record<string, unknown[]>;
    };
    expect(d.level).toBe("unit");
    expect(d.rows.map((x) => x.key)).toEqual(["hitech", "banjara"]);
    expect(d.rows[0]!.name).toBe("Hitech City");
    expect(d.total.billed).toEqual([450, 150, 300]);
    expect(d.total.admitted).toEqual([20, 11, 9]);
  });
  it("opens a hospital's departments only for a hospital in the selection", async () => {
    const s = fake([
      row("hitech", "Cardiology", "CTI", [10, 10, 1, 1, 1, 1, 1, 1]),
    ]);
    const r = await createSectionLoader(s.query)("payorwise", filter, {
      overviewDrill: { table: "payor", hospital: "hitech" },
    });
    const d = r.patch.payorwise as {
      level: string;
      hospital: string;
      rows: { name: string }[];
    };
    expect(d).toMatchObject({ level: "department", hospital: "hitech" });
    expect(d.rows.map((x) => x.name)).toEqual(["Cardiology"]);
    expect(s.reads[0]).toContain("COALESCE(m.department,'(unmapped)') k");
    const away = await createSectionLoader(fake([]).query)(
      "payorwise",
      filter,
      {
        overviewDrill: { table: "payor", hospital: "indore" },
      },
    );
    expect(away.unavailable.payorwise).toMatch(/not in this selection/);
  });
  // Owner 2026-12-08: the hero cards' trendline, month by month; a month with no row has no figure.
  it("reads the dates month by month for the trendline", async () => {
    const s = fake([
      {
        ...row("hitech", "", "CTI", [100, 80, 10, 6, 8, 12, 4, 6]),
        p: "2026-10",
      },
      {
        ...row("hitech", "", "Non-CTI", [300, 200, 20, 10, 15, 25, 30, 9]),
        p: "2026-10",
      },
      {
        ...row("banjara", "", "CTI", [50, 50, 5, 5, 5, 5, 5, 5]),
        p: "2026-11",
      },
    ]);
    const r = await createSectionLoader(s.query)(
      "payorwise",
      { ...filter, from: "2026-09-01", to: "2026-11-30" },
      { byMonth: true },
    );
    const d = r.patch.payorwise as {
      level: string;
      months: { key: string; cells: Record<string, unknown[]> | null }[];
    };
    expect(d.level).toBe("month");
    expect(d.months.map((m) => m.key)).toEqual([
      "2026-09",
      "2026-10",
      "2026-11",
    ]);
    expect(d.months[0]!.cells).toBeNull();
    expect(d.months[1]!.cells!.billed).toEqual([400, 100, 300]);
    // The rates' parts travel too, so months can be added up before dividing.
    expect(d.months[1]!.cells!.admitting).toEqual([280, 80, 200]);
    expect(d.months[2]!.cells!.billed).toEqual([50, 50, 0]);
  });
  it("says Not available when the read fails, never zeros", async () => {
    const r = await createSectionLoader(async () => {
      throw new Error("timeout");
    })("payorwise", filter);
    expect(r.patch).toEqual({});
    expect(r.unavailable.payorwise).toBe("Not available");
  });
});

describe("payorwise warm reads", () => {
  // Owner 2026-12-08: payor reads are not warmed while the page and filter are hidden (PAYOR_RELEASED).
  it.skipIf(!PAYOR_RELEASED)(
    "reads this month's page for each unit list with every payor at once, after the landing reads",
    () => {
      const now = new Date("2026-12-07T07:00:00Z");
      const plan = warmPlanByScope(now, [], [], []);
      const pw = plan.filter((t) => t.section === "payorwise");
      expect(pw.length).toBeGreaterThan(0);
      expect(pw.every((t) => t.filter.payor === "All")).toBe(true);
      expect(pw.every((t) => t.filter.from === "2026-12-01")).toBe(true);
      const mine = pw.find((t) => !t.filter.specialty && !t.filter.split)!;
      expect(firstLook(mine, "2026-12-01")).toBe(1);
    },
  );
});

describe("payorwise page", () => {
  const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
  const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
  const body = readFileSync("apps/web/public/octa/body.html", "utf8");
  const mirror = readFileSync("apps/web/public/assets/v21.html", "utf8");
  it("is a registered view, reached from Command Center and Conversion, with Back", () => {
    expect(app).toContain("payorwise: renderPayorwise,");
    expect(app).toMatch(/payorwise: \{\n\s+t: "Payor Wise Conversion"/);
    expect(app).toContain("payorwiseLink() +");
    expect(app).toContain("open its patients ${payorwiseLink()}");
    expect(app).toContain("onclick=\"go(\\'payorwise\\')\"");
    expect(body).toContain(
      '<section class="view" id="view-payorwise"></section>',
    );
    expect(mirror).toContain(
      '<section class="view" id="view-payorwise"></section>',
    );
    expect(runtime).toMatch(
      /v === "payorwise" &&\s+\(me\?\.pages\?\.includes\("command-center"\) \|\|\s+me\?\.pages\?\.includes\("conversion"\)\)/,
    );
  });
  it("shows a loading line or Retry, never dashes, and its Excel only to exporters", () => {
    const start = app.indexOf("function renderPayorwise");
    const page = app.slice(start, app.indexOf("/* ===== My views", start));
    expect(page).toContain("Loading the figures…");
    expect(page).toContain("pwRetryUnits()");
    expect(page).toContain("ovExcelButton()");
    expect(page).toContain("pwRulesNote()");
    // The rules come from the server's note; the page names no scheme.
    const rules = app.slice(
      app.indexOf("function pwRulesNote"),
      app.indexOf("function payorwiseLink"),
    );
    expect(rules).toContain("filterNotes");
    for (const scheme of [
      "Aarogyasri",
      "PMJAY",
      "Ayushman",
      "CGHS",
      "ECHS",
      "ESIC",
    ])
      expect(
        app.slice(app.indexOf("PAYOR WISE CONVERSION"), start + page.length),
      ).not.toContain(scheme);
  });
});

// Owner 2026-12-08: the hero cards' trendline reads the dates month by month.
describe("payor wise month windows", () => {
  it("cuts the dates into calendar months, the ends cut to the dates", () => {
    expect(monthWindows("2026-09-01", "2026-11-30")).toEqual([
      { key: "2026-09", from: "2026-09-01", to: "2026-09-30" },
      { key: "2026-10", from: "2026-10-01", to: "2026-10-31" },
      { key: "2026-11", from: "2026-11-01", to: "2026-11-30" },
    ]);
    expect(monthWindows("2025-12-15", "2026-01-10")).toEqual([
      { key: "2025-12", from: "2025-12-15", to: "2025-12-31" },
      { key: "2026-01", from: "2026-01-01", to: "2026-01-10" },
    ]);
  });
  it("groups the statement by month window", () => {
    const { sql, values } = payorwiseSql(
      filter,
      monthWindows("2026-09-01", "2026-11-30"),
      {},
    );
    expect(values).toEqual(
      expect.arrayContaining(["2026-09", "2026-10", "2026-11"]),
    );
    expect(sql).toContain("::varchar p,");
  });
  it("hands the month-by-month read to the backfill as asked, so a slow read is filled for the trendline", () => {
    const sections = readFileSync("apps/api/src/octa/data/sections.ts", "utf8");
    expect(sections).toContain(
      "...(options.byMonth ? { byMonth: true } : {}),",
    );
    const warm = readFileSync("apps/api/src/octa/data/figure-warm.ts", "utf8");
    expect(warm).toContain(
      "sectionRead(task.section, task.filter, {\n        ...(task.options ?? {}),",
    );
  });
});

// Owner 2026-12-08: the page and the Payor filter are hidden until management agrees the payor logic.
describe("payor hidden until the next release", () => {
  it("no tab, button or address for the page, and no Payor filter on any page", () => {
    const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
    expect(runtime).toContain("const PAYORWISE_RELEASED = false;");
    expect(runtime).toContain(
      'if (v === "payorwise" && !PAYORWISE_RELEASED) return false;',
    );
    const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
    expect(app).toContain("const PAYOR_FILTER_VIEWS = [];");
    expect(app).toContain('window.OCTA?.permitted?.("payorwise") === false');
  });
  it("the warm job reads no CTI, Non-CTI or Payor Wise, and still reads CONGO for every hospital", () => {
    expect(PAYOR_RELEASED).toBe(false);
    const plan = warmPlan(new Date("2026-12-07T06:00:00Z"));
    expect(plan.filter((t) => t.filter.payor !== "All")).toEqual([]);
    expect(plan.filter((t) => t.section === "payorwise")).toEqual([]);
    const congo = new Set(
      plan
        .filter((t) => t.filter.specialty === "CONGO")
        .map((t) => t.filter.unitKeys.join()),
    );
    expect(congo.size).toBeGreaterThan(5);
  });
});
