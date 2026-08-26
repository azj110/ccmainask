import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";

describe("Aster shell", () => {
  it("renders accessible placeholders without fake patient metrics", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain("Aster Hospitals Command Center");
    expect(html).toContain("No live patient data loaded");
    expect(html).toContain("Freshness unavailable");
    expect(html).toContain("Authorized scope denied");
    expect(html).not.toMatch(/OP to IP\\s+\\d/);
  });
});
