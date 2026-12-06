import { describe, expect, it } from "vitest";
import {
  DATA_STATUS_TOOL,
  TOOLS,
  ToolInputError,
  callDataStatus,
  withFeedWarning,
  type FeedgateContext,
  type Read,
} from "../src/talk/tools.js";
import { DATA_TOOLS } from "../src/talk/connector-data.js";
import { RULES_TOOL } from "../src/talk/connector-analyst.js";
import { createFeedGate, readFeedSnapshot } from "../src/action/feed-gate.js";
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

/** The dashboard's own scope read, as the signed-in user: only these units. */
const shellFor =
  (unitIds: string[]): Read =>
  async (path) =>
    path.startsWith("/api/octa/payload?detail=shell")
      ? {
          status: 200,
          body: {
            scope: {
              role: "unit-head",
              units: unitIds.map((unitId) => ({ unitId, name: unitId })),
            },
          },
        }
      : { status: 404, body: {} };

const ctxFor = (
  state: Parameters<typeof fakeRunner>[0],
  mine: string[],
): FeedgateContext => {
  const { run } = fakeRunner(state);
  return {
    readFn: shellFor(mine),
    userId: "u1",
    gate: createFeedGate({
      load: () => readFeedSnapshot(run, "cc_ai_m"),
      now: () => NOW,
    }),
    now: () => NOW,
  };
};

const missingNampally = () => ({
  rows: setRow(fullRows(ALL), "nampally", YESTERDAY, "admission", 0),
  refreshedAt: REFRESHED,
});

describe("data_status tool (US-0.4)", () => {
  it("marks the unit and day incomplete with the reason and feed counts", async () => {
    const out = (await callDataStatus(
      {},
      ctxFor(missingNampally(), ["nampally", "hitech"]),
    )) as Record<string, unknown>;
    expect(out.checked).toEqual({ from: "2026-11-30", to: YESTERDAY });
    expect(out.refresh).toEqual({
      ranToday: true,
      refreshedAt: "2026-12-07T04:17:00.000Z",
    });
    expect(out.units).toEqual(["Nampally", "Hitech City"]);
    expect(out.completeUnitDays).toBe(13);
    expect(out.incomplete).toEqual([
      {
        unit: "Nampally",
        day: YESTERDAY,
        reason: "admission feed has no rows",
        feeds: {
          opd: { rows: 100, floor: 50, ok: true },
          admission: { rows: 0, floor: 50, ok: false },
          advice: { rows: 100, floor: 50, ok: true },
          crm: { rows: 100, floor: 50, ok: true },
        },
      },
    ]);
  });

  it("is scoped: another unit's gap is not shown, and asking for it is refused with the allowed list", async () => {
    const ctx = ctxFor(missingNampally(), ["hitech"]);
    const out = (await callDataStatus({}, ctx)) as Record<string, unknown>;
    expect(out.incomplete).toEqual([]);
    await expect(callDataStatus({ units: ["nampally"] }, ctx)).rejects.toThrow(
      new ToolInputError("Not in your units. You may see: hitech."),
    );
  });

  it("a user with no units sees nothing (fails closed)", async () => {
    const out = (await callDataStatus(
      {},
      ctxFor(missingNampally(), []),
    )) as Record<string, unknown>;
    expect(out.units).toEqual([]);
    expect(out.incomplete).toEqual([]);
  });

  it("a refresh that did not run shows every one of the caller's units", async () => {
    const out = (await callDataStatus(
      {},
      ctxFor(
        {
          rows: fullRows(ALL, "2026-12-06"),
          refreshedAt: "2026-12-06 04:15:00",
        },
        ["hitech", "raipur"],
      ),
    )) as {
      refresh: { ranToday: boolean };
      incomplete: { unit: string; day: string }[];
    };
    expect(out.refresh.ranToday).toBe(false);
    expect(out.incomplete.map((i) => `${i.unit} ${i.day}`)).toEqual([
      `Hitech City ${YESTERDAY}`,
      `Raipur ${YESTERDAY}`,
    ]);
  });

  it("unknown is null plus a reason, never 0", async () => {
    const failing = ctxFor({ rows: [], refreshedAt: REFRESHED, fail: true }, [
      "hitech",
    ]);
    expect(await callDataStatus({}, failing)).toEqual({
      status: null,
      reason: "data status could not be read",
    });
    expect(await callDataStatus({}, { ...failing, gate: null })).toEqual({
      status: null,
      reason: "data status is not available on this server",
    });
  });

  it("says that days before the checked window are unknown", async () => {
    const out = (await callDataStatus(
      { from: "2026-11-01", to: "2026-11-30" },
      ctxFor(missingNampally(), ["hitech"]),
    )) as Record<string, unknown>;
    expect(out.notChecked).toContain("not checked");
    await expect(
      callDataStatus(
        { from: "2026-12-05", to: "2026-12-01" },
        ctxFor(missingNampally(), ["hitech"]),
      ),
    ).rejects.toThrow(ToolInputError);
  });

  it("keeps the tool list inside the token budget with data_status added", () => {
    // The same list and limit as talk-connector.test.ts (a signed-in non-admin), plus data_status.
    const listed = [
      ...DATA_TOOLS.filter((t) => t.name !== "review_notes"),
      ...TOOLS,
      RULES_TOOL,
      DATA_STATUS_TOOL,
    ];
    expect(JSON.stringify(listed).length).toBeLessThan(12000);
  });
});

