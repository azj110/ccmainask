import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SOURCE_PROVEN_TOOLTIP_TEXT } from "./source-proven-tooltips.js";
import { HelpTooltip, sanitizeTooltipText } from "./help-tooltip.js";

describe("HelpTooltip", () => {
  it("sanitizes static tooltip copy before rendering", () => {
    expect(
      sanitizeTooltipText("  OPD\tconsults\u0000 billed \n in HIS  "),
    ).toBe("OPD consults billed in HIS");
  });

  it("keeps the pipeline tooltip text source-exact, including the em dash", () => {
    expect(SOURCE_PROVEN_TOOLTIP_TEXT.pipelineNotMarked).toBe(
      "Leads with challenge = 'Not marked' — pure CRM indiscipline.",
    );
  });

  it("does not expose tooltip accessibility wiring while closed", () => {
    const html = renderToStaticMarkup(
      <HelpTooltip
        label="OPD Billed"
        text="OPD consults billed in HIS during the window."
      />,
    );

    expect(html).toContain('aria-label="About OPD Billed"');
    expect(html).not.toContain("aria-describedby=");
    expect(html).not.toContain('role="tooltip"');
    expect(html).not.toContain("OPD consults billed in HIS during the window.");
  });
});
