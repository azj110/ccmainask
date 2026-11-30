// Lane trg-lifecycle: trigger CRUD, maker-checker, states, versions, list, Test now, Backtest
// (docs/whatsapp/PRD-phase2.md T1, T7.1, T7.2; docs/whatsapp/TRIGGERS-API.md "Triggers").
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import { trgHooks } from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import type {
  RunResult,
  TriggerVersion,
} from "../src/octa/whatsapp/triggers/schema.js";
import type { TemplateVersion } from "../src/octa/whatsapp/types.js";
import { doctorMonth, quarterFall } from "./trg-fixtures.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["boss", "boss2", "boss3"]);
const app = waApp(admins);
const TEMPLATE = "t_0123456789abcdef";
const QF_FIELDS = ["unit", "kpi_name", "kpi_value", "change", "period"];
const saved = {
  now: deps.now,
  db: deps.db,
  sendable: waHooks.templates.sendable,
  engine: { ...trgHooks.engine },
  actions: { ...trgHooks.actions },
};
let mem: ReturnType<typeof freshStore>;
let templateFields = QF_FIELDS;

const template = (fields: string[]): TemplateVersion => ({
  templateId: TEMPLATE,
  version: 1,
  metaName: "unit_alert",
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "Alert body",
  buttons: [],
  fields,
  status: "approved",
  madeBy: "boss",
  madeAt: "2026-11-29T05:30:00.000Z",
});

beforeEach(async () => {
  mem = freshStore();
  templateFields = QF_FIELDS;
  waHooks.templates.sendable = async (id) =>
    id === TEMPLATE ? template(templateFields) : null;
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("boss2", { role: "admin", displayName: "Second admin" });
  await seed("boss3", { role: "admin", displayName: "Third admin" });
  await seed("ceo", { role: "cxo", displayName: "CEO" });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  waHooks.templates.sendable = saved.sendable;
  Object.assign(trgHooks.engine, saved.engine);
  Object.assign(trgHooks.actions, saved.actions);
});

const T = "/api/octa/whatsapp/triggers";
const post = (user: string, path: string, body: unknown = {}) =>
  request(app)
    .post(path)
    .set(as(user))
    .send(body as object);
const get = (user: string, path: string) =>
  request(app).get(path).set(as(user));
const audits = (action: string) =>
  mem
    .items(deps.tables.config)
    .filter((i) => i.action === "whatsapp.trigger." + action);

async function created(body: object = quarterFall, user = "boss") {
  const r = await post(user, T, body).expect(201);
  return { id: r.body.trigger.id as string, v: r.body.version as number };
}
async function approved(body: object = quarterFall) {
  const c = await created(body);
  const s = await post("boss", `${T}/${c.id}/submit`, {
    expectedVersion: c.v,
  }).expect(200);
  const a = await post("boss2", `${T}/${c.id}/approve`, {
    expectedVersion: s.body.version,
  }).expect(200);
  return { id: c.id, v: a.body.version as number };
}
async function activated(body: object = quarterFall) {
  const a = await approved(body);
  const r = await post("boss", `${T}/${a.id}/activate`, {
    expectedVersion: a.v,
  }).expect(200);
  return { id: a.id, v: r.body.version as number };
}

