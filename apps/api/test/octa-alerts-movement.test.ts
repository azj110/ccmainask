import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
  type MetricValue,
  type MetricsUnit,
} from "../src/octa/data/engine.js";
import {
  ALERTS_PK,
  assessMovement,
  lastClosedWeek,
  MOVEMENT_BOUNDS,
  MOVEMENT_DEFAULTS,
  movementSettings,
  previewAlert,
  runAlerts,
  type Week,
} from "../src/octa/platform/alerts.js";
import { deliver, runScheduledWork } from "../src/octa/platform/scheduler.js";
import { deps, type Item } from "../src/octa/platform/store.js";

const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const LAST_WEEK = "2026-11-01";
const who = { metric: "Compliance", unit: "Hitech" };
const history = (
  values: number[],
  denominator = 500,
  from = LAST_WEEK,
): Week[] =>
  values.map((value, i) => ({
    week: addDays(from, -7 * (i + 1)),
    value,
    status: "available",
    denominator,
  }));
const STEADY = [80, 81, 79, 80, 82, 78, 80, 81, 79, 80, 81, 79];
const week = (
  value: unknown,
  denominator = 500,
  status = "available",
): Week => ({
  week: LAST_WEEK,
  value,
  status,
  denominator,
});
const judge = (current: Week, past: Week[], over = {}) =>
  assessMovement(who, current, past, { ...MOVEMENT_DEFAULTS, ...over });

describe("what counts as unusual", () => {
  it("fires in either direction and says why in plain words", () => {
    const fell = judge(week(70), history(STEADY));
    expect(fell).toMatchObject({ outcome: "unusual", direction: "fell" });
    expect(fell.line).toBe(
      "Compliance fell 10 points against its usual 12-week range: 70% at Hitech for the week of 26 Oct 2026 to 1 Nov 2026, against a usual 80% (range 74.6% to 85.4%).",
    );
    const rose = judge(week(91), history(STEADY));
    expect(rose).toMatchObject({ outcome: "unusual", direction: "rose" });
    expect(rose.line).toContain("rose 11 points");
  });
  it("calls ordinary wobble noise", () => {
    expect(judge(week(82), history(STEADY))).toMatchObject({
      outcome: "noise",
      usual: 80,
    });
  });
  it("never reacts to a level: a steady low figure stays silent", () => {
    const low = [40, 41, 39, 40, 41, 39, 40, 40, 41, 39, 40, 41];
    expect(judge(week(40), history(low)).outcome).toBe("noise");
  });
  it("needs a move as big as the Admin's smallest, even on a flat series", () => {
    const flat = Array.from({ length: 12 }, () => 99);
    expect(judge(week(97), history(flat)).outcome).toBe("noise");
    expect(judge(week(95), history(flat)).outcome).toBe("unusual");
  });
  it("keeps one odd week from widening the range or firing on a return to normal", () => {
    const odd = [80, 81, 79, 80, 40, 80, 81, 79, 80, 81, 79, 80];
    expect(judge(week(70), history(odd)).outcome).toBe("unusual");
    expect(judge(week(80), history(odd)).outcome).toBe("noise");
  });
  it("widens for chance when a week has few patients", () => {
    const usual = Array.from({ length: 12 }, (_, i) => 70 + (i % 2));
    expect(judge(week(55, 40), history(usual, 40)).outcome).toBe("noise");
    expect(judge(week(55, 800), history(usual, 800)).outcome).toBe("unusual");
  });
  it("stays inside a sensible false-alarm rate on random weeks, and catches real falls", () => {
    let seed = 42;
    const uniform = () => {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32;
      return seed / 2 ** 32;
    };
    const percent = (p: number, n: number) => {
      let hits = 0;
      for (let i = 0; i < n; i++) if (uniform() < p) hits++;
      return (hits / n) * 100;
    };
    const trial = (p: number, n: number, shift: number) =>
      judge(
        week(percent(p - shift, n), n),
        history(
          Array.from({ length: 12 }, () => percent(p, n)),
          n,
        ),
      ).outcome === "unusual";
    for (const [p, n] of [
      [0.7, 40],
      [0.7, 200],
      [0.08, 1500],
      [0.95, 2000],
    ] as const) {
      let alarms = 0;
      for (let i = 0; i < 1500; i++) if (trial(p, n, 0)) alarms++;
      expect(alarms / 1500).toBeLessThan(0.03);
    }
    let caught = 0;
    for (let i = 0; i < 500; i++) if (trial(0.7, 200, 0.2)) caught++;
    expect(caught / 500).toBeGreaterThan(0.9);
  });
});

