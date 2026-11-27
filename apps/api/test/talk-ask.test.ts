import { describe, expect, it } from "vitest";
import { checkSql, maskSmallCells, SqlRejected } from "../src/talk/analysis.js";
import { ask, type Converse } from "../src/talk/ask.js";

describe("analysis SQL guard", () => {
  it("wraps an aggregate query on ttd_rules with a row cap", () => {
    expect(
      checkSql(
        "SELECT conv_unit, SUM(advised) FROM ttd_rules.funnel_unit_month GROUP BY 1;",
      ),
    ).toBe(
      "SELECT * FROM (SELECT conv_unit, SUM(advised) FROM ttd_rules.funnel_unit_month GROUP BY 1) AS q LIMIT 200",
    );
  });
  it.each([
    ["DELETE FROM ttd_rules.catalog", "SELECT"],
    ["SELECT COUNT(*) FROM ttd_raw.lead", "ttd_raw"],
    ["SELECT COUNT(*) FROM ttd_secure.salt", "ttd_secure"],
    ["SELECT COUNT(*) FROM care.opvisit", "care"],
    ["SELECT COUNT(*) FROM octa.note", "octa"],
    ["SELECT doctor FROM ttd_rules.advice_outcome", "Aggregate"],
    ["SELECT COUNT(*) FROM ttd_rules.lead_work; DROP TABLE x", "One statement"],
    ["SELECT COUNT(*) FROM pg_user", "pg_user"],
    [
      "SELECT LISTAGG(doctor) FROM ttd_rules.advice_outcome GROUP BY 1",
      "listagg",
    ],
  ])("rejects %s", (sql, why) => {
    expect(() => checkSql(sql)).toThrow(SqlRejected);
    expect(() => checkSql(sql)).toThrow(new RegExp(why, "i"));
  });
  it("allows column names that contain blocked words as parts", () => {
    expect(() =>
      checkSql(
        "SELECT SUM(calls_d3), SUM(octa_converted) FROM ttd_rules.lead_work",
      ),
    ).not.toThrow();
  });
  it("masks counts of 1 to 4 but not rates, days or months", () => {
    expect(
      maskSmallCells(
        ["doctor", "advised", "adv_to_ip_pct", "days_to_admission", "admitted"],
        [["A", 3, 2, 4, 12]],
      ),
    ).toEqual([["A", "<5", 2, 4, 12]]);
  });
});

describe("Ask loop", () => {
  it("runs a Command Center tool as the user and returns the answer with its rules", async () => {
    const reads: string[] = [];
    let round = 0;
    const converse: Converse = async ({ messages, tools }) => {
      round += 1;
      if (round === 1) {
        expect(tools.map((t) => t.toolSpec?.name)).toContain("get_kpis");
        return {
          stop: "tool_use",
          content: [
            {
              toolUse: {
                toolUseId: "t1",
                name: "define",
                input: { term: "opip" },
              },
            },
          ],
        };
      }
      const last = messages[messages.length - 1]!;
      expect(JSON.stringify(last)).toContain("13.90%");
      return {
        stop: "end_turn",
        content: [{ text: "OP to IP is admissions ÷ OPD billed." }],
      };
    };
    const result = await ask({
      question: "What is OP to IP?",
      mode: "command-center",
      history: [],
      read: async (p) => {
        reads.push(p);
        return { status: 200, body: {} };
      },
      converse,
      analysis: null,
      today: "2026-11-27",
    });
    expect(result.answer).toContain("OPD billed");
    expect(result.rules).toBe("Command Center rules");
    expect(result.steps).toEqual([{ tool: "define", detail: "opip" }]);
  });

  it("tells the model when analysis data is not connected", async () => {
    let seen = "";
    let round = 0;
    const converse: Converse = async ({ messages }) => {
      round += 1;
      if (round === 1)
        return {
          stop: "tool_use",
          content: [
            {
              toolUse: {
                toolUseId: "t1",
                name: "query_analysis",
                input: { sql: "SELECT COUNT(*) FROM ttd_rules.lead_work" },
              },
            },
          ],
        };
      seen = JSON.stringify(messages[messages.length - 1]);
      return { stop: "end_turn", content: [{ text: "Not connected yet." }] };
    };
    const result = await ask({
      question: "How many leads?",
      mode: "analysis",
      history: [],
      read: async () => ({ status: 200, body: {} }),
      converse,
      analysis: null,
      today: "2026-11-27",
    });
    expect(seen).toContain("not connected");
    expect(result.rules).toContain("Analysis rules");
  });
});