describe("warning line on tool answers (US-0.5)", () => {
  it("adds one line naming the unit and day when the dates cover it", async () => {
    const ctx = ctxFor(missingNampally(), ["nampally", "hitech"]);
    const out = (await withFeedWarning(
      "kpi_summary",
      { units: ["all"], from: "2026-12-01", to: "2026-12-06" },
      { rows: 1 },
      ctx,
    )) as Record<string, unknown>;
    expect(out.dataWarning).toBe(
      "Data warning: incomplete data for Nampally on 2026-12-06. Figures covering these days may be low; call data_status for detail.",
    );
    expect(out.rows).toBe(1);
    const text = await withFeedWarning(
      "query_data",
      { from: "2026-12-06", to: "2026-12-06" },
      "a,b\n1,2",
      ctx,
    );
    expect(text).toBe(`${out.dataWarning}\na,b\n1,2`);
  });

  it("adds nothing when the dates, the units asked or the caller's scope don't cover it", async () => {
    const ctx = ctxFor(missingNampally(), ["nampally", "hitech"]);
    const out = { rows: 1 };
    expect(
      await withFeedWarning(
        "kpi_summary",
        { units: ["nampally"], from: "2026-12-01", to: "2026-12-05" },
        out,
        ctx,
      ),
    ).toBe(out);
    expect(
      await withFeedWarning(
        "kpi_summary",
        { units: ["hitech"], from: "2026-12-01", to: "2026-12-06" },
        out,
        ctx,
      ),
    ).toBe(out);
    expect(
      await withFeedWarning(
        "kpi_summary",
        { from: "2026-12-01", to: "2026-12-06" },
        out,
        ctxFor(missingNampally(), ["hitech"]),
      ),
    ).toBe(out);
    expect(await withFeedWarning("define", { term: "opip" }, out, ctx)).toBe(
      out,
    );
    expect(
      await withFeedWarning(
        "kpi_summary",
        { from: "2026-12-01", to: "2026-12-06" },
        out,
        { ...ctx, gate: null },
      ),
    ).toBe(out);
  });

  it("covers month arguments and the dashboard tools' default dates", async () => {
    const ctx = ctxFor(missingNampally(), ["nampally"]);
    const byMonth = (await withFeedWarning(
      "op_to_ip",
      { units: ["nampally"], from_month: "2026-12", to_month: "2026-12" },
      {},
      ctx,
    )) as Record<string, unknown>;
    expect(byMonth.dataWarning).toContain("Nampally on 2026-12-06");
    const byDefault = (await withFeedWarning(
      "get_kpis",
      {},
      {},
      ctx,
    )) as Record<string, unknown>;
    expect(byDefault.dataWarning).toContain("Nampally on 2026-12-06");
  });

  it("says completeness could not be checked when the read fails", async () => {
    const ctx = ctxFor({ rows: [], refreshedAt: REFRESHED, fail: true }, [
      "hitech",
    ]);
    const out = (await withFeedWarning(
      "kpi_summary",
      { from: "2026-12-01", to: "2026-12-06" },
      {},
      ctx,
    )) as Record<string, unknown>;
    expect(out.dataWarning).toBe(
      "Data warning: data completeness could not be checked for these dates.",
    );
  });

  it("data_status itself carries no extra line", async () => {
    const ctx = ctxFor(missingNampally(), ["nampally"]);
    const out = { x: 1 };
    expect(
      await withFeedWarning(
        "data_status",
        { from: "2026-12-01", to: "2026-12-06" },
        out,
        ctx,
      ),
    ).toBe(out);
  });
});
