// Lane trg-engine, E1: trigger periods in IST, FY quarters, previous / last-year partners, like for like.
import { describe, expect, it } from "vitest";
import {
  addMonths,
  comparedWindow,
  istDay,
  previousPeriod,
  quarterName,
  quarterStart,
  resolvePeriod,
  sameLastYear,
} from "../src/octa/whatsapp/triggers/periods.js";
import type { Period } from "../src/octa/whatsapp/triggers/schema.js";

/** A run at 09:00 IST on an IST day. */
const at = (day: string, time = "09:00") => new Date(`${day}T${time}:00+05:30`);
const span = (w: { from: string; to: string }) => [w.from, w.to];

describe("IST days", () => {
  it("counts the IST day, not the UTC one", () => {
    expect(istDay(new Date("2026-11-30T18:29:00Z"))).toBe("2026-11-30");
    expect(istDay(new Date("2026-11-30T18:30:00Z"))).toBe("2026-12-01");
  });
  it("adds months, clamping and keeping month ends", () => {
    expect(addMonths("2027-03-31", -1)).toBe("2027-02-28");
    expect(addMonths("2028-03-31", -1)).toBe("2028-02-29");
    expect(addMonths("2025-02-28", -12, true)).toBe("2024-02-29");
    expect(addMonths("2024-02-29", -12)).toBe("2023-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2026-11-30", 2)).toBe("2027-01-30");
  });
  it("uses financial-year quarters", () => {
    expect(quarterStart("2026-04-01")).toBe("2026-04-01");
    expect(quarterStart("2026-06-30")).toBe("2026-04-01");
    expect(quarterStart("2026-11-30")).toBe("2026-10-01");
    expect(quarterStart("2027-02-14")).toBe("2027-01-01");
    expect(quarterName("2026-10-01")).toBe("Q3 FY2026-27");
    expect(quarterName("2027-01-01")).toBe("Q4 FY2026-27");
    expect(quarterName("2026-04-01")).toBe("Q1 FY2026-27");
  });
});

describe("each period as of a run", () => {
  const asOf = at("2026-12-01"); // Tuesday
  const cases: [Period, string, string, string][] = [
    [{ kind: "yesterday" }, "2026-11-30", "2026-11-30", "yesterday"],
    [{ kind: "week_to_date" }, "2026-11-30", "2026-11-30", "this week so far"],
    [{ kind: "last_week" }, "2026-11-23", "2026-11-29", "last week"],
    [{ kind: "last_month" }, "2026-11-01", "2026-11-30", "last month"],
    [{ kind: "last_quarter" }, "2026-07-01", "2026-09-30", "last quarter"],
    [{ kind: "rolling", days: 7 }, "2026-11-24", "2026-11-30", "last 7 days"],
    [{ kind: "rolling", days: 1 }, "2026-11-30", "2026-11-30", "last 1 day"],
    [
      { kind: "custom", from: "2026-10-01", to: "2026-10-31" },
      "2026-10-01",
      "2026-10-31",
      "the chosen dates",
    ],
  ];
  for (const [period, from, to, label] of cases)
    it(`${period.kind} ${JSON.stringify(period)}`, () => {
      const w = resolvePeriod(period, asOf);
      expect(span(w)).toEqual([from, to]);
      expect(w.label).toBe(label);
      expect(w.empty).toBe(false);
    });
  it("quarter so far ends yesterday", () => {
    const w = resolvePeriod({ kind: "quarter_to_date" }, asOf);
    expect(span(w)).toEqual(["2026-10-01", "2026-11-30"]);
    expect(w.running).toBe(true);
    expect(w.days).toBe(61);
    expect(w.range).toBe("1 Oct – 30 Nov 2026");
  });
  it("a running period on its first day has no complete day", () => {
    const m = resolvePeriod({ kind: "month_to_date" }, asOf);
    expect(m.empty).toBe(true);
    expect(m.days).toBe(0);
    const w = resolvePeriod({ kind: "week_to_date" }, at("2026-11-30"));
    expect(w.empty).toBe(true);
  });
  it("a custom range reaching today stops at yesterday", () => {
    const w = resolvePeriod(
      { kind: "custom", from: "2026-11-20", to: "2026-12-05" },
      asOf,
    );
    expect(span(w)).toEqual(["2026-11-20", "2026-11-30"]);
    expect(w.running).toBe(true);
  });
  it("last quarter across the year end", () => {
    expect(
      span(resolvePeriod({ kind: "last_quarter" }, at("2027-01-10"))),
    ).toEqual(["2026-10-01", "2026-12-31"]);
    expect(
      span(resolvePeriod({ kind: "last_quarter" }, at("2027-04-02"))),
    ).toEqual(["2027-01-01", "2027-03-31"]);
    expect(
      span(resolvePeriod({ kind: "last_month" }, at("2027-01-01"))),
    ).toEqual(["2026-12-01", "2026-12-31"]);
  });
  it("uses the IST day at a late-evening UTC instant", () => {
    // 19:00 UTC on 30 Nov is 00:30 IST on 1 Dec: yesterday is 30 Nov.
    expect(
      span(
        resolvePeriod({ kind: "yesterday" }, new Date("2026-11-30T19:00:00Z")),
      ),
    ).toEqual(["2026-11-30", "2026-11-30"]);
  });
});

