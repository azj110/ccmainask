import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDefaultShellState } from "../../shell/url-state.js";
import { FeatureSurfaceOutlet } from "./FeatureSurfaceOutlet.js";

const REFERENCE_NOW = new Date("2026-08-27T00:00:00+05:30");

function renderView(
  view:
    | "compliance"
    | "conversion"
    | "advised"
    | "pipeline"
    | "slm"
    | "reports"
    | "settings",
  petEnabled = false,
) {
  return renderToStaticMarkup(
    <FeatureSurfaceOutlet
      petEnabled={petEnabled}
      state={{
        ...createDefaultShellState(REFERENCE_NOW),
        view,
      }}
    />,
  );
}

describe("FeatureSurfaceOutlet", () => {
  it("renders the authoritative compliance shell hierarchy without governed rows", () => {
    const html = renderView("compliance");

    expect(html).toContain("Point in Time");
    expect(html).toContain("Trendline");
    expect(html).toContain("Detailed Compliance Report");
    expect(html).toContain("Coordinator Compliance Report");
    expect(html).toContain("Capture, not billed");
    expect(html).toContain("Billed, not captured");
    // ponytail: synthetic sandbox values replace "Not configured".
    expect(html).toContain("Sandbox");
    expect(html).toContain("Department drill unavailable");
  });

  it("renders the authoritative conversion shell hierarchy and safe controls", () => {
    const html = renderView("conversion");

    expect(html).toContain("Conversion report");
    expect(html).toContain("Choose columns");
    expect(html).toContain("Lead Lost Details");
    expect(html).toContain("Lead Source");
    expect(html).toContain("Conversion - Admission");
    expect(html).toContain("Conversion - OPP");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-labelledby="page-title"');
    expect(html).toContain('role="tabpanel"');
    expect(html).not.toContain("Conversion - PET-CT");
    expect(renderView("conversion", true)).toContain("Conversion - PET-CT");
  });

  it("renders the authoritative advised shell hierarchy and service cards", () => {
    const html = renderView("advised");

    expect(html).toContain("Service-Level Advisory");
    expect(html).toContain("Department and Doctor Advices Report");
    expect(html).toContain("Top 5 Advised Procedures and Surgeries");
    expect(html).toContain("Top 5 Diagnosis");
    expect(html).toContain("OP to IP");
    expect(html).toContain("OP to Pharmacy");
    expect(html).not.toContain("OP to PET-CT");
    expect(renderView("advised", true)).toContain("OP to PET-CT");
  });

  it("renders the authoritative pipeline shell hierarchy and detail entry points", () => {
    const html = renderView("pipeline");

    expect(html).toContain("Pipeline Value");
    expect(html).toContain("Lead age distribution");
    expect(html).toContain("Challenge-wise pipeline");
    expect(html).toContain("SLM-wise pipeline");
    expect(html).toContain("full UHID detail");
  });

  it("renders the authoritative slm shell hierarchy and full-detail buttons", () => {
    const html = renderView("slm");

    expect(html).toContain("Output Metrics");
    expect(html).toContain("Input Metrics");
    expect(html).toContain("Detailed SLM Conversion Report");
    expect(html).toContain("Full Detail View");
  });

  it("renders the draft-only reports surface shell", () => {
    const html = renderView("reports");

    expect(html).toContain("Custom Report Builder");
    expect(html).toContain("Governed persistence unavailable");
    expect(html).toContain("Report preview schema");
  });

  it("renders the draft-only settings surface shell", () => {
    const html = renderView("settings");

    expect(html).toContain("Access control");
    expect(html).toContain("KPI status bands");
    expect(html).toContain("Insight diagnostics");
  });
});
