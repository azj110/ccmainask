import { describe, expect, it, vi } from "vitest";
import { docConflictsSql } from "../src/octa/data/cohort.js";
import {
  createMetricsLoader,
  type DataFilter,
  type MetricsUnit,
} from "../src/octa/data/engine.js";
import { billingLine, loadingLines } from "../src/octa/data/freshness.js";
import { latePatch, lateRequests } from "../src/octa/data/late.js";
import {
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
  LIVE_LEADS,
  SUMMARY_LEADS,
  withLeadSource,
} from "../src/octa/data/lead-source.js";
import { buildPayload, poolMetrics } from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

const HITECH = "CARE Hospital Hi-Tech City";
const VIZAG = "CARE Hospital Healthcity-Vizag";
const march: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  base: "op",
  payor: "All",
  casemix: "All",
};
const profile = {
  role: "admin",
  unitKeys: ["hitech", "nampally", "raipur"],
  admin: true,
  patientDetail: false,
} as unknown as Parameters<typeof buildPayload>[2];

const seed = (today = "2026-11-07") => {
  const f = metricFixture(today);
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "RAW A"],
    ["HITECH", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
    ["Vizag", "OP A", "A", "Cardiology", "Dr A", "Raw A", "RAW A"],
    ["Vizag", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
  ]);
  f.insert("opvisit", [
    ["HITECH CITY", "2026-03-10", "1", "OP A", "CASH PATIENT"],
    ["VizagHC", "2026-10-10", "1", "OP A", "CASH PATIENT"],
    ["VizagHC", "2026-10-11", "2", "OP A", "CASH PATIENT"],
  ]);
  f.insert("opd_captured_ultimate", [
    leadRow("hitech", "A", "1", { date: "2026-03-10", converted: 1 }),
    leadRow("vizag_healthcity", "A", "1", { date: "2026-10-10" }),
  ]);
  f.insert("admission_report", [
    [HITECH, "2026-03-10", "OPD", 1, "OP A", "RAW A", "CASH"],
    [VIZAG, "2026-10-10", "OPD", 1, "OP A", "RAW A", "CASH"],
  ]);
  return f;
};
const bill = (
  facility: string,
  date: string,
  sub: string | null,
  dept: string,
  uhid = "1",
) => [facility, date, "OP A", uhid, sub, dept, "CASH", "CASH PATIENT"];
const unitOf = (result: { units: MetricsUnit[] }, key: string) =>
  result.units.find((u) => u.key === key)!;
/** Every unit now has a billing feed, so a test that needs one without takes it away for its run. */
const withoutBillingFeed = async <T>(
  key: string,
  run: () => T | Promise<T>,
) => {
  const def = UNIT_BY_KEY.get(key)!;
  const master = def.master;
  def.master = null;
  try {
    return await run();
  } finally {
    def.master = master;
  }
};

describe("revenue is never a zero the billing feed cannot support", () => {
  it("is no-source when the unit has no billing rows at all", async () => {
    const f = seed();
    try {
      const u = (await createMetricsLoader(f.source)(march)).units[0]!;
      expect(u.metrics.C8).toMatchObject({ value: null, status: "no-source" });
      expect(u.metrics.U9).toMatchObject({ value: null, status: "no-source" });
      expect(u.facts.revenueL).toBeNull();
    } finally {
      f.close();
    }
  });
  // Owner decision 2026-11-19: a feed that reaches part of the window keeps the revenue billed so
  // far, with the gap named as its note, rather than going blank.
  it("keeps revenue billed so far past the last billing date, and names that date", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(HITECH, "2026-03-01 09:00:00", "CT SCAN", "IMAGING"),
        bill(HITECH, "2026-03-20 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(march)).units[0]!;
      for (const id of ["C8", "U9"]) {
        expect(u.metrics[id], id).toMatchObject({
          value: 0,
          status: "available",
        });
        expect(u.metrics[id]!.note, id).toContain("2026-03-20");
      }
      expect(u.facts.revenueL).toBe(0);
    } finally {
      f.close();
    }
  });
  it("keeps revenue billed so far when the feed starts inside the window, and names that date", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(HITECH, "2026-03-15 09:00:00", "CT SCAN", "IMAGING"),
        bill(HITECH, "2026-04-30 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(march)).units[0]!;
      expect(u.metrics.C8).toMatchObject({ value: 0, status: "available" });
      expect(u.metrics.C8!.note).toContain("2026-03-15");
    } finally {
      f.close();
    }
  });
  it("is no-source in a month before the feed starts", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(HITECH, "2026-05-01 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(march)).units[0]!;
      expect(u.metrics.C8).toMatchObject({ value: null, status: "no-source" });
      expect(u.metrics.C8!.reason).toContain("2026-05-01");
    } finally {
      f.close();
    }
  });
  it("is a number, even a real zero, where billing covers the window", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(HITECH, "2026-03-01 09:00:00", "CT SCAN", "IMAGING"),
        bill(HITECH, "2026-03-31 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(march)).units[0]!;
      expect(u.metrics.C8).toMatchObject({ value: 0, status: "available" });
    } finally {
      f.close();
    }
  });
  it("is no-source for a unit with no billing feed", async () => {
    const f = seed();
    try {
      const raipur = await withoutBillingFeed("raipur", () =>
        createMetricsLoader(f.source)({ ...march, unitKeys: ["raipur"] }),
      );
      expect(raipur.units[0]!.metrics.C8).toMatchObject({
        value: null,
        status: "no-source",
      });
    } finally {
      f.close();
    }
  });
});

