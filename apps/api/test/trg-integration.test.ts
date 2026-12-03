// Phase 2 integration: what joins the lanes — the tick runs the actions lane's tick, backtests are
// queued on AWS for the tick, and a big backtest result is trimmed to fit one table item.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { trgHooks } from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import {
  runQueuedBacktests,
  runTick,
  trimBacktestResult,
} from "../src/octa/whatsapp/triggers/runner.js";
import type { BacktestResult } from "../src/octa/whatsapp/triggers/hooks.js";
import { checkRules } from "../src/octa/whatsapp/triggers/lifecycle-check.js";
import { LimitsSetting } from "../src/octa/whatsapp/triggers/limits.js";
import {
  resolveRecipients,
  type Directory,
} from "../src/octa/whatsapp/triggers/recipients.js";
import {
  TriggerBody,
  type ScopeRef,
} from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import { freshStore } from "./wa-harness.js";

const saved = {
  triggers: { ...trgHooks.triggers },
  engine: { ...trgHooks.engine },
  actions: { ...trgHooks.actions },
};
let mem: ReturnType<typeof freshStore>;
beforeEach(() => {
  mem = freshStore();
});
afterEach(() => {
  Object.assign(trgHooks.triggers, saved.triggers);
  Object.assign(trgHooks.engine, saved.engine);
  Object.assign(trgHooks.actions, saved.actions);
});

const bigResult = (days: number, scopes: number): BacktestResult => ({
  from: "2026-09-01",
  to: "2026-11-30",
  firings: 1,
  messagesByUser: { uh: 1 },
  points: Array.from({ length: days }, (_, d) => ({
    day: `2026-09-${String((d % 28) + 1).padStart(2, "0")}`,
    run: {
      runId: `r${d}`,
      triggerId: "g_1",
      version: 1,
      at: "2026-09-01T04:30:00.000Z",
      cause: "backtest",
      periodLabel: "this quarter so far",
      verdicts: Array.from({ length: scopes }, (_, s) => ({
        scope: {
          level: "doctor" as const,
          key: `doctor:hitech:dr ${s}`,
          label: `Dr ${s}`,
        },
        verdict: s === 0 && d === 5 ? ("fired" as const) : ("clear" as const),
        conditions: [
          {
            conditionId: "c1",
            kpi: "advip" as const,
            value: 41.2,
            compared: 48.6,
            change: -7.4,
            passed: false,
            reason: "x".repeat(40),
          },
        ],
      })),
    },
  })),
});

describe("phase 2 integration", () => {
  it("the 15-minute tick also runs the actions lane's tick", async () => {
    let ticked = 0;
    trgHooks.triggers.active = async () => [];
    trgHooks.actions.tick = async () => {
      ticked++;
      return { released: 1, escalated: 0, digests: 0 };
    };
    const r = await runTick(new Date("2026-11-20T04:30:00Z"), {
      timeLeft: () => 600_000,
    });
    expect(ticked).toBe(1);
    expect(r.actions).toEqual({ released: 1, escalated: 0, digests: 0 });
  });

  it("runs a queued backtest once, then removes it from the queue", async () => {
    const v = activeVersion(SAMPLES.quarterFall);
    trgHooks.triggers.get = async () => v;
    let runs = 0;
    trgHooks.engine.backtest = async () => {
      runs++;
      return bigResult(3, 2);
    };
    await deps.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: TRG_KEYS.backtest("b_0123456789abcdef"),
          sk: "CURRENT",
          status: "running",
          progress: 0,
          triggerId: v.triggerId,
          triggerVersion: 1,
          days: 30,
          version: 1,
        },
      },
      {
        table: deps.tables.config,
        item: {
          pk: TRG_KEYS.backtestQueue,
          sk: "2026-11-20T04:30:00.000Z#b_0123456789abcdef",
          jobId: "b_0123456789abcdef",
        },
      },
    ]);
    expect(await runQueuedBacktests(() => 600_000)).toBe(1);
    expect(await runQueuedBacktests(() => 600_000)).toBe(0);
    expect(runs).toBe(1);
    const job = await deps.db.get(
      deps.tables.config,
      TRG_KEYS.backtest("b_0123456789abcdef"),
      "CURRENT",
    );
    expect(job).toMatchObject({ status: "done", progress: 1, version: 2 });
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.pk === TRG_KEYS.backtestQueue),
    ).toHaveLength(0);
  });

  it("leaves a queued backtest for the next tick when time is short", async () => {
    trgHooks.engine.backtest = async () => {
      throw new Error("must not run");
    };
    await deps.db.transact([
      {
        table: deps.tables.config,
        item: { pk: TRG_KEYS.backtestQueue, sk: "a#b_1", jobId: "b_1" },
      },
    ]);
    expect(await runQueuedBacktests(() => 60_000)).toBe(0);
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.pk === TRG_KEYS.backtestQueue),
    ).toHaveLength(1);
  });

  it("trims a 90-day doctor backtest to fit one table item, keeping what fired", () => {
    const big = bigResult(90, 60);
    expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(400_000);
    const small = trimBacktestResult(big);
    expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThan(300_000);
    expect(small.trimmed).toBe(true);
    const fired = small.points
      .flatMap((p) => p.run.verdicts)
      .filter((v) => v.verdict === "fired");
    expect(fired).toHaveLength(1);
    expect(fired[0]!.conditions).toHaveLength(1);
    // A small result is left as it is.
    expect(trimBacktestResult(bigResult(2, 2))).not.toHaveProperty("trimmed");
  });
});

