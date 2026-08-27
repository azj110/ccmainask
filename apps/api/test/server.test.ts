import { describe, expect, it } from "vitest";
import { APP_SHUTDOWN_FORCE_TIMEOUT_MS } from "../src/server.js";

describe("api server shutdown budget", () => {
  it("keeps the app force-exit timeout above the 60 second dependency and request budget", () => {
    expect(APP_SHUTDOWN_FORCE_TIMEOUT_MS).toBe(65_000);
    expect(APP_SHUTDOWN_FORCE_TIMEOUT_MS).toBeGreaterThan(60_000);
  });
});