describe("months before a feed starts are not zero", () => {
  const before: DataFilter = { ...march, from: "2026-01-01", to: "2026-01-31" };
  it("reads OP, lead and revenue figures as missing when every feed is silent", async () => {
    const f = seed();
    try {
      const u = (await createMetricsLoader(f.source)(before)).units[0]!;
      for (const id of ["C3", "U3", "D1", "C7", "U8", "C8", "U9"])
        expect(u.metrics[id]!.value, id).toBeNull();
      expect(u.facts.billed).toBeNull();
    } finally {
      f.close();
    }
  });
  it("blanks only the silent feed when the others have rows", async () => {
    const f = seed();
    try {
      f.insert("admission_report", [
        [HITECH, "2026-01-10", "OPD", 7, "OP A", "RAW A", "CASH"],
      ]);
      f.insert("opvisit", [
        ["HITECH CITY", "2026-01-10", "7", "OP A", "CASH PATIENT"],
      ]);
      const u = (await createMetricsLoader(f.source)(before)).units[0]!;
      expect(u.metrics.C3).toMatchObject({ value: 1, status: "available" });
      // No captured leads yet: neither compliance nor lost is a zero.
      expect(u.metrics.C7).toMatchObject({ value: null, status: "no-source" });
      expect(u.metrics.C4).toMatchObject({ value: null, status: "no-source" });
    } finally {
      f.close();
    }
  });
  it("says the same with a payor filter on, where cohort rows cannot tell", async () => {
    const f = seed();
    try {
      const u = (
        await createMetricsLoader(f.source)({
          ...before,
          from: "2025-10-01",
          to: "2025-10-31",
          payor: "CTI",
        })
      ).units[0]!;
      expect(u.metrics.C3!.value).toBeNull();
      expect(u.metrics.C7!.value).toBeNull();
    } finally {
      f.close();
    }
  });
  it("keeps a real zero for a payor with no rows while the feed has rows", async () => {
    const f = seed();
    try {
      f.insert("opvisit", [
        ["HITECH CITY", "2026-03-11", "2", "OP A", "CASH PATIENT"],
      ]);
      const u = (
        await createMetricsLoader(f.source)({ ...march, payor: "Non-CTI" })
      ).units[0]!;
      expect(u.metrics.C3).toMatchObject({ value: 0, status: "available" });
    } finally {
      f.close();
    }
  });
});

