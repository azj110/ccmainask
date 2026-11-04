import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDefaultShellState } from "../../shell/url-state.js";
import {
  CHART_TYPE_OPTIONS,
  EXCEPTION_DIRECTION_OPTIONS,
  OPP_FULFILMENT_OPTIONS,
  REPORT_UNIT_PLACEHOLDER,
  REPORT_GROUP_BY_OPTIONS,
  getGovernedDraftScopeKey,
  sanitizeDraftNumber,
  sanitizeDraftText,
} from "./governed-draft-state.js";
import { buildConversionDemo } from "./demo-data.js";
import { ConversionSurface, OppPanel } from "./routes/ConversionSurface.js";
import { ReportsSurface } from "./routes/ReportsSurface.js";
import { SettingsSurface } from "./routes/SettingsSurface.js";

const REFERENCE_NOW = new Date("2026-08-27T00:00:00+05:30");

describe("governed draft surfaces", () => {
  it("preserves only the source-proven static selector inventories", () => {
    expect(CHART_TYPE_OPTIONS).toEqual([
      { value: "", label: "None" },
      { value: "bar", label: "Bar" },
      { value: "line", label: "Line" },
      { value: "pie", label: "Pie" },
      { value: "doughnut", label: "Doughnut" },
    ]);
    expect(REPORT_GROUP_BY_OPTIONS).toEqual([
      { value: "dept", label: "Department" },
      { value: "doctor", label: "Doctor (top 12)" },
    ]);
    expect(OPP_FULFILMENT_OPTIONS).toEqual([
      { value: "", label: "All" },
      { value: "in-house", label: "In-house" },
      { value: "outside", label: "Outside" },
    ]);
    expect(EXCEPTION_DIRECTION_OPTIONS).toEqual([
      { value: "below", label: "falls below" },
      { value: "above", label: "exceeds" },
    ]);
  });

  it("sanitizes bounded text and numeric draft inputs for display only", () => {
    expect(
      sanitizeDraftText("  Draft\t view<script>alert(1)</script>  ", 18),
    ).toBe("Draft viewscriptal");
    expect(sanitizeDraftText("%%%%", 10)).toBe("%%%%");
    expect(sanitizeDraftNumber(" 10a.2.5%% ", 6)).toBe("10.25");
    expect(sanitizeDraftNumber("abc", 4)).toBe("");
  });

  it("derives the local draft reset key from same-view scope only", () => {
    expect(
      getGovernedDraftScopeKey({
        ...createDefaultShellState(REFERENCE_NOW),
        view: "reports",
      }),
    ).toBe("unit|south|HITECH|");
    expect(
      getGovernedDraftScopeKey({
        ...createDefaultShellState(REFERENCE_NOW),
        view: "reports",
        cluster: "north",
        unit: "DELHI",
      }),
    ).toBe("unit|north|DELHI|");
  });

  it("renders the reports draft builder without shell-derived units, sample dates, fake rows, or enabled generation", () => {
    const html = renderToStaticMarkup(
      <ReportsSurface
        state={{
          ...createDefaultShellState(REFERENCE_NOW),
          view: "reports",
        }}
      />,
    );

    expect(html).toContain("Draft only");
    expect(html).toContain("Custom Report Builder");
    expect(html).toContain('id="rep-unit"');
    expect(html).toContain('id="cb-chart-type"');
    expect(html).toContain('id="cb-chart-metric"');
    expect(html).toContain('id="cb-chart-group"');
    expect(html).toContain("Governed persistence unavailable");
    expect(html).toContain(
      "The report builder shell is available, but governed report generation is pending.",
    );
    expect(html).toContain(REPORT_UNIT_PLACEHOLDER);
    expect(html).toContain("Report preview schema");
    expect(html).not.toContain("2026-03-01");
    expect(html).not.toContain("Kochi");
    expect(html).not.toContain("Delhi");
    expect(html).toContain("Generate report (unavailable)");
  });

  it("shows a disabled per-unit service window until an authorized API response loads", () => {
    const html = renderToStaticMarkup(
      <SettingsSurface
        state={{ ...createDefaultShellState(REFERENCE_NOW), view: "settings" }}
        serviceWindowScope={{
          orgId: "aster-india",
          clusterId: "south",
          unitId: "HITECH",
        }}
      />,
    );
    expect(html).toContain("Service time window");
    expect(html).toContain("Loading approved window");
    expect(html).toContain("Approve &amp; save");
    expect(html).toContain("Governed persistence unavailable");
    expect(html).not.toContain('value="7"');
  });

  it("renders the settings draft sections with editable numeric inputs and blocked governed writes", () => {
    const html = renderToStaticMarkup(
      <SettingsSurface
        state={{
          ...createDefaultShellState(REFERENCE_NOW),
          view: "settings",
        }}
      />,
    );

    expect(html).toContain("Draft only");
    expect(html).toContain("Access control");
    expect(html).toContain("Rule Engine");
    expect(html).toContain("KPI status bands");
    expect(html).toContain("Insight diagnostics");
    expect(html).toContain("Exception Management");
    expect(html).toContain("Metric Owners");
    expect(html).toContain("Governed persistence unavailable");
    expect(html).toContain(
      "Other governed settings and access-management writes are pending.",
    );
    expect(html).toContain("+ Add user unavailable");
    expect(html).toContain('id="sb-on"');
    expect(html).toContain('id="dg-staleJump"');
    expect(html).not.toContain("name@carehospitals.com");
    expect(html).not.toContain("Save owners");
  });

  it("renders conversion template drafts with local reset, save disabled, and without prototype storage", () => {
    const html = renderToStaticMarkup(
      <ConversionSurface
        state={{
          ...createDefaultShellState(REFERENCE_NOW),
          view: "conversion",
        }}
      />,
    );

    expect(html).toContain('id="conv-tpl-sel"');
    expect(html).toContain('id="conv-tpl-name"');
    expect(html).toContain("View: All columns");
    expect(html).toContain("Reset (all columns)");
    expect(html).toContain("Save view unavailable");
    expect(html).not.toContain("localStorage");
  });

  it("renders OPP draft filters with static fulfilment choices and no fake department inventory", () => {
    const html = renderToStaticMarkup(
      <OppPanel
        demo={buildConversionDemo(createDefaultShellState(REFERENCE_NOW))}
        oppDepartment=""
        oppFulfilment=""
        onDepartmentChange={() => undefined}
        onFulfilmentChange={() => undefined}
        onOpenModal={() => undefined}
      />,
    );

    expect(html).toContain('id="opp-dept"');
    expect(html).toContain('id="opp-ful"');
    expect(html).toContain("In-house");
    expect(html).toContain("Outside");
    expect(html).toContain("Governed department inventory unavailable");
  });
});