describe("T1.1 draft", () => {
  it("creates a versioned, audited draft with defaults filled in", async () => {
    const r = await post("boss", T, quarterFall).expect(201);
    const view = r.body.trigger;
    expect(view.id).toMatch(/^g_[0-9a-f]{16}$/);
    expect(r.body.version).toBe(1);
    expect(view.version).toBe(1);
    expect(view.current).toMatchObject({
      triggerId: view.id,
      version: 1,
      status: "draft",
      madeBy: "boss",
      name: "Advised to IP fell this quarter",
      persistence: { kind: "now" },
      limits: { cooldownHours: 24, quietHours: "follow" },
    });
    expect(view.live).toBeNull();
    expect(view.trail.map((t: { action: string }) => t.action)).toEqual([
      "created",
    ]);
    expect(view.can).toMatchObject({ edit: true, submit: true, decide: false });
    expect(audits("create")).toHaveLength(1);
    expect(audits("create")[0]!.detail).toMatchObject({
      triggerId: view.id,
      version: 1,
    });
    // CURRENT plus a V# snapshot, as phase 1 does.
    const rows = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === TRG_KEYS.trigger(view.id));
    expect(rows.map((i) => i.sk).sort()).toEqual(
      expect.arrayContaining(["CURRENT", "V#0000000001"]),
    );
  });

  it("answers 400 with plain per-field messages", async () => {
    const bad = structuredClone(quarterFall) as Record<string, unknown>;
    bad.name = "";
    bad.priority = "urgent";
    (
      bad.conditions as { items: Record<string, unknown>[] }
    ).items[0]!.operator = { op: "fell_by", amount: -1, unit: "points" };
    const r = await post("boss", T, bad).expect(400);
    expect(r.body.error).toBe("invalid");
    expect(r.body.message).toMatch(/fix/i);
    expect(r.body.fields.name).toBe("Name can't be empty.");
    expect(r.body.fields.priority).toMatch(/^Priority: pick one of high/);
    expect(r.body.fields["conditions.items.0.operator.amount"]).toBe(
      "Condition c1 › operator › amount must be at least 0.",
    );
    for (const m of Object.values(r.body.fields) as string[])
      expect(m).not.toMatch(/Invalid input|expected|received|Too small/);
    expect(audits("create")).toHaveLength(0);
  });

  it("answers 400 for rules zod can't express", async () => {
    const bad = structuredClone(quarterFall);
    bad.conditions.items[0]!.operator = {
      op: "between",
      low: 9,
      high: 3,
    } as never;
    const r = await post("boss", T, bad).expect(400);
    expect(r.body.fields["conditions.items.0.operator"]).toMatch(
      /low.*below.*high/i,
    );
  });

  it("refuses a WhatsApp template that is not sendable or not fully mapped", async () => {
    templateFields = [...QF_FIELDS, "cluster"];
    let r = await post("boss", T, quarterFall).expect(400);
    expect(r.body.fields["actions.0.fields"]).toMatch(/cluster/);
    waHooks.templates.sendable = async () => null;
    r = await post("boss", T, quarterFall).expect(400);
    expect(r.body.fields["actions.0.templateId"]).toMatch(/approved/i);
  });

  it("keeps names unique, ignoring case", async () => {
    await created();
    const r = await post("boss2", T, {
      ...quarterFall,
      name: "ADVISED TO IP FELL THIS QUARTER",
    }).expect(409);
    expect(r.body.error).toBe("name_taken");
    expect(r.body.fields.name).toMatch(/already/);
  });

  it("lets only the maker change a draft, with the version it read", async () => {
    const c = await created();
    const body = { ...quarterFall, description: "Watch the quarter" };
    await request(app)
      .put(`${T}/${c.id}`)
      .set(as("boss2"))
      .send({ body, expectedVersion: c.v })
      .expect(403);
    const ok = await request(app)
      .put(`${T}/${c.id}`)
      .set(as("boss"))
      .send({ body, expectedVersion: c.v })
      .expect(200);
    expect(ok.body.current.description).toBe("Watch the quarter");
    expect(ok.body.version).toBe(2);
    const stale = await request(app)
      .put(`${T}/${c.id}`)
      .set(as("boss"))
      .send({ body, expectedVersion: c.v })
      .expect(409);
    expect(stale.body.error).toBe("version_conflict");
    expect(audits("edit")).toHaveLength(1);
  });

  it("renames a trigger and frees the old name", async () => {
    const c = await created();
    await request(app)
      .put(`${T}/${c.id}`)
      .set(as("boss"))
      .send({
        body: { ...quarterFall, name: "Quarter watch" },
        expectedVersion: c.v,
      })
      .expect(200);
    await created({ ...quarterFall }, "boss2");
    await post("boss2", T, { ...quarterFall, name: "quarter WATCH" }).expect(
      409,
    );
  });

  it("is for admins only, and mutations need the CSRF header", async () => {
    await post("ceo", T, quarterFall).expect(403);
    await request(app)
      .post(T)
      .set(as("boss", false))
      .send(quarterFall)
      .expect(403);
    await get("ceo", T).expect(403);
    await get("boss", `${T}/g_0000000000000000`).expect(404);
    await get("boss", `${T}/not-an-id`).expect(404);
  });
});

