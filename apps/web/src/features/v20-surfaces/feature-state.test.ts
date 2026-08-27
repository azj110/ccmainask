import { describe, expect, it } from "vitest";
import {
  type AdvisedSurfaceState,
  ADVISED_SERVICE_KEYS,
  CONVERSION_COLUMN_KEYS,
  CONVERSION_TAB_KEYS,
  createInitialConversionColumnsState,
  createInitialConversionSortState,
  getVisibleConversionColumns,
  selectAdvisedService,
  toggleConversionColumn,
  toggleFeatureViewMode,
  toggleNamedDrill,
  toggleSortDirection,
} from "./feature-state.js";

describe("feature-state helpers", () => {
  it("preserves the authoritative tab, service, and column inventories", () => {
    expect(CONVERSION_TAB_KEYS).toEqual([
      "service",
      "admission",
      "opp",
      "linac",
      "pet-ct",
      "ct-scan",
      "mri",
    ]);
    expect(ADVISED_SERVICE_KEYS).toEqual([
      "opip",
      "opp",
      "pet",
      "ct",
      "mri",
      "pharm",
      "lab",
    ]);
    expect(CONVERSION_COLUMN_KEYS).toHaveLength(17);
  });

  it("toggles point-in-time and trendline modes without leaking route state to the URL", () => {
    expect(toggleFeatureViewMode("pit")).toBe("trend");
    expect(toggleFeatureViewMode("trend")).toBe("pit");
  });

  it("keeps the first conversion column locked while toggling the others", () => {
    const initial = createInitialConversionColumnsState();

    expect(getVisibleConversionColumns(initial)[0]).toBe("department");
    const afterHidden = toggleConversionColumn(initial, "department");
    expect(getVisibleConversionColumns(afterHidden)[0]).toBe("department");

    const next = toggleConversionColumn(initial, "opd-billed");
    expect(getVisibleConversionColumns(next)).not.toContain("opd-billed");
    expect(
      getVisibleConversionColumns(toggleConversionColumn(next, "opd-billed")),
    ).toContain("opd-billed");
  });

  it("cycles conversion sort state on repeat header activation", () => {
    const initial = createInitialConversionSortState();
    const nextColumn = toggleSortDirection(initial, "admitted-his");
    expect(nextColumn).toEqual({ key: "admitted-his", direction: "desc" });

    const next = toggleSortDirection(initial, "opd-billed");
    expect(next).toEqual({ key: "opd-billed", direction: "asc" });

    const flipped = toggleSortDirection(next, "opd-billed");
    expect(flipped).toEqual({ key: "opd-billed", direction: "desc" });
  });

  it("tracks named drill expansion independently", () => {
    const initial = new Set<string>();
    const opened = toggleNamedDrill(initial, "compliance-departments");
    expect(opened.has("compliance-departments")).toBe(true);

    const closed = toggleNamedDrill(opened, "compliance-departments");
    expect(closed.has("compliance-departments")).toBe(false);
  });

  it("selects an advised service and collapses the expanded drill shell", () => {
    const initial: AdvisedSurfaceState = {
      activeService: "opip",
      isDepartmentOpen: true,
    };

    expect(selectAdvisedService(initial, "pharm")).toEqual({
      activeService: "pharm",
      isDepartmentOpen: false,
    });
    expect(selectAdvisedService(initial, "opip")).toEqual({
      activeService: "opip",
      isDepartmentOpen: false,
    });
  });
});
