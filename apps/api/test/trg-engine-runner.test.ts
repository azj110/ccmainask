// Lane trg-engine, E5–E8: WHEN (tick, due rules, data refreshed, claims), backtest, builder routes,
// the warm job's data-refreshed record and the scheduled job. In-memory table, fake figures: no network.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { createScheduledEntry } from "../src/octa/platform/scheduled-entry.js";
import {
  readBacktestJob,
  runBacktest,
  runBacktestJob,
} from "../src/octa/whatsapp/triggers/engine-backtest.js";
import {
  noteDataRefresh,
  readDataRefresh,
  recordDataRefresh,
} from "../src/octa/whatsapp/triggers/engine-refresh.js";
import {
  engineDeps,
  memoryState,
  newContext,
} from "../src/octa/whatsapp/triggers/engine.js";
import { lateFeeds } from "../src/octa/whatsapp/triggers/figures-source.js";
import { FigureReader } from "../src/octa/whatsapp/triggers/figures.js";
import { trgHooks } from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import {
  CATCH_UP_MS,
  dueFor,
  latestOccurrence,
  runTick,
} from "../src/octa/whatsapp/triggers/runner.js";
import type {
  RunResult,
  TriggerVersion,
  When,
} from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import {
  fakeSource,
  fakeSystem,
  fixedTargets,
  row,
  type FakeData,
} from "./trg-engine-fakes.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";
import "../src/octa/whatsapp/triggers/engine-routes.js";

const ist = (s: string) => new Date(`${s}+05:30`);
const saved = {
  db: deps.db,
  tables: deps.tables,
  now: deps.now,
  triggers: trgHooks.triggers,
  actions: trgHooks.actions,
  engine: trgHooks.engine,
  source: engineDeps.source,
  targets: engineDeps.targets,
  system: engineDeps.system,
};
let mem: ReturnType<typeof freshStore>;
beforeEach(() => {
  mem = freshStore(ist("2026-12-01T09:05:00"));
  deps.tables = { config: "cfg", auth: "auth" };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  Object.assign(deps, {
    db: saved.db,
    tables: saved.tables,
    now: saved.now,
  });
  trgHooks.triggers = saved.triggers;
  trgHooks.actions = saved.actions;
  trgHooks.engine = saved.engine;
  engineDeps.source = saved.source;
  engineDeps.targets = saved.targets;
  engineDeps.system = saved.system;
  vi.restoreAllMocks();
});

const units: FakeData = {
  units: (w) =>
    w.from >= "2026-10-01"
      ? { hitech: { advised: 100, admitted: 40, billed: 500, captured: 200 } }
      : { hitech: { advised: 100, admitted: 50, billed: 500, captured: 200 } },
};
const ctxOf = (data: FakeData = units) =>
  newContext({
    reader: new FigureReader(fakeSource(data).source),
    targets: fixedTargets(),
    system: fakeSystem(),
    dataStamp: null,
  });