describe("what is never compared", () => {
  it("does not alert under 12 usable weeks, and says so", () => {
    const verdict = judge(week(40), history(STEADY.slice(0, 9)));
    expect(verdict).toMatchObject({
      outcome: "not-compared",
      reason: "insufficient-history",
    });
    expect(verdict.line).toContain(
      "insufficient history for trend, 9 of the last 12 complete weeks usable, 10 needed",
    );
    expect(judge(week(40), history(STEADY.slice(0, 10))).outcome).toBe(
      "unusual",
    );
  });
  it("never reads a week with no source as a fall to zero", () => {
    for (const status of ["no-source", "unavailable", "no-data", "pending"]) {
      expect(
        judge(
          { ...week(0, 500, status), reason: "Billing last landed 30 Sep" },
          history(STEADY),
        ),
      ).toMatchObject({ outcome: "not-compared", reason: "not-available" });
      expect(judge(week(null, 500, status), history(STEADY)).outcome).toBe(
        "not-compared",
      );
    }
    expect(
      judge(
        { ...week(0, 500, "no-source"), reason: "Billing last landed 30 Sep" },
        history(STEADY),
      ).line,
    ).toContain("Billing last landed 30 Sep");
  });
  const missing = (count: number, status = "no-source") =>
    history(STEADY).map((w, i) => (i < count ? { ...w, value: 0, status } : w));
  it("does not let a no-source week into the baseline", () => {
    const withGap = judge(week(70), missing(2));
    expect(withGap).toMatchObject({ outcome: "unusual" });
    expect(withGap.outcome === "unusual" && withGap.usual).toBeGreaterThan(79);
    expect(judge(week(80), missing(2)).outcome).toBe("noise");
  });
  it("fires with 2 of the 12 weeks missing and stays quiet with 3", () => {
    expect(judge(week(40), missing(2)).outcome).toBe("unusual");
    const verdict = judge(week(40), missing(3));
    expect(verdict).toMatchObject({
      outcome: "not-compared",
      reason: "insufficient-history",
    });
    expect(verdict.line).toContain(
      "insufficient history for trend, 9 of the last 12 complete weeks usable, 10 needed",
    );
  });
  it("still never compares a no-source week when 10 usable weeks exist", () => {
    expect(judge(week(0, 500, "no-source"), missing(2))).toMatchObject({
      outcome: "not-compared",
      reason: "not-available",
    });
  });
  it("takes the minimum from the Admin", () => {
    expect(judge(week(40), missing(1), { minUsableWeeks: 12 })).toMatchObject({
      reason: "insufficient-history",
    });
    expect(judge(week(40), missing(4), { minUsableWeeks: 8 }).outcome).toBe(
      "unusual",
    );
  });
  it("does not compare a figure that is not a number", () => {
    expect(judge(week({ a: 1 }), history(STEADY)).outcome).toBe("not-compared");
    expect(judge(week(Number.NaN), history(STEADY)).outcome).toBe(
      "not-compared",
    );
  });
  it("does not compare a week with too few patients", () => {
    expect(judge(week(10, 12), history(STEADY))).toMatchObject({
      reason: "too-few-patients",
    });
  });
  it("treats a thin week as part loaded, in the current week and the baseline", () => {
    expect(judge(week(40, 100), history(STEADY))).toMatchObject({
      reason: "partly-loaded",
    });
    const thin = (count: number) =>
      history(STEADY).map((w, i) =>
        i < count ? { ...w, denominator: 90 } : w,
      );
    expect(judge(week(40), thin(2)).outcome).toBe("unusual");
    expect(judge(week(40), thin(3))).toMatchObject({
      reason: "insufficient-history",
    });
  });
});

describe("settings and windows", () => {
  it("takes Admin values in bounds and keeps defaults otherwise", () => {
    expect(movementSettings(undefined)).toEqual(MOVEMENT_DEFAULTS);
    expect(
      movementSettings({ sensitivity: 4, minMovePoints: 5, lookbackWeeks: 16 }),
    ).toMatchObject({ sensitivity: 4, minMovePoints: 5, lookbackWeeks: 16 });
    expect(MOVEMENT_DEFAULTS.minUsableWeeks).toBe(10);
    expect(movementSettings({ minUsableWeeks: 11 }).minUsableWeeks).toBe(11);
    // Above the lookback it could never be met, which would silence every rule.
    expect(movementSettings({ minUsableWeeks: 20 }).minUsableWeeks).toBe(12);
    expect(
      movementSettings({
        sensitivity: 0,
        lookbackWeeks: 4,
        minUsableWeeks: 3,
        minBase: 1.5,
        minBaseShare: "x",
        settlingWeeks: -1,
      }),
    ).toEqual(MOVEMENT_DEFAULTS);
  });
  it("has one name, default and range for each value, on Settings and here", () => {
    const app = readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    );
    const block = /const MOVEMENT_FIELDS = (\[[\s\S]*?\n\]);/.exec(app)![1]!;
    const fields = new Function(`return ${block}`)() as [
      string,
      string,
      number,
      number,
      number,
    ][];
    expect(fields.map(([key]) => key).sort()).toEqual(
      Object.keys(MOVEMENT_DEFAULTS).sort(),
    );
    for (const [key, , def, min, max] of fields) {
      const name = key as keyof typeof MOVEMENT_DEFAULTS;
      expect([key, def]).toEqual([key, MOVEMENT_DEFAULTS[name]]);
      expect([key, min, max]).toEqual([key, ...MOVEMENT_BOUNDS[name]]);
    }
  });
  it("closes a week only when its Sunday is final, at 06:00 IST on Monday", () => {
    const ist = (s: string) => new Date(`${s}:00+05:30`);
    expect(lastClosedWeek(ist("2026-11-02T05:59"))).toBe("2026-10-25");
    expect(lastClosedWeek(ist("2026-11-02T06:00"))).toBe("2026-11-01");
    expect(lastClosedWeek(ist("2026-11-07T16:00"))).toBe("2026-11-01");
    expect(lastClosedWeek(ist("2026-11-08T23:00"))).toBe("2026-11-01");
  });
});

