import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestAuthDependencies } from "./test-auth-fixtures.js";
import { createApp, validateEnv } from "../src/app.js";
import type { OperationalSummaryResponse } from "@aster/contracts";
import type { ApiDependencies } from "../src/app.js";
import type {
  OperationalSummaryRepository,
  OperationalSummaryRequest,
} from "@aster/data";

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

  it("fails closed before creating production routes without operational summary dependencies", async () => {
    const auth = await createTestAuthDependencies();

    expect(() =>
      createApp(
        {
          env: "production",
          port: 3000,
          releaseId: "release-1",
          allowedOrigin: "https://command.example.com",
          authSessionSecret: "0123456789abcdef0123456789abcdef",
        },
        { auth: productionAuth(auth) },
      ),
    ).toThrow(/operational summary/i);
  });

  it("rejects production auth dependencies with a divergent session secret", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = {
      ...productionDependencies(auth),
      auth: {
        ...productionAuth(auth),
        sessionSecret: "different-session-secret-32-bytes",
      },
    };

    expect(() => createApp(productionConfig(), dependencies)).toThrow(
      /session secret/i,
    );
  });

  it("rejects production auth dependencies with a weakened cookie boundary", async () => {
    const auth = await createTestAuthDependencies();
    const production = productionAuth(auth);

    for (const cookie of [
      { ...production.cookie, secure: false },
      { ...production.cookie, httpOnly: false as true },
      { ...production.cookie, sameSite: "lax" as const },
      { ...production.cookie, path: "/app" as "/" },
    ]) {
      expect(() =>
        createApp(productionConfig(), {
          ...productionDependencies(auth),
          auth: { ...production, cookie },
        }),
      ).toThrow(/cookie/i);
    }
  });

  it("keeps nonproduction auth dependency overrides available", async () => {
    const auth = await createTestAuthDependencies();

    expect(() =>
      createApp(testConfig(), {
        auth: {
          ...auth,
          sessionSecret: "different-session-secret-32-bytes",
          cookie: { ...auth.cookie, secure: false, sameSite: "lax" },
        },
      }),
    ).not.toThrow();
  });

  it("requires readiness checks in production and fails closed until they pass", async () => {
    const auth = productionAuth(await createTestAuthDependencies());
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const governance = {
      async requestExport() {
        return { ok: false as const, code: "service_unavailable" as const };
      },
      async requestActionEmail() {
        return { ok: false as const, code: "service_unavailable" as const };
      },
      async getExportStatus() {
        return { ok: false as const, code: "not_found" as const };
      },
      async getActionEmailStatus() {
        return { ok: false as const, code: "not_found" as const };
      },
    };
    const rateLimiter = {
      async consume() {
        return true;
      },
    };

    expect(() =>
      createApp(productionConfig(), {
        auth,
        operationalSummaryRepository: repository,
        governanceService: governance,
        governanceRateLimiter: rateLimiter,
      }),
    ).toThrow(/readiness/i);

    const app = createApp(productionConfig(), {
      auth,
      operationalSummaryRepository: repository,
      governanceService: governance,
      governanceRateLimiter: rateLimiter,
      readinessChecks: [
        {
          name: "blocked",
          async check() {
            throw new Error("secret downstream detail");
          },
        },
      ],
    });
    await request(app).get("/ready").expect(503, { status: "not_ready" });
  });

  it("single-flights concurrent production readiness checks", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let calls = 0;
    let release: (() => void) | undefined;
    dependencies.readinessChecks = [
      {
        name: "shared",
        async check() {
          calls += 1;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    const first = request(app)
      .get("/ready")
      .then((response) => response);
    const second = request(app)
      .get("/ready")
      .then((response) => response);
    await waitUntil(() => calls === 1);
    release?.();

    await expect(first).resolves.toMatchObject({ status: 200 });
    await expect(second).resolves.toMatchObject({ status: 200 });
    expect(calls).toBe(1);
  });

  it("caches production readiness briefly and expires the cache", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let now = 1000;
    let calls = 0;
    dependencies.readiness = {
      cacheTtlMs: 100,
      now: () => now,
    };
    dependencies.readinessChecks = [
      {
        name: "cached",
        async check() {
          calls += 1;
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    await request(app).get("/ready").expect(200, { status: "ready" });
    await request(app).get("/ready").expect(200, { status: "ready" });
    now = 1200;
    await request(app).get("/ready").expect(200, { status: "ready" });

    expect(calls).toBe(2);
  });

  it("serves stale ready state while one background refresh handles floods", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let now = 1000;
    let calls = 0;
    let release: (() => void) | undefined;
    dependencies.readiness = {
      cacheTtlMs: 100,
      unhealthyBackoffMs: 100,
      now: () => now,
    };
    dependencies.readinessChecks = [
      {
        name: "redshift",
        async check() {
          calls += 1;
          if (calls > 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    await request(app).get("/ready").expect(200, { status: "ready" });
    now = 1200;
    const first = await request(app).get("/ready").expect(200, {
      status: "ready",
    });
    const second = await request(app).get("/ready").expect(200, {
      status: "ready",
    });

    expect(first.body).toEqual({ status: "ready" });
    expect(second.body).toEqual({ status: "ready" });
    expect(calls).toBe(2);
    release?.();
  });

  it("caches readiness failures without exposing dependency details", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let now = 1000;
    let calls = 0;
    let fail = true;
    dependencies.readiness = {
      cacheTtlMs: 100,
      unhealthyBackoffMs: 100,
      now: () => now,
    };
    dependencies.readinessChecks = [
      {
        name: "redshift",
        async check() {
          calls += 1;
          if (fail) {
            throw new Error("redshift password detail");
          }
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    const first = await request(app)
      .get("/ready")
      .expect(503, { status: "not_ready" });
    fail = false;
    await request(app).get("/ready").expect(503, { status: "not_ready" });
    now = 1200;
    await request(app).get("/ready").expect(200, { status: "ready" });

    expect(JSON.stringify(first.body)).not.toMatch(/redshift|password/i);
    expect(calls).toBe(2);
  });

  it("emits secret-safe readiness diagnostics for dependency errors", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    const diagnostics: unknown[] = [];
    dependencies.readiness = {
      log: (event) => diagnostics.push(event),
    };
    dependencies.readinessChecks = [
      {
        name: "redshift",
        async check() {
          throw new TypeError("select * from patient where uhid = 'secret'");
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    await request(app).get("/ready").expect(503, { status: "not_ready" });

    expect(diagnostics).toEqual([
      {
        event: "readiness_check_failed",
        routeId: "GET /ready",
        requestId: "ready-1",
        releaseId: "release-1",
        errorClass: "TypeError",
      },
    ]);
    expect(JSON.stringify(diagnostics)).not.toMatch(
      /select|patient|uhid|secret/i,
    );
  });

  it("returns and caches not_ready when a dependency ignores AbortSignal", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let aborted = false;
    let calls = 0;
    let release: (() => void) | undefined;
    dependencies.readiness = { timeoutMs: 100 };
    dependencies.readinessChecks = [
      {
        name: "ignored-abort",
        async check(signal) {
          calls += 1;
          signal?.addEventListener("abort", () => {
            aborted = true;
          });
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    const ready = request(app)
      .get("/ready")
      .then((response) => response);
    const response = await Promise.race([ready, delay(300).then(() => null)]);
    if (!response) {
      release?.();
      await ready;
    }

    expect(response?.status).toBe(503);
    expect(response?.body).toEqual({ status: "not_ready" });
    expect(aborted).toBe(true);
    await request(app).get("/ready").expect(503, { status: "not_ready" });
    expect(calls).toBe(1);
    release?.();
  });

  it("backs off failed readiness checks beyond the default cache edge", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let now = 1000;
    let calls = 0;
    let fail = true;
    dependencies.readiness = {
      now: () => now,
    };
    dependencies.readinessChecks = [
      {
        name: "redshift",
        async check() {
          calls += 1;
          if (fail) {
            throw new Error("redshift password detail");
          }
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    await request(app).get("/ready").expect(503, { status: "not_ready" });
    now = 2001;
    fail = false;
    await request(app).get("/ready").expect(503, { status: "not_ready" });
    expect(calls).toBe(1);

    now = 16_001;
    await request(app).get("/ready").expect(200, { status: "ready" });
    expect(calls).toBe(2);
  });

  it("bounds readiness checks with an AbortController timeout", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    let aborted = false;
    let calls = 0;
    let release: (() => void) | undefined;
    dependencies.readiness = { timeoutMs: 100 };
    dependencies.readinessChecks = [
      {
        name: "hung",
        async check(signal) {
          calls += 1;
          await new Promise<void>((resolve) => {
            release = resolve;
            signal?.addEventListener("abort", () => {
              aborted = true;
            });
          });
          throw new Error("late dependency detail");
        },
      },
    ];
    const app = createApp(productionConfig(), dependencies);

    const first = request(app)
      .get("/ready")
      .then((response) => response);
    await waitUntil(() => aborted);
    const second = request(app)
      .get("/ready")
      .then((response) => response);
    release?.();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);

    expect(firstResponse.status).toBe(503);
    expect(firstResponse.body).toEqual({ status: "not_ready" });
    expect(secondResponse.status).toBe(503);
    expect(secondResponse.body).toEqual({ status: "not_ready" });
    expect(aborted).toBe(true);
    expect(calls).toBe(1);
    expect(JSON.stringify(firstResponse.body)).not.toMatch(
      /dependency|detail/i,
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

describe("m4 Hitech operational summary route", () => {
  it("returns a validated aggregate response for an authenticated authorized unit", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    const response = await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(200);

    expect(response.body).toEqual(validResponse());
    expect(repository.calls).toEqual([
      {
        unitId: "HITECH",
        query: {
          ...operationalQuery(),
          payorIds: [],
          payorGroupIds: [],
        },
      },
    ]);
  });

  it("does not execute the repository without a valid session", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .expect(401, { error: "unauthenticated" });

    expect(repository.calls).toEqual([]);
  });

  it("does not execute the repository for wrong org, cluster, or unit tuples", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), orgId: "other-org" })
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });
    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), clusterId: "north" })
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });
    await request(app)
      .get("/api/units/DELHI/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });

    expect(repository.calls).toEqual([]);
  });

  it("does not execute the repository when dashboard.read is missing", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "no.dashboard");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });

    expect(repository.calls).toEqual([]);
  });

  it("returns 400 for malformed contract input and does not execute the repository", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), from: "2026-99-99" })
      .set("Cookie", cookie)
      .expect(400, { error: "invalid_request" });
    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), payorIds: "" })
      .set("Cookie", cookie)
      .expect(400, { error: "invalid_request" });

    expect(repository.calls).toEqual([]);
  });

  it.each([
    ["unknown query key", { basis: "op" }],
    ["singular payor alias", { payor: "payor-a" }],
    ["singular payorGroup alias", { payorGroup: "group-a" }],
    ["bracket payorIds alias", { "payorIds[]": "payor-a" }],
    ["bracket payorGroupIds alias", { "payorGroupIds[]": "group-a" }],
    ["duplicate scalar orgId", { orgId: ["aster-india", "aster-india"] }],
    ["duplicate scalar clusterId", { clusterId: ["south", "south"] }],
    ["duplicate scalar period", { period: ["MTD", "MTD"] }],
    ["duplicate scalar from", { from: ["2026-08-01", "2026-08-01"] }],
    ["duplicate scalar to", { to: ["2026-08-27", "2026-08-27"] }],
    ["duplicate scalar caseMix", { caseMix: ["All", "All"] }],
  ])(
    "returns 400 before repository access for %s",
    async (_label, queryOverride) => {
      const auth = await createTestAuthDependencies();
      const repository = new FakeOperationalSummaryRepository(validResponse());
      const app = createApp(testConfig(), {
        auth,
        operationalSummaryRepository: repository,
      });
      const cookie = await loginCookie(app, "unit.operator");

      await request(app)
        .get("/api/units/HITECH/operational-summary")
        .query({ ...operationalQuery(), ...queryOverride })
        .set("Cookie", cookie)
        .expect(400, { error: "invalid_request" });

      expect(repository.calls).toEqual([]);
    },
  );

  it("returns 422 for unsupported payor or case-mix mappings and does not execute the repository", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), payorIds: "payor-a" })
      .set("Cookie", cookie)
      .expect(422, { error: "unsupported_filter" });
    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), payorGroupIds: "group-a" })
      .set("Cookie", cookie)
      .expect(422, { error: "unsupported_filter" });
    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query({ ...operationalQuery(), caseMix: "Medical" })
      .set("Cookie", cookie)
      .expect(422, { error: "unsupported_filter" });

    expect(repository.calls).toEqual([]);
  });

  it("sanitizes repository failures", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(
      new Error("select * from patient where uhid = 'secret'"),
    );
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
  });

  it("emits exact secret-safe diagnostics for operational summary failures", async () => {
    const auth = await createTestAuthDependencies();
    const diagnostics: unknown[] = [];
    const repository = new FakeOperationalSummaryRepository(
      Object.assign(
        new TypeError("select * from patient where cookie = 'aster_sid'"),
        { query: "UHID 123456789" },
      ),
    );
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
      diagnostics: { log: (event: unknown) => diagnostics.push(event) },
    } as ApiDependencies & {
      diagnostics: { log(event: unknown): void };
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });

    expect(diagnostics).toEqual([
      {
        event: "operational_summary_failed",
        routeId: "GET /api/units/:unitId/operational-summary",
        releaseId: "test-release",
        requestId: "request-1",
        errorClass: "TypeError",
      },
    ]);
    expect(JSON.stringify(diagnostics)).not.toMatch(
      /select|patient|cookie|aster_sid|UHID|123456789/i,
    );
  });

  it("rejects invalid repository responses before sending", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository({
      ...validResponse(),
      metrics: [],
    });
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
    });
    const cookie = await loginCookie(app, "unit.operator");

    await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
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

  it("does not let different trusted sources lock a victim account globally", async () => {
    const auth = withLoginMaxFailures(await createTestAuthDependencies(), 2);
    const app = createApp(testConfig({ trustedProxyHops: 1 }), { auth });

    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.10")
      .send(loginBody("unit.operator", "wrong passphrase"))
      .expect(401, { error: "invalid_credentials" });
    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.11")
      .send(loginBody("unit.operator", "wrong passphrase"))
      .expect(401, { error: "invalid_credentials" });

    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.12")
      .send(loginBody("unit.operator", testPassphrase()))
      .expect(200);
  });

  it("bounds same account and trusted source without trusting body source fields", async () => {
    const auth = withLoginMaxFailures(await createTestAuthDependencies(), 2);
    const app = createApp(testConfig({ trustedProxyHops: 1 }), { auth });

    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.20")
      .send({ ...loginBody("unit.operator", "wrong passphrase"), source: "a" })
      .expect(401, { error: "invalid_credentials" });
    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.20")
      .send({ ...loginBody("unit.operator", "wrong passphrase"), source: "b" })
      .expect(401, { error: "invalid_credentials" });

    await request(app)
      .post("/auth/login")
      .set("X-Forwarded-For", "203.0.113.20")
      .send(loginBody("unit.operator", testPassphrase()))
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

    const logout = await request(app)
      .post("/auth/logout")
      .set("Cookie", cookie)
      .expect(204);
    expect(expiredSessionCookie(logout)).toContain("aster_sid=");
    expect(expiredSessionCookie(logout)).toContain("HttpOnly");
    expect(expiredSessionCookie(logout)).toContain("Max-Age=0");

    await request(app).get("/auth/session").set("Cookie", cookie).expect(401);
  });

  it("expires the session cookie and returns a generic failure when logout revocation throws", async () => {
    const auth = await createTestAuthDependencies();
    const failingAuth = withFailingSessionRevoke(
      auth,
      new Error("redshift patient detail leaked"),
    );
    const app = createApp(testConfig(), { auth: failingAuth });
    const cookie = await loginCookie(app, "unit.operator");

    const logout = await request(app)
      .post("/auth/logout")
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });

    expect(expiredSessionCookie(logout)).toContain("aster_sid=");
    expect(expiredSessionCookie(logout)).toContain("Path=/");
    expect(expiredSessionCookie(logout)).toContain("HttpOnly");
    expect(expiredSessionCookie(logout)).toContain("SameSite=Lax");
    expect(expiredSessionCookie(logout)).toContain("Max-Age=0");
    expect(JSON.stringify(logout.body)).not.toMatch(
      /redshift|patient|detail|leaked/i,
    );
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

