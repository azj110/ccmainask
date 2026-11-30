// Phase 2 contract: the trigger schema accepts every combination the owner asked for and refuses
// what it must (docs/whatsapp/PRD-phase2.md, owner request 2026-11-30).
import { describe, expect, it } from "vitest";
import {
  defaultTrgHooks,
  trgHooks,
} from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import {
  DEFAULTS,
  KPIS,
  LEVELS,
  TriggerBody,
} from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";

describe("trigger schema", () => {
  it("accepts the three owner examples and fills defaults", () => {
    for (const [name, body] of Object.entries(SAMPLES)) {
      const r = TriggerBody.safeParse(body);
      expect(r.success, name + JSON.stringify(r.error?.issues)).toBe(true);
    }
    const q = TriggerBody.parse(SAMPLES.quarterFall);
    expect(q.persistence).toEqual({ kind: "now" });
    expect(q.limits.cooldownHours).toBe(24);
    expect(q.minBase).toBeNull();
    const c = q.conditions.items[0] as { filters: unknown; form: string };
    expect(c.filters).toEqual({
      specialtyGroup: "All",
      payor: "All",
      basis: "op",
    });
    expect(c.form).toBe("pct");
  });
  it("covers every level and every KPI the plan lists", () => {
    expect(LEVELS).toEqual([
      "group",
      "cluster",
      "unit",
      "department",
      "doctor",
    ]);
    expect(KPIS).toHaveLength(18);
    for (const level of LEVELS)
      expect(
        TriggerBody.safeParse({
          ...SAMPLES.quarterFall,
          scope: { level, ids: "all" },
        }).success,
        level,
      ).toBe(true);
  });
  it("supports quarter, month, week, last year and custom comparisons", () => {
    const cond = (period: unknown, compare: unknown) => ({
      ...SAMPLES.quarterFall,
      conditions: {
        join: "and",
        items: [
          {
            id: "c1",
            kpi: "advip",
            period,
            compare,
            operator: { op: "changed_by", amount: 3, unit: "points" },
          },
        ],
      },
    });
    for (const [period, compare] of [
      [{ kind: "quarter_to_date" }, { kind: "period", which: "previous" }],
      [{ kind: "last_quarter" }, { kind: "period", which: "previous" }],
      [{ kind: "month_to_date" }, { kind: "period", which: "previous" }],
      [{ kind: "last_month" }, { kind: "period", which: "same_last_year" }],
      [{ kind: "week_to_date" }, { kind: "period", which: "previous" }],
      [
        { kind: "custom", from: "2026-10-01", to: "2026-10-31" },
        { kind: "custom_period", from: "2026-09-01", to: "2026-09-30" },
      ],
    ])
      expect(TriggerBody.safeParse(cond(period, compare)).success).toBe(true);
  });
  it("refuses unknown fields, bad times and empty actions", () => {
    expect(
      TriggerBody.safeParse({ ...SAMPLES.quarterFall, patientName: "x" })
        .success,
    ).toBe(false);
    expect(
      TriggerBody.safeParse({
        ...SAMPLES.quarterFall,
        when: { kind: "daily", time: "25:00" },
      }).success,
    ).toBe(false);
    expect(
      TriggerBody.safeParse({ ...SAMPLES.quarterFall, actions: [] }).success,
    ).toBe(false);
    expect(
      TriggerBody.safeParse({
        ...SAMPLES.quarterFall,
        actions: [
          {
            kind: "whatsapp",
            templateId: "t_1",
            fields: { unit: "patient_name" },
          },
        ],
      }).success,
    ).toBe(false);
  });
  it("gives a parsed active version for the lanes", () => {
    const v = activeVersion(SAMPLES.doctorMonth);
    expect(v.scope).toMatchObject({
      level: "doctor",
      units: ["hitech"],
      mode: "each",
      message: "one_list",
    });
    expect(v.status).toBe("active");
  });
});

describe("contract defaults", () => {
  it("keeps the owner's defaults", () => {
    expect(DEFAULTS.minBase.unit).toBe(20);
    expect(DEFAULTS.minBase.doctor).toBe(10);
    expect(DEFAULTS.quietHours).toEqual({ from: "21:00", to: "08:00" });
    expect(DEFAULTS.dailyCapPerPerson).toBe(10);
    expect(DEFAULTS.escalationHours).toBe(4);
    expect(DEFAULTS.tickMinutes).toBe(15);
  });
  it("fires nothing until a lane installs itself", async () => {
    const d = defaultTrgHooks();
    expect(await d.triggers.active()).toEqual([]);
    expect(
      await d.actions.act(activeVersion(SAMPLES.quarterFall), {} as never, {}),
    ).toEqual({ messages: 0, alerts: 0, held: 0 });
    expect(typeof trgHooks.engine.evaluate).toBe("function");
  });
  it("keeps every key under the WhatsApp prefix", () => {
    for (const k of [
      TRG_KEYS.trigger("x"),
      TRG_KEYS.triggers,
      TRG_KEYS.state("x"),
      TRG_KEYS.runs("2026-11-30"),
      TRG_KEYS.alerts("hitech"),
      TRG_KEYS.personDay("u", "2026-11-30"),
    ])
      expect(k.startsWith("OCTA#WA#")).toBe(true);
  });
});
