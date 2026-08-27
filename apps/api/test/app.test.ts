import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestAuthDependencies } from "./test-auth-fixtures.js";
import { createApp, validateEnv } from "../src/app.js";
import type { OperationalSummaryResponse } from "@aster/contracts";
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
        { auth },
      ),
    ).toThrow(/operational summary/i);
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