describe("previous period", () => {
  it("month so far vs the same days last month", () => {
    const w = previousPeriod({ kind: "month_to_date" }, at("2026-11-16"));
    expect(span(w)).toEqual(["2026-10-01", "2026-10-15"]);
    expect(w.label).toBe("same days last month");
  });
  it("31 March like for like stops at the end of February", () => {
    // Run on 1 Apr: month so far is empty; run on 31 Mar: 1–30 Mar vs 1–28 Feb.
    const w = previousPeriod({ kind: "month_to_date" }, at("2027-03-31"));
    expect(span(w)).toEqual(["2027-02-01", "2027-02-28"]);
    const leap = previousPeriod({ kind: "month_to_date" }, at("2028-03-31"));
    expect(span(leap)).toEqual(["2028-02-01", "2028-02-29"]);
  });
  it("without like for like, the whole previous period", () => {
    const w = previousPeriod(
      { kind: "month_to_date" },
      at("2026-11-16"),
      false,
    );
    expect(span(w)).toEqual(["2026-10-01", "2026-10-31"]);
    expect(w.label).toBe("last month");
  });
  it("closed periods compare with the one before", () => {
    const asOf = at("2026-12-01");
    expect(span(previousPeriod({ kind: "last_month" }, asOf))).toEqual([
      "2026-10-01",
      "2026-10-31",
    ]);
    expect(span(previousPeriod({ kind: "last_quarter" }, asOf))).toEqual([
      "2026-04-01",
      "2026-06-30",
    ]);
    expect(span(previousPeriod({ kind: "last_week" }, asOf))).toEqual([
      "2026-11-16",
      "2026-11-22",
    ]);
    expect(span(previousPeriod({ kind: "yesterday" }, asOf))).toEqual([
      "2026-11-29",
      "2026-11-29",
    ]);
    expect(span(previousPeriod({ kind: "rolling", days: 7 }, asOf))).toEqual([
      "2026-11-17",
      "2026-11-23",
    ]);
    expect(
      span(
        previousPeriod(
          { kind: "custom", from: "2026-10-01", to: "2026-10-31" },
          asOf,
        ),
      ),
    ).toEqual(["2026-08-31", "2026-09-30"]);
  });
  it("quarter so far vs the same days last quarter", () => {
    const w = previousPeriod({ kind: "quarter_to_date" }, at("2026-12-01"));
    expect(span(w)).toEqual(["2026-07-01", "2026-08-30"]);
    expect(w.days).toBe(61);
    expect(w.label).toBe("same days last quarter");
    // Q4 (Jan–Mar) so far vs Q3 (Oct–Dec), across the year end.
    expect(
      span(previousPeriod({ kind: "quarter_to_date" }, at("2027-02-01"))),
    ).toEqual(["2026-10-01", "2026-10-31"]);
    // Run on 31 Mar: 1 Jan – 30 Mar (89 days) vs the first 89 days of Q3.
    expect(
      span(previousPeriod({ kind: "quarter_to_date" }, at("2027-03-31"))),
    ).toEqual(["2026-10-01", "2026-12-28"]);
    // Run on 1 Apr: a new quarter with no complete day.
    expect(
      resolvePeriod({ kind: "quarter_to_date" }, at("2027-04-01")).empty,
    ).toBe(true);
  });
  it("last quarter before Q1 is the previous financial year's Q4", () => {
    expect(
      span(previousPeriod({ kind: "last_quarter" }, at("2026-07-15"))),
    ).toEqual(["2026-01-01", "2026-03-31"]);
  });
  it("week so far vs the same days last week", () => {
    // Thursday 3 Dec: Mon–Wed vs Mon–Wed.
    expect(
      span(previousPeriod({ kind: "week_to_date" }, at("2026-12-03"))),
    ).toEqual(["2026-11-23", "2026-11-25"]);
  });
});

describe("same period last year", () => {
  it("keeps a whole month whole, leap years included", () => {
    expect(
      span(sameLastYear({ kind: "last_month" }, at("2025-03-05"))),
    ).toEqual(["2024-02-01", "2024-02-29"]);
    expect(
      span(sameLastYear({ kind: "last_month" }, at("2024-03-05"))),
    ).toEqual(["2023-02-01", "2023-02-28"]);
    expect(
      span(sameLastYear({ kind: "last_quarter" }, at("2026-12-01"))),
    ).toEqual(["2025-07-01", "2025-09-30"]);
  });
  it("a running period keeps its days, or takes the whole period", () => {
    const asOf = at("2026-11-16");
    const lfl = sameLastYear({ kind: "month_to_date" }, asOf);
    expect(span(lfl)).toEqual(["2025-11-01", "2025-11-15"]);
    expect(lfl.label).toBe("same days last year");
    expect(span(sameLastYear({ kind: "month_to_date" }, asOf, false))).toEqual([
      "2025-11-01",
      "2025-11-30",
    ]);
    expect(
      span(sameLastYear({ kind: "quarter_to_date" }, asOf, false)),
    ).toEqual(["2025-10-01", "2025-12-31"]);
  });
  it("a single day shifts by a year, 29 Feb to 28 Feb", () => {
    expect(span(sameLastYear({ kind: "yesterday" }, at("2028-03-01")))).toEqual(
      ["2027-02-28", "2027-02-28"],
    );
  });
});

describe("comparedWindow", () => {
  it("returns the partner for period kinds only", () => {
    const asOf = at("2026-12-01");
    expect(
      comparedWindow(
        { kind: "last_month" },
        { kind: "period", which: "previous", likeForLike: true },
        asOf,
      )?.from,
    ).toBe("2026-10-01");
    expect(
      comparedWindow(
        { kind: "last_month" },
        { kind: "custom_period", from: "2025-11-01", to: "2025-11-30" },
        asOf,
      )?.to,
    ).toBe("2025-11-30");
    expect(
      comparedWindow({ kind: "last_month" }, { kind: "target" }, asOf),
    ).toBeNull();
  });
});
