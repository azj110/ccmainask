import { describe, expect, it } from "vitest";
import { createDrillLoader } from "../src/octa/data/drill.js";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { buildPayload, NO_LINAC } from "../src/octa/data/payload.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { inputSource, serviceDays } from "../src/octa/data/saved-inputs.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import {
  coveredBilling,
  leadRow,
  metricFixture,
  type SqlRow,
} from "./fixtures/metric-sqlite.js";

// Synthetic rows only: the Conversion tabs' USG, LINAC and OPP figures and the lists behind them.
const HITECH = UNIT_BY_KEY.get("hitech")!;
const march: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
type Lead = {
  doctor?: string;
  department?: string;
  usg?: number;
  opp?: number;
  oppConverted?: number;
  procedure?: string;
};
const lead = (uhid: string, over: Lead): SqlRow => {
  const row = leadRow(HITECH.captured, over.doctor ?? "dr.a", uhid, {
    advised: 0,
  });
  row[13] = over.department ?? "Cardiology";
  while (row.length < 31) row.push(null);
  row[27] = over.usg ?? 0;
  row[28] = over.opp ?? 0;
  row[29] = over.oppConverted ?? 0;
  row[30] = over.procedure ?? null;
  return row;
};
// The November 2026 feed writes "1.0" for patient 1: it must still match.
const bill = (uhid: string, date: string, sub: string, dept = "Imaging") => [
  HITECH.master,
  date,
  "Dr A",
  uhid,
  sub,
  dept,
  null,
  null,
];
const setup = () => {
  const f = metricFixture("2026-04-30");
  f.insert("doc", [
    ["HITECH", "Dr A", "dr.a", "Cardiology", "DR A", "c", "c"],
    ["HITECH", "Dr R", "dr.r", "RADIATION ONCOLOGY", "DR R", "r", "r"],
  ]);
  f.insert("opd_captured_ultimate", [
    lead("1", { usg: 1 }), // ultrasound billed two days on, as "1.0"
    lead("2", { usg: 1 }), // never billed
    lead("3", { doctor: "dr.r", department: "Radiation Oncology" }), // RT started
    lead("4", { doctor: "dr.r", department: "radiation oncology" }), // consult only
    lead("5", { opp: 1, oppConverted: 1, procedure: "SVC-A" }),
    lead("6", { opp: 1, procedure: "SVC-A" }),
    lead("7", { opp: 1, procedure: "SVC-B" }),
  ]);
  f.insert("master", [
    bill("1.0", "2026-03-12", "ULTRASOUND"),
    bill(
      "3",
      "2026-03-14",
      "RADIATION ONCOLOGY RADIOTHERAPY",
      "RADIATION ONCOLOGY",
    ),
    bill(
      "4",
      "2026-03-10",
      "RADIATION ONCOLOGY CONSULTATION",
      "RADIATION ONCOLOGY",
    ),
  ]);
  return f;
};

describe("Conversion tabs: USG, LINAC and OPP from real rows", () => {
  it("count each service's own conversion on the tab, with the procedures behind OPP", async () => {
    const f = setup();
    try {
      const r = await createSectionLoader(f.source)("advised", march);
      const detail = (
        r.patch.advised as {
          detail: Record<string, Record<string, unknown>>;
        }
      ).detail;
      expect(detail.usg!.funnel).toMatchObject({ advised: 2, fulfilled: 1 });
      // A consultation bill is the advice, not the conversion.
      expect(detail.linac!.funnel).toMatchObject({ advised: 2, fulfilled: 1 });
      expect(detail.linac!.unitNotes).toEqual([]);
      expect(detail.opp!.funnel).toMatchObject({ advised: 3, fulfilled: 1 });
      expect(detail.opp!.procedures).toEqual([
        ["SVC-A", 2, 1],
        ["SVC-B", 1, 0],
      ]);
    } finally {
      f.close();
    }
  });
  it("give the cards OPP (G2), LINAC and USG rates, and say the unit has Radiation Oncology", async () => {
    const f = setup();
    try {
      const unit = (await createMetricsLoader(coveredBilling(f.source))(march))
        .units[0]!;
      expect(unit.metrics.G2).toMatchObject({
        value: 33.33,
        numerator: 1,
        denominator: 3,
        status: "available",
      });
      expect(unit.facts).toMatchObject({
        linacDept: 1,
        linacAdvised: 2,
        linacConverted: 1,
        linacPct: 50,
        usgAdvised: 2,
        usgConverted: 1,
        usgPct: 50,
      });
    } finally {
      f.close();
    }
  });
  it("open the patients behind each stage, converted or not", async () => {
    const f = setup();
    try {
      const list = async (kind: string, narrow: Record<string, string>) =>
        (
          (
            await createDrillLoader(f.source)(
              {
                ...march,
                ...(kind === "advised" ? { pageCohort: "all" } : {}),
                ...narrow,
              } as never,
              kind,
              1,
              100,
              true,
            )
          ).rows as { uhid: string }[]
        )
          .map((r) => r.uhid)
          .sort();
      expect(
        await list("advised", { adviceFlag: "usg", converted: "1" }),
      ).toEqual(["1"]);
      expect(
        await list("advised", { adviceFlag: "usg", converted: "0" }),
      ).toEqual(["2"]);
      expect(
        await list("advised", { adviceFlag: "linac", converted: "1" }),
      ).toEqual(["3"]);
      expect(
        await list("advised", { adviceFlag: "opp", converted: "0" }),
      ).toEqual(["6", "7"]);
      expect(await list("opp", { procedure: "SVC-A" })).toEqual(["5", "6"]);
      expect(await list("opp", { listStatus: "Not converted" })).toEqual([
        "6",
        "7",
      ]);
    } finally {
      f.close();
    }
  });
});

