import { describe, expect, it } from "vitest";
import {
  DEFAULT_FEED_GATE_SETTINGS,
  FEED_GATE_SETTING_DEFINITIONS,
  argsRange,
  argsUnits,
  createFeedGate,
  evaluate,
  feedWarningLine,
  judgeUnitDay,
  readFeedSnapshot,
  stubPrincipal,
  stubScopeCheck,
} from "../src/action/feed-gate.js";
import { UNITS } from "../src/octa/units.js";
import {
  NOW,
  REFRESHED,
  YESTERDAY,
  fakeRunner,
  fullRows,
  setRow,
} from "./action-feed-fixtures.js";

const ALL = UNITS.map((u) => u.key);

const gateOver = (state: Parameters<typeof fakeRunner>[0], now = NOW) => {
  const { run, seen } = fakeRunner(state);
  let t = now.getTime();
  const gate = createFeedGate({
    load: () => readFeedSnapshot(run, "cc_ai_m"),
    now: () => new Date(t),
    ttlMs: 60_000,
  });
  return { gate, seen, advance: (ms: number) => (t += ms) };
};

describe("feed gate: judging a unit-day (US-0.4 rule)", () => {
  const rows = (
    n: Partial<Record<string, number>>,
    baseline: number | null = 100,
  ) =>
    (["opd", "admission", "advice", "crm"] as const).map((feed) => ({
      unitKey: "hitech",
      day: YESTERDAY,
      feed,
      rows: n[feed] ?? 100,
      baselineAvg: baseline,
    }));

  it("is complete when every feed has rows at or above half its weekday average", () => {
    const s = judgeUnitDay(
      "hitech",
      YESTERDAY,
      rows({ opd: 50 }),
      DEFAULT_FEED_GATE_SETTINGS,
      "x",
    );
    expect(s.complete).toBe(true);
    expect(s.feeds.opd).toEqual({ rows: 50, floor: 50, ok: true });
    expect(s.reason).toBeUndefined();
  });

  it("is incomplete when any feed has no rows, naming the feed", () => {
    const s = judgeUnitDay(
      "hitech",
      YESTERDAY,
      rows({ admission: 0 }),
      DEFAULT_FEED_GATE_SETTINGS,
      "x",
    );
    expect(s.complete).toBe(false);
    expect(s.reason).toBe("admission feed has no rows");
  });

  it("is incomplete when a feed is under its floor", () => {
    const s = judgeUnitDay(
      "hitech",
      YESTERDAY,
      rows({ crm: 49 }),
      DEFAULT_FEED_GATE_SETTINGS,
      "x",
    );
    expect(s.complete).toBe(false);
    expect(s.reason).toBe(
      "CRM (OCTA) feed below its floor (49 rows, floor 50)",
    );
  });

  it("a missing feed row counts as no rows, never as complete", () => {
    const s = judgeUnitDay(
      "hitech",
      YESTERDAY,
      rows({}).slice(0, 3),
      DEFAULT_FEED_GATE_SETTINGS,
      "x",
    );
    expect(s.complete).toBe(false);
    expect(s.feeds.crm).toEqual({ rows: 0, floor: null, ok: false });
  });

  it("with no baseline yet the floor is null and only no-rows fails", () => {
    const s = judgeUnitDay(
      "hitech",
      YESTERDAY,
      rows({ opd: 1 }, null),
      DEFAULT_FEED_GATE_SETTINGS,
      "x",
    );
    expect(s.complete).toBe(true);
    expect(s.feeds.opd.floor).toBeNull();
  });

  it("the floor % is a setting, per feed", () => {
    const strict = {
      ...DEFAULT_FEED_GATE_SETTINGS,
      floorPct: { opd: 80, admission: 50, advice: 50, crm: 50 },
    };
    expect(
      judgeUnitDay("hitech", YESTERDAY, rows({ opd: 70 }), strict, "x")
        .complete,
    ).toBe(false);
    expect(FEED_GATE_SETTING_DEFINITIONS.map((d) => d.key)).toEqual([
      "feed.floor_pct.opd",
      "feed.floor_pct.admission",
      "feed.floor_pct.advice",
      "feed.floor_pct.crm",
    ]);
    expect(DEFAULT_FEED_GATE_SETTINGS.alarmRecipients).toEqual([]);
  });
});

