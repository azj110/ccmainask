/** Acceptance tests for versioned process settings (US-1.17 – US-1.19) and the working-day calendar. */
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import {
  addWorkingDays,
  isWorkingDay,
  istDay,
  parseHolidays,
  workingDaysBetween,
} from "../../src/action/settings/calendar.js";
import {
  SETTING_DEFINITIONS,
  definitionFor,
} from "../../src/action/settings/definitions.js";
import {
  SettingsService,
  type SimulationReplay,
} from "../../src/action/settings/service.js";
import {
  NOW,
  TABLE,
  fakeNotify,
  principal,
  scopeCheck,
} from "./ledger-fakes.js";

const P = principal;

function setup(replay?: SimulationReplay) {
  const db = memoryDb();
  const { sent, notify } = fakeNotify();
  const clock = { now: NOW };
  const settings = new SettingsService({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    processAdmins: async () => ["u-admin", "u-review"],
    now: () => clock.now,
    ...(replay ? { replay } : {}),
  });
  return { db, sent, settings, clock };
}

describe("Best-practice starting set", () => {
  it("ships the brief's defaults", () => {
    const bp = (k: string) => definitionFor(k)!.bestPractice;
    expect(bp("unit.open_performance_cap")).toBe(3);
    expect(bp("proposal.answer_working_days")).toBe(1);
    expect(bp("proposal.manager_working_days")).toBe(2);
    expect(bp("raiser.confirm_working_days")).toBe(2);
    expect([
      bp("overdue.owner_days"),
      bp("overdue.raiser_days"),
      bp("overdue.raiser_manager_days"),
    ]).toEqual([0, 2, 5]);
    expect(bp("verification.window_days")).toBe(90);
    expect(new Set(SETTING_DEFINITIONS.map((d) => d.key)).size).toBe(
      SETTING_DEFINITIONS.length,
    );
  });

  it("with no versions, every setting reads its best-practice value", async () => {
    const s = setup();
    const rows = await s.settings.compareToBestPractice("BAN");
    expect(
      rows.every((r) => r.atBestPractice && r.source === "best_practice"),
    ).toBe(true);
  });
});