describe("when a time schedule is due (IST)", () => {
  const occ = (when: When, now: string) =>
    latestOccurrence(when, ist(now))?.at.toISOString() ?? null;
  it("daily, weekly, monthly, every N hours, once", () => {
    expect(occ({ kind: "daily", time: "09:00" }, "2026-12-01T09:05:00")).toBe(
      ist("2026-12-01T09:00:00").toISOString(),
    );
    expect(occ({ kind: "daily", time: "09:00" }, "2026-12-01T08:59:00")).toBe(
      ist("2026-11-30T09:00:00").toISOString(),
    );
    // Tuesday 1 Dec: Mondays only → Monday 30 Nov.
    expect(
      occ({ kind: "weekly", time: "08:00", days: [1] }, "2026-12-01T09:00:00"),
    ).toBe(ist("2026-11-30T08:00:00").toISOString());
    expect(
      occ(
        { kind: "monthly", time: "10:00", day: "last_day" },
        "2026-12-01T09:00:00",
      ),
    ).toBe(ist("2026-11-30T10:00:00").toISOString());
    // 1 Aug 2026 is a Saturday: the first working day is Monday 3 Aug.
    expect(
      occ(
        { kind: "monthly", time: "10:00", day: "first_working_day" },
        "2026-08-03T10:30:00",
      ),
    ).toBe(ist("2026-08-03T10:00:00").toISOString());
    expect(
      occ({ kind: "monthly", time: "10:00", day: 5 }, "2026-12-01T09:00:00"),
    ).toBe(ist("2026-11-05T10:00:00").toISOString());
    expect(occ({ kind: "every_hours", hours: 6 }, "2026-12-01T14:20:00")).toBe(
      ist("2026-12-01T12:00:00").toISOString(),
    );
    expect(
      occ(
        { kind: "once", at: "2026-12-01T03:00:00.000Z" },
        "2026-12-01T09:00:00",
      ),
    ).toBe("2026-12-01T03:00:00.000Z");
    expect(occ({ kind: "data_refreshed" }, "2026-12-01T09:00:00")).toBeNull();
  });
  const daily = activeVersion({
    ...SAMPLES.quarterFall,
    when: { kind: "daily", time: "09:00" },
  });
  it("runs a due time once, skips one missed by too long, and respects the active window", () => {
    const now = ist("2026-12-01T09:05:00");
    const due = dueFor(daily, now, undefined, null)!;
    expect(due.cause).toBe("schedule");
    expect(
      dueFor(daily, now, { version: 1, lastDue: due.key }, null),
    ).toBeNull();
    const late = new Date(
      ist("2026-12-01T09:00:00").getTime() + CATCH_UP_MS + 60_000,
    );
    expect(dueFor(daily, late, undefined, null)).toBeNull();
    const window = activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "daily", time: "09:00" },
      limits: { activeFrom: "2026-12-02" },
    });
    expect(dueFor(window, now, undefined, null)).toBeNull();
    const ended = activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "daily", time: "09:00" },
      limits: { activeTo: "2026-11-30" },
    });
    expect(dueFor(ended, now, undefined, null)).toBeNull();
  });
  it("data refreshed: once per new stamp", () => {
    const t = activeVersion(SAMPLES.quarterFall);
    const now = ist("2026-12-01T09:05:00");
    const r = { stamp: "s1", at: now.toISOString() };
    expect(dueFor(t, now, undefined, null)).toBeNull();
    expect(dueFor(t, now, undefined, r)).toMatchObject({
      cause: "data_refreshed",
      stamp: "s1",
    });
    expect(dueFor(t, now, { version: 1, lastStamp: "s1" }, r)).toBeNull();
    expect(
      dueFor(t, now, { version: 1, lastStamp: "s1" }, { ...r, stamp: "s2" }),
    ).not.toBeNull();
  });
  it("system events: every tick, once per tick", () => {
    const t = activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "system", event: "data_late" },
    });
    const now = ist("2026-12-01T09:05:00");
    const due = dueFor(t, now, undefined, null)!;
    expect(due.cause).toBe("system:data_late");
    expect(dueFor(t, now, { version: 1, lastDue: due.key }, null)).toBeNull();
    expect(
      dueFor(
        t,
        new Date(now.getTime() + 15 * 60_000),
        { version: 1, lastDue: due.key },
        null,
      ),
    ).not.toBeNull();
  });
});

