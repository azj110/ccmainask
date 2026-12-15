import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import {
  READ_BUDGET,
  SqlRejected,
  checkSql,
  fitForModel,
} from "../src/talk/analysis.js";
import { mountAsk, type AskStore } from "../src/talk/ask-route.js";
import { ask, type Block, type Converse } from "../src/talk/ask.js";
import { inAppAsk } from "../src/talk/in-app-ask.js";

describe("analyst SQL guard", () => {
  it("passes a read-only query on ttd_raw or ttd_rules through unchanged, with no row cap", () => {
    expect(
      checkSql("SELECT uhid, admission_date FROM ttd_raw.admission;"),
    ).toBe("SELECT uhid, admission_date FROM ttd_raw.admission");
    expect(() =>
      checkSql("SELECT doctor FROM ttd_rules.advice_outcome"),
    ).not.toThrow();
  });
  it.each([
    ["DELETE FROM ttd_raw.lead", "SELECT"],
    ["SELECT * FROM care.opvisit", "care"],
    ["SELECT * FROM octa.note", "octa"],
    ["SELECT * FROM ttd_raw.lead; DROP TABLE x", "One statement"],
    ["SELECT * FROM pg_user", "pg_user"],
  ])("rejects %s", (sql, why) => {
    expect(() => checkSql(sql)).toThrow(SqlRejected);
    expect(() => checkSql(sql)).toThrow(new RegExp(why, "i"));
  });
  it("keeps column names that contain blocked words as parts", () => {
    expect(() =>
      checkSql(
        "SELECT SUM(calls_d3), SUM(octa_converted) FROM ttd_rules.lead_work",
      ),
    ).not.toThrow();
  });
  it("never masks small counts and says how many rows exist when a result is huge", () => {
    const small = fitForModel(["n"], [[1], [2], [3]]);
    expect(small).toEqual({
      columns: ["n"],
      rows: [[1], [2], [3]],
      totalRows: 3,
    });
    const big = Array.from({ length: 20000 }, (_, i) => [i, "x".repeat(20)]);
    const fitted = fitForModel(["i", "s"], big);
    expect(fitted.totalRows).toBe(20000);
    expect(fitted.rows.length).toBeLessThan(20000);
    expect(JSON.stringify(fitted.rows).length).toBeLessThanOrEqual(READ_BUDGET);
    expect(fitted.note).toContain("of 20000 rows");
  });
});

const memoryRules = (initial: string | null = null) => {
  let rules = initial;
  return {
    store: {
      get: async () => rules,
      save: async (r: string) => {
        rules = r;
      },
      remove: async () => {
        rules = null;
      },
    },
    current: () => rules,
  };
};

const scripted = (...turns: Block[][]): Converse => {
  let i = 0;
  return async () => {
    const content = turns[i++] ?? [{ type: "text", text: "done" }];
    return {
      content,
      stop: content.some((c) => c.type === "tool_use")
        ? "tool_use"
        : "end_turn",
    };
  };
};

describe("Ask loop", () => {
  it("asks an analyst for rules first and calls no model", async () => {
    let called = false;
    const result = await ask({
      question: "Conversion at Hitech?",
      mode: "analyst",
      history: [],
      read: async () => ({ status: 200, body: {} }),
      converse: async () => {
        called = true;
        return { content: [], stop: "end_turn" };
      },
      analysis: null,
      rules: memoryRules().store,
      today: "2026-11-27",
    });
    expect(called).toBe(false);
    expect(result.needsRules?.suggested).toContain("90 days");
  });

  it("lets the analyst change rules in chat, and follows the new rules", async () => {
    const rules = memoryRules("1. 90-day window");
    const prompts: string[] = [];
    const base = scripted(
      [
        {
          type: "tool_use",
          id: "t1",
          name: "save_rules",
          input: { rules: "1. 60-day window" },
        },
      ],
      [{ type: "text", text: "Rules updated to a 60-day window." }],
    );
    const result = await ask({
      question: "Use 60 days instead",
      mode: "analyst",
      history: [],
      read: async () => ({ status: 200, body: {} }),
      converse: async (input) => {
        prompts.push(input.system);
        return base(input);
      },
      analysis: null,
      rules: rules.store,
      today: "2026-11-27",
    });
    expect(rules.current()).toBe("1. 60-day window");
    expect(result.rulesChanged).toBe(true);
    expect(prompts[0]).toContain("1. 90-day window");
    expect(prompts[1]).toContain("1. 60-day window");
  });

  it("answers Command Center questions with the dashboard tools and its rules", async () => {
    const result = await ask({
      question: "What is OP to IP?",
      mode: "command-center",
      history: [],
      read: async () => ({ status: 200, body: {} }),
      converse: scripted(
        [
          {
            type: "tool_use",
            id: "t1",
            name: "define",
            input: { term: "opip" },
          },
        ],
        [{ type: "text", text: "Admissions ÷ OPD billed." }],
      ),
      analysis: null,
      rules: memoryRules().store,
      today: "2026-11-27",
    });
    expect(result.rules).toBe("Command Center rules");
    expect(result.steps[0]?.tool).toBe("define");
  });
});