describe("T1.2 maker-checker", () => {
  it("only the maker submits; the maker can't approve; another admin can", async () => {
    const c = await created();
    await post("boss2", `${T}/${c.id}/submit`, { expectedVersion: c.v }).expect(
      403,
    );
    const s = await post("boss", `${T}/${c.id}/submit`, {
      expectedVersion: c.v,
    }).expect(200);
    expect(s.body.current.status).toBe("awaiting_admin");
    expect(s.body.can.decide).toBe(false);
    const own = await post("boss", `${T}/${c.id}/approve`, {
      expectedVersion: s.body.version,
    }).expect(403);
    expect(own.body.error).toBe("maker_cannot_decide");
    const other = await get("boss2", `${T}/${c.id}`).expect(200);
    expect(other.body.can.decide).toBe(true);
    const a = await post("boss2", `${T}/${c.id}/approve`, {
      expectedVersion: s.body.version,
      comment: "Fine",
    }).expect(200);
    expect(a.body.current).toMatchObject({
      status: "approved",
      decidedBy: "boss2",
      decisionComment: "Fine",
    });
    expect(audits("approve")).toHaveLength(1);
  });

  it("a rejection needs a reason; the maker fixes it back to a draft", async () => {
    const c = await created();
    const s = await post("boss", `${T}/${c.id}/submit`, {
      expectedVersion: c.v,
    }).expect(200);
    const none = await post("boss2", `${T}/${c.id}/reject`, {
      expectedVersion: s.body.version,
    }).expect(400);
    expect(none.body.fields.comment).toMatch(/why/i);
    const r = await post("boss2", `${T}/${c.id}/reject`, {
      expectedVersion: s.body.version,
      comment: "Use a 7 point fall",
    }).expect(200);
    expect(r.body.current.status).toBe("rejected_by_admin");
    // Not activatable.
    await post("boss", `${T}/${c.id}/activate`, {
      expectedVersion: r.body.version,
    }).expect(409);
    const e = await request(app)
      .put(`${T}/${c.id}`)
      .set(as("boss"))
      .send({ body: quarterFall, expectedVersion: r.body.version })
      .expect(200);
    expect(e.body.current.status).toBe("draft");
  });

  it("re-checks the rules on submit (a template that stopped being sendable)", async () => {
    const c = await created();
    waHooks.templates.sendable = async () => null;
    const r = await post("boss", `${T}/${c.id}/submit`, {
      expectedVersion: c.v,
    }).expect(400);
    expect(r.body.fields["actions.0.templateId"]).toBeTruthy();
  });
});

describe("T1.3 states and versions", () => {
  it("approved → active ⇄ paused → retired", async () => {
    const a = await approved();
    const act = await post("boss", `${T}/${a.id}/activate`, {
      expectedVersion: a.v,
    }).expect(200);
    expect(act.body.current.status).toBe("active");
    expect(act.body.live.version).toBe(1);
    const p = await post("boss", `${T}/${a.id}/pause`, {
      expectedVersion: act.body.version,
    }).expect(200);
    expect(p.body.current.status).toBe("paused");
    expect(await trgHooks.triggers.active()).toEqual([]);
    const res = await post("boss", `${T}/${a.id}/resume`, {
      expectedVersion: p.body.version,
    }).expect(200);
    expect(res.body.current.status).toBe("active");
    const ret = await post("boss", `${T}/${a.id}/retire`, {
      expectedVersion: res.body.version,
    }).expect(200);
    expect(ret.body.current.status).toBe("retired");
    expect(ret.body.live).toBeNull();
    expect(ret.body.can).toMatchObject({
      edit: false,
      activate: false,
      newVersion: false,
      test: false,
    });
    expect(await trgHooks.triggers.active()).toEqual([]);
    for (const a of ["activate", "pause", "resume", "retire"])
      expect(audits(a)).toHaveLength(1);
  });

  it("only an approved version can be activated, and pause needs an active one", async () => {
    const c = await created();
    await post("boss", `${T}/${c.id}/activate`, {
      expectedVersion: c.v,
    }).expect(409);
    await post("boss", `${T}/${c.id}/pause`, { expectedVersion: c.v }).expect(
      409,
    );
  });

  it("a new version is a draft; the active one keeps running until the new one is activated", async () => {
    const a = await activated();
    const nv = await post("boss3", `${T}/${a.id}/versions`, {
      expectedVersion: a.v,
    }).expect(200);
    expect(nv.body.current).toMatchObject({
      version: 2,
      status: "draft",
      madeBy: "boss3",
    });
    expect(nv.body.live).toMatchObject({ version: 1, status: "active" });
    let live = await trgHooks.triggers.active();
    expect(live.map((v) => [v.triggerId, v.version])).toEqual([[a.id, 1]]);

    const edit = await request(app)
      .put(`${T}/${a.id}`)
      .set(as("boss3"))
      .send({
        body: { ...quarterFall, priority: "normal" },
        expectedVersion: nv.body.version,
      })
      .expect(200);
    const s = await post("boss3", `${T}/${a.id}/submit`, {
      expectedVersion: edit.body.version,
    }).expect(200);
    const ap = await post("boss", `${T}/${a.id}/approve`, {
      expectedVersion: s.body.version,
    }).expect(200);
    // Approved, but not yet switched on: version 1 still runs.
    expect(ap.body.live.version).toBe(1);
    live = await trgHooks.triggers.active();
    expect(live.map((v) => v.version)).toEqual([1]);

    const on = await post("boss", `${T}/${a.id}/activate`, {
      expectedVersion: ap.body.version,
    }).expect(200);
    expect(on.body.live).toMatchObject({ version: 2, status: "active" });
    const v1 = on.body.versions.find(
      (v: { version: number }) => v.version === 1,
    );
    expect(v1.status).toBe("retired");
    live = await trgHooks.triggers.active();
    expect(live.map((v) => [v.version, v.priority])).toEqual([[2, "normal"]]);
    expect((await trgHooks.triggers.get(a.id, 1))?.status).toBe("retired");
    expect((await trgHooks.triggers.get(a.id))?.version).toBe(2);
    expect(await trgHooks.triggers.get("g_ffffffffffffffff")).toBeNull();
  });

  it("PUT on an active trigger says to make a new version", async () => {
    const a = await activated();
    const r = await request(app)
      .put(`${T}/${a.id}`)
      .set(as("boss"))
      .send({ body: quarterFall, expectedVersion: a.v })
      .expect(409);
    expect(r.body.error).toBe("locked");
    await post("boss", `${T}/${a.id}/versions`, {
      expectedVersion: a.v + 5,
    }).expect(409);
  });
});