describe("the tick", () => {
  const acted: RunResult[] = [];
  const install = (triggers: TriggerVersion[]) => {
    acted.length = 0;
    trgHooks.triggers = { active: async () => triggers, get: async () => null };
    trgHooks.actions = {
      act: async (_t, run) => {
        acted.push(run);
        return { messages: 0, alerts: 0, held: 0 };
      },
      wouldSend: async () => ({}),
    };
  };
  const now = ist("2026-12-01T09:05:00");
  it("runs what is due, hands the run to actions, and never runs a due time twice", async () => {
    const refresh = activeVersion(SAMPLES.quarterFall);
    const daily = activeVersion(
      { ...SAMPLES.quarterFall, when: { kind: "daily", time: "09:00" } },
      { triggerId: "g_daily" },
    );
    const later = activeVersion(
      { ...SAMPLES.quarterFall, when: { kind: "daily", time: "18:00" } },
      { triggerId: "g_later" },
    );
    install([refresh, daily, later]);
    await recordDataRefresh("s1", now);
    const first = await runTick(now, { ctx: ctxOf() });
    expect(first).toMatchObject({ active: 3, due: 2, ran: 2, fired: 2 });
    expect(acted.map((r) => [r.triggerId, r.cause])).toEqual([
      ["g_0123456789abcdef", "data_refreshed"],
      ["g_daily", "schedule"],
    ]);
    expect(
      acted[0]!.verdicts.find((v) => v.scope.key === "unit:hitech")!.verdict,
    ).toBe("fired");
    // State committed for the next run.
    expect(
      mem.items("cfg").some((i) => i.pk === TRG_KEYS.state("g_daily")),
    ).toBe(true);
    const again = await runTick(now, { ctx: ctxOf() });
    expect(again.ran).toBe(0);
    await recordDataRefresh("s2", now);
    const third = await runTick(now, { ctx: ctxOf() });
    expect(third.ran).toBe(1);
  });
  it("two ticks at once claim each due time once", async () => {
    install([activeVersion(SAMPLES.quarterFall)]);
    await recordDataRefresh("s1", now);
    await Promise.all([
      runTick(now, { ctx: ctxOf() }),
      runTick(now, { ctx: ctxOf() }),
    ]);
    expect(acted).toHaveLength(1);
  });
  it("stops cleanly when the Lambda is nearly out of time", async () => {
    install([activeVersion(SAMPLES.quarterFall)]);
    await recordDataRefresh("s1", now);
    const r = await runTick(now, { ctx: ctxOf(), timeLeft: () => 30_000 });
    expect(r).toMatchObject({ stopped: "time", ran: 0 });
    expect(acted).toHaveLength(0);
  });
  it("a trigger that throws is logged and does not stop the others", async () => {
    install([
      activeVersion(SAMPLES.quarterFall),
      activeVersion(
        { ...SAMPLES.quarterFall, when: { kind: "daily", time: "09:00" } },
        { triggerId: "g_daily" },
      ),
    ]);
    let calls = 0;
    trgHooks.actions.act = async (_t, run) => {
      if (calls++ === 0) throw new Error("boom");
      acted.push(run);
      return { messages: 0, alerts: 0, held: 0 };
    };
    await recordDataRefresh("s1", now);
    const r = await runTick(now, { ctx: ctxOf() });
    expect(r.failed).toBe(1);
    expect(acted).toHaveLength(1);
  });
  it("the scheduled Lambda runs the tick for job 'triggers'", async () => {
    install([]);
    const entry = createScheduledEntry({
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "cfg",
    });
    const out = (await entry({ octaScheduled: true, job: "triggers" })) as {
      job: string;
    };
    expect(out.job).toBe("triggers");
  });
});