describe("US-1.17 Settings are versioned", () => {
  it("GIVEN a process admin WHEN they apply a change THEN a version is stored with who, when and start date, and the other admin is notified", async () => {
    const s = setup();
    const r = await s.settings.apply(P("u-admin"), {
      key: "unit.open_performance_cap",
      unitKey: null,
      value: 4,
      startsOn: "2026-12-08",
      note: "Pilot week",
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.version).toMatchObject({
      key: "unit.open_performance_cap",
      unitKey: null,
      value: 4,
      version: 1,
      changedBy: "u-admin",
      changedAt: NOW.toISOString(),
      startsOn: "2026-12-08",
    });
    expect(s.sent).toEqual([expect.objectContaining({ toUserId: "u-review" })]);
    expect(s.sent[0]!.summary).toContain("unit.open_performance_cap");
    // Not in force until its start date.
    expect(
      (await s.settings.get("unit.open_performance_cap", "BAN", "2026-12-07"))!
        .value,
    ).toBe(3);
    expect(
      await s.settings.get("unit.open_performance_cap", "BAN", "2026-12-08"),
    ).toMatchObject({
      value: 4,
      source: "group",
      version: 1,
    });
    const audit = s.db.items(TABLE).filter((i) => i.entity === "audit");
    expect(audit).toEqual([
      expect.objectContaining({ actor: "u-admin", action: "setting.applied" }),
    ]);
  });

  it("refuses a value outside the allowed range, an unknown key and a past start date (Flow 1.5)", async () => {
    const s = setup();
    const base = {
      key: "unit.open_performance_cap",
      unitKey: null,
      startsOn: "2026-12-07",
    };
    expect(
      await s.settings.apply(P("u-admin"), { ...base, value: 11 }),
    ).toMatchObject({ ok: false, code: "out_of_range" });
    expect(
      await s.settings.apply(P("u-admin"), { ...base, value: 2.5 }),
    ).toMatchObject({ ok: false, code: "out_of_range" });
    expect(
      await s.settings.apply(P("u-admin"), { ...base, key: "nope", value: 1 }),
    ).toMatchObject({ ok: false, code: "unknown_setting" });
    expect(
      await s.settings.apply(P("u-admin"), {
        ...base,
        value: 4,
        startsOn: "2026-12-06",
      }),
    ).toMatchObject({ ok: false, code: "start_in_past" });
    expect(s.db.items(TABLE)).toHaveLength(0);
  });

  it("a Unit Head changes only unit-level settings, for their own unit", async () => {
    const s = setup();
    const ok = await s.settings.apply(P("u-uh-ban"), {
      key: "unit.open_performance_cap",
      unitKey: "BAN",
      value: 2,
      startsOn: "2026-12-07",
    });
    expect(ok.ok).toBe(true);
    // Both process admins hear of a Unit Head's change.
    expect(s.sent.map((n) => n.toUserId).sort()).toEqual([
      "u-admin",
      "u-review",
    ]);
    expect(
      await s.settings.get("unit.open_performance_cap", "BAN"),
    ).toMatchObject({ value: 2, source: "unit" });
    expect(
      (await s.settings.get("unit.open_performance_cap", "MAL"))!.value,
    ).toBe(3);
    expect(
      await s.settings.apply(P("u-uh-ban"), {
        key: "unit.open_performance_cap",
        unitKey: "MAL",
        value: 2,
        startsOn: "2026-12-07",
      }),
    ).toMatchObject({ ok: false, reason: "out_of_scope" });
    expect(
      await s.settings.apply(P("u-uh-ban"), {
        key: "unit.open_performance_cap",
        unitKey: null,
        value: 2,
        startsOn: "2026-12-07",
      }),
    ).toMatchObject({ ok: false, code: "not_allowed" });
    expect(
      await s.settings.apply(P("u-uh-ban"), {
        key: "overdue.raiser_days",
        unitKey: "BAN",
        value: 3,
        startsOn: "2026-12-07",
      }),
    ).toMatchObject({ ok: false, code: "group_only" });
    expect(
      await s.settings.apply(P("u-slm-ban"), {
        key: "unit.open_performance_cap",
        unitKey: "BAN",
        value: 2,
        startsOn: "2026-12-07",
      }),
    ).toMatchObject({ ok: false, code: "not_allowed" });
  });

  it("holidays are a list of days and feed the calendar", async () => {
    const s = setup();
    expect(
      await s.settings.apply(P("u-admin"), {
        key: "calendar.holidays",
        unitKey: null,
        value: "2026-12-25, bad",
        startsOn: "2026-12-07",
      }),
    ).toMatchObject({ ok: false, code: "out_of_range" });
    const r = await s.settings.apply(P("u-admin"), {
      key: "calendar.holidays",
      unitKey: null,
      value: "2026-12-25,2027-01-26",
      startsOn: "2026-12-07",
    });
    expect(r.ok).toBe(true);
    const h = parseHolidays(
      (await s.settings.get("calendar.holidays", null))!.value,
    );
    expect(isWorkingDay("2026-12-25", h)).toBe(false);
  });
});

describe("US-1.18 Simulate before applying", () => {
  it("GIVEN a proposed change WHEN the admin simulates THEN the last 30 days are replayed and the differences reported", async () => {
    const calls: unknown[] = [];
    const replay: SimulationReplay = async (args) => {
      calls.push(args);
      return {
        current: { proposals: 40, escalations: 6, reminders: 22 },
        proposed: { proposals: 52, escalations: 9, reminders: 22 },
      };
    };
    const s = setup(replay);
    const r = await s.settings.simulate(P("u-admin"), {
      key: "unit.open_performance_cap",
      unitKey: null,
      value: 4,
    });
    expect(r).toEqual({
      ok: true,
      report: {
        key: "unit.open_performance_cap",
        days: 30,
        deltas: { proposals: 12, escalations: 3, reminders: 0 },
      },
    });
    expect(calls).toEqual([
      {
        change: { key: "unit.open_performance_cap", unitKey: null, value: 4 },
        currentValue: 3,
        from: "2026-11-07",
        to: "2026-12-07",
      },
    ]);
    // Simulation writes nothing.
    expect(s.db.items(TABLE)).toHaveLength(0);
  });

  it("without a replay, or with a replay that cannot count, it says so instead of reporting 0", async () => {
    expect(
      await setup().settings.simulate(P("u-admin"), {
        key: "unit.open_performance_cap",
        unitKey: null,
        value: 4,
      }),
    ).toMatchObject({ ok: false, reason: "unavailable", code: "no_replay" });
    const partial = setup(async () => ({
      current: { proposals: 40, escalations: null, reminders: 2 },
      proposed: { proposals: 41, escalations: 1, reminders: 2 },
    }));
    expect(
      await partial.settings.simulate(P("u-admin"), {
        key: "unit.open_performance_cap",
        unitKey: null,
        value: 4,
      }),
    ).toMatchObject({ ok: false, code: "replay_incomplete" });
  });

  it("refuses to simulate an out-of-range value", async () => {
    const s = setup(async () => {
      throw new Error("should not replay");
    });
    expect(
      await s.settings.simulate(P("u-admin"), {
        key: "unit.open_performance_cap",
        unitKey: null,
        value: 0,
      }),
    ).toMatchObject({ ok: false, code: "out_of_range" });
  });
});

describe("US-1.19 Rollback", () => {
  it("GIVEN an applied change WHEN an admin rolls it back THEN the previous version is active again and the rollback is logged", async () => {
    const s = setup();
    const key = "overdue.raiser_days";
    await s.settings.apply(P("u-admin"), {
      key,
      unitKey: null,
      value: 3,
      startsOn: "2026-12-07",
    });
    await s.settings.apply(P("u-admin"), {
      key,
      unitKey: null,
      value: 4,
      startsOn: "2026-12-07",
    });
    expect((await s.settings.get(key, null))!.value).toBe(4);
    s.sent.length = 0;
    const r = await s.settings.rollback(P("u-review"), { key, unitKey: null });
    if (!r.ok) throw new Error(r.message);
    expect(r.version).toMatchObject({
      kind: "rollback",
      rollbackOf: 2,
      value: 3,
      version: 3,
      changedBy: "u-review",
    });
    expect((await s.settings.get(key, null))!.value).toBe(3);
    expect(s.sent).toEqual([expect.objectContaining({ toUserId: "u-admin" })]);
    expect(
      s.db.items(TABLE).filter((i) => i.action === "setting.rolled_back"),
    ).toHaveLength(1);
    // One step: a rollback is not itself rolled back.
    expect(
      await s.settings.rollback(P("u-review"), { key, unitKey: null }),
    ).toMatchObject({
      ok: false,
      code: "already_rolled_back",
    });
    // History is append-only.
    expect((await s.settings.history(key, null)).map((v) => v.version)).toEqual(
      [1, 2, 3],
    );
  });

  it("rolling back the first change restores best practice (group) or the group value (unit)", async () => {
    const s = setup();
    const key = "unit.open_performance_cap";
    await s.settings.apply(P("u-admin"), {
      key,
      unitKey: null,
      value: 5,
      startsOn: "2026-12-07",
    });
    await s.settings.apply(P("u-uh-ban"), {
      key,
      unitKey: "BAN",
      value: 2,
      startsOn: "2026-12-07",
    });
    const unit = await s.settings.rollback(P("u-uh-ban"), {
      key,
      unitKey: "BAN",
    });
    expect(unit.ok).toBe(true);
    expect(await s.settings.get(key, "BAN")).toMatchObject({
      value: 5,
      source: "group",
    });
    await s.settings.rollback(P("u-admin"), { key, unitKey: null });
    expect(await s.settings.get(key, "BAN")).toMatchObject({
      value: 3,
      source: "best_practice",
    });
  });

  it("nothing to roll back is refused", async () => {
    expect(
      await setup().settings.rollback(P("u-admin"), {
        key: "overdue.raiser_days",
        unitKey: null,
      }),
    ).toMatchObject({ ok: false, code: "nothing_to_roll_back" });
  });
});

describe("Working-day calendar (IST, Sunday off, holidays)", () => {
  it("knows the IST day of an instant", () => {
    expect(istDay(new Date("2026-12-06T18:29:00Z"))).toBe("2026-12-06");
    expect(istDay(new Date("2026-12-06T18:30:00Z"))).toBe("2026-12-07");
  });

  it("skips Sundays and holidays", () => {
    const h = parseHolidays("2026-12-25");
    expect(isWorkingDay("2026-12-06")).toBe(false); // Sunday
    expect(isWorkingDay("2026-12-05")).toBe(true); // Saturday works
    expect(addWorkingDays("2026-12-05", 1)).toBe("2026-12-07"); // Sat + 1 = Mon
    expect(addWorkingDays("2026-12-24", 1, h)).toBe("2026-12-26");
    expect(addWorkingDays("2026-12-06", 0)).toBe("2026-12-07");
    expect(workingDaysBetween("2026-12-05", "2026-12-08")).toBe(2);
    expect(workingDaysBetween("2026-12-08", "2026-12-05")).toBe(0);
  });
});
