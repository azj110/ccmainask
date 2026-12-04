import { describe, expect, it } from "vitest";
import { splitSql, withSplit } from "../src/octa/data/split.js";
import { UNIT_GROUPS, UNIT_BY_KEY } from "../src/octa/units.js";

// Owner decision 2026-12-03 (docs/combined-units-spec.md): a split member's admissions belong to the
// OPD that saw the patient. No database here: the statements' shape only.
describe("admissions under a split", () => {
  it("re-labels every admission table a statement reads, keeping its alias or giving one", () => {
    const sql = [
      "SELECT 1 FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm",
      "SELECT 2 FROM care.admission_report WHERE admissiondate>'2026-11-01'",
      "SELECT 3 FROM (SELECT facility,MIN(admissiondate::date) d FROM care.admission_report GROUP BY 1) x",
    ].join(" UNION ALL ");
    const out = splitSql(sql, "2026-11-01");
    // Three tables re-labelled, each holding the source twice (the admission and its visit lookup).
    expect(out.match(/care\.admission_report/g)).toHaveLength(6);
    expect(out).toContain(") a JOIN scope s");
    expect(out).toContain(") spa WHERE admissiondate>");
    expect(out).toContain(") spa GROUP BY 1");
    // Only the split pair's facilities and OPDs are looked at, 45 days back.
    for (const m of UNIT_GROUPS.find((g) => g.split)!.members) {
      expect(out).toContain(UNIT_BY_KEY.get(m.key)!.admission);
      expect(out).toContain(UNIT_BY_KEY.get(m.key)!.opvisit);
    }
    expect(out).toContain("a.admissiondate-45 AND a.admissiondate");
    expect(out).toContain("ORDER BY o.date DESC");
  });
  it("leaves every read that is not a split untouched", async () => {
    const seen: string[] = [];
    const source = async (sql: string) => {
      seen.push(sql);
      return [];
    };
    const sql = "SELECT 1 FROM care.admission_report a";
    await withSplit(source, { from: "2026-11-01" })(sql, []);
    await withSplit(source, { from: "2026-11-01", split: true })(sql, []);
    expect(seen[0]).toBe(sql);
    expect(seen[1]).not.toBe(sql);
  });
  it("splits only Banjara Hills; Vizag's units already admit apart", () => {
    expect(UNIT_GROUPS.filter((g) => g.split).map((g) => g.key)).toEqual([
      "banjara-hills",
    ]);
  });
});