describe("service rates are not diluted by days billing has not reached", () => {
  const october: DataFilter = {
    ...march,
    from: "2026-10-01",
    to: "2026-10-31",
    unitKeys: ["vizag-healthcity"],
  };
  it("is no-source when the unit bills but has no rows for that service (Vizag U14, 0 of 3961)", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(VIZAG, "2026-08-01 09:00:00", "CT SCAN", "IMAGING"),
        bill(VIZAG, "2026-10-31 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(october)).units[0]!;
      expect(u.metrics.U14).toMatchObject({ value: null, status: "no-source" });
      expect(u.metrics.U14!.reason).toMatch(/no pharmacy rows/);
      expect(u.metrics.U16!.status).toBe("available");
    } finally {
      f.close();
    }
  });
  it("keeps a real zero when the service has billed before", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(VIZAG, "2026-08-01 09:00:00", "MRI", "IMAGING"),
        bill(VIZAG, "2026-10-31 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(october)).units[0]!;
      expect(u.metrics.U17).toMatchObject({ value: 0, status: "available" });
    } finally {
      f.close();
    }
  });
  // Owner decision 2026-11-19: billing that stops inside the window keeps the rate and names the date.
  it("keeps the rate for a window running past the last billing date, and names that date", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(VIZAG, "2026-08-01 09:00:00", "CT SCAN", "IMAGING"),
        bill(VIZAG, "2026-10-15 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const u = (await createMetricsLoader(f.source)(october)).units[0]!;
      expect(u.metrics.U16!.status).not.toBe("no-source");
      if (u.metrics.U16!.status === "available")
        expect(u.metrics.U16!.note).toContain("2026-10-15");
      // A window the feed never reaches stays blank.
      const later = (
        await createMetricsLoader(f.source)({
          ...october,
          from: "2026-12-01",
          to: "2026-12-31",
        })
      ).units[0]!;
      expect(later.metrics.U16).toMatchObject({ value: null });
    } finally {
      f.close();
    }
  });
});

describe("all-units totals state their coverage", () => {
  const unit = (key: string, m: Record<string, unknown>): MetricsUnit => ({
    key,
    label: key,
    metrics: m as MetricsUnit["metrics"],
    facts: {},
  });
  it("says plainly which unit's billing runs short, instead of 'not comparable'", () => {
    const pooled = poolMetrics([
      unit("hitech", {
        U16: {
          value: 30,
          status: "available",
          numerator: 3,
          denominator: 10,
          note: "Billing last landed 2026-11-17, so it does not cover all the selected dates",
        },
      }),
      unit("nampally", {
        U16: { value: 20, status: "available", numerator: 2, denominator: 10 },
      }),
    ]);
    expect(pooled.metrics.U16!.value).toBe(25);
    expect(pooled.metrics.U16!.note).toBe("hitech billing runs to 2026-11-17");
  });
  it("gives no total when a unit lacks data, and says how many have it", () => {
    const pooled = poolMetrics([
      unit("hitech", { C7: { value: 2, status: "available" } }),
      unit("nampally", { C7: { value: 3, status: "available" } }),
      unit("raipur", {
        C7: { value: null, status: "no-source", reason: "No source" },
      }),
    ]);
    expect(pooled.metrics.C7).toMatchObject({
      value: null,
      status: "no-source",
      reason: "Data from 2 of 3 units, so no total is shown",
    });
  });
  // Owner request 2026-11-19: revenue sums the units that have it and names the rest, never
  // counting a unit without revenue as zero.
  it("sums revenue over the units that have it, and names the units left out", () => {
    const pooled = poolMetrics([
      unit("hitech", {
        C8: { value: 2, status: "available" },
        U9: { value: 2, status: "available" },
      }),
      unit("nampally", {
        C8: { value: 3, status: "available" },
        U9: { value: 3, status: "available" },
      }),
      unit("raipur", {
        C8: { value: null, status: "no-source", reason: "No billing source" },
        U9: { value: null, status: "no-source", reason: "No billing source" },
      }),
    ]);
    for (const id of ["C8", "U9"])
      expect(pooled.metrics[id], id).toMatchObject({
        value: 5,
        status: "available",
        excludes: ["raipur"],
        note: "Excludes raipur: no IP revenue billed on their conversions yet",
      });
  });
  it("gives no revenue total when no unit has revenue", () => {
    const pooled = poolMetrics([
      unit("hitech", {
        C8: { value: null, status: "no-source", reason: "No billing source" },
      }),
      unit("raipur", {
        C8: { value: null, status: "no-source", reason: "No billing source" },
      }),
    ]);
    expect(pooled.metrics.C8).toMatchObject({
      value: null,
      status: "no-source",
    });
  });
  it("still sums when every unit has data", () => {
    const pooled = poolMetrics([
      unit("hitech", { C8: { value: 2, status: "available" } }),
      unit("nampally", { C8: { value: 3, status: "available" } }),
    ]);
    expect(pooled.metrics.C8).toMatchObject({ value: 5, status: "available" });
  });
});