describe("the read path", () => {
  it("answers all three rates from the smallest loader read", async () => {
    const source = vi.fn(async (sql: string) => {
      if (sql.includes("care.opvisit"))
        return [
          {
            unit_key: "hitech",
            period_id: 0,
            billed: 200,
            conversion_billed: 200,
            // Billed rows with a capture on the recon key (owner decision 2026-12-01).
            matched: 170,
            conversion_matched: 170,
            headline_op_rows: 200,
            headline_billed: 200,
            op_unknown: 0,
            op_feed_rows: 200,
          },
        ];
      if (sql.includes("opd_captured_ultimate"))
        return [
          {
            unit_key: "hitech",
            period_id: 0,
            kind: "report",
            lead_feed_rows: 180,
            captured: 180,
            lead_captured: 150,
            advised: 30,
            admitted: 12,
          },
        ];
      return [{ unit_key: "hitech", headline_label_mapped: 1 }];
    });
    const { units, failed } = await createMetricsLoader(source)(
      {
        from: "2026-10-26",
        to: LAST_WEEK,
        unitKeys: ["hitech"],
        payor: "All",
        casemix: "All",
        base: "advised",
      },
      false,
      "leads",
    );
    expect(failed).toEqual([]);
    const statements = source.mock.calls.map(([sql]) => sql);
    expect(statements.some((s) => s.includes("care.master"))).toBe(false);
    expect(
      statements.some((s) =>
        s.includes(
          "admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t WHERE",
        ),
      ),
    ).toBe(false);
    const { U4, U5, U1 } = units[0]!.metrics;
    // Compliance: matched over OPD billed (170 / 200), not the 180 captures.
    expect(U4).toMatchObject({
      value: 85,
      status: "available",
      numerator: 170,
      denominator: 200,
    });
    // K09 Advised % on the advised base: advised over OPD captured (30 / 180).
    expect(U5).toMatchObject({
      value: 16.67,
      status: "available",
      numerator: 30,
      denominator: 180,
    });
    expect(U1).toMatchObject({
      value: 40,
      status: "available",
      denominator: 30,
    });
  });
});

