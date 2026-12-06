import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runFeedCheck } from "../src/action/feed-check.js";
import {
  ALARM_PK,
  FEED_GATE_SETTING_PK,
  readFeedGateSettings,
  runFeedAlarm,
} from "../src/action/feed-alarm.js";
import { DEFAULT_FEED_GATE_SETTINGS } from "../src/action/feed-gate.js";
import { MailUnavailableError, type Mail } from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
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
const RECIPIENTS = ["data.lead@example.test"];

// In-memory config table and a fake mailer: nothing leaves the process.
let items: Map<string, Item>;
let sent: Mail[];
let mailer: (m: Mail) => Promise<void>;
const saved = { ...deps };
const key = (pk: string, sk: string) => `${pk}|${sk}`;
const memoryDb = (): Db => ({
  async get(_t, pk, sk) {
    return items.get(key(pk, sk));
  },
  async query(_t, pk, opts) {
    return {
      items: [...items.values()].filter(
        (i) => i.pk === pk && i.sk.startsWith(opts?.prefix ?? ""),
      ),
    };
  },
  async transact(puts) {
    for (const p of puts) {
      const cur = items.get(key(p.item.pk, p.item.sk));
      if (p.ifNew && cur) return false;
      if (
        p.ifVersion !== undefined &&
        Number(cur?.version ?? 0) !== p.ifVersion
      )
        return false;
    }
    for (const p of puts)
      if (p.remove) items.delete(key(p.item.pk, p.item.sk));
      else items.set(key(p.item.pk, p.item.sk), p.item);
    return true;
  },
  async delete(_t, pk, sk) {
    items.delete(key(pk, sk));
  },
  async bump() {
    return true;
  },
});
const setSettings = (value: unknown) =>
  items.set(key(FEED_GATE_SETTING_PK, "CURRENT"), {
    pk: FEED_GATE_SETTING_PK,
    sk: "CURRENT",
    value,
  });

beforeEach(() => {
  items = new Map();
  sent = [];
  mailer = async (m) => void sent.push(m);
  deps.db = memoryDb();
  deps.tables = { config: "test-config", auth: "test-auth" };
  deps.sendMail = (m) => mailer(m);
  deps.now = () => NOW;
});
afterEach(() => {
  Object.assign(deps, saved);
  vi.restoreAllMocks();
});

const check = (
  state: Parameters<typeof fakeRunner>[0],
  parity?: Parameters<typeof runFeedCheck>[1]["parity"],
) => runFeedCheck({}, { run: fakeRunner(state).run, now: NOW, parity });

describe("data alarms (US-0.11) with a fake mailer", () => {
  it("an incomplete feed sends one alarm naming the unit and day, and a re-run sends nothing more", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const state = {
      rows: setRow(fullRows(ALL), "nampally", YESTERDAY, "admission", 0),
      refreshedAt: REFRESHED,
    };
    const first = await check(state);
    expect(first.outcome).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(RECIPIENTS);
    expect(sent[0]!.subject).toBe(
      "Command Center data alarm (2026-12-07): Incomplete feed",
    );
    expect(sent[0]!.html).toContain(
      "Nampally on 2026-12-06: admission feed has no rows",
    );
    expect((await check(state)).outcome).toBe("already_sent");
    expect(sent).toHaveLength(1);
    const claim = items.get(key(ALARM_PK, "2026-12-07#feed#nampally"));
    expect(claim).toMatchObject({ status: "sent", version: 2 });
    const audit = [...items.values()].filter(
      (i) => i.pk === "OCTA#AUDIT#2026-12-07",
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain("example.test");
  });

  it("sends within the check itself (well inside 5 minutes)", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const t0 = Date.now();
    await check({
      rows: setRow(fullRows(ALL), "hitech", YESTERDAY, "crm", 0),
      refreshedAt: REFRESHED,
    });
    expect(sent).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(5 * 60_000);
  });

  it("a complete day sends nothing", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    expect(
      (await check({ rows: fullRows(ALL), refreshedAt: REFRESHED })).outcome,
    ).toBe("clear");
    expect(sent).toHaveLength(0);
  });

  it("a refresh that did not run alarms once, marking every unit", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const r = await check({
      rows: fullRows(ALL, "2026-12-06"),
      refreshedAt: "2026-12-06 04:15:00",
    });
    expect(r.outcome).toBe("sent");
    expect(r.problems.map((p) => p.kind)).toEqual(["refresh"]);
    expect(sent[0]!.html).toContain("did not run on 2026-12-07");
    expect(sent[0]!.html).toContain(
      "Every unit is marked incomplete for 2026-12-06",
    );
  });

  it("a parity gap alarms with the units and fields, aggregates only", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const r = await check(
      { rows: fullRows(ALL), refreshedAt: REFRESHED },
      {
        gaps: 1,
        stale: false,
        from: "2026-11-01",
        to: "2026-11-30",
        differences: [{ unit: "hitech", field: "advised", payor: "All" }],
      },
    );
    expect(r.problems.map((p) => p.kind)).toEqual(["parity"]);
    expect(sent[0]!.html).toContain("1 parity gap(s)");
    expect(sent[0]!.html).toContain("Hitech City advised (All)");
  });

  it("an unreadable feed status alarms too, without the error text", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const r = await check({ rows: [], refreshedAt: REFRESHED, fail: true });
    expect(r.problems.map((p) => p.kind)).toEqual(["unreadable"]);
    expect(sent[0]!.html).not.toContain("10.0.0.1");
  });

  it("with no recipients set (the default) nothing is sent and the gap is logged", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const r = await check({
      rows: setRow(fullRows(ALL), "hitech", YESTERDAY, "opd", 0),
      refreshedAt: REFRESHED,
    });
    expect(r.outcome).toBe("no_recipients");
    expect(sent).toHaveLength(0);
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
      "action_feed_alarm_no_recipients",
    );
  });

  it("an uncertain send is never repeated; a certain failure is retried on the next check", async () => {
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    const state = {
      rows: setRow(fullRows(ALL), "hitech", YESTERDAY, "opd", 0),
      refreshedAt: REFRESHED,
    };
    mailer = async () => {
      throw new MailUnavailableError();
    };
    expect((await check(state)).outcome).toBe("failed");
    mailer = async (m) => void sent.push(m);
    expect((await check(state)).outcome).toBe("sent");
    expect(sent).toHaveLength(1);

    items.clear();
    setSettings({ ...DEFAULT_FEED_GATE_SETTINGS, alarmRecipients: RECIPIENTS });
    mailer = async () => {
      throw new Error("socket closed after DATA");
    };
    expect((await check(state)).outcome).toBe("uncertain");
    mailer = async (m) => void sent.push(m);
    expect((await check(state)).outcome).toBe("already_sent");
    expect(sent).toHaveLength(1);
  });

  it("an invalid setting falls back to the defaults", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    setSettings({
      floorPct: { opd: 500 },
      alarmRecipients: ["not an address"],
    });
    expect(await readFeedGateSettings()).toEqual(DEFAULT_FEED_GATE_SETTINGS);
  });

  it("runFeedAlarm with no evaluation and no runner reports it as unreadable", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const r = await runFeedAlarm({
      evaluation: null,
      unreadableReason: "cc_ai is not configured",
      settings: DEFAULT_FEED_GATE_SETTINGS,
    });
    expect(r).toMatchObject({
      outcome: "no_recipients",
      problems: [{ kind: "unreadable" }],
    });
  });
});
