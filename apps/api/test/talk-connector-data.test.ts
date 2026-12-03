import { describe, expect, it } from "vitest";
import {
  SqlRejected,
  StillRunning,
  cachedRunner,
  checkCcAiSql,
  compact,
} from "../src/talk/cc-ai.js";
import {
  callDataTool,
  doctorImpactSql,
  opToIpSql,
  pipelineSql,
  unitKeys,
  volumeSql,
  kpiSummarySql,
  doctorTrendSql,
  specialtySql,
  slmSql,
  forSchema,
} from "../src/talk/connector-data.js";
import {
  rank,
  type MemoryEntry,
  type MemoryStore,
} from "../src/talk/memory.js";
import { TOPICS } from "../src/talk/rulebook.js";

describe("cc_ai open SQL guard", () => {
  it("allows one SELECT over cc_ai only", () => {
    expect(checkCcAiSql("SELECT COUNT(*) FROM cc_ai.advice;")).toBe(
      "SELECT COUNT(*) FROM cc_ai.advice",
    );
    expect(checkCcAiSql("WITH x AS (SELECT 1) SELECT * FROM x")).toContain(
      "WITH",
    );
    for (const bad of [
      "DELETE FROM cc_ai.advice",
      "SELECT * FROM care.opvisit",
      "SELECT * FROM octa.ticket",
      "SELECT * FROM medanta.adm",
      "SELECT * FROM ttd_raw.lead",
      "SELECT 1; SELECT 2",
      "SELECT 1 -- x",
      "SELECT * FROM pg_user",
      "SELECT * FROM information_schema.tables",
    ])
      expect(() => checkCcAiSql(bad)).toThrow(SqlRejected);
    // View names that merely contain a forbidden word stay allowed.
    expect(() =>
      checkCcAiSql("SELECT COUNT(*) FROM cc_ai.octa_call"),
    ).not.toThrow();
  });

  it("returns compact CSV with the row count and a cap", () => {
    const out = compact(
      {
        columns: ["unit", "n", "pct"],
        rows: [
          ["hitech", 10127, 13.9012],
          ["a,b", null, 1],
          ["x", 1, 1],
        ],
      },
      2,
    );
    expect(out).toBe(
      'unit,n,pct\nhitech,10127,13.9\n"a,b",,1\n(2 of 3 rows shown. Aggregate in SQL rather than reading more rows.)',
    );
  });

  it("answers a repeat query on the same day from memory", async () => {
    let calls = 0;
    const run = cachedRunner(
      async () => {
        calls += 1;
        return { columns: ["n"], rows: [[1]] };
      },
      () => 1_000_000,
    );
    await run("SELECT 1");
    await run("SELECT 1");
    expect(calls).toBe(1);
  });
});

describe("analysis tools build their SQL from Command Center's units", () => {
  it("expands clusters and folds COPC into Banjara for conversion", () => {
    expect(unitKeys(["hyderabad"], false)).toEqual([
      "hitech",
      "banjara",
      "copc",
      "nampally",
      "malakpet",
      "musheerabad",
    ]);
    expect(unitKeys(["copc", "banjara"], true)).toEqual(["banjara"]);
    expect(() => unitKeys(["nowhere"], false)).toThrow("Unknown unit");
  });

  it("op_to_ip is Command Center's headline U1, COPC inside Banjara", () => {
    const sql = opToIpSql({
      units: ["banjara", "copc"],
      from_month: "2026-06",
      to_month: "2026-10",
      payor: "CTI",
    });
    expect(sql).toContain("conversion_unit_key IN ('banjara')");
    expect(sql).toContain("SUM(headline_eligible) billed");
    expect(sql).toContain("SUM(headline_eligible) admitted");
    expect(sql).toContain("payor_group='CTI'");
    expect(sql).not.toContain("cohort");
    expect(() =>
      opToIpSql({
        units: ["hitech"],
        from_month: "2026-13",
        to_month: "2026-01",
      }),
    ).toThrow();
    expect(() =>
      opToIpSql({
        units: ["hitech"],
        from_month: "2026-01",
        to_month: "2026-02",
        payor: "x'",
      }),
    ).toThrow();
  });

  it("volume_trend returns monthly counts", () => {
    const v = volumeSql({
      units: ["nampally"],
      from_month: "2025-12",
      to_month: "2026-10",
      measure: "admissions",
      payor: "CTI",
    });
    expect(v).toContain("is_dialysis=0 AND is_opp=0");
    expect(v).toContain("payor_group='CTI'");
  });

  it("pipeline and doctor_impact follow Command Center counting", () => {
    const p = pipelineSql({
      units: ["malakpet"],
      from_month: "2026-09",
      to_month: "2026-10",
      by: "slm",
    });
    expect(p).toContain("is_duplicate=0");
    expect(p).toContain("AS open_leads");
    const d = doctorImpactSql({
      unit: "malakpet",
      base_from: "2026-06",
      base_to: "2026-08",
      compare_from: "2026-09",
      compare_to: "2026-10",
    });
    expect(d).toContain("/ 3.0");
    expect(d).toContain("/ 2.0");
    expect(d).toContain("FROM cc_ai.doctor_month");
    expect(d).toContain("headline_admitted");
    expect(d).not.toContain("conv90");
    expect(
      doctorTrendSql({
        unit: "malakpet",
        doctor: "Dr. M A Suboor",
        from_month: "2026-06",
        to_month: "2026-10",
      }),
    ).toContain("LIKE '%MASUBOOR%'");
    expect(
      pipelineSql({
        units: ["malakpet"],
        from_month: "2026-09",
        to_month: "2026-10",
        by: "doctor",
      }),
    ).toContain("doctor_label AS doctor");
  });
});

