import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGE_OUT_LEADS } from "../src/octa/data/cohort.js";
import { CLUSTERS, UNITS } from "../src/octa/units.js";
import {
  DATA_TOOLS,
  kpiSummarySql,
  opToIpSql,
  unitKeys,
  volumeSql,
} from "../src/talk/connector-data.js";
import { DEFINITIONS } from "../src/talk/definitions.js";
import { TOPICS } from "../src/talk/rulebook.js";
import { scopeToolCall } from "../src/talk/scope-guard.js";

/** The connector says and counts what ccmain v62 does (15 Dec 2026). */
const sql = (f: string) =>
  readFileSync(join(__dirname, "..", "..", "..", "data", "cc_ai", f), "utf8");
const said = [
  ...Object.values(TOPICS),
  ...Object.values(DEFINITIONS),
  ...DATA_TOOLS.map((t) => t.description),
].join("\n");

describe("the connector's words follow ccmain v62", () => {
  it("never says a lead ages out while ccmain's switch is off", () => {
    expect(AGE_OUT_LEADS).toBe(false);
    expect(said).toContain("No lead ages out");
    expect(said).not.toMatch(
      /0–89|open at 90 days|still open at|90 days to convert|aged-out leads/i,
    );
  });

  it("names every cluster and go-live from units.ts, and no old cluster", () => {
    for (const c of CLUSTERS) {
      expect(TOPICS.units).toContain(c.key);
      expect(TOPICS.method).toContain(`${c.label}: `);
    }
    for (const u of UNITS) expect(TOPICS.units).toContain(u.goLive);
    expect(said).not.toMatch(/Andhra Pradesh|Odisha|4 clusters/);
  });

  it("matches a capture on the doctor, not the department", () => {
    expect(said).not.toMatch(/doctor and department ÷/);
  });

  it("says what the dashboard holds back: payor figures and services", () => {
    expect(TOPICS.payor).toContain("until management agrees the payor logic");
    expect(TOPICS.services).toContain("Available in the next release");
  });
});

describe("the connector's figures follow ccmain v62", () => {
  it("gives OP to IP with ER beside the one without", () => {
    const a = { units: ["hitech"], from: "2026-11-01", to: "2026-11-30" };
    expect(kpiSummarySql(a)).toContain("AS op_to_ip_with_er_pct");
    expect(
      opToIpSql({
        units: ["hitech"],
        from_month: "2026-11",
        to_month: "2026-11",
      }),
    ).toContain("AS op_to_ip_with_er_pct");
  });

  it("counts OPD billed by ccmain's doctor rule, matched visits included", () => {
    const k = kpiSummarySql({
      units: ["hitech"],
      from: "2026-12-01",
      to: "2026-12-10",
    });
    expect(k).toContain("SUM(counts_as_billed) opd_billed");
    expect(k).toContain(
      "counts_as_billed=1 AND visit_date >= '2026-12-01' THEN is_captured",
    );
    expect(
      volumeSql({
        units: ["hitech"],
        from_month: "2026-12",
        to_month: "2026-12",
        measure: "opd",
      }),
    ).toContain("SUM(counts_as_billed)");
    expect(sql("03-daily.sql")).toContain(
      "CASE WHEN (mv.k IS NULL OR mv.counted=1) THEN 1 ELSE 0 END AS counts_as_billed",
    );
  });

  it("takes the pipeline cohort from pipelineLead, with no Pipeline-page rule left", () => {
    expect(sql("01-views.sql")).not.toContain("pipeline_page");
  });

  it("stops admissions and billing at yesterday in IST, but not the company types", () => {
    const views = sql("01-views.sql");
    const day = "CAST(DATEADD(minute,330,GETDATE()) AS DATE)";
    expect(views).toContain(`d1a.admissiondate::date<${day}`);
    expect(views).toContain(`d1m."invoice date"::date<${day}`);
    expect(sql("03-daily.sql")).toContain(`d1a.admissiondate::date<${day}`);
    const at = views.indexOf("CREATE MATERIALIZED VIEW");
    expect(views.slice(at, views.indexOf(";", at))).not.toContain("GETDATE");
  });

  it("ships the changed statements, the same text as the generated files", () => {
    const up = sql("04-ccmain-v62.sql");
    for (const [file, from, end] of [
      ["01-views.sql", "CREATE OR REPLACE VIEW cc_ai.v_admission", "BINDING;"],
      ["01-views.sql", "CREATE OR REPLACE VIEW cc_ai.v_advice", "BINDING;"],
      ["01-views.sql", "CREATE OR REPLACE VIEW cc_ai.billing", "BINDING;"],
      ["03-daily.sql", "CREATE OR REPLACE PROCEDURE", "LANGUAGE plpgsql;"],
    ] as const) {
      const text = sql(file);
      const at = text.indexOf(from);
      expect(at).toBeGreaterThan(-1);
      expect(up).toContain(text.slice(at, text.indexOf(end, at) + end.length));
    }
  });

  it("reads Vizag as its two hospitals, inside the caller's units only", () => {
    expect(unitKeys(["vizag"], false)).toEqual([
      "vizag-healthcity",
      "vizag-ramnagar",
    ]);
    const who = (keys: string[]) => ({ unitKeys: keys }) as never;
    expect(
      scopeToolCall(
        "kpi_summary",
        { units: ["vizag"] },
        who(["vizag-healthcity", "vizag-ramnagar"]),
      ).scope,
    ).toHaveLength(2);
    expect(() =>
      scopeToolCall("kpi_summary", { units: ["vizag"] }, who(["hitech"])),
    ).toThrow(/Not in your units/);
  });
});
