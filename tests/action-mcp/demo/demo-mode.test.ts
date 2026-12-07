/**
 * Demo mode on (CC_DEMO_MODE=1, synthetic catalogue): every read goes to cc_demo, the dashboard tools
 * are off, the rulebook and texts carry no real name, memory is the demo's own. Modules that read the
 * unit catalogue are imported only after the demo environment is set, as the Lambda entry does.
 */
import { describe, expect, it } from "vitest";
import type { Principal } from "../../../apps/api/src/action/contracts.js";
import { SYN_ENV, SYN_REAL, SYN_UNITS } from "./fixtures.js";

Object.assign(process.env, SYN_ENV);
const install = await import("../../../apps/api/src/demo/install.js");
const { UNITS, UNIT_BY_KEY, CLUSTERS, UNIT_GROUPS } = await import(
  "../../../apps/api/src/octa/units.js"
);
const { demoTalk, DEMO_REFUSED } = await import(
  "../../../apps/api/src/demo/talk.js"
);
const { demoTopics, termMatcher } = await import(
  "../../../apps/api/src/demo/text.js"
);
const { TOPICS } = await import("../../../apps/api/src/talk/rulebook.js");
const { toDemoSql, demoRunner, demoCcAi } = await import(
  "../../../apps/api/src/demo/data.js"
);
const { demoMemory, DEMO_SEED_NOTES } = await import(
  "../../../apps/api/src/demo/memory.js"
);
const { harness, memoryStore, loginPageText, HOST } = await import(
  "./harness.js"
);
const { default: request } = await import("supertest");
const { allTerms } = await import("../../../apps/api/src/demo/leak.js");

const cfg = install.installedDemo()!;
const talk = demoTalk(cfg);
const keys = SYN_UNITS.map((u) => u.key);
const p = (
  userId: string,
  role: Principal["role"],
  unitKeys: string[],
): Principal => ({
  userId,
  role,
  unitKeys,
  seesRealPatientIds: false,
  channel: "email",
});
const principals: Record<string, Principal> = {
  ceo: p("ceo", "group-ceo", keys),
  unithead: p("unithead", "unit-head", ["d01"]),
  analystadmin: p("analystadmin", "analyst", keys),
};
const demoHarness = () =>
  harness(principals, {
    demo: talk,
    memory: demoMemory(memoryStore()),
  });

/** Every term the code's own catalogue held before the swap (real, derived at run time). */
const codeTerms = install.realTermsFromCode();
const codeHits = termMatcher(codeTerms);
const synHits = termMatcher(allTerms(SYN_REAL));

describe("demo mode: start-up switch", () => {
  it("swaps the unit catalogue for the invented one, once", () => {
    expect(UNITS.map((u) => u.key)).toEqual(keys);
    expect([...UNIT_BY_KEY.keys()]).toEqual(keys);
    expect(CLUSTERS.map((c) => c.key)).toEqual(["north", "south"]);
    expect(UNIT_GROUPS).toEqual([]);
    expect(install.installDemoCatalogue(SYN_ENV)).toBe(cfg);
    expect(codeTerms.length).toBeGreaterThan(10);
    // None of the code's real terms survives in the swapped catalogue.
    expect(codeHits(JSON.stringify([UNITS, CLUSTERS]))).toEqual([]);
  });
});

describe("demo mode: every read goes to cc_demo", () => {
  it("routes every tool's SQL to cc_demo as the demo user, and never names cc_ai", async () => {
    const h = demoHarness();
    for (const user of Object.keys(principals)) {
      const t = await h.token(user);
      const span = { from_month: "2026-01", to_month: "2026-02" };
      const calls: [string, Record<string, unknown>][] = [
        ["query_data", { question: "q", sql: "SELECT * FROM cc_ai.advice" }],
        ["query_data", { question: "q", sql: "SELECT * FROM opd_visit" }],
        [
          "kpi_summary",
          { units: ["all"], from: "2026-01-01", to: "2026-01-31" },
        ],
        ["op_to_ip", { units: ["all"], ...span }],
        ["volume_trend", { units: ["all"], ...span, measure: "opd" }],
        ["pipeline", { units: ["all"], ...span }],
        ["specialty_compare", { units: ["all"], ...span }],
        ["slm_performance", { units: ["all"], ...span }],
        ["slm_performance", { units: ["all"], ...span, followup: true }],
        [
          "doctor_impact",
          {
            unit: "d01",
            base_from: "2026-01",
            base_to: "2026-01",
            compare_from: "2026-02",
            compare_to: "2026-02",
          },
        ],
        ["doctor_trend", { unit: "d01", doctor: "Marlow", ...span }],
      ];
      for (const [name, args] of calls) {
        const r = await h.call(t, name, args);
        expect(r.isError, `${name} as ${user}: ${r.text}`).toBe(false);
      }
    }
    expect(h.sql.length).toBeGreaterThan(20);
    // Unqualified names resolve through cc_demo_reader's search_path (cc_demo); the fixed tools name it.
    for (const sql of h.sql) expect(sql).not.toMatch(/\bcc_ai(_m)?\./);
    expect(h.sql.filter((s) => /\bcc_demo\./.test(s)).length).toBeGreaterThan(
      h.sql.length / 2,
    );
    expect(h.sql.some((s) => s.includes("FROM cc_demo.advice"))).toBe(true);
  });

  it("points SQL at cc_demo and refuses any other schema before it is sent", async () => {
    expect(
      toDemoSql("SELECT * FROM cc_ai.advice a JOIN cc_ai_m.x b ON 1=1"),
    ).toBe("SELECT * FROM cc_demo.advice a JOIN cc_demo.x b ON 1=1");
    for (const bad of [
      "SELECT * FROM cc_demo_key.unit_alias",
      "SELECT * FROM ttd.opd",
      "SELECT * FROM public.t",
      "SELECT * FROM information_schema.tables",
    ])
      expect(() => toDemoSql(bad)).toThrow(/Not allowed/);
    const seen: string[] = [];
    await demoRunner(async (s) => {
      seen.push(s);
      return { columns: [], rows: [] };
    })("SELECT 1 FROM cc_ai.opd_visit");
    expect(seen).toEqual(["SELECT 1 FROM cc_demo.opd_visit"]);
  });

  it("connects both connector paths as cc_demo_reader only", () => {
    const users: string[] = [];
    const ccAi = demoCcAi(
      { CC_AI_CLUSTER_ID: "demo-cluster", CC_AI_DATABASE: "warehouse" },
      (c) => {
        users.push(c.dbUser, c.maskedDbUser ?? "");
        return {
          run: async () => ({ columns: [], rows: [] }),
          resume: async () => ({ columns: [], rows: [] }),
        };
      },
    );
    expect(ccAi?.full).toBe(ccAi?.masked);
    expect(new Set(users)).toEqual(new Set(["cc_demo_reader"]));
  });
});