describe("backtest", () => {
  it("runs each past day with state carried in memory, and asks actions what would be sent", async () => {
    const sent: RunResult[][] = [];
    trgHooks.actions = {
      act: async () => ({ messages: 0, alerts: 0, held: 0 }),
      wouldSend: async (_t, runs) => {
        sent.push(runs);
        return { uh: 3 };
      },
    };
    const t = activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "daily", time: "09:00" },
      persistence: { kind: "runs", n: 2 },
    });
    const progress: number[] = [];
    const r = await runBacktest(t, 7, {
      now: ist("2026-12-08T10:00:00"),
      ctx: newContext({
        reader: new FigureReader(fakeSource(units).source),
        targets: fixedTargets(),
        state: memoryState(),
        system: fakeSystem(),
        dataStamp: null,
      }),
      onProgress: (p) => void progress.push(p),
    });
    expect([r.from, r.to]).toEqual(["2026-12-01", "2026-12-07"]);
    expect(r.points.map((p) => p.day)).toHaveLength(7);
    const hitech = r.points.map(
      (p) => p.run.verdicts.find((v) => v.scope.key === "unit:hitech")!.verdict,
    );
    // 1 Dec: the quarter so far vs the same days last quarter; persistence needs two runs.
    expect(hitech[0]).toBe("clear");
    expect(hitech.slice(1).every((v) => v === "fired")).toBe(true);
    expect(r.firings).toBe(6);
    expect(r.messagesByUser).toEqual({ uh: 3 });
    expect(sent[0]).toHaveLength(7);
    expect(progress.at(-1)).toBe(1);
    // Nothing stored.
    expect(mem.items("cfg")).toHaveLength(0);
  });
  it("doctor backtests use monthly points, at most six months", async () => {
    trgHooks.actions = {
      act: async () => ({ messages: 0, alerts: 0, held: 0 }),
      wouldSend: async () => ({}),
    };
    const t = activeVersion(SAMPLES.doctorMonth);
    const ctx = newContext({
      reader: new FigureReader(
        fakeSource({
          units: () => ({}),
          matrix: () => [
            row("Cardiology", "Dr A", {
              advised: 30,
              admitted: 9,
              captured: 50,
            }),
          ],
        }).source,
      ),
      targets: fixedTargets(),
      state: memoryState(),
      system: fakeSystem(),
      dataStamp: null,
    });
    const r = await runBacktest(t, 400, {
      now: ist("2026-12-08T10:00:00"),
      ctx,
    });
    expect(r.from).toBe("2026-06-08");
    expect(r.points.map((p) => p.day)).toEqual([
      "2026-07-01",
      "2026-08-01",
      "2026-09-01",
      "2026-10-01",
      "2026-11-01",
      "2026-12-01",
    ]);
  });
  it("keeps a job's progress and result for the backtest screen", async () => {
    trgHooks.actions = {
      act: async () => ({ messages: 0, alerts: 0, held: 0 }),
      wouldSend: async () => ({}),
    };
    const t = activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "daily", time: "09:00" },
    });
    const job = await runBacktestJob("job1", t, 3, {
      now: ist("2026-12-08T10:00:00"),
      ctx: ctxOf(),
    });
    expect(job.status).toBe("done");
    const stored = await readBacktestJob("job1");
    expect(stored).toMatchObject({ status: "done", progress: 1 });
    expect(stored!.result!.points).toHaveLength(3);
  });
});

describe("data refreshed record", () => {
  it("records each new stamp once, and never throws for the warm job", async () => {
    expect(await readDataRefresh()).toBeNull();
    expect(await recordDataRefresh("s1", ist("2026-12-01T09:00:00"))).toBe(
      true,
    );
    expect(await recordDataRefresh("s1", ist("2026-12-01T10:00:00"))).toBe(
      false,
    );
    expect(await readDataRefresh()).toEqual({
      stamp: "s1",
      at: ist("2026-12-01T09:00:00").toISOString(),
    });
    await noteDataRefresh("s2", ist("2026-12-01T11:00:00"));
    expect((await readDataRefresh())!.stamp).toBe("s2");
    expect(
      mem
        .items("cfg")
        .filter((i) => i.pk === TRG_KEYS.dataRefresh && i.sk.startsWith("H#")),
    ).toHaveLength(2);
    deps.db = {
      ...deps.db,
      get: async () => Promise.reject(new Error("down")),
    };
    await expect(noteDataRefresh("s3", new Date())).resolves.toBeUndefined();
    deps.tables = { config: "", auth: "" };
    expect(await recordDataRefresh("s4", new Date())).toBe(false);
  });
});

describe("feed lateness", () => {
  it("follows the app's clock rules", () => {
    const feeds = [
      { feed: "op", last_day: "2026-11-30" },
      { feed: "admission", last_day: "2026-11-29" },
      { feed: "billing", last_day: "2026-11-29" },
      { feed: "calls", last_day: "2026-11-01" },
    ];
    const at7 = lateFeeds(
      feeds,
      "2026-12-01T01:00:00Z",
      ist("2026-12-01T07:00:00"),
    );
    expect(at7.map((f) => [f.feed, f.late])).toEqual([
      ["op", false],
      ["admission", true],
      ["billing", false],
      ["leads", false],
    ]);
    const at5 = lateFeeds(
      [{ feed: "op", last_day: "2026-11-29" }],
      null,
      ist("2026-12-01T05:00:00"),
    );
    expect(at5.map((f) => [f.feed, f.late])).toEqual([
      ["op", false],
      ["leads", true],
    ]);
  });
});

