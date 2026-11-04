import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestAuthDependencies } from "./test-auth-fixtures.js";
import { createApp, validateEnv } from "../src/app.js";
import type { OperationalSummaryResponse } from "@aster/contracts";
import type { ApiDependencies } from "../src/app.js";
import type { DynamoGovernanceConfigRepository } from "@aster/runtime";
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

  it("fails production startup without all Conversion persistence methods", async () => {
    const auth = await createTestAuthDependencies();
    expect(() =>
      createApp(productionConfig(), {
        ...productionDependencies(auth),
        conversionSavedViewRepository: undefined,
      }),
    ).toThrow(/Conversion saved-view repository/);
  });

  it("requires both recipient readers in production", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    const repository = dependencies.conversionSavedViewRepository!;
    for (const missing of [
      "findConversionRecipientSavedView",
      "listConversionRecipientSavedViews",
      "findConversionSavedViewShares",
    ] as const) {
      expect(() =>
        createApp(productionConfig(), {
          ...dependencies,
          conversionSavedViewRepository: {
            ...repository,
            [missing]: undefined,
          },
        }),
      ).toThrow(/Conversion saved-view repository/);
    }
  });

  it("requires the service-window audit reader in production", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    expect(() =>
      createApp(productionConfig(), {
        ...dependencies,
        serviceWindowRepository: {
          ...dependencies.serviceWindowRepository!,
          listServiceWindowAudit: undefined,
        },
      }),
    ).toThrow(/service window repository/i);
  });

  it("rejects a read-only service-window repository in production", async () => {
    const auth = await createTestAuthDependencies();
    expect(() =>
      createApp(productionConfig(), {
        ...productionDependencies(auth),
        serviceWindowRepository: {
          async findServiceWindowConfig() {
            return { days: 7, version: 0, source: "default" as const };
          },
        },
      }),
    ).toThrow(/service window repository/i);
  });

  it("requires the PET config read dependency in production", async () => {
    const auth = await createTestAuthDependencies();
    expect(() =>
      createApp(productionConfig(), {
        ...productionDependencies(auth),
        petCapabilityRepository: undefined,
      }),
    ).toThrow(/PET capability repository/i);
  });

  it("requires PET audit reader in production", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    expect(() =>
      createApp(productionConfig(), {
        ...dependencies,
        petCapabilityRepository: {
          ...dependencies.petCapabilityRepository!,
          listPetCapabilityAudit: undefined,
        },
      }),
    ).toThrow(/PET capability repository/i);
  });

  it("rejects a read-only PET repository in production", async () => {
    const auth = await createTestAuthDependencies();
    const dependencies = productionDependencies(auth);
    expect(() =>
      createApp(productionConfig(), {
        ...dependencies,
        petCapabilityRepository: {
          ...dependencies.petCapabilityRepository!,
          savePetCapabilityConfig: undefined,
        },
      }),
    ).toThrow(/PET capability repository/i);
  });

  it("requires a service window repository in production", async () => {
    const auth = await createTestAuthDependencies();
    expect(() =>
      createApp(productionConfig(), {
        ...productionDependencies(auth),
        serviceWindowRepository: undefined,
      }),
    ).toThrow(/service window repository/i);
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
    const conversionSavedViewRepository = productionDependencies(
      await createTestAuthDependencies(),
    ).conversionSavedViewRepository;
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

    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async saveServiceWindowConfig() {
        return { status: "conflict" as const };
      },
      async listServiceWindowAudit() {
        return { entries: [], nextBeforeVersion: null };
      },
    };
    expect(() =>
      createApp(productionConfig(), {
        auth,
        operationalSummaryRepository: repository,
        governanceService: governance,
        governanceRateLimiter: rateLimiter,
        serviceWindowRepository,
        conversionSavedViewRepository,
        oppServiceListRepository: {
          async findOppServiceListConfig() {
            return { source: "unset" as const, version: 0 as const };
          },
        },
        petCapabilityRepository: {
          async findPetCapabilityConfig() {
            return { source: "unset" as const, version: 0 as const };
          },
          async savePetCapabilityConfig() {
            return { status: "conflict" as const };
          },
          async listPetCapabilityAudit() {
            return { entries: [], nextBeforeVersion: null };
          },
        },
      }),
    ).toThrow(/readiness/i);

    const app = createApp(productionConfig(), {
      auth,
      operationalSummaryRepository: repository,
      governanceService: governance,
      governanceRateLimiter: rateLimiter,
      serviceWindowRepository,
      conversionSavedViewRepository,
      oppServiceListRepository: {
        async findOppServiceListConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
      },
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async savePetCapabilityConfig() {
          return { status: "conflict" as const };
        },
        async listPetCapabilityAudit() {
          return { entries: [], nextBeforeVersion: null };
        },
      },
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
  it.each([
    ["unset", { source: "unset", version: 0 }],
    [
      "disabled",
      {
        source: "configured",
        enabled: false,
        version: 1,
        approvedByUserId: "config.admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
    ],
  ])("masks only U15 for %s PET", async (_label, value) => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: new FakeOperationalSummaryRepository(
        validResponse(),
      ),
      petCapabilityRepository: {
        async findPetCapabilityConfig(input) {
          calls.push(input);
          return value as never;
        },
      },
    });
    const cookie = await loginCookie(app, "unit.operator");
    const response = await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(200);
    expect(calls).toEqual([
      { scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" } },
    ]);
    expect(response.body).toEqual({
      ...validResponse(),
      capabilities: { pet: "not_eligible" },
      metrics: [
        ...validResponse().metrics.slice(0, 3),
        {
          ...validResponse().metrics[3],
          value: null,
          numerator: null,
          denominator: null,
          quality: {
            status: "unavailable",
            reason: "pet_capability_unapproved",
          },
        },
      ],
    });
  });

  it("masks U15 when the PET repository is not configured", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: new FakeOperationalSummaryRepository(
        validResponse(),
      ),
    });
    const cookie = await loginCookie(app, "unit.operator");
    const response = await request(app)
      .get("/api/units/HITECH/operational-summary")
      .query(operationalQuery())
      .set("Cookie", cookie)
      .expect(200);
    expect(response.body.metrics).toHaveLength(4);
    expect(response.body.metrics.slice(0, 3)).toEqual(
      validResponse().metrics.slice(0, 3),
    );
    expect(response.body.capabilities).toEqual({ pet: "not_eligible" });
    expect(response.body.metrics[3]).toMatchObject({
      metricId: "U15",
      value: null,
      numerator: null,
      denominator: null,
      quality: { status: "unavailable", reason: "pet_capability_unapproved" },
    });
  });

  it.each(["invalid", "throws"])(
    "sanitizes PET repository %s without disclosing U15",
    async (failure) => {
      const auth = await createTestAuthDependencies();
      const app = createApp(testConfig(), {
        auth,
        operationalSummaryRepository: new FakeOperationalSummaryRepository(
          validResponse(),
        ),
        petCapabilityRepository: {
          async findPetCapabilityConfig() {
            if (failure === "throws")
              throw new Error("private provider detail 0.5");
            return { source: "configured", enabled: "true" } as never;
          },
        },
      });
      const cookie = await loginCookie(app, "unit.operator");
      const response = await request(app)
        .get("/api/units/HITECH/operational-summary")
        .query(operationalQuery())
        .set("Cookie", cookie)
        .expect(503, { error: "service_unavailable" });
      expect(JSON.stringify(response.body)).not.toMatch(
        /U15|0\.5|private provider/i,
      );
    },
  );

  it.each(["not_configured", "not_eligible"] as const)(
    "does not promote configured PET when the source says %s",
    async (sourceCapability) => {
      const auth = await createTestAuthDependencies();
      const source = validResponse();
      source.capabilities.pet = sourceCapability;
      source.metrics[3] = {
        ...source.metrics[3]!,
        value: null,
        numerator: null,
        denominator: null,
        quality: { status: "unavailable", reason: "source_not_ready" },
      };
      const app = createApp(testConfig(), {
        auth,
        operationalSummaryRepository: new FakeOperationalSummaryRepository(
          source,
        ),
        petCapabilityRepository: {
          async findPetCapabilityConfig() {
            return {
              source: "configured" as const,
              enabled: true,
              version: 1,
              approvedByUserId: "config.admin",
              approvedAt: "2026-10-14T00:00:00.000Z",
            };
          },
        },
      });
      const cookie = await loginCookie(app, "unit.operator");
      const response = await request(app)
        .get("/api/units/HITECH/operational-summary")
        .query(operationalQuery())
        .set("Cookie", cookie)
        .expect(200);
      expect(response.body).toEqual(source);
    },
  );

  it("returns a validated aggregate response for an authenticated authorized unit", async () => {
    const auth = await createTestAuthDependencies();
    const repository = new FakeOperationalSummaryRepository(validResponse());
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: repository,
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return {
            source: "configured" as const,
            enabled: true,
            version: 1,
            approvedByUserId: "config.admin",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
      },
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

  it.each(["orgId", "clusterId", "unitId"] as const)(
    "rejects a valid-looking %s response outside the requested unit tuple",
    async (field) => {
      const auth = await createTestAuthDependencies();
      const source = validResponse();
      const petCalls: unknown[] = [];
      const repository = new FakeOperationalSummaryRepository({
        ...source,
        scope: { ...source.scope, [field]: "FOREIGN" },
        metrics:
          field === "unitId"
            ? source.metrics.map((metric) => ({
                ...metric,
                scope: { ...metric.scope, scopeId: "FOREIGN" },
              }))
            : source.metrics,
      });
      const app = createApp(testConfig(), {
        auth,
        operationalSummaryRepository: repository,
        petCapabilityRepository: {
          async findPetCapabilityConfig(request) {
            petCalls.push(request);
            return {
              source: "configured" as const,
              enabled: true,
              version: 1,
              approvedByUserId: "config.admin",
              approvedAt: "2026-10-14T00:00:00.000Z",
            };
          },
        },
      });
      const cookie = await loginCookie(app, "unit.operator");
      await request(app)
        .get("/api/units/HITECH/operational-summary")
        .query(operationalQuery())
        .set("Cookie", cookie)
        .expect(503, { error: "service_unavailable" });
      expect(petCalls).toEqual([]);
    },
  );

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

describe("Admin exact-unit OPP service-list read", () => {
  const path = "/api/v1/settings/opp-services/HITECH";
  const query = { orgId: "aster-india", clusterId: "south" };
  it("returns only the exact-scope unset or approved list", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      oppServiceListRepository: {
        async findOppServiceListConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", cookie)
      .expect(200, {
        scope: { ...query, unitId: "HITECH" },
        source: "unset",
        version: 0,
      });
    expect(calls).toEqual([{ scope: { ...query, unitId: "HITECH" } }]);
  });

  it("denies unauthenticated, non-admin, cross-unit and invalid-query reads before lookup", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      oppServiceListRepository: {
        async findOppServiceListConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    await request(app)
      .get(path)
      .query(query)
      .expect(401, { error: "unauthenticated" });
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", operator)
      .expect(403, { error: "forbidden" });
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/opp-services/OTHER")
      .query(query)
      .set("Cookie", admin)
      .expect(403, { error: "forbidden" });
    for (const invalid of [
      { ...query, unexpected: "yes" },
      { orgId: "aster-india" },
      { orgId: ["aster-india", "other"], clusterId: "south" },
      { orgId: "aster-india#CLUSTER#other", clusterId: "south" },
    ])
      await request(app)
        .get(path)
        .query(invalid)
        .set("Cookie", admin)
        .expect(400, { error: "invalid_request" });
    expect(calls).toEqual([]);
  });

  it("returns configured list including explicitly empty approval", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      oppServiceListRepository: {
        async findOppServiceListConfig() {
          return {
            source: "configured" as const,
            serviceIds: [],
            version: 1,
            approvedByUserId: "config.admin",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", cookie)
      .expect(200, {
        scope: { ...query, unitId: "HITECH" },
        source: "configured",
        serviceIds: [],
        version: 1,
        approvedByUserId: "config.admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      });
  });

  it("sanitizes malformed or failed repository reads", async () => {
    const auth = await createTestAuthDependencies();
    const cookieApp = createApp(testConfig(), { auth });
    const cookie = await loginCookie(cookieApp, "config.admin");
    for (const read of [
      async () => ({
        source: "configured",
        serviceIds: ["dup", "dup"],
        version: 1,
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      }),
      async () => {
        throw new Error("private provider secret");
      },
    ]) {
      const app = createApp(testConfig(), {
        auth,
        oppServiceListRepository: {
          findOppServiceListConfig: async () => (await read()) as never,
        },
      });
      const result = await request(app)
        .get(path)
        .query(query)
        .set("Cookie", cookie)
        .expect(503);
      expect(result.body).toEqual({ error: "service_unavailable" });
      expect(JSON.stringify(result.body)).not.toMatch(/private|secret|dup/);
    }
  });

  it("requires an OPP read dependency in production", async () => {
    const auth = await createTestAuthDependencies();
    expect(() =>
      createApp(productionConfig(), {
        ...productionDependencies(auth),
        oppServiceListRepository: undefined,
      }),
    ).toThrow(/OPP service list repository/i);
  });
});

describe("viewer per-unit PET eligibility", () => {
  const path = "/api/v1/capabilities/pet/HITECH";
  const query = { orgId: "aster-india", clusterId: "south" };
  const scope = { ...query, unitId: "HITECH" };

  it("returns only a boolean for unset, disabled and approved enabled configurations", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    for (const [value, enabled] of [
      [{ source: "unset", version: 0 }, false],
      [
        {
          source: "configured",
          enabled: false,
          version: 1,
          approvedByUserId: "config.admin",
          approvedAt: "2026-10-14T00:00:00.000Z",
        },
        false,
      ],
      [
        {
          source: "configured",
          enabled: true,
          version: 2,
          approvedByUserId: "config.admin",
          approvedAt: "2026-10-14T00:00:00.000Z",
        },
        true,
      ],
    ] as const) {
      const app = createApp(testConfig(), {
        auth,
        petCapabilityRepository: {
          async findPetCapabilityConfig(input) {
            calls.push(input);
            return value as never;
          },
        },
      });
      const cookie = await loginCookie(app, "unit.operator");
      await request(app)
        .get(path)
        .query(query)
        .set("Cookie", cookie)
        .expect(200, { scope, enabled });
    }
    expect(calls).toEqual([{ scope }, { scope }, { scope }]);
  });

  it("requires an authenticated dashboard reader with the exact authorized tuple", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    await request(app)
      .get(path)
      .query(query)
      .expect(401, { error: "unauthenticated" });
    const noPermission = await loginCookie(app, "no.dashboard");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", noPermission)
      .expect(403, { error: "forbidden" });
    const viewer = await loginCookie(app, "unit.operator");
    for (const [unitId, orgId, clusterId] of [
      ["OTHER", query.orgId, query.clusterId],
      ["HITECH", "other-org", query.clusterId],
      ["HITECH", query.orgId, "other-cluster"],
    ]) {
      await request(app)
        .get(`/api/v1/capabilities/pet/${unitId}`)
        .query({ orgId, clusterId })
        .set("Cookie", viewer)
        .expect(403, { error: "forbidden" });
    }
    expect(calls).toEqual([]);
  });

  it("rejects malformed, repeated and extra query scope before repository access", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    const viewer = await loginCookie(app, "unit.operator");
    for (const [url, params] of [
      [path, { orgId: "aster-india" }],
      [path, { ...query, extra: "x" }],
      [path, { ...query, unitId: "OTHER" }],
      [path, { orgId: [query.orgId, "other"], clusterId: query.clusterId }],
      [path, { orgId: query.orgId, clusterId: [query.clusterId, "other"] }],
      [path, { orgId: "invalid id", clusterId: query.clusterId }],
      ["/api/v1/capabilities/pet/invalid%20id", query],
    ] as const) {
      await request(app)
        .get(url)
        .query(params)
        .set("Cookie", viewer)
        .expect(400, { error: "invalid_request" });
    }
    expect(calls).toEqual([]);
  });

  it("sanitizes invalid stored values and provider failures", async () => {
    const auth = await createTestAuthDependencies();
    for (const read of [
      async () => ({ source: "configured", enabled: "true", version: 1 }),
      async () => ({ source: "unset", enabled: true, version: 0 }),
      async () => {
        throw new Error("private provider detail");
      },
    ]) {
      const app = createApp(testConfig(), {
        auth,
        petCapabilityRepository: {
          findPetCapabilityConfig: async () => (await read()) as never,
        },
      });
      const viewer = await loginCookie(app, "unit.operator");
      await request(app)
        .get(path)
        .query(query)
        .set("Cookie", viewer)
        .expect(503, { error: "service_unavailable" });
    }
  });
});

describe("governed per-unit PET capability read", () => {
  it("rejects unauthenticated, non-admin, cross-unit, and ambiguous PET reads before repository access", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    const path = "/api/v1/settings/pet-capability/HITECH";
    const query = { orgId: "aster-india", clusterId: "south" };
    await request(app)
      .get(path)
      .query(query)
      .expect(401, { error: "unauthenticated" });
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", operator)
      .expect(403, { error: "forbidden" });
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/pet-capability/OTHER")
      .query(query)
      .set("Cookie", admin)
      .expect(403, { error: "forbidden" });
    await request(app)
      .get(path)
      .query({ ...query, extra: "yes" })
      .set("Cookie", admin)
      .expect(400, { error: "invalid_request" });
    await request(app)
      .get(path)
      .query({ orgId: ["aster-india", "other"], clusterId: "south" })
      .set("Cookie", admin)
      .expect(400, { error: "invalid_request" });
    expect(calls).toEqual([]);
  });

  it("serves a configured disabled PET value without confusing it with unset", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return {
            source: "configured" as const,
            enabled: false,
            version: 2,
            approvedByUserId: "config.admin",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
      },
    });
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/pet-capability/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", admin)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        source: "configured",
        enabled: false,
        version: 2,
        approvedByUserId: "config.admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      });
  });

  it("sanitizes invalid PET repository values and private provider errors", async () => {
    const auth = await createTestAuthDependencies();
    for (const read of [
      async () => ({
        source: "configured" as const,
        enabled: "yes",
        version: 1,
      }),
      async () => {
        throw new Error("private provider detail");
      },
    ]) {
      const app = createApp(testConfig(), {
        auth,
        petCapabilityRepository: {
          findPetCapabilityConfig: async () => (await read()) as never,
        },
      });
      const admin = await loginCookie(app, "config.admin");
      await request(app)
        .get("/api/v1/settings/pet-capability/HITECH")
        .query({ orgId: "aster-india", clusterId: "south" })
        .set("Cookie", admin)
        .expect(503, { error: "service_unavailable" });
    }
  });

  it("serves unset and configured PET values by exact unit scope to Admin", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig(input) {
          calls.push(input);
          return { source: "unset" as const, version: 0 as const };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/pet-capability/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        source: "unset",
        version: 0,
      });
    expect(calls).toEqual([
      { scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" } },
    ]);
  });
});