describe("context and memory", () => {
  const entry = (p: Partial<MemoryEntry>): MemoryEntry => ({
    id: "1",
    kind: "team",
    topic: "",
    text: "",
    author: "a",
    at: "2026-12-01",
    ...p,
  });

  it("ranks the few best matches, team notes first", () => {
    const hits = rank(
      [
        entry({ id: "a", kind: "query", text: "Banjara conversion October" }),
        entry({
          id: "b",
          kind: "team",
          text: "Banjara conversion counts COPC",
        }),
        entry({ id: "c", kind: "team", text: "Singareni stays CTI" }),
      ],
      "banjara conversion",
    );
    expect(hits.map((h) => h.id)).toEqual(["b", "a"]);
  });

  it("serves rules by topic from ccmain's own code", () => {
    expect(TOPICS.payor).toContain("sangham");
    expect(TOPICS.units).toContain("copc");
    expect(TOPICS.data).toContain("opd_visit(");
    for (const [k, v] of Object.entries(TOPICS))
      expect(v.length, k).toBeLessThan(4000);
  });

  it("logs each open query so the team can recall it", async () => {
    const saved: MemoryEntry[] = [];
    const memory: MemoryStore = {
      async add(e) {
        const x = { ...e, id: String(saved.length), at: "2026-12-03" };
        saved.push(x);
        return x;
      },
      async list() {
        return saved;
      },
      async remove() {
        return "deleted";
      },
    };
    const out = await callDataTool(
      "query_data",
      {
        question: "advised at Malakpet",
        sql: "SELECT 1 AS n FROM cc_ai.advice",
      },
      {
        userId: "u1",
        memory,
        run: async () => ({ columns: ["n"], rows: [[1]] }),
      },
    );
    expect(out).toBe("n\n1\n(1 rows)");
    expect(saved[0]).toMatchObject({
      kind: "query",
      text: "advised at Malakpet",
      author: "u1",
    });
    const recalled = await callDataTool(
      "recall",
      { question: "Malakpet advised" },
      { userId: "u1", memory, run: null },
    );
    expect(recalled).toContain("SQL: SELECT 1 AS n FROM cc_ai.advice");
  });
});

describe("long queries and new options", () => {
  it("answers a long query with a ticket and collects it with get_result", async () => {
    const memory = {
      add: async (e: object) => ({ ...e, id: "1", at: "" }) as never,
      list: async () => [],
      remove: async () => "deleted" as const,
    };
    const id = "0b8c7a1e-1111-2222-3333-444455556666";
    const ctx = {
      userId: "u",
      memory,
      run: async () => {
        throw new StillRunning(id);
      },
      resume: async () => ({
        columns: ["unit", "month", "n"],
        rows: [
          ["hitech", "2026-01", 10],
          ["hitech", "2026-02", 12],
        ],
      }),
    };
    const first = await callDataTool(
      "volume_trend",
      {
        units: ["hitech"],
        from_month: "2026-01",
        to_month: "2026-02",
        measure: "opd",
      },
      ctx,
    );
    const ticket = /ticket "([^"]+)"/.exec(first)![1]!;
    expect(ticket).toBe(`${id}|csv:2000`);
    expect(await callDataTool("get_result", { ticket }, ctx)).toContain(
      "hitech,2026-02,12",
    );
  });

  it("kpi_summary builds safe SQL with the headline OP to IP", () => {
    const k = kpiSummarySql({
      units: ["hitech"],
      from: "2026-03-01",
      to: "2026-03-31",
      payor: "CTI",
    });
    expect(k).toContain("is_duplicate=0");
    expect(k).toContain("a.payor_group='CTI'");
    expect(k).toContain("headline_admitted");
    expect(() =>
      kpiSummarySql({
        units: ["hitech"],
        from: "2026-03-31",
        to: "2026-03-01",
      }),
    ).toThrow();
  });
});

