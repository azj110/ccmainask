import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reportedRules } from "../src/octa/data/reported-rules.js";
import { reportedSql, withReportedRules } from "../src/octa/data/specialty.js";
import {
  agedOutLead,
  pastLife,
  pipelineLead,
  withinLife,
} from "../src/octa/data/cohort.js";
import { UNITS } from "../src/octa/units.js";

// Owner decision 2026-12-04 (client release): before 1 Dec 2026 every figure matches the units' Power BI
// — each unit from its go-live, no blank or unmapped doctors, no 90-day ageing of leads advised before
// 1 Dec. Checked on Redshift against Power BI for Nov 2025-Nov 2026; here, the statements' shape.
beforeEach(() => {
  reportedRules.on = true;
});
afterEach(() => {
  reportedRules.on = false;
});

describe("the source tables a statement counts from", () => {
  it("are narrowed to the unit's go-live and, before 1 Dec, to doctors with a department", () => {
    const sql = reportedSql(
      "SELECT COUNT(*) FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=s.op",
    );
    expect(sql).toContain("FROM care.opvisit spr WHERE spr.date::date >=");
    expect(sql).toContain("'2026-12-01'::date OR");
    expect(sql).toContain("department_bi IS NOT NULL");
    // The visit doctor's own clean-up, as the counts match it (both ends trimmed, double spaces).
    expect(sql).toContain(
      "LOWER(REPLACE(REPLACE(TRIM(spr.doctorname),'  ',' '),'  ',' '))",
    );
    expect(sql).toContain(") o JOIN scope s");
  });
  it("gives every unit its go-live date", () => {
    const sql = reportedSql(
      "SELECT 1 FROM care.opd_captured_ultimate c WHERE 1=1",
    );
    for (const u of UNITS) expect(sql).toContain(`'${u.goLive}'::date`);
    expect(UNITS.find((u) => u.key === "hitech")!.goLive).toBe("2025-11-06");
    expect(UNITS.find((u) => u.key === "banjara")!.goLive).toBe("2026-05-22");
  });
  it("narrows admissions, leads and lists, and billing by go-live only", () => {
    const sql = reportedSql(
      [
        "SELECT 1 FROM care.admission_report a WHERE 1=1",
        "SELECT 1 FROM care.octa_list_leads l WHERE 1=1",
        'SELECT 1 FROM care.master m WHERE m."invoice date" > 0',
      ].join(" UNION ALL "),
    );
    expect(sql).toContain(
      "FROM care.admission_report spr WHERE spr.admissiondate::date",
    );
    expect(sql).toContain(
      "FROM care.octa_list_leads spr WHERE spr.cons_date::date",
    );
    expect(sql).toContain(
      'FROM care.master sprm WHERE sprm."invoice date"::date >=',
    );
    expect(sql.split("care.master")[1]).not.toContain("department_bi");
  });
  it("leaves a payor lookup by patient number alone", () => {
    const lookup =
      "SELECT 1 FROM care.opvisit o2 ON TRIM(o2.registrationno::varchar)=x";
    expect(reportedSql(lookup)).toBe(lookup);
  });
  it("is off only where switched off (the older tests)", async () => {
    const seen: string[] = [];
    const source = async (sql: string) => {
      seen.push(sql);
      return [];
    };
    const sql = "SELECT 1 FROM care.opvisit o WHERE 1=1";
    await withReportedRules(source)(sql, []);
    reportedRules.on = false;
    await withReportedRules(source)(sql, []);
    expect(seen[0]).not.toBe(sql);
    expect(seen[1]).toBe(sql);
  });
});

describe("the 90-day life of a lead", () => {
  it("applies only to leads advised from 1 Dec 2026", () => {
    expect(withinLife("d")).toBe("(d > current_date-90 OR d < '2026-12-01')");
    expect(pastLife("d")).toBe("(d <= current_date-90 AND d >= '2026-12-01')");
    expect(agedOutLead("c.")).toContain("c.cons_date::date >= '2026-12-01'");
  });
});

describe("the pipeline's doctors", () => {
  it("are every mapped doctor's, as Power BI's, not only the admitting departments'", () => {
    expect(pipelineLead("c.cons_date", "ld")).toBe("1=1");
    reportedRules.on = false;
    expect(pipelineLead("c.cons_date", "ld")).toContain("pipeline_page");
  });
});