describe("feed gate: IsActionable (US-0.6)", () => {
  it("a simulated missing day blocks only that unit, with the reason", async () => {
    const state = {
      rows: setRow(fullRows(ALL), "nampally", YESTERDAY, "admission", 0),
      refreshedAt: REFRESHED,
    };
    const { gate } = gateOver(state);
    expect(await gate.isActionable("nampally", YESTERDAY)).toEqual({
      actionable: false,
      reason: "admission feed has no rows",
    });
    expect(await gate.isActionable("hitech", YESTERDAY)).toEqual({
      actionable: true,
    });
    expect(await gate.isActionable("nampally", "2026-12-05")).toEqual({
      actionable: true,
    });
  });

  it("late data clears the mark on the next check", async () => {
    const state = {
      rows: setRow(fullRows(ALL), "nampally", YESTERDAY, "admission", 0),
      refreshedAt: REFRESHED,
    };
    const { gate, advance } = gateOver(state);
    expect((await gate.isActionable("nampally", YESTERDAY)).actionable).toBe(
      false,
    );
    setRow(state.rows, "nampally", YESTERDAY, "admission", 90);
    // Within the cache window the earlier read stands; the next read sees the late rows.
    expect((await gate.isActionable("nampally", YESTERDAY)).actionable).toBe(
      false,
    );
    advance(61_000);
    expect(await gate.isActionable("nampally", YESTERDAY)).toEqual({
      actionable: true,
    });
  });

  it("a refresh that did not run marks every unit for yesterday", async () => {
    const old = fullRows(ALL, "2026-12-06"); // last good refresh was yesterday morning
    const { gate } = gateOver({
      rows: old,
      refreshedAt: "2026-12-06 04:15:00",
    });
    for (const unit of ALL) {
      const r = await gate.isActionable(unit, YESTERDAY);
      expect(r.actionable).toBe(false);
      expect(r).toMatchObject({
        reason: expect.stringContaining("did not run on 2026-12-07"),
      });
    }
    // Days the earlier refresh did check keep their status.
    expect(await gate.isActionable("hitech", "2026-12-04")).toEqual({
      actionable: true,
    });
  });

  it("an empty refresh log counts as a refresh that did not run", async () => {
    const { gate } = gateOver({ rows: fullRows(ALL), refreshedAt: null });
    expect((await gate.isActionable("hitech", YESTERDAY)).actionable).toBe(
      false,
    );
  });

  it("unknown and unchecked days are not actionable", async () => {
    const { gate } = gateOver({ rows: fullRows(ALL), refreshedAt: REFRESHED });
    expect(await gate.isActionable("hitech", "2026-12-07")).toMatchObject({
      actionable: false,
    });
    expect(await gate.isActionable("hitech", "2026-10-01")).toMatchObject({
      actionable: false,
      reason: expect.stringContaining("has not been checked"),
    });
    expect(await gate.isActionable("not-a-unit", YESTERDAY)).toEqual({
      actionable: false,
      reason: "unknown unit or day",
    });
    expect(await gate.isActionable("hitech", "06/12/2026")).toMatchObject({
      actionable: false,
    });
  });

  it("a failed read is not actionable and never leaks the error text", async () => {
    const { gate } = gateOver({ rows: [], refreshedAt: REFRESHED, fail: true });
    const r = await gate.isActionable("hitech", YESTERDAY);
    expect(r).toEqual({
      actionable: false,
      reason: "data status could not be read",
    });
    expect(JSON.stringify(r)).not.toContain("10.0.0.1");
  });

  it("reads the masked copy with two plain SELECTs", async () => {
    const { gate, seen } = gateOver({
      rows: fullRows(["hitech"]),
      refreshedAt: REFRESHED,
    });
    await gate.read();
    expect(seen).toHaveLength(2);
    for (const sql of seen)
      expect(sql).toMatch(/^SELECT .* FROM cc_ai_m\.(refresh_log|feed_status)/);
  });

  it("evaluate lists the expected day and whether the refresh ran", () => {
    const e = evaluate(
      { refreshedAt: "2026-12-07T04:17:00.000Z", checkedAt: null, rows: [] },
      DEFAULT_FEED_GATE_SETTINGS,
      NOW,
    );
    expect(e).toMatchObject({
      today: "2026-12-07",
      expectedDay: YESTERDAY,
      refreshRanToday: true,
    });
    expect(e.statuses).toEqual([]);
  });
});

describe("warning line (US-0.5)", () => {
  it("names each incomplete unit and day on one line", async () => {
    const rows = setRow(fullRows(ALL), "nampally", YESTERDAY, "admission", 0);
    setRow(rows, "hitech", "2026-12-04", "opd", 0);
    const { gate } = gateOver({ rows, refreshedAt: REFRESHED });
    const found = await gate.incomplete(ALL, "2026-12-01", "2026-12-07");
    if (!found.ok) throw new Error("read failed");
    const line = feedWarningLine(found.statuses)!;
    expect(line).not.toContain("\n");
    expect(line).toContain("Nampally on 2026-12-06");
    expect(line).toContain("Hitech City on 2026-12-04");
    expect(feedWarningLine([])).toBeNull();
  });

  it("reads the date range and units from a tool's arguments", () => {
    expect(argsRange({ from: "2026-12-01", to: "2026-12-05" }, NOW)).toEqual({
      from: "2026-12-01",
      to: "2026-12-05",
    });
    expect(
      argsRange({ from_month: "2026-11", to_month: "2026-12" }, NOW),
    ).toEqual({ from: "2026-11-01", to: "2026-12-31" });
    expect(argsRange({}, NOW)).toEqual({
      from: "2026-12-01",
      to: "2026-12-07",
    });
    expect(argsUnits({ units: ["banjara"] })).toEqual(["banjara", "copc"]);
    expect(argsUnits({ unit: "hitech" })).toEqual(["hitech"]);
    expect(argsUnits({ units: ["all"] })).toBeNull();
    expect(argsUnits({ units: ["Hyderabad"] })?.sort()).toEqual(
      UNITS.filter((u) => u.cluster === "hyderabad")
        .map((u) => u.key)
        .sort(),
    );
  });
});

describe("stub ScopeCheck (until am-scope merges)", () => {
  const me = stubPrincipal("u1", ["hitech", "nampally", "made-up"]);
  it("fails closed and lists the allowed units", () => {
    expect(me.unitKeys).toEqual(["hitech", "nampally"]);
    expect(stubScopeCheck(me, "all")).toEqual({
      ok: true,
      unitKeys: ["hitech", "nampally"],
    });
    expect(stubScopeCheck(me, ["hitech"])).toEqual({
      ok: true,
      unitKeys: ["hitech"],
    });
    expect(stubScopeCheck(me, ["raipur"])).toEqual({
      ok: false,
      reason: "out_of_scope",
      allowed: ["hitech", "nampally"],
    });
    expect(stubScopeCheck(stubPrincipal("u2", []), "all")).toEqual({
      ok: true,
      unitKeys: [],
    });
  });
});