describe("scheduled alerts", () => {
  /** Monday 07:00 IST: last week has just closed. */
  const monday = new Date("2026-11-02T07:00:00+05:30");
  const later = (weeks: number) =>
    new Date(monday.getTime() + weeks * 7 * 86_400_000);
  const original = { ...deps };
  let rows: Map<string, Item>;
  let mail: { to: string[]; subject: string; html: string }[];
  const put = (item: Item) => rows.set(item.pk + "|" + item.sk, item);
  const rate = (value: number | null, status = "available"): MetricValue => ({
    value,
    status,
    denominator: 500,
  });
  /** Week ending 'to': a small wobble around 80, or whatever the test says for that week and unit. */
  const reader = (
    pick: (
      unitKey: string,
      to: string,
    ) => Partial<Record<string, MetricValue>> = () => ({}),
  ) =>
    vi.fn(async (f: DataFilter) => ({
      units: f.unitKeys.map(
        (key): MetricsUnit => ({
          key,
          label: key,
          facts: {},
          metrics: {
            U4: rate(80 + ((Date.parse(f.to) / 86_400_000 / 7) % 2)),
            U5: rate(9 + ((Date.parse(f.to) / 86_400_000 / 7) % 2)),
            U1: rate(60 + ((Date.parse(f.to) / 86_400_000 / 7) % 2)),
            ...pick(key, f.to),
          } as Record<string, MetricValue>,
        }),
      ),
    }));
  const fallsIn = (when: string, value = 50) =>
    reader((_, to) => (to === when ? { U4: rate(value) } : {}));
  const rule = (over: Record<string, unknown> = {}) => ({
    compliance: {
      dir: "below",
      thr: 90,
      userId: "owner",
      on: true,
      ...over,
    },
    stale: { dir: "above", thr: 1, userId: "owner", on: true },
  });
  const seed = (
    value: unknown,
    approved = true,
    targets: Record<string, number> = { COMPLIANCE_TARGET: 0.95 },
  ) => {
    put({
      pk: "OCTA#SETTING#octaExceptions",
      sk: "CURRENT",
      value,
      version: 1,
    } as Item);
    const at = "2026-03-01T00:00:00.000Z";
    put({
      pk: "OCTA#SETTING#targets",
      sk: "CURRENT",
      value: targets,
      version: 1,
      updatedBy: "admin",
      updatedAt: at,
      ...(approved
        ? { approval: { state: "approved", version: 1, actor: "admin", at } }
        : {}),
    } as Item);
  };
  const switchOn = (since: Date) =>
    put({
      pk: "OCTA#SETTING#automaticEmails",
      sk: "CURRENT",
      version: 1,
      value: { enabled: true, since: since.toISOString() },
    } as Item);
  const audits = (action: string) =>
    [...rows.values()].filter((r) => r.action === action);
  const verdicts = () =>
    [...rows.values()].filter(
      (r) => r.pk === ALERTS_PK && r.sk.startsWith("EVAL#"),
    );
  /** Settled long before these dates: the Aug 2026 units have too little history until December. */
  const SETTLED_UNITS = 5;
  describe("the Settings Test button", () => {
    it("matches the scheduled verdict and leaves the real week's alert to run", async () => {
      seed(rule());
      const read = fallsIn(LAST_WEEK);
      const preview = await previewAlert(
        "compliance",
        monday,
        () => true,
        read,
      );
      expect(preview.weeks).toEqual({ held: 13, needed: 13 });
      const unusual = preview.units.filter((u) => u.outcome === "unusual");
      expect(unusual.length).toBe(SETTLED_UNITS);
      expect(mail).toEqual([]);
      expect(verdicts()).toEqual([]);
      const reads = read.mock.calls.length;
      // A second press reads nothing new, and the real run still judges and sends.
      await previewAlert("compliance", monday, () => true, read);
      expect(read.mock.calls.length).toBe(reads);
      switchOn(new Date("2026-10-01T00:00:00+05:30"));
      const real = await runAlerts(monday, () => true, deliver, read);
      expect(real.sent + real.failures).toBe(unusual.length);
      expect(verdicts().length).toBeGreaterThan(0);
    });
    it("resumes a read that ran out of time, and says how far it got", async () => {
      seed(rule());
      const read = fallsIn(LAST_WEEK);
      let left = 3;
      const first = await previewAlert(
        "compliance",
        monday,
        () => left-- > 0,
        read,
      );
      expect(first.weeks).toEqual({ held: 3, needed: 13 });
      expect(first.units[0]).toMatchObject({
        outcome: "not-compared",
        reason: "not-read-yet",
      });
      expect(first.units[0]!.line).toContain("3 of 13 weeks");
      const second = await previewAlert("compliance", monday, () => true, read);
      expect(second.weeks).toEqual({ held: 13, needed: 13 });
      expect(read.mock.calls.length).toBe(13);
    });
    it("says when the source could not be read", async () => {
      seed(rule());
      const failing = vi.fn(async () => {
        throw new Error("source down");
      });
      const r = await previewAlert("compliance", monday, () => true, failing);
      expect(r.units[0]!.line).toContain("could not be read");
      expect(failing).toHaveBeenCalledTimes(1);
    });
  });
  beforeEach(() => {
    rows = new Map();
    mail = [];
    deps.now = () => monday;
    deps.sendMail = (async (m: (typeof mail)[number]) => {
      mail.push(m);
    }) as never;
    deps.db = {
      ...original.db,
      get: async (_t: string, pk: string, sk: string) =>
        structuredClone(rows.get(pk + "|" + sk)),
      query: async (
        _t: string,
        pk: string,
        opts: { prefix?: string } = {},
      ) => ({
        items: [...rows.values()].filter(
          (r) => r.pk === pk && (!opts.prefix || r.sk.startsWith(opts.prefix)),
        ),
      }),
      transact: async (
        puts: { item: Item; ifNew?: boolean; ifVersion?: number }[],
      ) => {
        for (const p of puts) {
          const prior = rows.get(p.item.pk + "|" + p.item.sk);
          if (p.ifNew && prior) return false;
          if (
            p.ifVersion !== undefined &&
            (prior?.version ?? 0) !== p.ifVersion
          )
            return false;
        }
        for (const p of puts) put(p.item);
        return true;
      },
    } as never;
    put({
      pk: "OCTA#USERS",
      sk: "USER#owner",
      user: {
        role: "cxo",
        displayName: "Synthetic Owner",
        email: "owner@example.test",
      },
      version: 1,
    } as Item);
  });

  it("emails why it fired, aggregates only, once per unit, metric and week", async () => {
    seed(rule());
    const read = fallsIn(LAST_WEEK);
    const first = await runAlerts(monday, () => true, deliver, read);
    expect(first.sent).toBe(SETTLED_UNITS);
    expect(mail[0]).toMatchObject({
      to: ["owner@example.test"],
      subject: "CarePro alert: Compliance at Hitech City",
    });
    expect(mail[0]!.html).toMatch(
      /Compliance fell 30(\.\d)? points against its usual 12-week range: 50% at Hitech/,
    );
    const reads = read.mock.calls.length;
    const again = await runAlerts(
      new Date(monday.getTime() + 3600_000),
      () => true,
      deliver,
      read,
    );
    expect(again.sent).toBe(0);
    expect(mail).toHaveLength(SETTLED_UNITS);
    expect(read.mock.calls.length).toBe(reads);
  });
  it("audits one verdict per rule, unit and week, firing or not", async () => {
    seed(rule());
    const read = fallsIn(LAST_WEEK);
    await runAlerts(monday, () => true, deliver, read);
    await runAlerts(monday, () => true, deliver, read);
    expect(audits("alert.evaluated")).toHaveLength(10);
    expect(verdicts()).toHaveLength(10);
    expect(audits("scheduler.attempt")).toHaveLength(SETTLED_UNITS);
    expect(audits("scheduler.outcome")).toHaveLength(SETTLED_UNITS);
    const detail = audits("alert.evaluated").map(
      (r) => r.detail as { outcome: string; unitKey: string; line: string },
    );
    expect(detail.find((d) => d.unitKey === "hitech")).toMatchObject({
      outcome: "sent",
    });
    expect(detail.find((d) => d.unitKey === "raipur")).toMatchObject({
      outcome: "insufficient-history",
    });
    expect(detail.find((d) => d.unitKey === "raipur")!.line).toContain(
      "insufficient history for trend",
    );
  });
  it("ignores the old direction and threshold on a saved rule", async () => {
    seed(rule({ dir: "above", thr: 1000 }));
    expect(
      (await runAlerts(monday, () => true, deliver, fallsIn(LAST_WEEK))).sent,
    ).toBe(SETTLED_UNITS);
    rows.clear();
    mail = [];
    put({
      pk: "OCTA#USERS",
      sk: "USER#owner",
      user: { role: "cxo", displayName: "O", email: "owner@example.test" },
      version: 1,
    } as Item);
    seed(rule({ dir: "below", thr: 99 }));
    const steady = await runAlerts(monday, () => true, deliver, reader());
    expect(steady.sent).toBe(0);
    expect(steady.noise).toBe(SETTLED_UNITS);
  });
  it("alerts on a rise as well as a fall", async () => {
    seed(rule());
    const r = await runAlerts(
      monday,
      () => true,
      deliver,
      fallsIn(LAST_WEEK, 97),
    );
    expect(r.sent).toBe(SETTLED_UNITS);
    expect(mail[0]!.html).toContain("rose");
  });
  it("never reads today or an unfinished week", async () => {
    seed(rule());
    const read = reader();
    await runAlerts(
      new Date("2026-11-04T15:00:00+05:30"),
      () => true,
      deliver,
      read,
    );
    const ends = read.mock.calls.map(([f]) => f.to);
    expect(ends.every((to) => to <= LAST_WEEK)).toBe(true);
    expect(read.mock.calls.every(([f]) => f.from === addDays(f.to, -6))).toBe(
      true,
    );
    expect(ends).toContain(LAST_WEEK);
    expect(new Set(ends).size).toBe(ends.length);
    expect(ends.length).toBe(13);
  });
  it("does not repeat while a move continues, and alerts again on a new one", async () => {
    seed(rule());
    const read = reader((_, to) =>
      [LAST_WEEK, "2026-11-08", "2026-11-22"].includes(to)
        ? { U4: rate(50) }
        : {},
    );
    const run = (weeks: number) =>
      runAlerts(later(weeks), () => true, deliver, read);
    expect((await run(0)).sent).toBe(SETTLED_UNITS);
    const second = await run(1);
    expect(second.sent).toBe(0);
    expect(second.continuing).toBe(SETTLED_UNITS);
    expect((await run(2)).sent).toBe(0);
    expect((await run(3)).sent).toBe(SETTLED_UNITS);
  });
  it("sends for the opposite direction straight after a fall", async () => {
    seed(rule());
    const read = reader((_, to) =>
      to === LAST_WEEK
        ? { U4: rate(50) }
        : to === "2026-11-08"
          ? { U4: rate(99) }
          : {},
    );
    await runAlerts(monday, () => true, deliver, read);
    expect((await runAlerts(later(1), () => true, deliver, read)).sent).toBe(
      SETTLED_UNITS,
    );
  });
  it("sends nothing for a week with no source, whatever it holds", async () => {
    seed(rule());
    const read = reader((_, to) =>
      to === LAST_WEEK
        ? {
            U4: {
              value: 0,
              status: "no-source",
              reason: "Billing last landed 2026-09-30",
            },
          }
        : {},
    );
    const r = await runAlerts(monday, () => true, deliver, read);
    expect(r.sent).toBe(0);
    expect(mail).toEqual([]);
    expect(r.notCompared).toBe(10);
    expect(
      audits("alert.evaluated").some((a) =>
        (a.detail as { line: string }).line.includes(
          "Billing last landed 2026-09-30",
        ),
      ),
    ).toBe(true);
  });
  it("fires for a unit with 2 no-source weeks in its history, not with 3", async () => {
    const gaps = (count: number) =>
      reader((_, to) => {
        const age = (Date.parse(LAST_WEEK) - Date.parse(to)) / (7 * 86_400_000);
        if (to === LAST_WEEK) return { U4: rate(50) };
        return age <= count
          ? { U4: { value: 0, status: "no-source", reason: "No source" } }
          : {};
      });
    seed(rule());
    const two = await runAlerts(monday, () => true, deliver, gaps(2));
    expect(two.sent).toBe(SETTLED_UNITS);
    expect(mail[0]!.html).toMatch(/fell 3\d(\.\d)? points/);
    rows.clear();
    mail = [];
    put({
      pk: "OCTA#USERS",
      sk: "USER#owner",
      user: { role: "cxo", displayName: "O", email: "owner@example.test" },
      version: 1,
    } as Item);
    seed(rule());
    const three = await runAlerts(monday, () => true, deliver, gaps(3));
    expect(three.sent).toBe(0);
    expect(three.notCompared).toBe(10);
    expect(mail).toEqual([]);
  });
  it("reads the Admin's minimum from the saved settings", async () => {
    seed({ ...rule(), movement: { minUsableWeeks: 12 } });
    const read = reader((_, to) =>
      to === LAST_WEEK
        ? { U4: rate(50) }
        : to === "2026-10-18"
          ? { U4: { value: null, status: "no-source" } }
          : {},
    );
    const r = await runAlerts(monday, () => true, deliver, read);
    expect(r.sent).toBe(0);
    expect(r.notCompared).toBe(10);
  });
  it("keeps a unit whose feed started in August quiet, with the reason, until 10 settled weeks exist", async () => {
    seed(rule());
    const subjects = () => mail.map((m) => m.subject).join();
    const first = await runAlerts(
      monday,
      () => true,
      deliver,
      fallsIn(LAST_WEEK),
    );
    expect(first.notCompared).toBe(10 - SETTLED_UNITS);
    expect(subjects()).not.toMatch(/Raipur|Indore/);
    // Raipur's feed began on 21 Aug. With 4 settling weeks its first usable week ends 27 Sep, and the
    // tenth ends 29 Nov, so the week ending 6 Dec is the first it can be judged on. Indore's come a week sooner.
    mail = [];
    await runAlerts(
      new Date("2026-11-30T07:00:00+05:30"),
      () => true,
      deliver,
      fallsIn("2026-11-29"),
    );
    expect(subjects()).toMatch(/Indore/);
    expect(subjects()).not.toMatch(/Raipur/);
    mail = [];
    await runAlerts(
      new Date("2026-12-07T07:00:00+05:30"),
      () => true,
      deliver,
      fallsIn("2026-12-06"),
    );
    expect(subjects()).toMatch(/Raipur/);
  });
  it("treats a part-loaded week as not comparable at a unit level", async () => {
    seed(rule());
    const r = await runAlerts(
      monday,
      () => true,
      deliver,
      reader((_, to) =>
        to === LAST_WEEK ? { U4: { ...rate(20), denominator: 100 } } : {},
      ),
    );
    expect(r.sent).toBe(0);
    expect(
      audits("alert.evaluated").some(
        (a) => (a.detail as { outcome: string }).outcome === "partly-loaded",
      ),
    ).toBe(true);
  });
  it("judges Advised to IP only on a matured cohort, so a young week never fires", async () => {
    seed({ advip: { userId: "owner", on: true } }, true, {
      ADVISED_TO_IP_TARGET: 0.8,
    });
    const young = reader((_, to) =>
      to > "2026-10-04" ? { U1: rate(35) } : {},
    );
    const quiet = await runAlerts(monday, () => true, deliver, young);
    expect(quiet.sent).toBe(0);
    expect(verdicts().every((v) => v.sk.startsWith("EVAL#2026-10-04#"))).toBe(
      true,
    );
    rows.clear();
    put({
      pk: "OCTA#USERS",
      sk: "USER#owner",
      user: { role: "cxo", displayName: "O", email: "owner@example.test" },
      version: 1,
    } as Item);
    seed({ advip: { userId: "owner", on: true } }, true, {
      ADVISED_TO_IP_TARGET: 0.8,
    });
    const old = reader((_, to) =>
      to === "2026-10-04" ? { U1: rate(35) } : {},
    );
    const r = await runAlerts(monday, () => true, deliver, old);
    expect(r.sent).toBeGreaterThan(0);
    expect(mail[0]!.html).toContain("week of 28 Sep 2026 to 4 Oct 2026");
  });
  it("reads the Admin's sensitivity from the saved settings", async () => {
    seed({ ...rule(), movement: { sensitivity: 10, minMovePoints: 50 } });
    const r = await runAlerts(monday, () => true, deliver, fallsIn(LAST_WEEK));
    expect(r.sent).toBe(0);
    expect(r.noise).toBe(SETTLED_UNITS);
  });

  describe("automatic-email switch", () => {
    it("sends nothing and reads nothing while the switch is off", async () => {
      seed(rule());
      const result = await runScheduledWork(monday);
      expect(result).toMatchObject({ switchedOff: true, alerts: 0 });
      expect(mail).toEqual([]);
      expect(audits("scheduler.skipped")).toEqual([]);
    });
    it("skips, with an audit, a week that closed before the switch-on, and sends the next", async () => {
      seed(rule());
      switchOn(new Date("2026-11-04T10:00:00+05:30"));
      const read = fallsIn(LAST_WEEK);
      const run = new Date("2026-11-04T11:00:00+05:30");
      const first = await runAlerts(run, () => true, deliver, read);
      expect(first).toMatchObject({ sent: 0, skipped: SETTLED_UNITS });
      expect(mail).toEqual([]);
      expect(audits("scheduler.skipped")).toHaveLength(SETTLED_UNITS);
      expect((await runAlerts(run, () => true, deliver, read)).skipped).toBe(0);
      expect(audits("scheduler.skipped")).toHaveLength(SETTLED_UNITS);
      const next = fallsIn("2026-11-08");
      const second = await runAlerts(later(1), () => true, deliver, next);
      expect(second).toMatchObject({ sent: SETTLED_UNITS, skipped: 0 });
    });
    it("counts the switch-on's own IST day as before, however early", async () => {
      seed(rule());
      switchOn(new Date("2026-11-02T00:30:00+05:30"));
      const r = await runAlerts(
        monday,
        () => true,
        deliver,
        fallsIn(LAST_WEEK),
      );
      expect(r).toMatchObject({ sent: 0, skipped: SETTLED_UNITS });
    });
    it("still sends a week that fell due after the switch-on", async () => {
      seed(rule());
      switchOn(new Date("2026-11-01T22:00:00+05:30"));
      const r = await runAlerts(
        monday,
        () => true,
        deliver,
        fallsIn(LAST_WEEK),
      );
      expect(r).toMatchObject({ sent: SETTLED_UNITS, skipped: 0 });
    });
    it("alerts on a move still running at the first week after a skip: it starts fresh", async () => {
      seed(rule());
      switchOn(new Date("2026-11-04T10:00:00+05:30"));
      const read = reader((_, to) =>
        to === LAST_WEEK || to === "2026-11-08" ? { U4: rate(50) } : {},
      );
      await runAlerts(
        new Date("2026-11-04T11:00:00+05:30"),
        () => true,
        deliver,
        read,
      );
      const second = await runAlerts(later(1), () => true, deliver, read);
      expect(second).toMatchObject({ sent: SETTLED_UNITS, continuing: 0 });
    });
  });

  describe("reads and budget", () => {
    it("reads each unit once, Banjara with COPC, and alerts no separate COPC", async () => {
      seed(rule());
      const read = fallsIn(LAST_WEEK);
      await runAlerts(monday, () => true, deliver, read);
      for (const [f] of read.mock.calls) {
        expect(f.unitKeys).toEqual(expect.arrayContaining(["banjara", "copc"]));
        expect(f).toMatchObject({
          payor: "All",
          casemix: "All",
          base: "advised",
        });
      }
      expect(mail.some((m) => /copc/i.test(m.subject))).toBe(false);
      expect(verdicts().some((v) => v.sk.includes("#copc#"))).toBe(false);
    });
    it("costs 13 reads to start, then one new read a week", async () => {
      seed(rule());
      const read = reader();
      await runAlerts(monday, () => true, deliver, read);
      expect(read).toHaveBeenCalledTimes(13);
      read.mockClear();
      await runAlerts(later(1), () => true, deliver, read);
      expect(read.mock.calls.map(([f]) => f.to)).toContain("2026-11-08");
      expect(read.mock.calls.length).toBe(1);
    });
    it("resumes where it stopped when the job runs out of time", async () => {
      seed(rule());
      const read = fallsIn(LAST_WEEK);
      let left = 4;
      const first = await runAlerts(monday, () => left-- > 0, deliver, read);
      expect(first.sent).toBe(0);
      expect(first.deferred).toBe(10);
      expect(read).toHaveBeenCalledTimes(4);
      expect(mail).toEqual([]);
      const second = await runAlerts(monday, () => true, deliver, read);
      expect(read).toHaveBeenCalledTimes(13);
      expect(second.sent).toBe(SETTLED_UNITS);
    });
    it("fails closed and tries again when a statement failed or the read threw", async () => {
      seed(rule());
      const good = fallsIn(LAST_WEEK);
      const partial = vi.fn(async (f: DataFilter) => ({
        ...(await good(f)),
        failed: ["leads"],
      }));
      const r1 = await runAlerts(monday, () => true, deliver, partial);
      expect(r1).toMatchObject({ sent: 0, failures: 1, deferred: 10 });
      expect(partial).toHaveBeenCalledTimes(1);
      expect(verdicts()).toEqual([]);
      expect(rows.has(`${ALERTS_PK}|WEEK#${LAST_WEEK}`)).toBe(false);
      const thrown = vi.fn(async () => {
        throw new Error("source");
      });
      const r2 = await runAlerts(monday, () => true, deliver, thrown);
      expect(r2).toMatchObject({ sent: 0, failures: 1 });
      expect((await runAlerts(monday, () => true, deliver, good)).sent).toBe(
        SETTLED_UNITS,
      );
    });
    it("does not trust a lead copy that missed its refresh", async () => {
      seed(rule());
      const good = fallsIn(LAST_WEEK);
      const stale = vi.fn(async (f: DataFilter) => ({
        ...(await good(f)),
        leadSource: { stale: true },
      }));
      const r = await runAlerts(monday, () => true, deliver, stale);
      expect(r).toMatchObject({ sent: 0, failures: 1 });
      expect(mail).toEqual([]);
    });
    it("reads a stored gap again once a new week has closed, not before", async () => {
      seed(rule());
      const gapWeek = "2026-10-18";
      let backfilled = false;
      const read = reader((_, to) =>
        to === gapWeek && !backfilled
          ? { U4: { value: null, status: "no-source" } }
          : {},
      );
      await runAlerts(monday, () => true, deliver, read);
      const stored = () =>
        rows.get(`${ALERTS_PK}|WEEK#${gapWeek}`)!.figures as Record<
          string,
          Record<string, { status: string }>
        >;
      expect(stored().hitech!.U4!.status).toBe("no-source");
      read.mockClear();
      backfilled = true;
      await runAlerts(
        new Date(monday.getTime() + 3600_000),
        () => true,
        deliver,
        read,
      );
      expect(read).not.toHaveBeenCalled();
      await runAlerts(later(1), () => true, deliver, read);
      expect(read.mock.calls.map(([f]) => f.to)).toContain(gapWeek);
      expect(stored().hitech!.U4!.status).toBe("available");
    });
  });

  describe("who gets it, and when nothing runs", () => {
    it("stays silent without an approved target, or an unconfigured or off rule", async () => {
      const read = fallsIn(LAST_WEEK);
      expect((await runAlerts(monday, () => true, deliver, read)).sent).toBe(0);
      seed({ stale: rule().stale });
      expect((await runAlerts(monday, () => true, deliver, read)).sent).toBe(0);
      seed(rule({ on: false }));
      expect((await runAlerts(monday, () => true, deliver, read)).sent).toBe(0);
      seed(rule(), false);
      expect((await runAlerts(monday, () => true, deliver, read)).sent).toBe(0);
      expect(read).not.toHaveBeenCalled();
      expect(mail).toEqual([]);
    });
    it("fails closed and names a recipient it cannot resolve, never matching a name", async () => {
      seed(rule({ userId: "gone" }));
      const r = await runAlerts(
        monday,
        () => true,
        deliver,
        fallsIn(LAST_WEEK),
      );
      expect(r.failures).toBe(SETTLED_UNITS);
      expect(mail).toEqual([]);
      const missing = [...rows.values()].flatMap(
        (row) =>
          (row.detail as { missing?: unknown[] } | undefined)?.missing ?? [],
      );
      expect(missing).toContainEqual({
        name: "gone",
        reason: "alert_recipient_not_found",
      });
    });
    it("does not resolve a rule saved with only a display name", async () => {
      seed(rule({ userId: undefined, user: "Synthetic Owner" }));
      const r = await runAlerts(
        monday,
        () => true,
        deliver,
        fallsIn(LAST_WEEK),
      );
      expect(r.sent).toBe(0);
      expect(r.failures).toBe(SETTLED_UNITS);
    });
    it("does not resend after a failed attempt", async () => {
      seed(rule({ userId: "gone" }));
      const read = fallsIn(LAST_WEEK);
      await runAlerts(monday, () => true, deliver, read);
      const again = await runAlerts(monday, () => true, deliver, read);
      expect(again.failures).toBe(0);
    });
  });
});