describe("the LINAC card", () => {
  const payload = (facts: Record<string, number | null>) =>
    buildPayload(
      {
        generatedAt: "x",
        units: [
          {
            key: "hitech",
            label: "Hitech City",
            metrics: { G2: { value: 0, status: "available" } },
            facts,
          },
        ],
      },
      { ...march },
      { role: "admin", unitKeys: ["hitech"] } as never,
      "off",
      "2026-11-06",
    ).cmdKpis.find((c) => c.key === "linac")!;
  it("shows the unit's rate where it names a Radiation Oncology department", () => {
    const card = payload({
      linacDept: 1,
      linacPct: 50,
      linacNumerator: 1,
      linacDenominator: 2,
    });
    expect(card).toMatchObject({
      currentValue: 50,
      numerator: 1,
      denominator: 2,
      reason: null,
    });
  });
  it("says the unit has no LINAC where it has none", () => {
    const card = payload({ linacDept: 0, linacPct: null });
    expect(card.currentValue).toBeNull();
    expect(card.reason).toBe(NO_LINAC);
  });
});

describe("LINAC converts within 15 days by default (owner 2026-11-19)", () => {
  // Day 12 after the advice: inside LINAC's 15-day default, outside every other service's 7.
  const late = () => {
    const f = setup();
    f.insert("master", [
      bill(
        "4",
        "2026-03-22",
        "RADIATION ONCOLOGY RADIOTHERAPY",
        "RADIATION ONCOLOGY",
      ),
      bill("2", "2026-03-22", "ULTRASOUND"),
    ]);
    return f;
  };
  it("counts a radiotherapy bill on day 12, and not an ultrasound bill on day 12", async () => {
    const f = late();
    try {
      const unit = (await createMetricsLoader(coveredBilling(f.source))(march))
        .units[0]!;
      expect(unit.facts).toMatchObject({
        linacAdvised: 2,
        linacConverted: 2,
        usgAdvised: 2,
        usgConverted: 1,
      });
      const r = await createSectionLoader(f.source)("advised", march);
      const detail = (
        r.patch.advised as { detail: Record<string, Record<string, unknown>> }
      ).detail;
      expect(detail.linac!.funnel).toMatchObject({ advised: 2, fulfilled: 2 });
      expect(detail.usg!.funnel).toMatchObject({ advised: 2, fulfilled: 1 });
    } finally {
      f.close();
    }
  });
  it("reports 15 days as LINAC's default window and keeps 7 for the others", () => {
    const source = inputSource({ arpd: {}, windows: {} }, "hitech");
    expect(source.serviceWindows.linac).toEqual({
      source: "default",
      days: 15,
    });
    expect(source.serviceWindows.usg).toEqual({ source: "default", days: 7 });
    // Nothing saved and no LINAC in the statement: the statement stays at 7 days.
    expect(serviceDays(undefined, ["hitech"], ["pet", "ct"])).toBeNull();
    expect(
      serviceDays(undefined, ["hitech"], ["usg", "linac"])!.limit(
        "linac",
        "u",
        String,
      ),
    ).toBe("15");
  });
  it("lets a unit's saved LINAC window replace the default", () => {
    const saved = {
      arpd: {},
      windows: { hitech: { linac: { days: 5, version: 1, scope: "hitech" } } },
    };
    const days = serviceDays(saved, ["hitech"], ["usg", "linac"])!;
    expect(days.limit("linac", "u", String)).toBe("5");
    expect(days.limit("usg", "u", String)).toBe("7");
  });
});