describe("the later reads", () => {
  const statements = async (
    part: Parameters<ReturnType<typeof createMetricsLoader>>[2],
    read: Parameters<ReturnType<typeof createMetricsLoader>>[1],
  ) => {
    const f = seed();
    try {
      const result = await createMetricsLoader(f.source)(march, read, part);
      return { result, sql: f.statements.map((s) => s.sql) };
    } finally {
      f.close();
    }
  };
  const readsBills = (sql: string) => sql.includes("master_source_rows");
  it("core leaves the service statement out and marks its figures as loading", async () => {
    const { result, sql } = await statements("core", false);
    expect(sql.some(readsBills)).toBe(false);
    expect(sql.some((s) => s.includes("first_billing"))).toBe(true);
    expect(result.units[0]!.metrics.U16).toMatchObject({
      status: "pending",
      reason: "Loading…",
    });
  });
  it("runs only the part asked for", async () => {
    const leads = await statements("leads", "history");
    expect(leads.sql.some(readsBills)).toBe(false);
    expect(leads.sql.some((s) => s.includes("headline_admitted"))).toBe(false);
    expect(leads.sql.some((s) => s.includes("'open'::varchar"))).toBe(false);
    const headline = await statements("headline", "history");
    expect(headline.sql.some(readsBills)).toBe(false);
    expect(headline.sql.some((s) => s.includes("headline_admitted"))).toBe(
      true,
    );
    expect(headline.sql.some((s) => s.includes("lead_captured"))).toBe(false);
    const service = await statements("service", "history");
    expect(service.sql.some(readsBills)).toBe(true);
    expect(service.sql.some((s) => s.includes("lead_captured"))).toBe(false);
  });
  it("answers the op headline from the headline part alone", async () => {
    const { result } = await statements("headline", "history");
    expect(result.failed).toEqual([]);
    const month = result.periods!.months.at(-1)!.units[0]!;
    expect(month.metrics.U1!.status).toBe("available");
  });
  it("lists which statements failed, so a part never overwrites figures with blanks", async () => {
    const f = seed();
    try {
      const failing = vi.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes("op_feed_rows")) throw new Error("source down");
        return f.source(sql, params);
      });
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const result = await createMetricsLoader(failing)(
        march,
        "history",
        "leads",
      );
      quiet.mockRestore();
      expect(result.failed).toEqual(["visits"]);
    } finally {
      f.close();
    }
  });
  it("patches only the figures a part owns, never a current value", async () => {
    const f = seed();
    try {
      f.insert("master", [
        bill(HITECH, "2026-03-01 09:00:00", "CT SCAN", "IMAGING"),
        bill(HITECH, "2026-03-31 09:00:00", "CT SCAN", "IMAGING"),
      ]);
      const result = await createMetricsLoader(f.source)(
        march,
        "history",
        "leads",
      );
      const payload = buildPagePayload(
        result,
        march,
        profile,
        "MoM",
        "2026-11-07",
      );
      const patch = latePatch(
        payload,
        { detail: "history", part: "leads" },
        "op",
      );
      expect(Object.keys(patch.home).sort()).toEqual(["advrate", "compliance"]);
      for (const fields of Object.values(patch.home))
        expect(Object.keys(fields)).not.toContain("currentValue");
      expect(JSON.stringify(patch)).not.toContain("currentValue");
    } finally {
      f.close();
    }
  });
  describe("every trend and Month-on-month row reaches the page", () => {
    const series = (name: string) => [name];
    const fake = (base: "op" | "advised") =>
      ({
        cmdKpis: [],
        units: {
          Hitech: {
            cmdKpis: [],
            kpiSeries: {},
            momRows: {
              Admission: [
                ["Capture", series("capture"), "pct"],
                ["Advised to IP", series("conv"), "pct"],
                [
                  "With ER",
                  base === "op" ? series("opipER") : null,
                  "Not available on Advised base",
                ],
                [
                  "OP to IP",
                  base === "op" ? series("opip") : null,
                  "Not available on Advised base",
                ],
              ],
              LAB: [
                ["Capture", series("capture"), "pct"],
                ["To LAB", series("lab"), "pct"],
                ["Other base", null, "Not available"],
              ],
              USG: [
                ["Capture", series("capture"), "pct"],
                ["To USG", null, "Not available"],
              ],
            },
          },
        },
        scopes: {},
        advised: { services: [], detail: { opip: { trend: [] } } },
        cmdMom: { Admission: [], CT: [] },
        reports: { momHeaders: [], momData: [] },
        meta: { freshness: [] },
        db: {
          compliance: {
            trend: {
              capture: series("capture"),
              billed: series("billed"),
              captured: series("captured"),
            },
          },
          conversion: {
            trend: {
              billed: series("pageBilled"),
              capPct: series("capPct"),
              advPct: series("advPct"),
              lostPct: series("lostPct"),
              advIP: series("advIP"),
              opipER: series("opipER"),
              opipNoER: series("opip"),
            },
          },
          slm: {
            monthly: {
              rxCapture: series("capture"),
              advIP: series("advIP"),
              opipER: series("opipER"),
              opipNoER: series("opip"),
            },
          },
        },
      }) as unknown as Parameters<typeof latePatch>[0];
    const mom = (part: "leads" | "headline" | "service" | "mom") =>
      latePatch(fake("op"), { detail: "history", part }, "op").scorecards[0]!
        .mom;
    it.each(["op", "advised"] as const)(
      "the leads read carries every monthly count and rate it holds, on the %s base",
      (base) => {
        const db = latePatch(
          fake(base),
          { detail: "history", part: "leads" },
          base,
        ).patch.db as {
          compliance: { trend: Record<string, string[]> };
          conversion: { trend: Record<string, string[]> };
          slm: { monthly: Record<string, string[]> };
        };
        expect(db.compliance.trend).toEqual({
          capture: ["capture"],
          billed: ["billed"],
          captured: ["captured"],
        });
        expect(db.conversion.trend).toEqual({
          billed: ["pageBilled"],
          capPct: ["capPct"],
          advPct: ["advPct"],
          lostPct: ["lostPct"],
          advIP: ["advIP"],
        });
        expect(db.slm.monthly.advIP).toEqual(["advIP"]);
      },
    );
    it("a history read carries the Admission Volume card's previous period and trend, never blanks", () => {
      const payload = fake("op") as unknown as {
        units: Record<string, Record<string, unknown>>;
      };
      payload.units.Hitech!.admissionVolume = {
        currentValue: 120,
        previousValue: 98,
        comparisonLabel: "2026-10-01 – 2026-10-19",
        series: [null, 90, 110],
      };
      payload.units.Nampally = {
        ...payload.units.Hitech,
        admissionVolume: {
          currentValue: 40,
          previousValue: null,
          comparisonLabel: null,
          series: [null, null],
        },
      };
      const late = latePatch(
        payload as unknown as Parameters<typeof latePatch>[0],
        { detail: "history", part: "leads" },
        "op",
      );
      const row = (name: string) =>
        late.scorecards.find((x) => x.name === name)!.patch as {
          admissionVolume?: Record<string, unknown>;
        };
      expect(row("Hitech").admissionVolume).toEqual({
        previousValue: 98,
        comparisonLabel: "2026-10-01 – 2026-10-19",
        series: [null, 90, 110],
      });
      // Nothing filled: nothing sent, so the card keeps what it has.
      expect(row("Nampally").admissionVolume).toEqual({});
      expect(JSON.stringify(late.scorecards)).not.toContain("currentValue");
    });

    it("each Month-on-month row comes from the read that fills it", () => {
      expect(mom("leads")).toEqual({
        Admission: { 0: ["capture"], 1: ["conv"] },
        LAB: { 0: ["capture"] },
        USG: { 0: ["capture"] },
      });
      expect(mom("headline")).toEqual({
        Admission: { 2: ["opipER"], 3: ["opip"] },
      });
      expect(mom("service")).toEqual({ LAB: { 1: ["lab"] } });
      expect(mom("mom")).toEqual({});
    });
    it("the headline read gives both pages OP to IP with and without ER by month", () => {
      const db = latePatch(
        fake("op"),
        { detail: "history", part: "headline" },
        "op",
      ).patch.db as {
        conversion: { trend: Record<string, string[]> };
        slm: { monthly: Record<string, string[]> };
      };
      expect(db.conversion.trend).toEqual({
        opipER: ["opipER"],
        opipNoER: ["opip"],
      });
      expect(db.slm.monthly).toEqual({
        opipER: ["opipER"],
        opipNoER: ["opip"],
      });
    });
    it("a current-window read carries no Month-on-month row", () => {
      const patch = latePatch(fake("op"), { detail: "service" }, "op");
      expect(patch.scorecards[0]!.mom).toBeUndefined();
    });
  });
  it("flags revenue as the leads' own where a selected unit has no billing feed", () => {
    const flag = (unitKeys: string[]) =>
      (
        buildPagePayload(
          { generatedAt: "2026-11-07T00:00:00.000Z", units: [] },
          { ...march, unitKeys },
          { ...profile, unitKeys },
          "MoM",
          "2026-11-07",
        ).db.conversion as { revenueFromLeads: boolean }
      ).revenueFromLeads;
    expect(flag(["raipur"])).toBe(false);
    return withoutBillingFeed("raipur", () => {
      expect(flag(["raipur"])).toBe(true);
      expect(flag(["hitech"])).toBe(false);
      expect(flag(["hitech", "raipur"])).toBe(true);
    });
  });
  it("asks for the headline part on both bases, as a trend reads it on each", () => {
    const parts = (base: "op" | "advised") =>
      lateRequests(base, "admin").map((r) => r.part ?? r.detail);
    expect(parts("op")).toEqual(["service", "leads", "headline", "service"]);
    // OP to IP is a trend on the Advised base too (owner: fill it when the cache makes it affordable).
    expect(parts("advised")).toEqual(parts("op"));
    expect(lateRequests("op", "doctor")).toEqual([]);
  });
});