describe("phase 2 security review fixes", () => {
  const dir = (): Directory => ({
    users: [
      {
        userId: "uh",
        role: "unit-head",
        displayName: "UH",
        unitKeys: ["hitech"],
      },
      {
        userId: "doc",
        role: "doctor",
        displayName: "Dr Rao",
        unitKeys: ["hitech"],
        doctorName: "Dr Rao",
      },
      { userId: "slm1", role: "slm", displayName: "SLM", unitKeys: ["hitech"] },
    ] as Directory["users"],
    units: new Map([
      ["uh", ["hitech"]],
      ["doc", ["hitech"]],
      ["slm1", ["hitech"]],
    ]),
    clusters: { hitech: "hyderabad" },
    groups: { groups: [] },
  });
  const unitScope: ScopeRef = {
    level: "unit",
    key: "unit:hitech",
    label: "Hitech City",
    unitKey: "hitech",
  };
  const everyone = { users: ["uh", "doc", "slm1"], roles: [], groups: [] };

  it("never sends a doctor or an SLM without unit totals a hospital's figures (M1)", async () => {
    const v = activeVersion(SAMPLES.quarterFall);
    const r = await resolveRecipients(everyone, unitScope, v, dir());
    expect(r.to.map((t) => t.user.userId)).toEqual(["uh"]);
    expect(r.dropped).toEqual(
      expect.arrayContaining([
        { userId: "doc", reason: "cannot_see_scope" },
        { userId: "slm1", reason: "cannot_see_scope" },
      ]),
    );
  });
  it("sends a named doctor only their own doctor-level figures (M1)", async () => {
    const v = activeVersion(SAMPLES.doctorMonth);
    const own: ScopeRef = {
      level: "doctor",
      key: "doctor:hitech:dr rao",
      label: "Dr Rao",
      unitKey: "hitech",
      doctor: "Dr Rao",
    };
    const other: ScopeRef = {
      ...own,
      key: "doctor:hitech:dr iyer",
      label: "Dr Iyer",
      doctor: "Dr Iyer",
    };
    const named = { users: ["doc"], roles: [], groups: [] };
    expect((await resolveRecipients(named, own, v, dir())).to).toHaveLength(1);
    expect((await resolveRecipients(named, other, v, dir())).to).toHaveLength(
      0,
    );
  });
  it("refuses quiet hours 'ignore' unless the trigger is High priority (M3)", async () => {
    const body = TriggerBody.parse({
      ...SAMPLES.doctorMonth,
      limits: { quietHours: "ignore" },
    });
    expect((await checkRules(body, new Date()))["limits.quietHours"]).toMatch(
      /High priority/,
    );
    const high = TriggerBody.parse({ ...body, priority: "high" });
    expect(
      (await checkRules(high, new Date()))["limits.quietHours"],
    ).toBeUndefined();
  });
  it("refuses quiet hours that start and end at the same time (M2)", () => {
    expect(
      LimitsSetting.safeParse({
        quietFrom: "21:00",
        quietTo: "21:00",
        dailyCap: 10,
        digestAt: "09:00",
      }).success,
    ).toBe(false);
  });
});