describe("builder routes", () => {
  const admins = new Set(["boss"]);
  beforeEach(async () => {
    await seed("boss", { role: "admin", displayName: "Boss" });
    await seed("uh", {
      role: "unit-head",
      displayName: "Unit head",
      unitKeys: ["hitech"],
    });
  });
  it("trigger options offer only the KPI × level pairs the engine computes", async () => {
    const r = await request(waApp(admins))
      .get("/api/octa/whatsapp/trigger-options")
      .set(as("boss"));
    expect(r.status).toBe(200);
    const pet = r.body.kpis.find((k: { key: string }) => k.key === "petct");
    expect(pet.levels).toEqual(["group", "cluster", "unit"]);
    expect(pet.unavailable.doctor).toMatch(/not offered/);
    const advip = r.body.kpis.find((k: { key: string }) => k.key === "advip");
    expect(advip.levels).toHaveLength(5);
    expect(advip.forms).toEqual(["pct", "count"]);
    expect(
      r.body.kpis.find((k: { key: string }) => k.key === "stale").forms,
    ).toEqual(["count"]);
    expect(r.body.periods).toHaveLength(9);
    expect(r.body.operators).toHaveLength(12);
    const denied = await request(waApp(admins))
      .get("/api/octa/whatsapp/trigger-options")
      .set(as("uh"));
    expect(denied.status).toBe(403);
  });
  it("trigger scopes list hospitals, clusters, departments and mapped doctors", async () => {
    engineDeps.source = fakeSource({
      units: () => ({}),
      matrix: (_w, _f, head) =>
        head === "hitech"
          ? [
              row("Cardiology", "Dr A", { advised: 3 }),
              row("(unmapped)", "(unmapped)", { advised: 3 }),
            ]
          : [],
    }).source;
    const get = (q: string) =>
      request(waApp(admins))
        .get(`/api/octa/whatsapp/trigger-scopes?${q}`)
        .set(as("boss"));
    const unit = await get("level=unit&units=hitech,banjara");
    expect(unit.body.scopes.map((s: { key: string }) => s.key)).toEqual([
      "hitech",
      "banjara",
    ]);
    const cluster = await get("level=cluster");
    expect(cluster.body.scopes.length).toBeGreaterThan(1);
    const doctors = await get("level=doctor&units=hitech");
    expect(doctors.body.scopes).toEqual([
      { key: "hitech|dr a", label: "Dr A (Hitech City)", unitKey: "hitech" },
    ]);
    const departments = await get("level=department&units=hitech");
    expect(departments.body.scopes).toEqual([
      { key: "cardiology", label: "Cardiology" },
    ]);
    expect((await get("level=doctor")).status).toBe(400);
    expect((await get("level=unit&units=nowhere")).status).toBe(400);
    expect((await get("level=planet")).status).toBe(400);
  });
  it("data refresh says when data last loaded", async () => {
    const empty = await request(waApp(admins))
      .get("/api/octa/whatsapp/data-refresh")
      .set(as("boss"));
    expect(empty.body).toEqual({ lastRefreshAt: null, stamp: null });
    await recordDataRefresh("s1", ist("2026-12-01T09:00:00"));
    const r = await request(waApp(admins))
      .get("/api/octa/whatsapp/data-refresh")
      .set(as("boss"));
    expect(r.body).toEqual({
      lastRefreshAt: ist("2026-12-01T09:00:00").toISOString(),
      stamp: "s1",
    });
  });
  it("installs the engine hooks", () => {
    expect(saved.engine.scopes).not.toBe(undefined);
    expect(trgHooks.engine.evaluate.name).toBe("evaluate");
  });
});
