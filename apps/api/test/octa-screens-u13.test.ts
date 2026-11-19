import { describe, expect, it } from "vitest";
import { buildPayload, rankProblemDoctors } from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import type { DataFilter, MetricsResult } from "../src/octa/data/engine.js";
import type { EffectiveConfiguration } from "../src/octa/platform/configuration.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const profile = (role = "unit-head", pages?: string[]) =>
  ({
    role,
    unitKeys: ["hitech", "nampally"],
    patientDetail: true,
    exportAndEmail: true,
    admin: false,
    ...(pages ? { pages } : {}),
  }) as Parameters<typeof buildPayload>[2];
const doctor = (name: string, advised: number, admitted: number) => ({
  department: "Synthetic Dept",
  doctor: name,
  captured: advised * 2,
  advised,
  admitted,
  lost: 1,
});
const unit = (
  key: string,
  label: string,
  rows: unknown,
  status = "available",
) => ({
  key,
  label,
  facts: {},
  metrics: { U12: { value: rows, status } },
});
const result = (rows: unknown, status = "available"): MetricsResult =>
  ({
    generatedAt: "2026-11-06T00:00:00.000Z",
    units: [unit("hitech", "Hitech City", rows, status)],
  }) as MetricsResult;
const config = (
  target: number | null,
  approval = "approved",
  bands: { on: number | null; watch: number | null } = {
    on: null,
    watch: null,
  },
) =>
  ({
    unitKey: "hitech",
    page: "command-center",
    targetApproved: approval === "approved",
    targets: { ADVISED_TO_IP_TARGET: { value: target, approval } },
    statusBands: { on: { value: bands.on }, watch: { value: bands.watch } },
    capabilities: {},
  }) as unknown as EffectiveConfiguration;
const none = { on: null, watch: null };

describe("U13 shortfall and ranking", () => {
  it("computes max(0, advised x target - admitted) with the displayed fields", () => {
    expect(
      rankProblemDoctors([doctor("A", 10, 5)], 0.8, none)[0],
    ).toMatchObject({
      rank: 1,
      advised: 10,
      converted: 5,
      rate: 50,
      target: 80,
      shortfall: 3,
    });
    expect(
      rankProblemDoctors([doctor("B", 10, 9)], 0.8, none)[0]!.shortfall,
    ).toBe(0);
  });
  it("shows the top 5 by shortfall with no minimum volume", () => {
    const rows = rankProblemDoctors(
      [1, 2, 3, 4, 5, 6, 7].map((n) => doctor("D" + n, n * 10, 0)),
      0.8,
      none,
    );
    expect(rows.map((r) => r.doctor)).toEqual(["D7", "D6", "D5", "D4", "D3"]);
    const small = rankProblemDoctors([doctor("Three", 3, 0)], 0.8, none);
    expect(small[0]).toMatchObject({ rank: 1, shortfall: expect.any(Number) });
  });
  it("keeps equal rank on equal scores and shows everyone tied at the cut", () => {
    const rows = rankProblemDoctors(
      ["Z", "Y", "X"]
        .map((n) => doctor(n, 10, 0))
        .concat(["W", "V", "U"].map((n) => doctor(n, 5, 0))),
      0.8,
      none,
    );
    expect(rows.map((r) => r.rank)).toEqual([1, 1, 1, 4, 4, 4]);
  });
  it("does not let floating-point noise break a tie", () => {
    const rows = rankProblemDoctors(
      [doctor("A", 7, 2), doctor("B", 2, 0)],
      0.8,
      none,
    );
    expect(rows[0]!.shortfall).toBeCloseTo(3.6);
    const tied = rankProblemDoctors(
      [doctor("A", 3, 1.3), doctor("B", 1, 0.3)],
      0.5,
      none,
    );
    expect(tied.map((r) => r.rank)).toEqual([1, 1]);
  });
  it("gives a missing input no score", () => {
    const rows = rankProblemDoctors(
      [{ ...doctor("Missing", 1, 0), admitted: null }, doctor("Known", 10, 0)],
      0.8,
      none,
    );
    expect(rows[0]).toMatchObject({ doctor: "Known", rank: 1 });
    expect(rows[1]).toMatchObject({
      doctor: "Missing",
      rank: null,
      shortfall: null,
      rate: null,
      status: "neutral",
    });
  });
});

describe("U13 colours", () => {
  it("stays neutral without configured bands and invents no threshold", () => {
    const [row] = rankProblemDoctors([doctor("A", 10, 0)], 0.8, none);
    expect(row!.status).toBe("neutral");
    const [half] = rankProblemDoctors([doctor("A", 10, 0)], 0.8, {
      on: 0.95,
      watch: null,
    });
    expect(half!.status).toBe("neutral");
  });
  it("reads rate against target through the configured bands", () => {
    const bands = { on: 0.9, watch: 0.5 };
    const status = (admitted: number) =>
      rankProblemDoctors([doctor("A", 100, admitted)], 0.8, bands)[0]!.status;
    expect(status(80)).toBe("on");
    expect(status(72)).toBe("on");
    expect(status(40)).toBe("watch");
    expect(status(39)).toBe("off");
  });
  it("stays neutral for a doctor with no advised leads", () => {
    expect(
      rankProblemDoctors([doctor("A", 0, 0)], 0.8, { on: 0.9, watch: 0.5 })[0],
    ).toMatchObject({ rate: null, status: "neutral", shortfall: 0 });
  });
});