describe("the lead source falls back only on a read error", () => {
  const summary = (fail: Error) => {
    const seen: string[] = [];
    const source = vi.fn(async (sql: string) => {
      seen.push(sql);
      if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === LEAD_SOURCE_SQL)
        return [{ refreshed_at: "2026-11-06T10:00:00Z" }];
      if (sql.includes(SUMMARY_LEADS)) throw fail;
      return [{ live: 1 }];
    });
    return { seen, leads: withLeadSource(source) };
  };
  it.each([
    ["query timeout", new Error("Query read timeout")],
    [
      "statement timeout",
      Object.assign(new Error("canceling statement"), { code: "57014" }),
    ],
    ["budget", new Error("Metric budget exhausted")],
  ])("keeps the summary and its refresh time on a %s", async (_, error) => {
    const { seen, leads } = summary(error);
    await expect(leads.query(`SELECT 1 FROM ${LIVE_LEADS}`, [])).rejects.toBe(
      error,
    );
    expect(leads.info.kind).toBe("summary");
    expect(leads.info.refreshedAt).toBe("2026-11-06T10:00:00.000Z");
    expect(seen.some((s) => s.includes(LIVE_LEADS))).toBe(false);
  });
  it("goes live on a read error", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { leads } = summary(new Error("column does not exist"));
    await expect(
      leads.query(`SELECT 1 FROM ${LIVE_LEADS}`, []),
    ).resolves.toEqual([{ live: 1 }]);
    quiet.mockRestore();
    expect(leads.info.kind).toBe("live");
  });
});