describe("specialty and SLM tools", () => {
  it("read the daily tables, with a compare mode for specialties", () => {
    const one = specialtySql({
      units: ["hitech"],
      from_month: "2026-10",
      to_month: "2026-10",
    });
    expect(one).toContain("FROM cc_ai.specialty_month");
    expect(one).toContain("headline_billed");
    expect(one).toContain("SELECT department");
    const cmp = specialtySql({
      units: ["banjara", "copc"],
      from_month: "2026-06",
      to_month: "2026-08",
      compare_from: "2026-09",
      compare_to: "2026-10",
      payor: "All",
    });
    expect(cmp).toContain("/ 3.0");
    expect(cmp).toContain("/ 2.0");
    expect(cmp).toContain("SUM(CASE WHEN month_start >= '2026-09-01'");
    const slm = slmSql({
      units: ["copc"],
      from_month: "2026-10",
      to_month: "2026-10",
      by_month: true,
    });
    expect(slm).toContain("FROM cc_ai.slm_month");
    expect(slm).toContain("not_counted");
    expect(slm).not.toContain("open_never_worked");
  });
});

describe("hashed UHIDs for non-analysts", () => {
  it("points every query at cc_ai_m and keeps billing lines for analysts", async () => {
    expect(
      forSchema(
        "SELECT * FROM cc_ai.advice a JOIN cc_ai.opd_visit o ON 1=1",
        "cc_ai_m",
      ),
    ).toBe("SELECT * FROM cc_ai_m.advice a JOIN cc_ai_m.opd_visit o ON 1=1");
    expect(forSchema("SELECT 1 FROM cc_ai.advice", "cc_ai")).toBe(
      "SELECT 1 FROM cc_ai.advice",
    );
    const seen: string[] = [];
    const memory = {
      add: async (e: object) => ({ ...e, id: "1", at: "" }) as never,
      list: async () => [],
      remove: async () => "deleted" as const,
      getProfile: async () => null,
      setProfile: async () => ({}),
    };
    const ctx = {
      userId: "u",
      memory,
      schema: "cc_ai_m" as const,
      run: async (sql: string) => {
        seen.push(sql);
        return { columns: ["n"], rows: [[1]] };
      },
    };
    await callDataTool(
      "query_data",
      { question: "q", sql: "SELECT COUNT(*) n FROM cc_ai.advice" },
      ctx,
    );
    expect(seen[0]).toBe("SELECT COUNT(*) n FROM cc_ai_m.advice");
    await expect(
      callDataTool(
        "query_data",
        { question: "q", sql: "SELECT SUM(net_amount) FROM billing" },
        ctx,
      ),
    ).rejects.toThrow("analysts only");
  });
});

describe("team notes need an admin's approval", () => {
  it("keeps a proposed note pending until an admin approves it", async () => {
    const notes: MemoryEntry[] = [];
    const memory: MemoryStore = {
      async add(e) {
        const x = { ...e, id: `n${notes.length}`, at: "2026-12-03" };
        notes.push(x);
        return x;
      },
      async list(userId) {
        return notes.filter(
          (n) =>
            n.kind !== "team" || n.status === "approved" || n.author === userId,
        );
      },
      async pending() {
        return notes.filter((n) => n.status === "pending");
      },
      async review(id, decision, reviewer) {
        const n = notes.find((x) => x.id === id);
        if (!n) return null;
        Object.assign(n, { status: decision, reviewedBy: reviewer });
        return n;
      },
      async remove() {
        return "deleted";
      },
      async getProfile() {
        return null;
      },
      async setProfile() {
        return {};
      },
    };
    const viewer = { userId: "v", memory, run: null };
    const admin = { userId: "a", memory, run: null, admin: true };
    expect(
      await callDataTool(
        "remember",
        { text: "Rule X", topic: "kpis", scope: "team" },
        viewer,
      ),
    ).toContain("proposed to the team");
    expect(
      await callDataTool("get_context", { topic: "team" }, admin),
    ).not.toContain("Rule X");
    await expect(
      callDataTool("review_notes", { action: "list" }, viewer),
    ).rejects.toThrow("Only admins");
    expect(
      await callDataTool("review_notes", { action: "list" }, admin),
    ).toContain("(pending)");
    expect(
      await callDataTool(
        "review_notes",
        { action: "approve", id: "n0" },
        admin,
      ),
    ).toBe("[n0] approved.");
    expect(
      await callDataTool("get_context", { topic: "team" }, viewer),
    ).toContain("Rule X");
    expect(
      await callDataTool(
        "remember",
        { text: "Rule Y", topic: "kpis", scope: "team" },
        admin,
      ),
    ).toContain("shared with the team");
  });
});
