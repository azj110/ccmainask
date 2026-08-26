import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppShell } from "./shell/AppShell.js";
import { SHELL_AUTHORITY } from "./shell/authority.js";
import { DEFAULT_SHELL_STATE } from "./shell/url-state.js";

describe("Aster shell", () => {
  it("renders the v20 shell landmarks and truthful placeholders", () => {
    const html = renderToStaticMarkup(
      <AppShell authority={SHELL_AUTHORITY} state={DEFAULT_SHELL_STATE} />,
    );

    expect(html).toContain("Skip to content");
    expect(html).toContain("Command Center");
    expect(html).toContain("Dashboard views");
    expect(html).toContain("Daily Operations Briefing");
    expect(html).toContain("OP to PET");
    expect(html).toContain("not connected");
    expect(html).toContain("Not configured");
    expect(html).toContain('aria-current="page"');
    expect(html).not.toMatch(
      /\b(?:patient(?:\s+id)?|uhid|mrn)\s*[:#-]?\s*[a-z]*\d[a-z0-9-]*/i,
    );
    expect(html).not.toMatch(/>0<\/dd>/);
  });

  it("renders doctor placeholder view without leaking undefined metadata", () => {
    const html = renderToStaticMarkup(
      <AppShell
        authority={SHELL_AUTHORITY}
        state={{
          ...DEFAULT_SHELL_STATE,
          view: "doctor",
          doctor: "doctor-void",
        }}
      />,
    );

    expect(html).toContain("Doctor detail not connected");
    expect(html).not.toContain("undefined");
  });
});