describe("demo mode: tools", () => {
  it("lists the data tools only: dashboard, rules, feed and Action tools are off", async () => {
    const h = demoHarness();
    for (const user of ["ceo", "analystadmin"]) {
      const t = await h.token(user);
      const list = await h
        .rpc(t, { jsonrpc: "2.0", id: 1, method: "tools/list" })
        .expect(200);
      const names: string[] = list.body.result.tools.map(
        (x: { name: string }) => x.name,
      );
      for (const off of [
        "my_units",
        "get_kpis",
        "compare_units",
        "define",
        "get_rules",
        "data_status",
        "lead_detail",
        "confirm_write",
        "list_actions",
      ])
        expect(names).not.toContain(off);
      expect(names).toContain("query_data");
      expect(names.includes("review_notes")).toBe(user === "analystadmin");
      for (const off of [
        "get_kpis",
        "compare_units",
        "my_units",
        "confirm_write",
        "get_rules",
        "data_status",
      ]) {
        const r = await h.call(t, off, {});
        expect(r).toEqual({ text: DEMO_REFUSED, isError: true });
      }
    }
    expect(h.sql).toEqual([]);
  });

  it("refuses a unit outside the persona's scope with demo labels", async () => {
    const h = demoHarness();
    const t = await h.token("unithead");
    const r = await h.call(t, "op_to_ip", {
      units: ["d02"],
      from_month: "2026-01",
      to_month: "2026-01",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Oakfield Medical (d02)");
    expect(codeHits(r.text)).toEqual([]);
  });
});

describe("demo mode: names, instructions and rulebook", () => {
  it("shows a neutral name, instructions and sign-in page", async () => {
    const h = demoHarness();
    const t = await h.token("ceo");
    const init = await h
      .rpc(t, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
      .expect(200);
    expect(init.body.result.serverInfo.name).toBe("hospital-insights-demo");
    expect(init.body.result.instructions).toContain("Meridian Health");
    const meta = await request(h.app)
      .get("/.well-known/oauth-protected-resource")
      .set(HOST);
    expect(meta.body.resource_name).toBe("Hospital Insights");
    const page = await loginPageText(h.app);
    const shown = [
      JSON.stringify(init.body),
      JSON.stringify(meta.body),
      page,
    ].join("\n");
    expect(shown).not.toMatch(/Command Center/);
    expect(codeHits(shown)).toEqual([]);
  });

  it("the rulebook, tools and instructions carry no real term from the code's catalogue", async () => {
    const h = demoHarness();
    const t = await h.token("analystadmin");
    const texts: string[] = [talk.instructions, JSON.stringify(talk.tools)];
    for (const topic of Object.keys(talk.topics))
      texts.push((await h.call(t, "get_context", { topic })).text);
    const all = texts.join("\n");
    expect(codeHits(all)).toEqual([]);
    expect(all).not.toMatch(/Command Center|\bcc_ai\b|\bOCTA\b/);
    expect(talk.topics.units).toContain("d01: Riverside General (North)");
    expect(Object.keys(talk.topics)).not.toContain("clinical");
  });

  it("the alias pass drops every sentence naming a name from the synthetic real list, and unit quirks", () => {
    const planted = {
      ...TOPICS,
      leads: `${TOPICS.leads}\nAt Glenmoor the rule differs. Leads are counted once. Dr Quill Harrow advises most.`,
      extra:
        "Zenith Point Hospital is counted inside Harborvale Clinic. Stellarwell runs it. A plain rule stays.",
      quirk:
        "One site folds into another for conversion. Billing starts from a known date. Keep this.",
    };
    const out = demoTopics(planted, cfg, allTerms(SYN_REAL));
    const all = JSON.stringify(out);
    expect(synHits(all)).toEqual([]);
    expect(out.leads).toContain("Leads are counted once.");
    expect(out.extra).toBe("A plain rule stays.");
    expect(out.quirk).toBe("Keep this.");
  });
});

describe("demo mode: memory", () => {
  it("starts with the invented notes and keeps saved notes in the demo store", async () => {
    const h = demoHarness();
    const t = await h.token("ceo");
    const team = await h.call(t, "get_context", { topic: "team" });
    for (const n of DEMO_SEED_NOTES) expect(team.text).toContain(n.text);
    expect((await h.call(t, "forget", { id: "demo0001" })).text).toContain(
      "Only the person",
    );
    await h.call(t, "remember", {
      text: "Show weekly views.",
      topic: "style",
      scope: "me",
    });
    const back = await h.call(t, "recall", { question: "weekly views" });
    expect(back.text).toContain("Show weekly views.");
  });
});
