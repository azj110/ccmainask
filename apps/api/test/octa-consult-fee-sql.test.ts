import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BILLED_CONSULT_FEE,
  consultFeeProcedureSql,
} from "../src/octa/data/drill.js";

describe("K06 stored consultation fees", () => {
  it("the SQL file is the app's own fee SQL (regenerate with scripts/sql/octa-consult-fee.mjs)", () => {
    const file = readFileSync(
      new URL("../../../docs/sql/octa-consult-fee.sql", import.meta.url),
      "utf8",
    );
    expect(file).toBe(consultFeeProcedureSql());
    expect(file).toContain(BILLED_CONSULT_FEE);
  });
  it("stores no patient data and only adds its own objects", () => {
    const sql = consultFeeProcedureSql();
    expect(sql).not.toMatch(/registration no|patient name|mobileno/i);
    expect(sql).toMatch(/CREATE TABLE care\.octa_consult_fee_next/);
    expect(sql).not.toMatch(
      /captured_leads_summary|DROP TABLE IF EXISTS care\.(?!octa_consult_fee)/,
    );
  });
});