describe("the doc conflicts statement", () => {
  it("uses no Redshift window-function name as an alias", () => {
    const sql = docConflictsSql("$1");
    expect(sql).not.toMatch(/\b(first_value|last_value)\b/);
  });
});

describe("freshness in plain words", () => {
  it("states one unit's last billing date", () => {
    expect(
      billingLine([{ state: "read", first: "2026-05-01", last: "2026-09-30" }]),
    ).toBe("Billing last landed 30 Sep 2026.");
  });
  it("says so when a unit has no billing feed or the read failed", () => {
    expect(billingLine([{ state: "none", first: null, last: null }])).toBe(
      "No billing source for this unit.",
    );
    expect(billingLine([{ state: "failed", first: null, last: null }])).toBe(
      "Billing last landed: not available.",
    );
    expect(billingLine([undefined])).toBe(
      "Billing last landed: not available.",
    );
  });
  it("states the spread across units instead of one date for all", () => {
    expect(
      billingLine([
        { state: "read", first: "2025-11-01", last: "2026-10-31" },
        { state: "read", first: "2026-05-01", last: "2026-09-30" },
        { state: "read", first: "2026-05-01", last: "2026-09-30" },
        { state: "none", first: null, last: null },
      ]),
    ).toBe(
      "Billing last landed 31 Oct 2026 for 1 unit, 30 Sep 2026 for 2 units; 1 unit with no billing source.",
    );
  });
  const at = (ist: string) => new Date(`${ist}+05:30`);
  it("follows the OP and admission clock", () => {
    const early = loadingLines(at("2026-11-07T02:00:00")).join(" ");
    expect(early).toContain("Yesterday's OP visits become final at 06:00");
    expect(early).toContain("Yesterday's admissions become final at 03:00");
    expect(early).toContain("next load 12:00");
    const noon = loadingLines(at("2026-11-07T13:30:00")).join(" ");
    expect(noon).not.toContain("Yesterday");
    expect(noon).toContain("next load 14:00");
    const night = loadingLines(at("2026-11-07T20:00:00")).join(" ");
    expect(night).toContain("no more loads today");
    expect(night).toContain("final at 06:00 tomorrow");
    expect(night).toContain("admissions become final at 03:00 tomorrow");
  });
  it("reaches the payload with the billing date", () => {
    const u: MetricsUnit = {
      key: "hitech",
      label: "Hitech City",
      metrics: {},
      facts: {},
      billing: { state: "read", first: "2025-11-01", last: "2026-10-31" },
    };
    const payload = buildPagePayload(
      { units: [u], generatedAt: "2026-11-07T00:00:00Z" },
      march,
      profile,
      "MoM",
      "2026-11-07",
    );
    expect(payload.meta.freshness[0]).toBe("Billing last landed 31 Oct 2026.");
  });
});

