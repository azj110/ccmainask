import { describe, expect, it } from "vitest";
import { APP_SHUTDOWN_FORCE_TIMEOUT_MS, startServer } from "../src/server.js";

describe("api server shutdown budget", () => {
  it("keeps the app force-exit timeout above the 60 second dependency and request budget", () => {
    expect(APP_SHUTDOWN_FORCE_TIMEOUT_MS).toBe(65_000);
    expect(APP_SHUTDOWN_FORCE_TIMEOUT_MS).toBeGreaterThan(60_000);
  });
  it("rejects an unknown runtime profile before constructing providers or listening", async () => {
    await expect(
      startServer({ ASTER_RUNTIME_PROFILE: "non-clinical" }),
    ).rejects.toThrow(/Unsupported runtime profile/);
  });
});
