/**
 * Integrator checks for the seams between Wave 1 lanes (am-scope × am-feedgate). Each lane tested
 * its own side; these prove the joined code keeps scope on the new feed tool and table.
 */
import { describe, expect, it } from "vitest";
import type { Principal } from "../../src/action/contracts.js";
import { ScopeRefused, scopeToolCall } from "../../src/talk/scope-guard.js";
import { SqlScopeRefused, scopeCcAiSql } from "../../src/talk/scope-sql.js";

const unitHead: Principal = {
  userId: "uh.hitech",
  role: "unit-head",
  unitKeys: ["hitech"],
  seesRealPatientIds: false,
  channel: "email",
};

describe("data_status goes through the real scope check", () => {
  it("GIVEN a Hitech unit head WHEN asking for Banjara's feed status THEN it is refused", () => {
    expect(() =>
      scopeToolCall("data_status", { units: ["banjara"] }, unitHead),
    ).toThrow(ScopeRefused);
  });

  it("GIVEN no units asked WHEN calling data_status THEN it runs on the caller's units only", () => {
    const r = scopeToolCall("data_status", {}, unitHead);
    expect(r.args.units).toEqual(["hitech"]);
    expect(r.scope).toEqual(["hitech"]);
  });

  it("GIVEN a user with no units WHEN calling data_status THEN nothing is read", () => {
    expect(() =>
      scopeToolCall("data_status", {}, { ...unitHead, unitKeys: [] }),
    ).toThrow(ScopeRefused);
  });
});

describe("query_data on feed_status is limited to the caller's units", () => {
  it("GIVEN a Hitech user WHEN selecting from feed_status THEN the SQL reads a Hitech-only copy", () => {
    const sql = scopeCcAiSql(
      "SELECT unit_key, COUNT(*) FROM cc_ai_m.feed_status GROUP BY 1",
      ["hitech"],
    );
    expect(sql).toContain("'hitech'");
    expect(sql).not.toContain("'banjara'");
  });

  it("GIVEN no units WHEN selecting from feed_status THEN it is refused", () => {
    expect(() => scopeCcAiSql("SELECT * FROM cc_ai.feed_status", [])).toThrow(
      SqlScopeRefused,
    );
  });
});