describe("Ask routes: analyst permission and rules", () => {
  const realEnabled = inAppAsk.enabled;
  beforeEach(() => {
    inAppAsk.enabled = async () => true;
  });
  afterEach(() => {
    inAppAsk.enabled = realEnabled;
  });
  const principal = (userId: string, admin = false): OctaPrincipal => ({
    userId,
    displayName: userId,
    roleId: admin ? "admin" : "cxo",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [],
      admin,
      patientDetail: false,
      phiExport: false,
    },
  });
  function setup() {
    const analysts = new Set<string>();
    const rules = new Map<string, string>();
    const store: AskStore = {
      isAnalyst: async (u) => analysts.has(u),
      setAnalyst: async (u, on) => {
        if (on) analysts.add(u);
        else analysts.delete(u);
      },
      analysts: async () => new Set(analysts),
      getRules: async (u) => rules.get(u) ?? null,
      saveRules: async (u, r) => {
        rules.set(u, r);
      },
      deleteRules: async (u) => {
        rules.delete(u);
      },
      users: async () => [
        { userId: "boss", displayName: "Boss", role: "admin" },
        { userId: "ana", displayName: "Ana", role: "cxo" },
      ],
    };
    const app = express();
    const ctx: OctaContext = {
      session: async (req, res) => {
        const who = req.headers["x-test-user"];
        if (typeof who !== "string") {
          res.status(401).json({ error: "unauthenticated" });
          return null;
        }
        return { principal: principal(who, who === "boss") };
      },
      protectedMutation: (req) =>
        req.headers["x-aster-csrf"] === "governed-mutation",
      guarded: (h) => h,
    };
    mountAsk(app, ctx, {
      allowedHost: "example.test",
      cookieName: "aster_sid",
      converse: scripted([{ type: "text", text: "ok" }]),
      store,
      env: {},
    });
    return { app, rules };
  }
  const as = (user: string) => ({
    "x-test-user": user,
    "x-aster-csrf": "governed-mutation",
  });

  it("gives analyst mode only to admins and users an admin ticks", async () => {
    const { app } = setup();
    let info = await request(app)
      .get("/api/octa/ask")
      .set(as("ana"))
      .expect(200);
    expect(info.body.modes).toEqual(["command-center"]);
    await request(app)
      .put("/api/octa/ask/analysts/ana")
      .set(as("ana"))
      .send({ analyst: true })
      .expect(403);
    await request(app)
      .put("/api/octa/ask/analysts/ana")
      .set(as("boss"))
      .send({ analyst: true })
      .expect(200);
    info = await request(app).get("/api/octa/ask").set(as("ana")).expect(200);
    expect(info.body.modes).toEqual(["command-center", "analyst"]);
    const list = await request(app)
      .get("/api/octa/ask/analysts")
      .set(as("boss"));
    expect(list.body.users).toEqual([
      {
        userId: "boss",
        displayName: "Boss",
        role: "admin",
        analyst: true,
        fixed: true,
      },
      {
        userId: "ana",
        displayName: "Ana",
        role: "cxo",
        analyst: true,
        fixed: false,
      },
    ]);
  });

  it("shows Command Center rules read-only, and lets an analyst save, see and delete their own", async () => {
    const { app, rules } = setup();
    const cc = await request(app)
      .get("/api/octa/ask/rules")
      .set(as("ana"))
      .expect(200);
    expect(cc.body.editable).toBe(false);
    expect(cc.body.rules).toContain("OP to IP");
    await request(app)
      .get("/api/octa/ask/rules?mode=analyst")
      .set(as("ana"))
      .expect(403);
    const empty = await request(app)
      .get("/api/octa/ask/rules?mode=analyst")
      .set(as("boss"))
      .expect(200);
    expect(empty.body.rules).toBeNull();
    expect(empty.body.suggested).toContain("90 days");
    await request(app)
      .put("/api/octa/ask/rules")
      .set(as("boss"))
      .send({ rules: "My rule" })
      .expect(200);
    expect(rules.get("boss")).toBe("My rule");
    await request(app)
      .delete("/api/octa/ask/rules")
      .set(as("boss"))
      .expect(204);
    expect(rules.has("boss")).toBe(false);
  });

  it("asks for rules before the first analyst answer", async () => {
    const { app } = setup();
    const res = await request(app)
      .post("/api/octa/ask")
      .set(as("boss"))
      .send({ question: "How many leads?", mode: "analyst" })
      .expect(200);
    expect(res.body.needsRules.suggested).toContain("Banjara");
  });

  it("GIVEN ask.in_app off WHEN the website asks THEN Ask is unavailable and a question is refused (owner decision 7 Dec 2026)", async () => {
    inAppAsk.enabled = async () => false;
    const { app } = setup();
    const info = await request(app)
      .get("/api/octa/ask")
      .set(as("boss"))
      .expect(200);
    expect(info.body.available).toBe(false);
    const res = await request(app)
      .post("/api/octa/ask")
      .set(as("boss"))
      .send({ question: "How many leads?", mode: "command-center" })
      .expect(403);
    expect(res.body.error).toBe("ask_off");
  });
});
