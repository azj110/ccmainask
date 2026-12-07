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

describe("settings from every lane form one valid set (integrator)", () => {
  it("GIVEN every lane's setting definitions THEN no key is defined twice and every default is allowed", async () => {
    const { SETTING_DEFINITIONS, checkAllowed } = await import(
      "../../src/action/settings/definitions.js"
    );
    const keys = SETTING_DEFINITIONS.map((d) => d.key);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(
      SETTING_DEFINITIONS.filter(
        (d) => checkAllowed(d, d.bestPractice) !== null,
      ).map((d) => d.key),
    ).toEqual([]);
  });
});

describe("Action tool refusals keep their own code in the tool-call record (integrator)", () => {
  it("GIVEN a tool outside the caller's role WHEN it is refused THEN the record says role_not_allowed", async () => {
    const { classifyToolError } = await import("../../src/talk/scope-guard.js");
    const { LedgerToolRefused } = await import(
      "../../src/action/tools/refused.js"
    );
    expect(
      classifyToolError(new LedgerToolRefused("role_not_allowed", "no")),
    ).toEqual({ outcome: "refused", reason: "role_not_allowed" });
    expect(
      classifyToolError(new LedgerToolRefused("out_of_scope", "no")),
    ).toEqual({ outcome: "refused", reason: "out_of_scope" });
  });
});

describe("Action tool answers that refuse are recorded as refused (integrator, am-eval-port R-4)", () => {
  it("GIVEN tool answers WHEN classified THEN refusals get their code and successes none", async () => {
    const { ledgerRefusalCode } = await import("../../src/talk/scope-guard.js");
    expect(ledgerRefusalCode({ ok: true, result: {} })).toBeNull();
    expect(ledgerRefusalCode({ preview: {}, token: "x" })).toBeNull();
    expect(ledgerRefusalCode({ ok: false, reason: "token_mismatch" })).toBe(
      "token_refused",
    );
    expect(ledgerRefusalCode({ ok: false, reason: "conflict" })).toBe(
      "conflict",
    );
    expect(
      ledgerRefusalCode({
        ok: false,
        reason: "refused",
        code: "role_not_allowed",
      }),
    ).toBe("role_not_allowed");
    expect(ledgerRefusalCode({ ok: false, reason: "refused" })).toBe("refused");
  });
});