function testConfig(
  overrides: Partial<ReturnType<typeof productionConfig>> = {},
) {
  return {
    env: "test" as const,
    port: 0,
    releaseId: "test-release",
    allowedOrigin: "http://localhost:5173",
    authSessionSecret: null,
    trustedProxyHops: 0,
    ...overrides,
  };
}

function productionConfig() {
  return {
    env: "production" as const,
    port: 3000,
    releaseId: "release-1",
    allowedOrigin: "https://command.example.com",
    authSessionSecret: "0123456789abcdef0123456789abcdef",
    trustedProxyHops: 0,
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

function expiredSessionCookie(response: request.Response): string {
  const cookie = response.headers["set-cookie"];
  if (Array.isArray(cookie) && cookie[0]) {
    return cookie[0];
  }
  if (typeof cookie === "string") {
    return cookie;
  }
  throw new Error("missing set-cookie header");
}

function withFailingSessionRevoke(
  auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
  error: Error,
): Awaited<ReturnType<typeof createTestAuthDependencies>> {
  return {
    ...auth,
    sessions: {
      async create(record) {
        await auth.sessions.create(record);
      },
      async findByTokenHash(tokenHash) {
        return auth.sessions.findByTokenHash(tokenHash);
      },
      async updateIdleExpiry(sessionId, idleExpiresAt) {
        await auth.sessions.updateIdleExpiry(sessionId, idleExpiresAt);
      },
      async revoke() {
        throw error;
      },
    },
  };
}

class FakeOperationalSummaryRepository implements OperationalSummaryRepository {
  readonly calls: OperationalSummaryRequest[] = [];

  constructor(private readonly result: OperationalSummaryResponse | Error) {}

  async getOperationalSummary(
    request: OperationalSummaryRequest,
  ): Promise<OperationalSummaryResponse> {
    this.calls.push(request);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

function productionDependencies(
  auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
): ApiDependencies {
  return {
    auth: productionAuth(auth),
    operationalSummaryRepository: new FakeOperationalSummaryRepository(
      validResponse(),
    ),
    governanceService: {
      async requestExport() {
        return { ok: false as const, code: "service_unavailable" as const };
      },
      async requestActionEmail() {
        return { ok: false as const, code: "service_unavailable" as const };
      },
      async getExportStatus() {
        return { ok: false as const, code: "not_found" as const };
      },
      async getActionEmailStatus() {
        return { ok: false as const, code: "not_found" as const };
      },
    },
    governanceRateLimiter: {
      async consume() {
        return true;
      },
    },
    readinessChecks: [
      {
        name: "ready",
        async check() {},
      },
    ],
  };
}

function productionAuth(
  auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
): Awaited<ReturnType<typeof createTestAuthDependencies>> {
  return {
    ...auth,
    sessionSecret: productionConfig().authSessionSecret,
    cookie: {
      ...auth.cookie,
      secure: true,
      sameSite: "strict",
    },
  };
}

function withLoginMaxFailures(
  auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
  maxFailures: number,
): Awaited<ReturnType<typeof createTestAuthDependencies>> {
  return {
    ...auth,
    loginRateLimit: {
      ...auth.loginRateLimit,
      maxFailures,
    },
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition was not reached");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function operationalQuery() {
  return {
    orgId: "aster-india",
    clusterId: "south",
    period: "MTD",
    from: "2026-08-01",
    to: "2026-08-27",
    caseMix: "All",
  };
}

function validResponse(): OperationalSummaryResponse {
  const period = {
    preset: "MTD" as const,
    from: "2026-08-01",
    to: "2026-08-27",
    timezone: "Asia/Kolkata" as const,
  };
  const filtersApplied = {
    payorIds: [],
    payorGroupIds: [],
    caseMix: "All" as const,
  };

  return {
    scope: {
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    },
    period,
    filtersApplied,
    capabilities: {
      pet: "enabled",
    },
    metrics: [
      metric("U1", 20, 100, 0.2, period, filtersApplied),
      metric("U2", 20, null, 20, period, filtersApplied),
      metric("U3", 100, null, 100, period, filtersApplied),
      metric("U15", 4, 8, 0.5, period, filtersApplied),
    ],
    generatedAt: "2026-08-27T05:00:00.000Z",
    sourceStatus: "live",
  };
}

function metric(
  metricId: "U1" | "U2" | "U3" | "U15",
  numerator: number,
  denominator: number | null,
  value: number | null,
  period: OperationalSummaryResponse["period"],
  filtersApplied: OperationalSummaryResponse["filtersApplied"],
): OperationalSummaryResponse["metrics"][number] {
  return {
    metricId,
    metricVersion: "m4-hitech-operational-summary-v1",
    scope: {
      level: "unit",
      scopeId: "HITECH",
    },
    period,
    filtersApplied,
    quality: {
      status: "current",
      watermark: "2026-08-27",
    },
    value,
    numerator,
    denominator,
  };
}