describe("T1.4 list", () => {
  it("lists triggers with their WHEN summary, level, and the last 7 days of firings", async () => {
    const a = await activated();
    templateFields = ["unit", "kpi_name", "change"];
    await created(doctorMonth, "boss2");
    // The actions lane writes runs rows by IST day.
    const run = (day: string, at: string, fired: number, messages: number) => ({
      table: deps.tables.config,
      item: {
        pk: TRG_KEYS.runs(day),
        sk: `${at}#r${day}`,
        runId: "r" + day,
        at,
        triggerId: a.id,
        version: 1,
        cause: "data_refreshed",
        fired,
        notChecked: 0,
        messages,
        held: 0,
      },
    });
    await deps.db.transact([
      run("2026-11-29", "2026-11-29T03:00:00.000Z", 2, 3),
      run("2026-11-30", "2026-11-30T04:00:00.000Z", 1, 1),
      run("2026-11-30", "2026-11-30T05:00:00.000Z", 0, 0),
      run("2026-11-10", "2026-11-10T04:00:00.000Z", 5, 9),
    ]);
    const r = await get("boss", T).expect(200);
    expect(r.body.triggers).toHaveLength(2);
    const one = r.body.triggers.find((t: { id: string }) => t.id === a.id);
    expect(one).toMatchObject({
      name: "Advised to IP fell this quarter",
      version: 1,
      status: "active",
      priority: "high",
      whenSummary: "After each data refresh",
      level: "unit",
      lastFiredAt: "2026-11-30T04:00:00.000Z",
      fires7d: 3,
      messages7d: 4,
      updatedBy: "boss",
    });
    const two = r.body.triggers.find((t: { id: string }) => t.id !== a.id);
    expect(two).toMatchObject({
      status: "draft",
      lastFiredAt: null,
      fires7d: 0,
      messages7d: 0,
      level: "doctor",
    });
    const drafts = await get("boss", `${T}?status=draft`).expect(200);
    expect(drafts.body.triggers.map((t: { id: string }) => t.id)).toEqual([
      two.id,
    ]);
    await get("boss", `${T}?status=nope`).expect(400);
  });
});

describe("T7.1 Test now", () => {
  it("evaluates without committing and sends only to the admin who pressed it", async () => {
    const calls: unknown[] = [];
    trgHooks.engine.evaluate = async (v, opts) => {
      calls.push(["evaluate", v.version, opts]);
      return {
        runId: "run1",
        triggerId: v.triggerId,
        version: v.version,
        at: "2026-11-30T05:30:00.000Z",
        cause: opts.cause,
        periodLabel: "Q3 so far",
        verdicts: [],
      } satisfies RunResult;
    };
    trgHooks.actions.act = async (v, run, opts) => {
      calls.push(["act", v.version, run.runId, opts]);
      return { messages: 1, alerts: 1, held: 0 };
    };
    const c = await created({ ...quarterFall, name: "Draft only" });
    const draft = await post("boss", `${T}/${c.id}/test`).expect(409);
    expect(draft.body.error).toBe("not_approved");
    expect(calls).toEqual([]);

    const a = await approved();
    const r = await post("boss3", `${T}/${a.id}/test`, {}).expect(200);
    expect(r.body.run.runId).toBe("run1");
    expect(r.body.sent).toEqual({ messages: 1, alerts: 1, held: 0 });
    expect(calls).toEqual([
      ["evaluate", 1, { cause: "test", commit: false }],
      ["act", 1, "run1", { testTo: "boss3" }],
    ]);
    const audit = audits("test");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toBe("boss3");
    expect(audit[0]!.detail).toEqual({
      triggerId: a.id,
      version: 1,
      scopes: 0,
      fired: 0,
      messages: 1,
      alerts: 1,
      held: 0,
    });
  });
});