describe("governed per-unit PET capability write", () => {
  const path = "/api/v1/settings/pet-capability/HITECH";
  const query = { orgId: "aster-india", clusterId: "south" };
  const headers = {
    Origin: "http://localhost:5173",
    "x-aster-csrf": "governed-mutation",
  };
  const body = { enabled: false, expectedVersion: 0 };

  it("approves the exact unit from the session identity with a server timestamp", async () => {
    const auth = await createTestAuthDependencies();
    const writes: Array<
      Parameters<DynamoGovernanceConfigRepository["savePetCapabilityConfig"]>[0]
    > = [];
    const routes: string[] = [];
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume(input) {
          routes.push(input.route);
          return true;
        },
      },
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async savePetCapabilityConfig(input) {
          writes.push(input);
          return {
            status: "updated" as const,
            value: {
              source: "configured" as const,
              enabled: input.enabled,
              version: input.expectedVersion + 1,
              approvedByUserId: input.actorUserId,
              approvedAt: input.approvedAt,
            },
          };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    const res = await request(app)
      .put(path)
      .query(query)
      .set("Cookie", cookie)
      .set(headers)
      .send(body)
      .expect(200);
    expect(routes).toEqual(["pet_capability.update"]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      scope: { ...query, unitId: "HITECH" },
      enabled: false,
      expectedVersion: 0,
      actorUserId: "config.admin",
    });
    expect(Number.isNaN(Date.parse(writes[0].approvedAt))).toBe(false);
    expect(res.body).toEqual({
      scope: { ...query, unitId: "HITECH" },
      source: "configured",
      enabled: false,
      version: 1,
      approvedByUserId: "config.admin",
      approvedAt: writes[0].approvedAt,
    });
  });

  it("rejects unauthenticated, unauthorized, ambiguous, forged and unprotected writes", async () => {
    const auth = await createTestAuthDependencies();
    let calls = 0;
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async savePetCapabilityConfig() {
          calls++;
          return { status: "conflict" as const };
        },
      },
    });
    await request(app)
      .put(path)
      .query(query)
      .set(headers)
      .send(body)
      .expect(401);
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .put(path)
      .query(query)
      .set("Cookie", operator)
      .set(headers)
      .send(body)
      .expect(403);
    const admin = await loginCookie(app, "config.admin");
    const good = () =>
      request(app).put(path).query(query).set("Cookie", admin).set(headers);
    await request(app)
      .put("/api/v1/settings/pet-capability/OTHER")
      .query(query)
      .set("Cookie", admin)
      .set(headers)
      .send(body)
      .expect(403);
    await request(app)
      .put(path)
      .query(query)
      .set("Cookie", admin)
      .send(body)
      .expect(403);
    await request(app)
      .put(path)
      .query(query)
      .set("Cookie", admin)
      .set({
        Origin: "https://untrusted.example",
        "x-aster-csrf": "governed-mutation",
      })
      .send(body)
      .expect(403);
    await good()
      .send({ ...body, approvedByUserId: "attacker" })
      .expect(400);
    await good()
      .send({ ...body, enabled: "false" })
      .expect(400);
    await good()
      .send({ ...body, expectedVersion: -1 })
      .expect(400);
    await good()
      .send({ ...body, expectedVersion: Number.MAX_SAFE_INTEGER })
      .expect(400);
    await request(app)
      .put(path)
      .query({ ...query, extra: "x" })
      .set("Cookie", admin)
      .set(headers)
      .send(body)
      .expect(400);
    await request(app)
      .put(path)
      .query({ orgId: [query.orgId, "other"], clusterId: query.clusterId })
      .set("Cookie", admin)
      .set(headers)
      .send(body)
      .expect(400);
    expect(calls).toBe(0);
  });

  it("fails closed if the PET writer returns an unset or mismatched approval", async () => {
    const auth = await createTestAuthDependencies();
    for (const value of [
      { source: "unset", version: 0 },
      {
        source: "configured",
        enabled: false,
        version: 2,
        approvedByUserId: "attacker",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
    ]) {
      const app = createApp(testConfig(), {
        auth,
        governanceRateLimiter: {
          async consume() {
            return true;
          },
        },
        petCapabilityRepository: {
          async findPetCapabilityConfig() {
            return { source: "unset" as const, version: 0 as const };
          },
          async savePetCapabilityConfig() {
            return { status: "updated" as const, value } as never;
          },
        },
      });
      const cookie = await loginCookie(app, "config.admin");
      await request(app)
        .put(path)
        .query(query)
        .set("Cookie", cookie)
        .set(headers)
        .send(body)
        .expect(503, { error: "service_unavailable" });
    }
  });

  it("separates PET conflict, limiter denial, and sanitized provider errors", async () => {
    const auth = await createTestAuthDependencies();
    const create = (
      savePetCapabilityConfig: DynamoGovernanceConfigRepository["savePetCapabilityConfig"],
      allowed = true,
    ) =>
      createApp(testConfig(), {
        auth,
        governanceRateLimiter: {
          async consume() {
            return allowed;
          },
        },
        petCapabilityRepository: {
          async findPetCapabilityConfig() {
            return { source: "unset" as const, version: 0 as const };
          },
          savePetCapabilityConfig,
        },
      });
    for (const [save, allowed, code] of [
      [async () => ({ status: "conflict" as const }), true, 409],
      [
        async () => {
          throw new Error("private provider detail");
        },
        true,
        503,
      ],
      [
        async () => {
          throw new Error("should not write");
        },
        false,
        429,
      ],
    ] as const) {
      const app = create(save, allowed);
      const cookie = await loginCookie(app, "config.admin");
      const res = await request(app)
        .put(path)
        .query(query)
        .set("Cookie", cookie)
        .set(headers)
        .send(body)
        .expect(code);
      expect(res.body).toEqual({
        error:
          code === 409
            ? "version_conflict"
            : code === 429
              ? "rate_limited"
              : "service_unavailable",
      });
    }
  });
});

