import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestAuthDependencies } from "./test-auth-fixtures.js";
import { createApp, validateEnv } from "../src/app.js";

describe("api foundation", () => {
  it("exposes health, readiness, and version endpoints", async () => {
    const app = createApp({
      env: "test",
      port: 0,
      releaseId: "test-release",
      allowedOrigin: "http://localhost:5173",
      authSessionSecret: null,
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

  it("requires a strong session secret in production config", () => {
    expect(() =>
      validateEnv({
        NODE_ENV: "production",
        APP_RELEASE_ID: "release-1",
        ALLOWED_ORIGIN: "https://command.example.com",
      }),
    ).toThrow(/AUTH_SESSION_SECRET/);

    expect(() =>
      validateEnv({
        NODE_ENV: "production",
        APP_RELEASE_ID: "release-1",
        ALLOWED_ORIGIN: "https://command.example.com",
        AUTH_SESSION_SECRET: "too-short",
      }),
    ).toThrow(/AUTH_SESSION_SECRET/);

    expect(
      validateEnv({
        NODE_ENV: "production",
        APP_RELEASE_ID: "release-1",
        ALLOWED_ORIGIN: "https://command.example.com",
        AUTH_SESSION_SECRET: "0123456789abcdef0123456789abcdef",
      }),
    ).toMatchObject({
      env: "production",
      authSessionSecret: "0123456789abcdef0123456789abcdef",
    });
  });

  it("fails closed before creating production routes without auth dependencies", () => {
    expect(() =>
      createApp({
        env: "production",
        port: 3000,
        releaseId: "release-1",
        allowedOrigin: "https://command.example.com",
        authSessionSecret: "0123456789abcdef0123456789abcdef",
      }),
    ).toThrow(/auth dependencies/i);
  });

  it("uses explicit safe defaults for test", () => {
    expect(validateEnv({ NODE_ENV: "test" })).toMatchObject({
      env: "test",
      releaseId: "local-test",
      allowedOrigin: "http://localhost:5173",
    });
  });
});

describe("auth routes and policy enforcement", () => {
  it("rejects invalid login bodies without enumerating users", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });

    await request(app)
      .post("/auth/login")
      .send({ username: "", password: "" })
      .expect(400, { error: "invalid_request" });
  });

  it("returns the same login failure for unknown users and bad passphrases", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });

    await request(app)
      .post("/auth/login")
      .send(loginBody("missing.user", testPassphrase()))
      .expect(401, { error: "invalid_credentials" });

    await request(app)
      .post("/auth/login")
      .send(loginBody("unit.operator", "wrong passphrase"))
      .expect(401, { error: "invalid_credentials" });
  });

  it("denies login for locked accounts with a non-enumerating response", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });

    await request(app)
      .post("/auth/login")
      .send(loginBody("locked.user", testPassphrase()))
      .expect(423, { error: "login_unavailable" });
  });

  it("restores, protects, and revokes server-side sessions", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });

    const login = await request(app)
      .post("/auth/login")
      .send(loginBody("unit.operator", testPassphrase()))
      .expect(200);
    const cookie = login.headers["set-cookie"];

    await request(app)
      .get("/auth/session")
      .set("Cookie", cookie)
      .expect(200)
      .expect(({ body }) => {
        expect(body.principal).toMatchObject({
          userId: "user-unit",
          roleId: "unit_operator",
        });
      });

    await request(app)
      .get("/m2/protected")
      .query({ orgId: "aster-india", clusterId: "south", unitId: "kochi" })
      .set("Cookie", cookie)
      .expect(200, { status: "permitted" });

    await request(app).post("/auth/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/auth/session").set("Cookie", cookie).expect(401);
  });

  it("fails closed for expired and revoked sessions", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });

    const expiredCookie = await auth.fixtures.issueCookie("expired.user");
    await request(app)
      .get("/m2/protected")
      .set("Cookie", expiredCookie)
      .expect(401, { error: "unauthenticated" });

    const revokedCookie = await auth.fixtures.issueCookie("revoked.user");
    await request(app)
      .get("/m2/protected")
      .set("Cookie", revokedCookie)
      .expect(401, { error: "unauthenticated" });
  });

  it("denies missing scope and cross-boundary requests", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app).get("/m2/protected").set("Cookie", cookie).expect(403);
    await request(app)
      .get("/m2/protected")
      .query({ orgId: "other-org", clusterId: "south", unitId: "kochi" })
      .set("Cookie", cookie)
      .expect(403);
    await request(app)
      .get("/m2/protected")
      .query({ orgId: "aster-india", clusterId: "north", unitId: "kochi" })
      .set("Cookie", cookie)
      .expect(403);
    await request(app)
      .get("/m2/protected")
      .query({ orgId: "aster-india", clusterId: "south", unitId: "delhi" })
      .set("Cookie", cookie)
      .expect(403);
  });

  it("denies patient-detail and export without separate gates", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), { auth });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/m2/protected")
      .query({
        orgId: "aster-india",
        clusterId: "south",
        unitId: "kochi",
        patientDetail: "true",
      })
      .set("Cookie", cookie)
      .expect(403);

    await request(app)
      .get("/m2/protected")
      .query({
        orgId: "aster-india",
        clusterId: "south",
        unitId: "kochi",
        exportId: "m2-export",
      })
      .set("Cookie", cookie)
      .expect(403);
  });
});

function testConfig() {
  return {
    env: "test" as const,
    port: 0,
    releaseId: "test-release",
    allowedOrigin: "http://localhost:5173",
    authSessionSecret: null,
  };
}

function loginBody(username: string, passphrase: string) {
  return {
    username,
    password: passphrase,
  };
}

function testPassphrase(): string {
  return ["test", "passphrase", "only"].join(" ");
}

async function loginCookie(
  app: ReturnType<typeof createApp>,
  username: string,
): Promise<string> {
  const response = await request(app)
    .post("/auth/login")
    .send(loginBody(username, testPassphrase()))
    .expect(200);
  const cookie = response.headers["set-cookie"];
  if (Array.isArray(cookie) && cookie[0]) {
    return cookie[0];
  }
  if (typeof cookie === "string") {
    return cookie;
  }
  throw new Error("missing set-cookie header");
}
