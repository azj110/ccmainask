import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp, validateEnv } from "./app.js";

describe("api foundation", () => {
  it("exposes health, readiness, and version endpoints", async () => {
    const app = createApp({
      env: "test",
      port: 0,
      releaseId: "test-release",
      allowedOrigin: "http://localhost:5173",
    });

    await request(app).get("/health").expect(200, { status: "ok" });
    await request(app).get("/ready").expect(200, { status: "ready" });
    const version = await request(app).get("/version").expect(200);
    expect(version.body).toEqual({
      name: "aster-command-center-api",
      releaseId: "test-release",
    });
  });

  it("fails production startup when required environment is invalid", () => {
    expect(() => validateEnv({ NODE_ENV: "production" })).toThrow(
      /APP_RELEASE_ID/,
    );
  });

  it("uses explicit safe defaults for test", () => {
    expect(validateEnv({ NODE_ENV: "test" })).toMatchObject({
      env: "test",
      releaseId: "local-test",
      allowedOrigin: "http://localhost:5173",
    });
  });
});