describe("governed per-unit PET audit history", () => {
  it("returns bounded scoped page and accepts version cursor", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const entry = {
      previousVersion: 1,
      version: 2,
      enabled: false,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async listPetCapabilityAudit(input: unknown) {
          calls.push(input);
          return calls.length === 1
            ? { entries: [entry], nextBeforeVersion: 2 }
            : { entries: [], nextBeforeVersion: null };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    const path = "/api/v1/settings/pet-capability/HITECH/history";
    const scope = {
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    };
    await request(app)
      .get(path)
      .query({ orgId: scope.orgId, clusterId: scope.clusterId })
      .set("Cookie", cookie)
      .expect(200, { scope, entries: [entry], nextBeforeVersion: 2 });
    await request(app)
      .get(`${path}/2`)
      .query({ orgId: scope.orgId, clusterId: scope.clusterId })
      .set("Cookie", cookie)
      .expect(200, { scope, entries: [], nextBeforeVersion: null });
    expect(calls).toEqual([{ scope }, { scope, beforeVersion: 2 }]);
  });

  it("rejects unauthenticated, non-admin, foreign scope and malformed cursor before querying", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async listPetCapabilityAudit(input: unknown) {
          calls.push(input);
          return { entries: [], nextBeforeVersion: null };
        },
      },
    });
    const path = "/api/v1/settings/pet-capability/HITECH/history";
    const scope = { orgId: "aster-india", clusterId: "south" };
    await request(app).get(path).query(scope).expect(401);
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query(scope)
      .set("Cookie", operator)
      .expect(403);
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/pet-capability/OTHER/history")
      .query(scope)
      .set("Cookie", admin)
      .expect(403);
    for (const bad of ["0", "abc", "9007199254740992", "01"]) {
      await request(app)
        .get(`${path}/${bad}`)
        .query(scope)
        .set("Cookie", admin)
        .expect(400, { error: "invalid_request" });
    }
    await request(app)
      .get(path)
      .query({ ...scope, beforeVersion: "2" })
      .set("Cookie", admin)
      .expect(400, { error: "invalid_request" });
    expect(calls).toEqual([]);
  });

  it("sanitizes malformed PET pages and provider failures", async () => {
    const auth = await createTestAuthDependencies();
    let bad = false;
    const app = createApp(testConfig(), {
      auth,
      petCapabilityRepository: {
        async findPetCapabilityConfig() {
          return { source: "unset" as const, version: 0 as const };
        },
        async listPetCapabilityAudit() {
          if (bad) throw new Error("secret provider detail");
          return {
            entries: [
              {
                previousVersion: 0,
                version: 1,
                enabled: "true",
                actorUserId: "admin-1",
                approvedByUserId: "admin-1",
                approvedAt: "2026-10-14T00:00:00.000Z",
              },
            ],
            nextBeforeVersion: null,
          } as never;
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    const query = { orgId: "aster-india", clusterId: "south" };
    const path = "/api/v1/settings/pet-capability/HITECH/history";
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
    bad = true;
    const result = await request(app)
      .get(path)
      .query(query)
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
    expect(JSON.stringify(result.body)).not.toContain("secret provider detail");
  });
});

describe("governed per-unit service window read", () => {
  it("returns a bounded per-unit service-window change log to an authorized Admin", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const entry = {
      previousVersion: 1,
      version: 2,
      days: 14,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async listServiceWindowAudit(input: unknown) {
        calls.push(input);
        return { entries: [entry], nextBeforeVersion: null };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH/history")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        entries: [entry],
        nextBeforeVersion: null,
      });
    expect(calls).toEqual([
      { scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" } },
    ]);
  });

  it("reads the next service-window audit page using a bounded version cursor", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async listServiceWindowAudit(input: unknown) {
        calls.push(input);
        return { entries: [], nextBeforeVersion: null };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH/history/2")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        entries: [],
        nextBeforeVersion: null,
      });
    expect(calls).toEqual([
      {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        beforeVersion: 2,
      },
    ]);
  });

  it("denies non-admin and cross-unit service-window history before querying", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async listServiceWindowAudit(input: unknown) {
        calls.push(input);
        return { entries: [], nextBeforeVersion: null };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH/history")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", operator)
      .expect(403, { error: "forbidden" });
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/OTHER/history")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", admin)
      .expect(403, { error: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("rejects malformed audit cursors and extra query scope before querying", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async listServiceWindowAudit(input: unknown) {
        calls.push(input);
        return { entries: [], nextBeforeVersion: null };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const cookie = await loginCookie(app, "config.admin");
    const scope = { orgId: "aster-india", clusterId: "south" };
    for (const bad of ["0", "abc", "9007199254740992"]) {
      await request(app)
        .get(`/api/v1/settings/service-window/HITECH/history/${bad}`)
        .query(scope)
        .set("Cookie", cookie)
        .expect(400, { error: "invalid_request" });
    }
    await request(app)
      .get("/api/v1/settings/service-window/HITECH/history")
      .query({ ...scope, beforeVersion: "2" })
      .set("Cookie", cookie)
      .expect(400, { error: "invalid_request" });
    expect(calls).toEqual([]);
  });

  it("does not expose a malformed service-window audit page", async () => {
    const auth = await createTestAuthDependencies();
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async listServiceWindowAudit() {
        return {
          entries: [
            {
              previousVersion: 1,
              version: 2,
              days: 0,
              actorUserId: "admin-1",
              approvedByUserId: "admin-1",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
          ],
          nextBeforeVersion: null,
        };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH/history")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
  });

  it("denies non-admin access before the service-window repository", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository: {
        async findServiceWindowConfig(request) {
          calls.push(request);
          return { days: 7, version: 0, source: "default" as const };
        },
      },
    });
    const cookie = await loginCookie(app, "unit.operator");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("denies an admin a service window outside their unit scope", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository: {
        async findServiceWindowConfig(request) {
          calls.push(request);
          return { days: 7, version: 0, source: "default" as const };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/OTHER")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(403, { error: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("requires a session, exact Origin, and CSRF header for service-window writes", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return { days: 7, version: 0, source: "default" as const };
        },
        async saveServiceWindowConfig(input) {
          calls.push(input);
          return {
            status: "updated" as const,
            value: {
              days: input.days,
              version: 1,
              source: "configured" as const,
              approvedByUserId: input.actorUserId,
              approvedAt: input.approvedAt,
            },
          };
        },
      },
    });
    const path = "/api/v1/settings/service-window/HITECH";
    const scope = { orgId: "aster-india", clusterId: "south" };
    const body = { days: 14, expectedVersion: 0 };
    await request(app)
      .put(path)
      .query(scope)
      .send(body)
      .expect(401, { error: "unauthenticated" });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", cookie)
      .send(body)
      .expect(403, { error: "forbidden" });
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", cookie)
      .set("Origin", "http://localhost:5173")
      .send(body)
      .expect(403, { error: "forbidden" });
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", cookie)
      .set({
        Origin: "https://untrusted.example",
        "x-aster-csrf": "governed-mutation",
      })
      .send(body)
      .expect(403, { error: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("denies cross-unit edits and rejects forged approval or invalid windows", async () => {
    const auth = await createTestAuthDependencies();
    const writes: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return { days: 7, version: 0, source: "default" as const };
        },
        async saveServiceWindowConfig(input) {
          writes.push(input);
          return {
            status: "updated" as const,
            value: {
              days: input.days,
              version: 1,
              source: "configured" as const,
              approvedByUserId: input.actorUserId,
              approvedAt: input.approvedAt,
            },
          };
        },
      },
    });
    const base = "/api/v1/settings/service-window/";
    const scope = { orgId: "aster-india", clusterId: "south" };
    const headers = {
      Origin: "http://localhost:5173",
      "x-aster-csrf": "governed-mutation",
    };
    const body = { days: 14, expectedVersion: 0 };
    const operator = await loginCookie(app, "unit.operator");
    await request(app)
      .put(base + "HITECH")
      .query(scope)
      .set("Cookie", operator)
      .set(headers)
      .send(body)
      .expect(403, { error: "forbidden" });
    const admin = await loginCookie(app, "config.admin");
    await request(app)
      .put(base + "OTHER")
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send(body)
      .expect(403, { error: "forbidden" });
    await request(app)
      .put(base + "HITECH")
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ ...body, approvedByUserId: "forged" })
      .expect(400, { error: "invalid_request" });
    await request(app)
      .put(base + "HITECH")
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ days: 0, expectedVersion: 0 })
      .expect(400, { error: "invalid_request" });
    for (const days of [31, 45]) {
      await request(app)
        .put(base + "HITECH")
        .query(scope)
        .set("Cookie", admin)
        .set(headers)
        .send({ days, expectedVersion: 2, restoreFromVersion: 1 })
        .expect(400, { error: "service_window_out_of_provisional_bound" });
    }
    await request(app)
      .put(base + "HITECH")
      .query({ orgId: ["aster-india", "other"], clusterId: "south" })
      .set("Cookie", admin)
      .set(headers)
      .send(body)
      .expect(400, { error: "invalid_request" });
    expect(writes).toEqual([]);
    for (const days of [1, 30]) {
      await request(app)
        .put(base + "HITECH")
        .query(scope)
        .set("Cookie", admin)
        .set(headers)
        .send({ days, expectedVersion: 0 })
        .expect(200);
    }
    expect(writes).toHaveLength(2);
  });

  it("accepts only an earlier audited version for an authorized service-window restore", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return {
            days: 21,
            version: 3,
            source: "configured" as const,
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
        async saveServiceWindowConfig(input) {
          if (
            input.restoredFromVersion !== undefined &&
            input.restoredFromVersion >= input.expectedVersion
          )
            return { status: "conflict" as const };
          calls.push(input);
          return {
            status: "updated" as const,
            value: {
              days: input.days,
              version: input.expectedVersion + 1,
              source: "configured" as const,
              approvedByUserId: input.actorUserId,
              approvedAt: input.approvedAt,
            },
          };
        },
      },
    });
    const admin = await loginCookie(app, "config.admin");
    const path = "/api/v1/settings/service-window/HITECH";
    const scope = { orgId: "aster-india", clusterId: "south" };
    const headers = {
      Origin: "http://localhost:5173",
      "x-aster-csrf": "governed-mutation",
    };
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ days: 14, expectedVersion: 3, restoreFromVersion: 1 })
      .expect(200);
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ days: 14, expectedVersion: 3, restoredFromVersion: 1 })
      .expect(400, { error: "invalid_request" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      restoredFromVersion: 1,
      days: 14,
      expectedVersion: 3,
      actorUserId: "config.admin",
    });
    await request(app)
      .put(path)
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ days: 14, expectedVersion: 3, restoreFromVersion: 3 })
      .expect(409, { error: "version_conflict" });
    await request(app)
      .put("/api/v1/settings/service-window/OTHER")
      .query(scope)
      .set("Cookie", admin)
      .set(headers)
      .send({ days: 14, expectedVersion: 3, restoreFromVersion: 1 })
      .expect(403, { error: "forbidden" });
    expect(calls).toHaveLength(1);
  });

  it("separates service-window conflicts, throttling, and private provider failures", async () => {
    const auth = await createTestAuthDependencies();
    const create = (
      saveServiceWindowConfig: DynamoGovernanceConfigRepository["saveServiceWindowConfig"],
      allowed = true,
    ) =>
      createApp(testConfig(), {
        auth,
        governanceRateLimiter: {
          async consume() {
            return allowed;
          },
        },
        serviceWindowRepository: {
          async findServiceWindowConfig() {
            return { days: 7, version: 0, source: "default" as const };
          },
          saveServiceWindowConfig,
        },
      });
    const path = "/api/v1/settings/service-window/HITECH";
    const query = { orgId: "aster-india", clusterId: "south" };
    const headers = {
      Origin: "http://localhost:5173",
      "x-aster-csrf": "governed-mutation",
    };
    const body = { days: 14, expectedVersion: 0 };
    const conflict = create(async () => ({ status: "conflict" as const }));
    const conflictCookie = await loginCookie(conflict, "config.admin");
    await request(conflict)
      .put(path)
      .query(query)
      .set("Cookie", conflictCookie)
      .set(headers)
      .send(body)
      .expect(409, { error: "version_conflict" });
    let calls = 0;
    const limited = create(async () => {
      calls += 1;
      throw new Error("should not write");
    }, false);
    const limitedCookie = await loginCookie(limited, "config.admin");
    await request(limited)
      .put(path)
      .query(query)
      .set("Cookie", limitedCookie)
      .set(headers)
      .send(body)
      .expect(429, { error: "rate_limited" });
    expect(calls).toBe(0);
    const failed = create(async () => {
      throw new Error("private provider detail");
    });
    const failedCookie = await loginCookie(failed, "config.admin");
    await request(failed)
      .put(path)
      .query(query)
      .set("Cookie", failedCookie)
      .set(headers)
      .send(body)
      .expect(503, { error: "service_unavailable" });
  });

  it("lets an authorized Admin approve and audit their own service-window edit", async () => {
    const auth = await createTestAuthDependencies();
    const calls: Array<
      Parameters<DynamoGovernanceConfigRepository["saveServiceWindowConfig"]>[0]
    > = [];
    const serviceWindowRepository = {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async saveServiceWindowConfig(
        input: Parameters<
          DynamoGovernanceConfigRepository["saveServiceWindowConfig"]
        >[0],
      ) {
        calls.push(input);
        return {
          status: "updated" as const,
          value: {
            days: input.days,
            version: input.expectedVersion + 1,
            source: "configured" as const,
            approvedByUserId: input.actorUserId,
            approvedAt: input.approvedAt,
          },
        };
      },
    };
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    const response = await request(app)
      .put("/api/v1/settings/service-window/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .set({
        Origin: "http://localhost:5173",
        "x-aster-csrf": "governed-mutation",
      })
      .send({ days: 14, expectedVersion: 0 })
      .expect(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      days: 14,
      expectedVersion: 0,
      actorUserId: "config.admin",
    });
    expect(calls[0]?.approvedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(response.body).toEqual({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      days: 14,
      version: 1,
      source: "configured",
      approvedByUserId: "config.admin",
      approvedAt: calls[0]?.approvedAt,
    });
  });

  it("requires a session and rejects ambiguous service-window scope input", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository: {
        async findServiceWindowConfig(request) {
          calls.push(request);
          return { days: 7, version: 0, source: "default" as const };
        },
      },
    });
    const path = "/api/v1/settings/service-window/HITECH";
    await request(app)
      .get(path)
      .query({ orgId: "aster-india", clusterId: "south" })
      .expect(401, { error: "unauthenticated" });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get(path)
      .query({ orgId: ["aster-india", "other"], clusterId: "south" })
      .set("Cookie", cookie)
      .expect(400, { error: "invalid_request" });
    await request(app)
      .get(path)
      .query({ orgId: "aster-india", clusterId: "south", unitId: "OTHER" })
      .set("Cookie", cookie)
      .expect(400, { error: "invalid_request" });
    expect(calls).toEqual([]);
  });

  it("serves the approved service-window value and audit identity to an admin", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return {
            days: 14,
            version: 2,
            source: "configured" as const,
            approvedByUserId: "config.admin",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        days: 14,
        version: 2,
        source: "configured",
        approvedByUserId: "config.admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      });
  });

  it("fails closed on an invalid service-window repository response", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return {
            days: 0,
            version: 1,
            source: "configured" as const,
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          };
        },
      },
    });
    const cookie = await loginCookie(app, "config.admin");
    await request(app)
      .get("/api/v1/settings/service-window/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(503, { error: "service_unavailable" });
  });

  it("serves the seven-day fallback only to an authorized admin", async () => {
    const auth = await createTestAuthDependencies();
    const calls: unknown[] = [];
    const serviceWindowRepository = {
      async findServiceWindowConfig(request: unknown) {
        calls.push(request);
        return { days: 7, version: 0, source: "default" as const };
      },
    };
    const app = createApp(testConfig(), { auth, serviceWindowRepository });
    const cookie = await loginCookie(app, "config.admin");

    await request(app)
      .get("/api/v1/settings/service-window/HITECH")
      .query({ orgId: "aster-india", clusterId: "south" })
      .set("Cookie", cookie)
      .expect(200, {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        days: 7,
        version: 0,
        source: "default",
      });
    expect(calls).toEqual([
      { scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" } },
    ]);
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

describe("owner-private Conversion saved views", () => {
  const path = "/api/v1/conversion/saved-views/HITECH";
  const query = { orgId: "aster-india", clusterId: "south" };
  const headers = {
    Origin: "http://localhost:5173",
    "x-aster-csrf": "governed-mutation",
  };
  const config = {
    tab: "admission" as const,
    hiddenColumns: ["lost-pct" as const],
    sort: { key: "department" as const, direction: "asc" as const },
    datePreset: "custom-range" as const,
    from: "2026-10-01",
    to: "2026-10-14",
    filterPayor: "all" as const,
  };
  const id = "0c50c86f-541b-4081-b8cc-b8bd79ee7b55";
  const sample = {
    id,
    scope: { ...query, unitId: "HITECH" },
    ownerUserId: "user-unit",
    name: "Admission",
    config,
    version: 1,
    updatedAt: "2026-10-14T00:00:00.000Z",
  };
  function deps(auth: Awaited<ReturnType<typeof createTestAuthDependencies>>) {
    const calls: string[] = [];
    let current = sample;
    const repository = {
      async listConversionSavedViews() {
        calls.push("list");
        return { views: [current], nextCursor: null };
      },
      async findConversionSavedView() {
        calls.push("find");
        return current;
      },
      async createConversionSavedView(input: typeof sample) {
        calls.push("create");
        current = input;
        return input;
      },
      async updateConversionSavedView(input: {
        view: typeof sample;
        expectedVersion: number;
      }) {
        calls.push("update");
        current = input.view;
        return current;
      },
      async findConversionSavedViewShares() {
        calls.push("read-shares");
        return {
          id,
          scope: sample.scope,
          ownerUserId: sample.ownerUserId,
          version: 3,
          updatedAt: sample.updatedAt,
          sharedWithUserIds: ["same.scope.governance", "hidden-recipient"],
        };
      },
      async updateConversionSavedViewShares(input: {
        scope: typeof sample.scope;
        ownerUserId: string;
        id: string;
        expectedVersion: number;
        sharedWithUserIds: string[];
        updatedAt: string;
      }) {
        calls.push("shares");
        return {
          id: input.id,
          scope: input.scope,
          ownerUserId: input.ownerUserId,
          version: input.expectedVersion + 1,
          updatedAt: input.updatedAt,
          sharedWithUserIds: input.sharedWithUserIds,
        };
      },
    };
    const app = createApp(testConfig(), {
      auth,
      conversionSavedViewRepository: repository,
      governanceRateLimiter: {
        async consume() {
          calls.push("limit");
          return true;
        },
      },
    });
    return { app, calls, repository };
  }

  it("reads current ACL only for the exact-scope session owner without a second lookup", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    const other = await loginCookie(app, "config.admin");
    const cross = await loginCookie(app, "cross.unit");
    const endpoint = `${path}/${id}/shares`;
    await request(app).get(endpoint).query(query).expect(401);
    await request(app)
      .get(endpoint)
      .query(query)
      .set("Cookie", cross)
      .expect(403);
    await request(app)
      .get(endpoint)
      .query(query)
      .set("Cookie", other)
      .expect(404);
    await request(app)
      .get(endpoint)
      .query({ ...query, clusterId: "north" })
      .set("Cookie", owner)
      .expect(403);
    await request(app)
      .get(endpoint)
      .query({ ...query, unexpected: "x" })
      .set("Cookie", owner)
      .expect(400);
    await request(app)
      .get(`${path}/bad/shares`)
      .query(query)
      .set("Cookie", owner)
      .expect(400);
    expect(calls).toEqual(["read-shares"]); // Other reader can query only their own owner key.
    const result = await request(app)
      .get(endpoint)
      .query(query)
      .set("Cookie", owner)
      .expect(200);
    expect(result.body).toEqual({
      id,
      scope: sample.scope,
      ownerUserId: sample.ownerUserId,
      version: 3,
      updatedAt: sample.updatedAt,
      sharedWithUserIds: ["same.scope.governance", "hidden-recipient"],
    });
    expect(calls).toEqual(["read-shares", "read-shares"]);
    const publicView = await request(app)
      .get(`${path}/${id}`)
      .query(query)
      .set("Cookie", owner)
      .expect(200);
    expect(publicView.body).not.toHaveProperty("sharedWithUserIds");
  });

  it("rejects a mismatched owner, same-unit foreign cluster, and malformed ACL", async () => {
    const { app, repository } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    const get = () =>
      request(app)
        .get(`${path}/${id}/shares`)
        .query(query)
        .set("Cookie", owner);
    repository.findConversionSavedViewShares = async () => ({
      id,
      scope: sample.scope,
      ownerUserId: "other",
      version: 1,
      updatedAt: sample.updatedAt,
      sharedWithUserIds: [],
    });
    await get().expect(404);
    repository.findConversionSavedViewShares = async () => ({
      id,
      scope: { ...sample.scope, clusterId: "north" },
      ownerUserId: sample.ownerUserId,
      version: 1,
      updatedAt: sample.updatedAt,
      sharedWithUserIds: [],
    });
    await get().expect(503);
    repository.findConversionSavedViewShares = async () => ({
      id,
      scope: sample.scope,
      ownerUserId: sample.ownerUserId,
      version: 1,
      updatedAt: sample.updatedAt,
      sharedWithUserIds: ["dup", "dup"],
    });
    await get().expect(503);
  });

  it("shares only with named exact-unit dashboard readers and returns exact state", async () => {
    const auth = await createTestAuthDependencies();
    const { app, calls } = deps(auth);
    const owner = await loginCookie(app, "unit.operator");
    const response = await request(app)
      .put(`${path}/${id}/shares`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({
        expectedVersion: 1,
        sharedWithUserIds: ["same.scope.governance"],
      })
      .expect(200);
    expect(response.body).toEqual({
      id,
      scope: sample.scope,
      ownerUserId: "user-unit",
      version: 2,
      updatedAt: expect.any(String),
      sharedWithUserIds: ["same.scope.governance"],
    });
    expect(calls).toEqual(["find", "limit", "shares"]);
  });

  it("rejects unknown, cross-unit, missing-permission, self, duplicate and unsafe recipient requests", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    for (const ids of [
      ["unknown"],
      ["cross.unit"],
      ["no.dashboard"],
      ["user-unit"],
      ["same.scope.governance", "same.scope.governance"],
      [" changed "],
    ]) {
      await request(app)
        .put(`${path}/${id}/shares`)
        .query(query)
        .set("Cookie", owner)
        .set(headers)
        .send({ expectedVersion: 1, sharedWithUserIds: ids })
        .expect(400);
    }
    expect(calls).not.toContain("shares");
  });

  it("requires session, exact owner tuple, Origin and CSRF, and bounded strict payload", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    const other = await loginCookie(app, "config.admin");
    const cross = await loginCookie(app, "cross.unit");
    const endpoint = `${path}/${id}/shares`;
    const body = { expectedVersion: 1, sharedWithUserIds: [] };
    await request(app)
      .put(endpoint)
      .query(query)
      .set(headers)
      .send(body)
      .expect(401);
    await request(app)
      .put(endpoint)
      .query(query)
      .set("Cookie", cross)
      .set(headers)
      .send(body)
      .expect(403);
    await request(app)
      .put(endpoint)
      .query(query)
      .set("Cookie", other)
      .set(headers)
      .send(body)
      .expect(404);
    await request(app)
      .put(endpoint)
      .query(query)
      .set("Cookie", owner)
      .send(body)
      .expect(403);
    await request(app)
      .put(endpoint)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ ...body, ownerUserId: "attacker" })
      .expect(400);
    await request(app)
      .put(endpoint)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({
        ...body,
        sharedWithUserIds: Array.from({ length: 21 }, (_, i) => `id-${i}`),
      })
      .expect(400);
    expect(calls).not.toContain("shares");
  });

  it("treats stale version as 409 and does not mutate", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .put(`${path}/${id}/shares`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ expectedVersion: 2, sharedWithUserIds: [] })
      .expect(409);
    expect(calls).toEqual(["find"]);
  });

  it("allows opaque @/#/% recipient IDs without normalizing them", async () => {
    const auth = await createTestAuthDependencies();
    const target = await auth.users.findPrincipalByUserId(
      "same.scope.governance",
    );
    if (!target) throw new Error("missing fixture");
    const recipientUserId = "test@team/#%";
    const appAuth = {
      ...auth,
      users: {
        ...auth.users,
        findByUsername: auth.users.findByUsername.bind(auth.users),
        findPrincipalByUserId: async (id: string) =>
          id === recipientUserId
            ? { ...target, userId: recipientUserId }
            : auth.users.findPrincipalByUserId(id),
        findLoginFailures: auth.users.findLoginFailures.bind(auth.users),
        recordLoginFailure: auth.users.recordLoginFailure.bind(auth.users),
        clearLoginFailures: auth.users.clearLoginFailures.bind(auth.users),
      },
    };
    const { app } = deps(appAuth);
    const owner = await loginCookie(app, "unit.operator");
    const response = await request(app)
      .put(`${path}/${id}/shares`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ expectedVersion: 1, sharedWithUserIds: [recipientUserId] })
      .expect(200);
    expect(response.body.sharedWithUserIds).toEqual([recipientUserId]);
  });

  it("returns 409 for canonical race, 503 for provider failures and never acknowledges a malformed writer", async () => {
    const auth = await createTestAuthDependencies();
    const { app, repository } = deps(auth);
    const owner = await loginCookie(app, "unit.operator");
    const send = () =>
      request(app)
        .put(`${path}/${id}/shares`)
        .query(query)
        .set("Cookie", owner)
        .set(headers)
        .send({ expectedVersion: 1, sharedWithUserIds: [] });
    repository.updateConversionSavedViewShares = async () => ({
      status: "conditional_failed" as const,
    });
    await send().expect(409, { error: "version_conflict" });
    repository.updateConversionSavedViewShares = async () => {
      throw new Error("private provider detail");
    };
    await send().expect(503, { error: "service_unavailable" });
    repository.updateConversionSavedViewShares = async (input) => ({
      id: input.id,
      scope: input.scope,
      ownerUserId: input.ownerUserId,
      version: input.expectedVersion + 1,
      updatedAt: input.updatedAt,
      sharedWithUserIds: ["forged"],
    });
    await send().expect(503, { error: "service_unavailable" });
  });

  it("enforces the dedicated shares limiter route before mutation", async () => {
    const auth = await createTestAuthDependencies();
    const calls: string[] = [];
    const depsBase = deps(auth);
    const app = createApp(testConfig(), {
      auth,
      conversionSavedViewRepository: depsBase.repository,
      governanceRateLimiter: {
        async consume({ route }) {
          calls.push(route);
          return false;
        },
      },
    });
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .put(`${path}/${id}/shares`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ expectedVersion: 1, sharedWithUserIds: [] })
      .expect(429);
    expect(calls).toEqual(["conversion_view.shares.update"]);
    expect(depsBase.calls).toEqual(["find"]);
  });

  it("saves, lists, reads and versions only the session owner's exact unit", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    const created = await request(app)
      .post(path)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(201);
    expect(created.body).toMatchObject({
      scope: sample.scope,
      ownerUserId: "user-unit",
      version: 1,
      name: "Admission",
      config,
    });
    expect(created.body.id).toMatch(/^[a-f0-9-]{36}$/);
    const savedId = created.body.id as string;
    await request(app).get(path).query(query).set("Cookie", owner).expect(200);
    await request(app)
      .get(`${path}/${savedId}`)
      .query(query)
      .set("Cookie", owner)
      .expect(200);
    const updated = await request(app)
      .put(`${path}/${savedId}`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Renamed", config, expectedVersion: 1 })
      .expect(200);
    expect(updated.body).toMatchObject({ name: "Renamed", version: 2 });
    expect(calls).toEqual([
      "limit",
      "create",
      "list",
      "find",
      "find",
      "limit",
      "update",
    ]);
  });

  it("denies unauthorized scopes and nonowners before writes, without leaking views", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    const other = await loginCookie(app, "config.admin");
    const cross = await loginCookie(app, "cross.unit");
    await request(app).get(path).query(query).expect(401);
    await request(app).get(path).query(query).set("Cookie", cross).expect(403);
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", cross)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(403);
    await request(app)
      .get(path)
      .query({ orgId: "aster-india", clusterId: "wrong" })
      .set("Cookie", owner)
      .expect(403);
    await request(app)
      .get(`${path}/${id}`)
      .query(query)
      .set("Cookie", other)
      .expect(404);
    await request(app)
      .put(`${path}/${id}`)
      .query(query)
      .set("Cookie", other)
      .set(headers)
      .send({ name: "X", config, expectedVersion: 1 })
      .expect(404);
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", other)
      .expect(503, { error: "service_unavailable" });
    expect(calls).toEqual(["find", "find", "list"]);
  });

  it("does not acknowledge a create returning the wrong version", async () => {
    const auth = await createTestAuthDependencies();
    const app = createApp(testConfig(), {
      auth,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      conversionSavedViewRepository: {
        async createConversionSavedView(view) {
          return { ...view, version: 2 };
        },
        async listConversionSavedViews() {
          return { views: [], nextCursor: null };
        },
        async findConversionSavedView() {
          return null;
        },
        async updateConversionSavedView({ view }) {
          return view;
        },
      },
    });
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(503, { error: "service_unavailable" });
  });

  it("distinguishes stale owner versions from ambiguous conditional and provider failures", async () => {
    const auth = await createTestAuthDependencies();
    let version = 1;
    let provider = false;
    const repository = {
      async createConversionSavedView(view: typeof sample) {
        return view;
      },
      async listConversionSavedViews() {
        if (provider) throw new Error("private provider detail");
        return { views: [sample], nextCursor: null };
      },
      async findConversionSavedView() {
        return { ...sample, version };
      },
      async updateConversionSavedView() {
        return { status: "conditional_failed" as const };
      },
    };
    const app = createApp(testConfig(), {
      auth,
      conversionSavedViewRepository: repository,
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
    });
    const owner = await loginCookie(app, "unit.operator");
    const put = () =>
      request(app)
        .put(`${path}/${id}`)
        .query(query)
        .set("Cookie", owner)
        .set(headers)
        .send({ name: "Renamed", config, expectedVersion: 1 });
    await put().expect(503, { error: "service_unavailable" });
    version = 2;
    await put().expect(409, { error: "version_conflict" });
    provider = true;
    const result = await request(app)
      .get(path)
      .query(query)
      .set("Cookie", owner)
      .expect(503, { error: "service_unavailable" });
    expect(JSON.stringify(result.body)).not.toContain(
      "private provider detail",
    );
  });

  it("returns 409 only when a racing update is visibly stale", async () => {
    const auth = await createTestAuthDependencies();
    let reads = 0;
    const app = createApp(testConfig(), {
      auth,
      conversionSavedViewRepository: {
        async createConversionSavedView(view) {
          return view;
        },
        async listConversionSavedViews() {
          return { views: [], nextCursor: null };
        },
        async findConversionSavedView() {
          reads += 1;
          return { ...sample, version: reads === 1 ? 1 : 2 };
        },
        async updateConversionSavedView() {
          return { status: "conditional_failed" as const };
        },
      },
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
    });
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .put(`${path}/${id}`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Renamed", config, expectedVersion: 1 })
      .expect(409, { error: "version_conflict" });
    expect(reads).toBe(2);
  });

  it("throttles both writes without persistence and denies absent dashboard permission", async () => {
    const auth = await createTestAuthDependencies();
    const calls: string[] = [];
    const app = createApp(testConfig(), {
      auth,
      conversionSavedViewRepository: {
        async createConversionSavedView(view) {
          calls.push("create");
          return view;
        },
        async listConversionSavedViews() {
          calls.push("list");
          return { views: [], nextCursor: null };
        },
        async findConversionSavedView() {
          calls.push("find");
          return sample;
        },
        async updateConversionSavedView({ view }) {
          calls.push("update");
          return view;
        },
      },
      governanceRateLimiter: {
        async consume() {
          return false;
        },
      },
    });
    const noRead = await loginCookie(app, "no.dashboard");
    await request(app).get(path).query(query).set("Cookie", noRead).expect(403);
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", noRead)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(403);
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(429);
    await request(app)
      .put(`${path}/${id}`)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Renamed", config, expectedVersion: 1 })
      .expect(429);
    expect(calls).toEqual(["find"]);
  });

  it("rejects unsafe input and mutation requests without touching persistence", async () => {
    const { app, calls } = deps(await createTestAuthDependencies());
    const owner = await loginCookie(app, "unit.operator");
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", owner)
      .send({ name: "Admission", config })
      .expect(403);
    await request(app)
      .post(path)
      .query(query)
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Admission", config, ownerUserId: "attacker" })
      .expect(400);
    await request(app)
      .post(path)
      .query({ ...query, extra: "x" })
      .set("Cookie", owner)
      .set(headers)
      .send({ name: "Admission", config })
      .expect(400);
    await request(app)
      .get(path)
      .query({ ...query, cursor: "bad" })
      .set("Cookie", owner)
      .expect(400);
    expect(calls).toEqual([]);
  });
});

