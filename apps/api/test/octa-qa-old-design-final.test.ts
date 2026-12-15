import { describe, expect, it, vi } from "vitest";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import type { DataFilter } from "../src/octa/data/engine.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const MATRIX = " b AS (SELECT";

describe("QA NQ1: the Flash OP Billed list counts as the cell does", () => {
  const sqlOf = async (kind: string, extra: Record<string, unknown> = {}) => {
    const source = vi.fn(async () => [] as Record<string, unknown>[]);
    await createDrillLoader(source)(
      { ...filter, ...extra } as never,
      kind as never,
      1,
      50,
      true,
    );
    return source.mock.calls.map((c) => String((c as unknown[])[0])).join("\n");
  };
  it("keeps every visit row, only counted doctors, and the visit's own labels", async () => {
    const sql = await sqlOf("billedVisits", {
      deptLabel: "Cardiology",
      doctorLabel: "Dr A",
    });
    // (b) every opvisit row with a registration number, as COUNT(o.registrationno) counts them.
    expect(sql).not.toContain("SELECT DISTINCT CASE LOWER(TRIM(unitname))");
    expect(sql).toContain("FROM (SELECT CASE LOWER(TRIM(unitname))");
    expect(sql).toContain("registrationno IS NOT NULL");
    // (a) MAPPED_VISIT: listed with a department_bi, or not listed at all, on the op_doc key.
    expect(sql).toContain(
      "LOWER(RTRIM(op_doc)) FROM care.doc WHERE unit IS NOT NULL AND op_doc IS NOT NULL AND department_bi IS NOT NULL)",
    );
    expect(sql).toContain(") NOT IN (SELECT LOWER(TRIM(unit))");
    expect(sql).not.toContain("EXISTS (");
    // (c) labels through op_doc (visit_map), not the lead label keyed by octa_doc.
    expect(sql).toContain("COALESCE(c.visit_department,'(unmapped)')=");
    expect(sql).toContain("COALESCE(c.visit_doctor,'(unmapped)')=");
    expect(sql).not.toContain("COALESCE(lm.department");
    expect(sql).toMatch(
      /LOWER\(REGEXP_REPLACE\(TRIM\(op_doc\),' \+',' '\)\) k/,
    );
  });
  it("leaves the billed-not-captured list's population as it was", async () => {
    const sql = await sqlOf("billedNotCap");
    expect(sql).toContain("SELECT DISTINCT CASE LOWER(TRIM(unitname))");
    expect(sql).not.toContain("LOWER(RTRIM(dm.op_doc))=");
  });
});

describe("QA NQ2/NQ3: compliance compares like with like", () => {
  it("reads last month's matrix on the bill's payor basis under CTI", async () => {
    const source = vi.fn(async () => [] as Record<string, unknown>[]);
    await createSectionLoader(source)(
      "compliance",
      { ...filter, payor: "CTI" },
      { targets: { compliance: 0.8 } },
    );
    const matrices = source.mock.calls
      .map((c) => String((c as unknown[])[0]))
      .filter((sql) => sql.includes(MATRIX));
    // This month and last month (the diagnosis), both on vp.t, never the lead's payor.
    expect(matrices.length).toBeGreaterThanOrEqual(2);
    for (const sql of matrices) {
      expect(sql).toContain("vp.t");
      expect(sql).not.toContain("COALESCE(c.admission_payor,vp.t)");
    }
  });
  it("matches Banjara and COPC visits under one family key, as the engine does", async () => {
    const source = vi.fn<
      (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => []);
    await createSectionLoader(source as never)("compliance", {
      ...filter,
      unitKeys: ["banjara", "copc"],
      payor: "CTI",
    });
    const call = source.mock.calls.find((c) => String(c[0]).includes(MATRIX))!;
    const sql = String(call[0]);
    expect(sql).toContain("GROUP BY s.fam,");
    expect(sql).toContain("vp.fam=s.fam");
    expect(sql).not.toContain("vp.loc=s.loc");
    // Both scope rows carry the family 'banjara'.
    const values = (call[1] ?? []) as unknown[];
    expect(values.filter((v) => v === "banjara").length).toBeGreaterThanOrEqual(
      2,
    );
  });
});