describe("U13 availability", () => {
  const read = (r: MetricsResult, configuration: EffectiveConfiguration[]) =>
    buildPayload(r, filter, profile(), "off", "2026-11-06", configuration)
      .units["Hitech City"]!.problemDoctors;
  const rows = [doctor("A", 10, 0)];
  it("is unavailable without an approved target, with no score", () => {
    for (const configuration of [
      [],
      [config(null)],
      [config(0.8, "not_recorded")],
    ]) {
      const u13 = read(result(rows), configuration);
      expect(u13).toMatchObject({
        status: "source_unavailable",
        reason: "No approved Advised to IP target",
        rows: [],
      });
    }
  });
  it("uses the approved target", () => {
    expect(read(result(rows), [config(0.8)])).toMatchObject({
      status: "available",
      target: 80,
      rows: [{ doctor: "A", shortfall: 8, rank: 1 }],
    });
  });
  it("is unavailable when the matrix is missing, as on OP base today", () => {
    const u13 = read(result(null, "unsupported"), [config(0.8)]);
    expect(u13).toMatchObject({ status: "source_unavailable", rows: [] });
    expect(u13.reason).toBe("Not available");
  });
  it("ranks within a unit, never across All units", () => {
    const two = { ...filter, unitKeys: ["hitech", "nampally"] };
    const p = buildPayload(
      {
        generatedAt: "x",
        units: [
          unit("hitech", "Hitech City", rows),
          unit("nampally", "Nampally", [doctor("N", 20, 0)]),
        ],
      } as MetricsResult,
      two,
      profile(),
      "off",
      "2026-11-06",
      [
        config(0.8),
        { ...config(0.8), unitKey: "nampally" } as EffectiveConfiguration,
      ],
    );
    expect(p.units["All units"]!.problemDoctors.status).toBe(
      "source_unavailable",
    );
    expect(p.units["Hitech City"]!.problemDoctors.rows[0]!.doctor).toBe("A");
    expect(p.units.Nampally!.problemDoctors.rows[0]!.doctor).toBe("N");
  });
  it("reaches Command Center readers only, never a doctor account", () => {
    const shown = buildPagePayload(
      result(rows),
      filter,
      profile("unit-head", ["command-center"]),
      "off",
      "2026-11-06",
      [config(0.8)],
    );
    expect(shown.units["Hitech City"]!.problemDoctors.rows).toHaveLength(1);
    for (const denied of [
      profile("doctor"),
      profile("unit-user", ["compliance"]),
    ]) {
      const p = buildPagePayload(
        result(rows),
        filter,
        denied,
        "off",
        "2026-11-06",
        [config(0.8)],
      );
      expect(p.units["Hitech City"]).not.toHaveProperty("problemDoctors");
      expect(JSON.stringify(p)).not.toContain("shortfall");
    }
  });
});

describe("report grids for export", () => {
  const months = (admitted: number) =>
    Array.from({ length: 13 }, (_, i) => ({
      from: "m" + i,
      to: "m" + i,
      units: [unit("hitech", "Hitech City", [doctor("A", 10, admitted)])],
    }));
  const withHistory = {
    ...result([doctor("A", 10, 5)]),
    periods: {
      months: months(4),
      previous: {
        MoM: {
          from: "a",
          to: "a",
          units: [unit("hitech", "Hitech City", [doctor("A", 10, 2)])],
        },
        QoQ: { from: "b", to: "b", units: [] },
        YoY: { from: "c", to: "c", units: [] },
      },
    },
  } as unknown as MetricsResult;
  it("fills the Flash grid from engine rows, null where no aggregate exists", () => {
    const { reports } = buildPayload(
      withHistory,
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(reports.flashHeaders).toHaveLength(14);
    expect(reports.flash).toEqual([
      [
        "Synthetic Dept",
        "A",
        null,
        10,
        5,
        null,
        null,
        50,
        20,
        null,
        null,
        // MoM Var is OP to IP MTD − LMTD: it waits for the Reports section read.
        null,
        1,
        10,
      ],
    ]);
  });
  it("fills the MoM grid in tracker column positions, with real months only", () => {
    const { reports, meta } = buildPayload(
      withHistory,
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(reports.momHeaders).toHaveLength(28);
    expect(reports.momData[0]).toHaveLength(28);
    expect(reports.momData[0]![2]).toBe("10-4");
    expect(reports.momData[0]![11]).toBe("10-5");
    expect(reports.momData[0]![12]).toBeNull();
    expect(reports.momData[0]![16]).toBe(0.5);
    expect(meta.unavailable).not.toHaveProperty("reportsMom");
  });
  it("leaves the grids empty and flagged without the source, so exports refuse", () => {
    const { reports, meta } = buildPayload(
      result(null, "unsupported"),
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(reports.flash).toEqual([]);
    expect(reports.momData).toEqual([]);
    expect(meta.unavailable).toHaveProperty("reportsFlash");
    expect(meta.unavailable).toHaveProperty("reportsMom");
  });
  it("keeps OPP leakage unavailable for launch", () => {
    const { opp, meta } = buildPayload(
      withHistory,
      filter,
      profile(),
      "off",
      "2026-11-06",
    );
    expect(opp.leak).toEqual([]);
    expect(opp.leakHeaders).toEqual([]);
    expect(meta.unavailable).toHaveProperty("opp");
  });
});