describe("T7.2 Backtest", () => {
  const poll = async (jobId: string) => {
    for (let i = 0; i < 50; i++) {
      const r = await get("boss", `/api/octa/whatsapp/backtests/${jobId}`);
      expect(r.status).toBe(200);
      if (r.body.status !== "running") return r.body;
      await new Promise((ok) => setTimeout(ok, 5));
    }
    throw new Error("backtest never finished");
  };

  it("runs in the background and is read back by job id", async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    let seen: [TriggerVersion, number] | null = null;
    trgHooks.engine.backtest = async (v, days) => {
      seen = [v, days];
      await gate;
      return {
        from: "2026-10-31",
        to: "2026-11-29",
        points: [],
        messagesByUser: { boss: 2 },
        firings: 2,
      };
    };
    const a = await approved();
    const r = await post("boss", `${T}/${a.id}/backtest`, { days: 30 }).expect(
      202,
    );
    expect(r.body.jobId).toMatch(/^b_[0-9a-f]{16}$/);
    const running = await get(
      "boss",
      `/api/octa/whatsapp/backtests/${r.body.jobId}`,
    ).expect(200);
    expect(running.body).toMatchObject({ status: "running", progress: 0 });
    release();
    const done = await poll(r.body.jobId);
    expect(done).toMatchObject({
      status: "done",
      progress: 1,
      result: { firings: 2, messagesByUser: { boss: 2 } },
    });
    expect(seen![1]).toBe(30);
    expect(seen![0].version).toBe(1);
    expect(audits("backtest")).toHaveLength(1);
    expect(audits("backtest")[0]!.detail).toMatchObject({
      triggerId: a.id,
      days: 30,
    });
  });

  it("checks days: 7..90, doctors up to six months", async () => {
    trgHooks.engine.backtest = async () => ({
      from: "",
      to: "",
      points: [],
      messagesByUser: {},
      firings: 0,
    });
    const a = await approved();
    await post("boss", `${T}/${a.id}/backtest`, { days: 6 }).expect(400);
    await post("boss", `${T}/${a.id}/backtest`, { days: 91 }).expect(400);
    templateFields = ["unit", "kpi_name", "change"];
    const d = await approved(doctorMonth);
    const ok = await post("boss", `${T}/${d.id}/backtest`, {
      days: 120,
    }).expect(202);
    await poll(ok.body.jobId);
    await post("boss", `${T}/${d.id}/backtest`, { days: 184 }).expect(400);
  });

  it("a failing engine ends the job as failed with a plain code", async () => {
    trgHooks.engine.backtest = async () => {
      throw new Error("redshift said no: secret detail");
    };
    const a = await approved();
    const r = await post("boss", `${T}/${a.id}/backtest`, { days: 7 }).expect(
      202,
    );
    const done = await poll(r.body.jobId);
    expect(done).toEqual({
      status: "failed",
      progress: 1,
      error: "backtest_failed",
    });
    await get("boss", "/api/octa/whatsapp/backtests/b_0000000000000000").expect(
      404,
    );
  });
});

describe("validate", () => {
  it("answers ok with a plain-English summary", async () => {
    const r = await post("boss", `${T}/validate`, quarterFall).expect(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.fields).toEqual({});
    expect(r.body.summary[0]).toBe(
      "After each data refresh, for each hospital: Advised → IP this quarter so far fell by 5 points or more vs the same days last quarter.",
    );
    expect(r.body.summary[1]).toBe(
      "Sends WhatsApp template unit_alert, and an email only if WhatsApp is refused or fails, to the unit head; escalates to the cluster head after 4 hours.",
    );
  });
  it("answers not ok with the fields to fix, and writes nothing", async () => {
    const r = await post("boss", `${T}/validate`, {
      ...quarterFall,
      name: "",
    }).expect(200);
    expect(r.body.ok).toBe(false);
    expect(r.body.fields.name).toBeTruthy();
    expect(audits("create")).toHaveLength(0);
  });
});
