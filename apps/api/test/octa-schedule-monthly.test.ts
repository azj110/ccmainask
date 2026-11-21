import { describe, expect, it } from "vitest";
import {
  reportDue,
  ScheduleSchema,
  type Report,
} from "../src/octa/platform/scheduler.js";

const base = { hour: 7, recipients: ["owner@care.test"] };
const report = (schedule: Report["schedule"], lastSentDate?: string) =>
  ({
    id: "r1",
    ownerUserId: "u1",
    name: "Monthly",
    unitKey: "hitech",
    shared: false,
    definition: {},
    schedule,
    lastSentDate,
  }) as Report;
// 07:30 IST on the given date.
const at = (date: string) => new Date(`${date}T02:00:00Z`);

describe("monthly saved-report schedule", () => {
  it("accepts monthly with a day of month 1-28 and requires it", () => {
    expect(
      ScheduleSchema.safeParse({ ...base, cadence: "monthly", dayOfMonth: 5 })
        .success,
    ).toBe(true);
    expect(
      ScheduleSchema.safeParse({ ...base, cadence: "monthly" }).success,
    ).toBe(false);
    for (const dayOfMonth of [0, 29, 31, 2.5])
      expect(
        ScheduleSchema.safeParse({ ...base, cadence: "monthly", dayOfMonth })
          .success,
      ).toBe(false);
  });
  it("keeps daily and weekly as before", () => {
    expect(
      ScheduleSchema.safeParse({ ...base, cadence: "daily" }).success,
    ).toBe(true);
    expect(
      ScheduleSchema.safeParse({ ...base, cadence: "weekly" }).success,
    ).toBe(false);
    expect(
      ScheduleSchema.safeParse({ ...base, cadence: "weekly", weekday: 1 })
        .success,
    ).toBe(true);
  });
  it("is due only on its day of the month, at or after its hour, once", () => {
    const s = ScheduleSchema.parse({
      ...base,
      cadence: "monthly",
      dayOfMonth: 5,
    });
    expect(reportDue(report(s), at("2026-11-05"))).toBe(true);
    expect(reportDue(report(s), at("2026-11-06"))).toBe(false);
    expect(reportDue(report(s), at("2026-12-05"))).toBe(true);
    // 06:30 IST is before the 07:00 slot.
    expect(reportDue(report(s), new Date("2026-11-05T01:00:00Z"))).toBe(false);
    expect(reportDue(report(s, "2026-11-05"), at("2026-11-05"))).toBe(false);
    // IST date, not UTC: 23:00 UTC on the 4th is the 5th in India.
    expect(reportDue(report(s), new Date("2026-11-04T23:00:00Z"))).toBe(false);
    expect(
      reportDue(report({ ...s, hour: 4 }), new Date("2026-11-04T23:00:00Z")),
    ).toBe(true);
  });
});
