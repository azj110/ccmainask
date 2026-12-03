import { describe, expect, it } from "vitest";
import { differences, lastMonth, runParity } from "../src/talk/parity.js";

describe("connector parity against the dashboard engine", () => {
  it("checks last month in IST", () => {
    expect(lastMonth(new Date("2026-12-04T05:00:00Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(lastMonth(new Date("2026-12-31T20:00:00Z"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it("allows 0.5% or 2, whichever is larger", () => {
    const rows = [
      { unit: "a", field: "opd_billed", connector: 10127, dashboard: 10127 },
      { unit: "a", field: "captured", connector: 1000, dashboard: 1004 },
      { unit: "a", field: "advised", connector: 1000, dashboard: 1010 },
      { unit: "a", field: "admissions", connector: null, dashboard: 5 },
    ];
    expect(differences(rows).map((r) => r.field)).toEqual([
      "advised",
      "admissions",
    ]);
  });

  it("compares cc_ai with the engine per unit and flags a stale refresh", async () => {
    const run = async (sql: string) =>
      sql.includes("refresh_log")
        ? { columns: ["d"], rows: [["2026-12-03"]] }
        : {
            columns: [
              "unit",
              "opd_billed",
              "captured",
              "compliance_pct",
              "advised",
              "advice_pct",
              "octa_converted",
              "advised_conversion_pct",
              "admissions",
              "headline_billed",
              "headline_admitted",
              "op_to_ip_pct",
            ],
            rows: [
              [
                "hitech",
                10127,
                9138,
                90.2,
                1110,
                12.1,
                830,
                74.8,
                1408,
                8054,
                835,
                10.4,
              ],
            ],
          };
    const dashboard = async () => ({
      hitech: {
        U4: { value: 0.902, numerator: 9138, denominator: 10127 },
        U5: { value: 0.121, numerator: 1110 },
        U2: { value: 1400 },
        HEADLINE: { value: null, numerator: 835, denominator: 8054 },
      },
    });
    const r = await runParity(
      {},
      {
        run,
        dashboard,
        units: ["hitech"],
        now: new Date("2026-12-04T05:00:00Z"),
      },
    );
    expect(r.checked).toBe(12);
    expect(r.differences).toEqual([
      {
        unit: "hitech",
        payor: "All",
        field: "admissions",
        connector: 1408,
        dashboard: 1400,
      },
      {
        unit: "hitech",
        payor: "CTI",
        field: "admissions",
        connector: 1408,
        dashboard: 1400,
      },
    ]);
    expect(r.stale).toBe(true);
  });
});