describe("recipient Conversion shared-view routes", () => {
  const path = "/api/v1/conversion/shared-views/HITECH";
  const query = { orgId: "aster-india", clusterId: "south" };
  const id = "0c50c86f-541b-4081-b8cc-b8bd79ee7b55";
  const view = {
    id,
    scope: { ...query, unitId: "HITECH" },
    ownerUserId: "owner@/#%",
    name: "Admission",
    config: {
      tab: "admission" as const,
      hiddenColumns: [] as Array<"lost-pct">,
      sort: { key: "department" as const, direction: "asc" as const },
      datePreset: "custom-range" as const,
      from: "2026-10-01",
      to: "2026-10-14",
      filterPayor: "all" as const,
    },
    version: 1,
    updatedAt: "2026-10-14T00:00:00.000Z",
  };
  function setup(
    auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
    result: typeof view | null = view,
    page: { views: (typeof view)[]; nextCursor: string | null } = {
      views: [view],
      nextCursor: null,
    },
  ) {
    const calls: Array<Record<string, unknown>> = [];
    const repository = {
      async createConversionSavedView(input: typeof view) {
        return input;
      },
      async findConversionSavedView() {
        throw new Error("owner route used");
      },
      async listConversionSavedViews() {
        throw new Error("owner route used");
      },
      async updateConversionSavedView({ view: input }: { view: typeof view }) {
        return input;
      },
      async findConversionRecipientSavedView(input: Record<string, unknown>) {
        calls.push({ kind: "direct", ...input });
        return result;
      },
      async listConversionRecipientSavedViews(input: Record<string, unknown>) {
        calls.push({ kind: "list", ...input });
        return page;
      },
    };
    return {
      app: createApp(testConfig(), {
        auth,
        conversionSavedViewRepository: repository,
      }),
      calls,
    };
  }

  it("lists and directly opens only after deriving recipient from current session", async () => {
    const { app, calls } = setup(await createTestAuthDependencies());
    const cookie = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query(query)
      .set("Cookie", cookie)
      .expect(200, {
        scope: view.scope,
        views: [view],
        nextCursor: null,
      });
    await request(app)
      .get(`${path}/${encodeURIComponent(view.ownerUserId)}/${id}`)
      .query(query)
      .set("Cookie", cookie)
      .expect(200, view);
    expect(calls).toEqual([
      { kind: "list", scope: view.scope, recipientUserId: "user-unit" },
      {
        kind: "direct",
        scope: view.scope,
        recipientUserId: "user-unit",
        ownerUserId: view.ownerUserId,
        id,
      },
    ]);
  });

  it("passes bounded opaque cursor and returns missing grants as 404", async () => {
    const cursor = Buffer.from("RECIPIENT#user-unit#VIEW#owner#" + id).toString(
      "base64url",
    );
    const { app, calls } = setup(await createTestAuthDependencies(), null, {
      views: [],
      nextCursor: cursor,
    });
    const cookie = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query({ ...query, cursor })
      .set("Cookie", cookie)
      .expect(200, { scope: view.scope, views: [], nextCursor: cursor });
    await request(app)
      .get(`${path}/${encodeURIComponent(view.ownerUserId)}/${id}`)
      .query(query)
      .set("Cookie", cookie)
      .expect(404);
    expect(calls[0]).toMatchObject({ cursor });
  });

  it("rejects unauthenticated, forbidden, foreign scope, and client recipient before read", async () => {
    const { app, calls } = setup(await createTestAuthDependencies());
    await request(app).get(path).query(query).expect(401);
    const cookie = await loginCookie(app, "no.dashboard");
    await request(app).get(path).query(query).set("Cookie", cookie).expect(403);
    await request(app)
      .get(`${path}/${encodeURIComponent(view.ownerUserId)}/${id}`)
      .query(query)
      .set("Cookie", cookie)
      .expect(403);
    const reader = await loginCookie(app, "unit.operator");
    await request(app)
      .get(path)
      .query({ ...query, clusterId: "north" })
      .set("Cookie", reader)
      .expect(403);
    await request(app)
      .get(path)
      .query({ ...query, recipientUserId: "someone" })
      .set("Cookie", reader)
      .expect(400);
    await request(app)
      .get(path)
      .query({ ...query, cursor: "bad=" })
      .set("Cookie", reader)
      .expect(400);
    await request(app)
      .put(`${path}/${encodeURIComponent(view.ownerUserId)}/${id}`)
      .query(query)
      .set("Cookie", reader)
      .send({})
      .expect(404);
    expect(calls).toEqual([]);
  });

  it("fails sanitized on a repository row with foreign scope or owner", async () => {
    for (const bad of [
      { ...view, scope: { ...view.scope, clusterId: "north" } },
      { ...view, ownerUserId: "different" },
    ]) {
      const { app } = setup(await createTestAuthDependencies(), bad, {
        views: [bad],
        nextCursor: null,
      });
      const cookie = await loginCookie(app, "unit.operator");
      if (bad.scope.clusterId !== view.scope.clusterId)
        await request(app)
          .get(path)
          .query(query)
          .set("Cookie", cookie)
          .expect(503, { error: "service_unavailable" });
      await request(app)
        .get(`${path}/${encodeURIComponent(view.ownerUserId)}/${id}`)
        .query(query)
        .set("Cookie", cookie)
        .expect(503, { error: "service_unavailable" });
    }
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
    conversionSavedViewRepository: {
      async createConversionSavedView(view) {
        return view;
      },
      async findConversionSavedView() {
        return null;
      },
      async listConversionSavedViews() {
        return { views: [], nextCursor: null };
      },
      async findConversionSavedViewShares() {
        return null;
      },
      async updateConversionSavedView({ view }) {
        return view;
      },
      async updateConversionSavedViewShares() {
        return { status: "not_found" as const };
      },
      async findConversionRecipientSavedView() {
        return null;
      },
      async listConversionRecipientSavedViews() {
        return { views: [], nextCursor: null };
      },
    },
    oppServiceListRepository: {
      async findOppServiceListConfig() {
        return { source: "unset" as const, version: 0 as const };
      },
    },
    petCapabilityRepository: {
      async findPetCapabilityConfig() {
        return { source: "unset" as const, version: 0 as const };
      },
      async savePetCapabilityConfig() {
        return { status: "conflict" as const };
      },
      async listPetCapabilityAudit() {
        return { entries: [], nextBeforeVersion: null };
      },
    },
    serviceWindowRepository: {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" as const };
      },
      async saveServiceWindowConfig(input) {
        return {
          status: "updated" as const,
          value: {
            days: input.days,
            version: input.expectedVersion + 1,
            source: "configured" as const,
            approvedByUserId: input.actorUserId,
            approvedAt: input.approvedAt,
          },
        };
      },
      async listServiceWindowAudit() {
        return { entries: [], nextBeforeVersion: null };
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
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(5);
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