describe("Nampally's OP to IP warning", () => {
  const f = () => {
    const fixture = metricFixture("2026-11-07");
    fixture.insert("doc", [
      ["NAMPALLY", "OP A", "A", "Cardiology", "Dr A", "Raw A", "RAW A"],
      ["NAMPALLY", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
    ]);
    fixture.insert("opvisit", [
      ["NAMPALLY", "2026-03-10", "1", "OP A", "CASH PATIENT"],
    ]);
    fixture.insert("opd_captured_ultimate", [
      leadRow("nampally", "A", "1", { date: "2026-03-10", converted: 1 }),
    ]);
    fixture.insert("admission_report", [
      ["CARE Hospital,Nampally", "2026-03-10", "OPD", 1, "OP A", "RAW A", "C"],
    ]);
    return fixture;
  };
  const filter = { ...march, unitKeys: ["nampally"] };
  it("travels with the number to the card, in the owner's words", async () => {
    const fixture = f();
    try {
      const result = await createMetricsLoader(fixture.source)(filter, false);
      const u = unitOf(result, "nampally");
      expect(u.metrics.U1!.value).not.toBeNull();
      const payload = buildPagePayload(
        result,
        filter,
        profile,
        "MoM",
        "2026-11-07",
      );
      const card = payload.cmdKpis.find((c) => c.key === "opip")!;
      expect(card.note).toContain("isn't comparable with other units");
      expect(payload.meta.opipNote).toContain(
        "isn't comparable with other units",
      );
    } finally {
      fixture.close();
    }
  });
  it("is named on a pooled figure that includes the unit", () => {
    const pooled = poolMetrics([
      {
        key: "nampally",
        label: "Nampally",
        facts: {},
        metrics: {
          U1: {
            value: 1,
            status: "available",
            numerator: 1,
            denominator: 100,
            note: "ER count isn't comparable",
          },
        },
      },
      {
        key: "hitech",
        label: "Hitech City",
        facts: {},
        metrics: {
          U1: {
            value: 5,
            status: "available",
            numerator: 5,
            denominator: 100,
          },
        },
      },
    ]);
    expect(pooled.metrics.U1!.note).toContain("Nampally");
  });
});
