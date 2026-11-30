// Lane trg-lifecycle: the plain-English summary the builder shows (POST /triggers/validate).
import { describe, expect, it } from "vitest";
import { summariseTrigger } from "../src/octa/whatsapp/triggers/lifecycle-summary.js";
import { TriggerBody } from "../src/octa/whatsapp/triggers/schema.js";
import { doctorMonth, quarterFall, specialtyCombined } from "./trg-fixtures.js";

const say = (raw: object, templates: Record<string, string> = {}) =>
  summariseTrigger(TriggerBody.parse(raw), { templates });

describe("summariseTrigger", () => {
  it("quarterFall reads as the owner wrote it", () => {
    expect(say(quarterFall, { t_0123456789abcdef: "unit_alert" })).toEqual([
      "After each data refresh, for each hospital: Advised → IP this quarter so far fell by 5 points or more vs the same days last quarter.",
      "Sends WhatsApp template unit_alert, and an email only if WhatsApp is refused or fails, to the unit head; escalates to the cluster head after 4 hours.",
      "High priority. Skips a hospital whose base is under 20. Won't fire again for the same hospital within 24 hours, and only after it has cleared. Follows quiet hours.",
    ]);
  });

  it("doctorMonth: OR, a hospital filter, and one message listing all matches", () => {
    expect(say(doctorMonth)).toEqual([
      "Every day at 09:00 IST, for each doctor at Hitech City: Advised → IP this month so far changed by 10 points or more (up or down) vs the same days last month, or Admission advice % this month so far changed by 10 points or more (up or down) vs the same days last month.",
      "Sends WhatsApp template t_0123456789abcdef to the unit head, as one message listing every match.",
      "Normal priority. Skips a doctor whose base is under 10. Won't fire again for the same doctor within 24 hours, and only after it has cleared. Follows quiet hours.",
    ]);
  });

  it("specialtyCombined: groups, bands, counts, combined scopes, repeats", () => {
    expect(say(specialtyCombined)).toEqual([
      "On the first working day of each month at 10:00 IST, for Cardiology at Hitech City + Banjara Hills combined: Compliance % last month is below target, and (Advised → IP last month entered the Off track band, or Admitted last month fell by 10% or more vs the same period last year), on 2 runs in a row.",
      "Sends report r_cardiology by email (Excel) to the department's SLM / HCO and user ceo.",
      "Low priority. Skips a specialty whose base is under 20. Won't fire again for the same specialty within 168 hours, and repeats every 30 days while it stays true. Follows quiet hours.",
    ]);
  });

  it("covers the other WHENs, periods and operators in plain words", () => {
    const base = structuredClone(quarterFall) as Record<string, unknown>;
    const c = (base.conditions as { items: Record<string, unknown>[] })
      .items[0]!;
    c.kpi = "compliance";
    c.period = { kind: "rolling", days: 14 };
    c.compare = { kind: "none" };
    c.operator = { op: "between", low: 60, high: 80 };
    base.when = { kind: "weekly", time: "08:30", days: [1, 4] };
    base.scope = { level: "cluster", ids: ["hyderabad"] };
    base.limits = { quietHours: "ignore", activeFrom: "2026-12-01" };
    base.minBase = 50;
    const s = say(base, { t_0123456789abcdef: "unit_alert" });
    expect(s[0]).toBe(
      "Every Monday and Thursday at 08:30 IST, for Hyderabad: Compliance % the last 14 days is between 60% and 80%.",
    );
    expect(s[2]).toBe(
      "High priority. Skips a cluster whose base is under 50. Won't fire again for the same cluster within 24 hours, and only after it has cleared. Sends even in quiet hours. Active from 2026-12-01.",
    );
    base.when = { kind: "system", event: "message_failed" };
    expect(say(base)[0]).toMatch(/^When a WhatsApp message fails, /);
    base.when = { kind: "once", at: "2026-12-01T03:30:00Z" };
    expect(say(base)[0]).toMatch(/^Once on 2026-12-01 at 09:00 IST, /);
    base.when = { kind: "monthly", day: 5, time: "07:00" };
    expect(say(base)[0]).toMatch(/^On day 5 of each month at 07:00 IST, /);
    base.when = { kind: "every_hours", hours: 6 };
    expect(say(base)[0]).toMatch(/^Every 6 hours, /);
    base.scope = { level: "group", ids: "all" };
    c.operator = { op: "no_data" };
    expect(say(base)[0]).toBe(
      "Every 6 hours, for the group: Compliance % the last 14 days has no data.",
    );
  });
});
