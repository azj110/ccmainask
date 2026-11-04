import { describe, expect, it, vi } from "vitest";
import { listConversionSavedViews } from "../features/v20-surfaces/conversion-saved-view.js";
import { readOppServiceList } from "../features/v20-surfaces/opp-service-list.js";
import {
  readPetCapability,
  readPetCapabilityHistory,
} from "../features/v20-surfaces/pet-capability.js";
import {
  readServiceWindow,
  readServiceWindowHistory,
} from "../features/v20-surfaces/service-window.js";
import { createAppRuntime } from "../secure-app.js";
import { NONCLINICAL_SHELL_AUTHORITY } from "./authority.js";
import { stagePath } from "./stage-path.js";
import { createDefaultShellState, toUrl } from "./url-state.js";

describe("same-origin stage paths", () => {
  it("preserves root behavior and prefixes both API and share URLs", () => {
    expect(stagePath("/auth/session", "/")).toBe("/auth/session");
    expect(stagePath("/api/v1/settings?unit=1", "/uat/")).toBe(
      "/uat/api/v1/settings?unit=1",
    );
    expect(stagePath("/?view=settings", "/uat/")).toBe("/uat/?view=settings");
  });

  it.each([
    ["/auth/session", "https://example.com/"],
    ["/auth/session", "//example.com/"],
    ["/auth/session", "/uat"],
    ["/auth/session", "/uat/../"],
    ["//example.com/auth", "/uat/"],
    ["https://example.com/auth", "/uat/"],
    ["/api/%2e%2e/auth", "/uat/"],
    ["/api/%2f/auth", "/uat/"],
    ["/api/../auth", "/uat/"],
    ["/api/%ZZ", "/uat/"],
    ["/api\\auth", "/uat/"],
  ])("rejects unsafe path %s with base %s", (path, base) => {
    expect(() => stagePath(path, base)).toThrow("Invalid same-origin");
  });

  it("prefixes every credentialed browser caller under a Vite stage", async () => {
    vi.stubEnv("BASE_URL", "/uat/");
    try {
      const urls: string[] = [];
      const request: typeof fetch = async (input) => {
        urls.push(String(input));
        return new Response(null, { status: 503 });
      };
      const scope = {
        orgId: "nonclinical",
        clusterId: "sandbox",
        unitId: "unit-1",
      };
      const runtime = createAppRuntime({
        authority: NONCLINICAL_SHELL_AUTHORITY,
        fetch: request,
      });
      await runtime.bootstrapSession();
      await readServiceWindow(scope, request);
      await readServiceWindowHistory(scope, request);
      await readPetCapability(scope, request);
      await readPetCapabilityHistory(scope, request);
      await readOppServiceList(scope, request);
      await listConversionSavedViews(scope, "synthetic-admin", request);
      expect(toUrl(createDefaultShellState())).toMatch(/^\/uat\/\?/);
      expect(urls).toEqual([
        "/uat/auth/session",
        expect.stringContaining("/uat/api/v1/settings/service-window/unit-1?"),
        expect.stringContaining(
          "/uat/api/v1/settings/service-window/unit-1/history?",
        ),
        expect.stringContaining("/uat/api/v1/settings/pet-capability/unit-1?"),
        expect.stringContaining(
          "/uat/api/v1/settings/pet-capability/unit-1/history?",
        ),
        expect.stringContaining("/uat/api/v1/settings/opp-services/unit-1?"),
        expect.stringContaining("/uat/api/v1/conversion/saved-views/unit-1?"),
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
