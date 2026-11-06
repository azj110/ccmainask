import {
  createRedshiftSummarySource,
  type OperationalSummarySource,
} from "../src/redshift.js";
import { OperationalSummaryResponseSchema } from "@aster/contracts";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp, type ApiConfig } from "../src/app.js";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "../src/nonclinical-app.js";
import { createDefaultAuthDependencies, hashPassword } from "@aster/auth";
import express from "express";
import {
  NONCLINICAL_SCOPE,
  NONCLINICAL_TABLES,
  createNonclinicalRuntimeDependencies,
  type NonclinicalRuntimeDependencies,
  type NonclinicalRuntimeCommands,
  type AwsCommandClient,
  type AwsCommand,
} from "@aster/runtime";
import {
  NONCLINICAL_SESSION_PARAMETER_ARN,
  NONCLINICAL_SESSION_PARAMETER_NAME,
} from "../../../packages/runtime/src/nonclinical-session-secret.js";
import type { GetParameterCommand } from "@aws-sdk/client-ssm";

const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  NODE_ENV: "production",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
  ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
  APP_RELEASE_ID: "stage1-test",
  ALLOWED_ORIGIN: "https://example.test",
  API_GATEWAY_HOST: "abc123.execute-api.ap-south-1.amazonaws.com",
};
const fixturePassphrase = "test-password";
const scope = { ...NONCLINICAL_SCOPE };
const principal = (admin: boolean) => ({
  userId: admin ? "admin" : "viewer",
  displayName: "Test User",
  roleId: admin ? "nonclinical-admin" : "nonclinical-viewer",
  permissions: admin ? ["dashboard.read", "admin.write"] : ["dashboard.read"],
  scope: {
    authorizedUnits: [scope],
    patientDetail: false,
    phiExport: false,
    reportIds: [],
    exportIds: [],
    actionIds: [],
    admin,
  },
});
async function setup(summarySource?: OperationalSummarySource) {
  let now = new Date("2026-10-15T00:00:00Z");
  const passwordHash = await hashPassword(fixturePassphrase);
  const records = new Map<
    string,
    {
      sessionId: string;
      userId: string;
      tokenHash: string;
      createdAt: string;
      expiresAt: string;
      idleExpiresAt: string;
      revokedAt: string | null;
    }
  >();
  const failures = new Map<
    string,
    {
      username: string;
      failureCount: number;
      firstFailedAt: Date;
      lockedUntil: Date | null;
    }
  >();
  const writes: unknown[] = [];
  let available = true;
  let limited = false;
  let readinessProbes = 0;
  let loginLookups = 0;
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: "a".repeat(64),
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
    users: {
      async findByUsername(username) {
        loginLookups += 1;
        return ["admin", "viewer", "shubham"].includes(username)
          ? {
              username,
              passwordHash,
              principal: principal(username !== "viewer"),
            }
          : null;
      },
      async findPrincipalByUserId(userId) {
        return ["admin", "viewer"].includes(userId)
          ? principal(userId === "admin")
          : null;
      },
      async findLoginFailures(username, source) {
        return failures.get(`${username}:${source}`) ?? null;
      },
      async recordLoginFailure(username, failedAt, policy, source) {
        const key = `${username}:${source}`;
        const prior = failures.get(key);
        const count = (prior?.failureCount ?? 0) + 1;
        failures.set(key, {
          username,
          failureCount: count,
          firstFailedAt: prior?.firstFailedAt ?? failedAt,
          lockedUntil:
            count >= policy.maxFailures
              ? new Date(failedAt.getTime() + policy.lockoutSeconds * 1000)
              : null,
        });
      },
      async clearLoginFailures(username, source) {
        failures.delete(`${username}:${source}`);
      },
    },
    sessions: {
      async create(record) {
        records.set(record.tokenHash, record);
      },
      async findByTokenHash(hash) {
        return records.get(hash) ?? null;
      },
      async updateIdleExpiry(id, expires) {
        for (const [key, record] of records)
          if (record.sessionId === id)
            records.set(key, {
              ...record,
              idleExpiresAt: expires.toISOString(),
            });
      },
      async revoke(id, date) {
        for (const [key, record] of records)
          if (record.sessionId === id)
            records.set(key, { ...record, revokedAt: date.toISOString() });
      },
    },
  });
  auth.clock = { now: () => now };
  const dependencies: NonclinicalRuntimeDependencies = {
    profile: "nonclinical",
    scope: NONCLINICAL_SCOPE,
    auth,
    async activateFirstUser() {
      return false;
    },
    async limitActivation() {
      return !limited;
    },
    async limitLogin() {
      return !limited;
    },
    serviceWindowRepository: {
      async findServiceWindowConfig() {
        if (!available) throw new Error("unavailable");
        return { days: 7, version: 0, source: "default" };
      },
      async listServiceWindowAudit() {
        if (!available) throw new Error("unavailable");
        return { entries: [], nextBeforeVersion: null };
      },
      async saveServiceWindowConfig(input) {
        if (!available) throw new Error("unavailable");
        writes.push(input);
        return input.expectedVersion !== 0
          ? { status: "conflict" }
          : {
              status: "updated",
              value: {
                days: input.days,
                version: 1,
                source: "configured",
                approvedByUserId: input.actorUserId,
                approvedAt: input.approvedAt,
              },
            };
      },
    },
    governanceRateLimiter: {
      async consume() {
        return !limited;
      },
    },
    readinessChecks: [
      {
        name: "nonclinical-dynamodb",
        async check() {
          readinessProbes += 1;
          if (!available) throw new Error("unavailable");
        },
      },
    ],
  };
  const app = createNonclinicalApp(
    validateNonclinicalApiEnv(env),
    dependencies,
    summarySource ??
      (async () => {
        throw new Error("redshift unavailable in tests");
      }),
  );
  const login = async (username = "admin") => {
    const response = await request(app)
      .post("/auth/login")
      .set({ Host: "example.test", Origin: "https://example.test" })
      .send({ username, password: fixturePassphrase })
      .expect(200);
    return response.headers["set-cookie"][0].split(";")[0] as string;
  };
  return {
    app,
    login,
    dependencies,
    writes,
    records,
    readinessProbes() {
      return readinessProbes;
    },
    loginLookups() {
      return loginLookups;
    },
    setAvailable(value: boolean) {
      available = value;
    },
    setLimited(value: boolean) {
      limited = value;
    },
    advance() {
      now = new Date(now.getTime() + 3601_000);
    },
  };
}
const host = { Host: "example.test" };
describe("first activation boundary", () => {
  it("requires pinned Origin and mutation header, then rate limits before consuming", async () => {
    const { app, setLimited } = await setup();
    const body = { token: "x".repeat(43), password: fixturePassphrase };
    await request(app).post("/auth/activate").set(host).send(body).expect(403);
    await request(app)
      .post("/auth/activate")
      .set({ ...host, Origin: env.ALLOWED_ORIGIN })
      .send(body)
      .expect(403);
    const headers = {
      ...host,
      Origin: env.ALLOWED_ORIGIN,
      "x-aster-csrf": "governed-mutation",
    };
    await request(app)
      .post("/auth/activate")
      .set(headers)
      .send(body)
      .expect(400);
    setLimited(true);
    await request(app)
      .post("/auth/activate")
      .set(headers)
      .send(body)
      .expect(429);
  });
  it("shares activation admission across peers and forged forwarding; provider denial fails closed", async () => {
    const { dependencies } = await setup();
    const sources: string[] = [];
    let attempts = 0;
    let activated = false;
    dependencies.activateFirstUser = async () => {
      if (activated) return false;
      activated = true;
      return true;
    };
    dependencies.limitActivation = async (source) => {
      sources.push(source);
      return ++attempts <= 5;
    };
    const app = express();
    app.use((req, _res, next) => {
      Object.defineProperty(req.socket, "remoteAddress", {
        value: req.headers["x-test-source"],
      });
      next();
    });
    app.use(createNonclinicalApp(validateNonclinicalApiEnv(env), dependencies));
    const activate = (ip: string) =>
      request(app)
        .post("/auth/activate")
        .set({
          ...mutation,
          "X-Test-Source": ip,
          "X-Forwarded-For": `forged-${ip}`,
        })
        .send({ token: "x".repeat(43), password: fixturePassphrase });
    expect((await activate("192.0.2.0")).statusCode).toBe(204);
    for (let index = 1; index < 5; index++)
      expect((await activate(`192.0.2.${index}`)).statusCode).toBe(400);
    expect((await activate("198.51.100.1")).statusCode).toBe(429);
    expect(new Set(sources).size).toBe(1);
    dependencies.limitActivation = async () => {
      throw new Error("provider unavailable");
    };
    expect((await activate("198.51.100.2")).statusCode).toBe(503);
  });
});
const query = { orgId: scope.orgId, clusterId: scope.clusterId };
const path = "/api/v1/settings/service-window/unit-1";
const mutation = {
  ...host,
  Origin: "https://example.test",
  "x-aster-csrf": "governed-mutation",
};
describe("isolated nonclinical API", () => {
  it("logs only the error name and message when a guarded route fails", async () => {
    const { dependencies } = await setup();
    dependencies.auth.users.recordLoginFailure = async () => {
      throw Object.assign(new Error("unused value :zero"), {
        name: "ValidationException",
        $metadata: { requestId: "secret-field" },
      });
    };
    const app = createNonclinicalApp(
      validateNonclinicalApiEnv(env),
      dependencies,
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await request(app)
        .post("/auth/login")
        .set({ ...host, Origin: env.ALLOWED_ORIGIN })
        .send({ username: "logged-username", password: "logged-password" })
        .expect(503);
      expect(log.mock.calls).toEqual([
        [
          JSON.stringify({
            event: "nonclinical_request_failed",
            name: "ValidationException",
            message: "unused value :zero",
          }),
        ],
      ]);
    } finally {
      log.mockRestore();
    }
  });
  it("answers 401 for an unknown username and a wrong password", async () => {
    const { app } = await setup();
    for (const username of ["no-such-user", "admin"])
      await request(app)
        .post("/auth/login")
        .set({ ...host, Origin: env.ALLOWED_ORIGIN })
        .send({ username, password: "wrong-password" })
        .expect(401);
  });
  it("limits each username independently of socket peers and forged forwarding", async () => {
    const { dependencies, loginLookups } = await setup();
    const calls: string[] = [];
    const counts = new Map<string, number>();
    dependencies.limitLogin = async (source) => {
      calls.push(source);
      const count = counts.get(source) ?? 0;
      if (count >= 5) return false;
      counts.set(source, count + 1);
      return true;
    };
    const app = express();
    app.use((req, _res, next) => {
      Object.defineProperty(req.socket, "remoteAddress", {
        value: req.headers["x-test-source"],
      });
      next();
    });
    app.use(createNonclinicalApp(validateNonclinicalApiEnv(env), dependencies));
    const login = (ip: string, username: string, password: string) =>
      request(app)
        .post("/auth/login")
        .set({
          ...host,
          Origin: env.ALLOWED_ORIGIN,
          "X-Test-Source": ip,
          "X-Forwarded-For": "203.0.113.2",
        })
        .send({ username, password });
    expect(
      (await login("203.0.113.1", "admin", fixturePassphrase)).statusCode,
    ).toBe(200);
    for (let index = 0; index < 4; index++) {
      const result = await login(
        `203.0.113.${index + 2}`,
        `rotated-${index}`,
        "wrong",
      );
      expect(result.statusCode).toBe(401);
    }
    expect(
      (await login("198.51.100.1", "shubham", fixturePassphrase)).statusCode,
    ).toBe(200);
    expect(new Set(calls).size).toBe(6);
    for (let index = 0; index < 4; index++)
      expect(
        (await login(`192.0.2.${index}`, "admin", "wrong")).statusCode,
      ).toBe(401);
    const before = loginLookups();
    expect(
      (await login("198.51.100.2", "admin", fixturePassphrase)).statusCode,
    ).toBe(423);
    expect(loginLookups()).toBe(before);
    expect(
      (await login("198.51.100.3", "viewer", fixturePassphrase)).statusCode,
    ).toBe(200);
    expect(calls[0]).toMatch(/^[a-f0-9]{64}$/);
    dependencies.limitLogin = async () => {
      throw new Error("provider unavailable");
    };
    expect(
      (await login("198.51.100.2", "admin", fixturePassphrase)).statusCode,
    ).toBe(503);
  });
  it("rejects exhausted admission before credential lookup and permits recovery", async () => {
    const { app, setLimited, loginLookups } = await setup();
    const headers = { ...host, Origin: env.ALLOWED_ORIGIN };
    setLimited(true);
    for (const username of ["admin", "rotated-1", "rotated-2"])
      await request(app)
        .post("/auth/login")
        .set(headers)
        .send({ username, password: fixturePassphrase })
        .expect(423);
    expect(loginLookups()).toBe(0);
    setLimited(false);
    await request(app)
      .post("/auth/login")
      .set(headers)
      .send({ username: "admin", password: fixturePassphrase })
      .expect(200);
    expect(loginLookups()).toBe(1);
  });
  it("uses only pinned SSM and three Dynamo tables with injected command recorder", async () => {
    class Command {
      constructor(readonly input: Record<string, unknown>) {}
    }
    const commands: NonclinicalRuntimeCommands = {
      dynamo: {
        GetCommand: Command,
        PutCommand: Command,
        UpdateCommand: Command,
        DeleteCommand: Command,
        QueryCommand: Command,
        TransactWriteCommand: Command,
      },
      control: {
        DescribeTableCommand: Command,
        DescribeTimeToLiveCommand: Command,
      },
    };
    const sent: Array<{ target: string; input: Record<string, unknown> }> = [];
    const client = (
      target: string,
      resolve: (input: Record<string, unknown>, command: AwsCommand) => unknown,
    ): AwsCommandClient => ({
      async send(command) {
        sent.push({ target, input: command.input });
        return resolve(command.input, command);
      },
    });
    const dependencies = await createNonclinicalRuntimeDependencies({
      env,
      commands,
      clients: {
        ssmClient: {
          async send(command: GetParameterCommand) {
            sent.push({ target: "ssm", input: { ...command.input } });
            return {
              Parameter: {
                Name: NONCLINICAL_SESSION_PARAMETER_NAME,
                ARN: NONCLINICAL_SESSION_PARAMETER_ARN,
                Type: "SecureString",
                Value: "ab".repeat(32),
              },
            };
          },
        },
        dynamoDocumentClient: client("document", () => ({
          Item: undefined,
          Items: [],
        })),
        dynamoControlClient: client("control", (input, command) =>
          command.input.TableName &&
          sent.filter(
            (entry) =>
              entry.target === "control" &&
              entry.input.TableName === input.TableName,
          ).length %
            2 ===
            0
            ? {
                TimeToLiveDescription: {
                  AttributeName: "ttl",
                  TimeToLiveStatus: "ENABLED",
                },
              }
            : {
                Table: {
                  TableName: input.TableName,
                  TableArn: `arn:aws:dynamodb:ap-south-1:417675911859:table/${input.TableName}`,
                  TableStatus: "ACTIVE",
                  BillingModeSummary: { BillingMode: "PAY_PER_REQUEST" },
                  KeySchema: [
                    { AttributeName: "pk", KeyType: "HASH" },
                    { AttributeName: "sk", KeyType: "RANGE" },
                  ],
                  AttributeDefinitions: [
                    { AttributeName: "pk", AttributeType: "S" },
                    { AttributeName: "sk", AttributeType: "S" },
                  ],
                },
              },
        ),
      },
    });
    const app = createNonclinicalApp(
      validateNonclinicalApiEnv(env),
      dependencies,
    );
    expect(() =>
      createApp(
        {
          env: "test",
          port: 3000,
          releaseId: "test",
          allowedOrigin: env.ALLOWED_ORIGIN,
          trustedProxyHops: 0,
          authSessionSecret: null,
        } satisfies ApiConfig,
        dependencies,
      ),
    ).toThrow(/isolated nonclinical app/);
    await request(app).get("/health").set(host).expect(200);
    expect(sent.map((entry) => entry.target)).toEqual(["ssm"]);
    await request(app).get("/ready").set(host).expect(200);
    const count = sent.length;
    await request(app).get("/ready").set(host).expect(200);
    expect(sent).toHaveLength(count);
    const documentTables = sent
      .filter((entry) => entry.target === "document")
      .flatMap((entry) =>
        [
          entry.input.TableName,
          ...(
            (entry.input.TransactItems as
              | Array<{ Put?: { TableName: string } }>
              | undefined) ?? []
          ).map((item) => item.Put?.TableName),
        ].filter((table): table is string => typeof table === "string"),
      );
    expect(new Set(documentTables)).toEqual(
      new Set(Object.values(NONCLINICAL_TABLES)),
    );
    expect(sent.filter((entry) => entry.target === "ssm")).toHaveLength(1);
  });
  it("requires explicit runtime and release/origin without a clinical fallback", () => {
    expect(validateNonclinicalApiEnv(env).apiGatewayHost).toBe(
      env.API_GATEWAY_HOST,
    );
    for (const change of [
      { API_GATEWAY_HOST: undefined },
      { API_GATEWAY_HOST: "abc123.execute-api.us-east-1.amazonaws.com" },
      {
        API_GATEWAY_HOST:
          "abc123.execute-api.ap-south-1.amazonaws.com.evil.test",
      },
    ])
      expect(() => validateNonclinicalApiEnv({ ...env, ...change })).toThrow();
    expect(() =>
      validateNonclinicalApiEnv({ ...env, ASTER_RUNTIME_PROFILE: undefined }),
    ).toThrow();
    expect(() =>
      validateNonclinicalApiEnv({ ...env, ALLOWED_ORIGIN: undefined }),
    ).toThrow();
    expect(() =>
      validateNonclinicalApiEnv({ ...env, AUTH_SESSION_SECRET: "a" }),
    ).toThrow();
  });
  it("rejects hostile host and forwarded host, has no cache/CORS, exposes only liveness/version/readiness", async () => {
    const { app } = await setup();
    await request(app).get("/health").set(host).expect(200, { status: "ok" });
    const version = await request(app).get("/version").set(host).expect(200);
    expect(version.body.releaseId).toBe("stage1-test");
    expect(version.headers["cache-control"]).toBe("no-store");
    await request(app).get("/ready").set(host).expect(200, { status: "ready" });
    await request(app)
      .get("/health")
      .set({ Host: "evil.test", "X-Forwarded-Host": "example.test" })
      .expect(403);
    await request(app)
      .get("/health")
      .set({ ...host, Origin: "https://evil.test" })
      .expect(403);
    expect(version.headers["access-control-allow-origin"]).toBeUndefined();
    await request(app)
      .post("/api/v1/reports")
      .set({ ...host, "Content-Type": "application/json" })
      .send("{")
      .expect(404, { error: "not_found" });
    await request(app)
      .post("/auth/login")
      .set({
        ...host,
        Origin: "https://example.test",
        "Content-Type": "application/json",
      })
      .send("{")
      .expect(400, { error: "invalid_request" });
  });
  it("authenticates, preserves username failure lockout despite spoofed forwarding, and revokes before expiring", async () => {
    const { app, login, advance, records } = await setup();
    await request(app)
      .post("/auth/login")
      .set(host)
      .send({ username: "admin", password: fixturePassphrase })
      .expect(403);
    await request(app)
      .post("/auth/login")
      .set({ ...host, Origin: "https://evil.test" })
      .send({ username: "admin", password: fixturePassphrase })
      .expect(403);
    expect(records.size).toBe(0);
    for (let i = 0; i < 5; i++)
      await request(app)
        .post("/auth/login")
        .set({
          ...host,
          Origin: "https://example.test",
          "X-Forwarded-For": `192.0.2.${i}`,
        })
        .send({ username: "viewer", password: "wrong" })
        .expect(401);
    await request(app)
      .post("/auth/login")
      .set({ ...host, Origin: "https://example.test" })
      .send({ username: "viewer", password: fixturePassphrase })
      .expect(423);
    const cookie = await login();
    expect(cookie).toMatch(/^aster_sid=/);
    const loginResponse = await request(app)
      .post("/auth/login")
      .set({ ...host, Origin: "https://example.test" })
      .send({ username: "admin", password: fixturePassphrase })
      .expect(200);
    expect(loginResponse.headers["set-cookie"][0]).toMatch(
      /HttpOnly; SameSite=Strict; Secure/,
    );
    expect(loginResponse.headers["set-cookie"][0]).not.toMatch(/Domain=/i);
    const session = await request(app)
      .get("/auth/session")
      .set({ ...host, Cookie: cookie })
      .expect(200);
    expect(session.body.principal.scope.authorizedUnits).toEqual([scope]);
    await request(app)
      .post("/auth/logout")
      .set({ ...host, Cookie: cookie })
      .expect(403);
    await request(app)
      .post("/auth/logout")
      .set({
        ...host,
        Cookie: cookie,
        Origin: "https://evil.test",
        "x-aster-csrf": "governed-mutation",
      })
      .expect(403);
    await request(app)
      .get("/auth/session")
      .set({ ...host, Cookie: cookie })
      .expect(200);
    const logout = await request(app)
      .post("/auth/logout")
      .set({ ...mutation, Cookie: cookie })
      .expect(204);
    expect(logout.headers["set-cookie"][0]).toContain("Max-Age=0");
    await request(app)
      .get("/auth/session")
      .set({ ...host, Cookie: cookie })
      .expect(401);
    const second = await login();
    advance();
    await request(app)
      .get("/auth/session")
      .set({ ...host, Cookie: second })
      .expect(401);
  });
  it.each(["credentials", "query", "timeout", "live", "zero"])(
    "preserves truthful summary for %s",
    async (mode) => {
      const source = createRedshiftSummarySource({
        loadCredentials: async () => {
          if (mode === "credentials")
            throw new Error("private source credentials failure");
          return {
            host: "example.invalid",
            port: 5439,
            dbname: "test",
            user: "test",
            password: "test",
          };
        },
        query: async () => {
          if (mode === "query") throw new Error("private source query failure");
          if (mode === "timeout") return new Promise(() => undefined);
          return {
            opd_billed: "100",
            admissions: mode === "zero" ? "0" : "25",
            advised: "10",
            admitted_from_advised: "0",
          };
        },
        timeoutMs: 20,
      });
      const { app, login } = await setup(source);
      const cookie = await login("viewer");
      const { body } = await request(app)
        .get("/api/units/unit-1/operational-summary")
        .query({
          ...query,
          period: "MTD",
          from: "2026-10-01",
          to: "2026-10-15",
          caseMix: "All",
        })
        .set({ ...host, Cookie: cookie })
        .expect(200);
      expect(OperationalSummaryResponseSchema.safeParse(body).success).toBe(
        true,
      );
      if (mode === "live" || mode === "zero") {
        const admissions = mode === "zero" ? 0 : 25;
        expect(body.sourceStatus).toBe("live");
        expect(body.metrics.map((m: { value: number }) => m.value)).toEqual([
          admissions / 100,
          admissions,
          100,
          0,
        ]);
        expect(
          body.metrics.map((m: { numerator: number }) => m.numerator),
        ).toEqual([admissions, admissions, 100, 0]);
        expect(
          body.metrics.map(
            (m: { denominator: number | null }) => m.denominator,
          ),
        ).toEqual([100, null, null, 10]);
        for (const metric of body.metrics)
          expect(metric.quality).toEqual({ status: "current" });
      } else {
        expect(body.sourceStatus).toBe("unavailable");
        for (const metric of body.metrics)
          expect(metric).toMatchObject({
            value: null,
            numerator: null,
            denominator: null,
            quality: { status: "unavailable", reason: "SOURCE_BLOCKED" },
          });
        expect(JSON.stringify(body)).not.toContain("private source");
      }
    },
  );
  it("returns source unavailable only for authorized neutral summary, never clinical data", async () => {
    const { app, login } = await setup();
    const summary = "/api/units/unit-1/operational-summary";
    const summaryQuery = {
      ...query,
      period: "MTD",
      from: "2026-10-01",
      to: "2026-10-15",
      caseMix: "Medical",
      payorIds: ["payor-a", "payor-b"],
      payorGroupIds: ["group-a", "group-b"],
    };
    await request(app).get(summary).query(summaryQuery).set(host).expect(401);
    const cookie = await login("viewer");
    await request(app)
      .get("/api/units/other/operational-summary")
      .query(summaryQuery)
      .set({ ...host, Cookie: cookie })
      .expect(403);
    const response = await request(app)
      .get(summary)
      .query(summaryQuery)
      .set({ ...host, Cookie: cookie })
      .expect(200)
      .expect(({ body }) => {
        if (body.sourceStatus !== "unavailable" || body.metrics?.length !== 4)
          throw new Error("unavailable summary shape");
      });
    expect(
      OperationalSummaryResponseSchema.safeParse(response.body).success,
    ).toBe(true);
    for (const metric of response.body.metrics) {
      expect(metric).toMatchObject({
        value: null,
        numerator: null,
        denominator: null,
        quality: { status: "unavailable", reason: "SOURCE_BLOCKED" },
      });
    }
    expect(JSON.stringify(response.body)).not.toMatch(/patient|phi/i);
    for (const bad of [
      { ...summaryQuery, caseMix: ["Medical", "Medical"] },
      { ...summaryQuery, payorIds: [""] },
      { ...summaryQuery, foreign: "yes" },
      { ...summaryQuery, from: "2026-99-99" },
    ])
      await request(app)
        .get(summary)
        .query(bad)
        .set({ ...host, Cookie: cookie })
        .expect(400);
    await request(app)
      .get(summary)
      .query(query)
      .set({ ...host, Cookie: cookie })
      .expect(400);
    for (const route of [
      "/api/v1/pet/unit-1",
      "/api/v1/conversion/saved-views",
      "/api/v1/reports",
      "/api/v1/exports",
      "/m2/protected",
    ])
      await request(app)
        .get(route)
        .set({ ...host, Cookie: cookie })
        .expect(404, { error: "not_found" });
  });
  it("enforces exact scope, admin CSRF, version, provisional guard, throttling and provider failure", async () => {
    const { app, login, writes, setLimited, setAvailable, readinessProbes } =
      await setup();
    await request(app).get(path).query(query).set(host).expect(401);
    const viewer = await login("viewer");
    const admin = await login();
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: admin, "Content-Type": "application/json" })
      .send("{")
      .expect(400, { error: "invalid_request" });
    await request(app)
      .get(path)
      .query(query)
      .set({ ...host, Cookie: viewer })
      .expect(403);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: viewer })
      .send({ days: 7, expectedVersion: 0 })
      .expect(403);
    await request(app)
      .get(path)
      .query({ orgId: "other", clusterId: scope.clusterId })
      .set({ ...host, Cookie: admin })
      .expect(403);
    await request(app)
      .get("/api/v1/settings/service-window/other")
      .query(query)
      .set({ ...host, Cookie: admin })
      .expect(403);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...host, Cookie: admin })
      .send({ days: 7, expectedVersion: 0 })
      .expect(403);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: admin })
      .send({ days: 31, expectedVersion: 0 })
      .expect(400);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: admin })
      .send({ days: 7, expectedVersion: 1 })
      .expect(409);
    setLimited(true);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: admin })
      .send({ days: 7, expectedVersion: 0 })
      .expect(429);
    setLimited(false);
    await request(app)
      .get(path)
      .query(query)
      .set({ ...host, Cookie: admin })
      .expect(200);
    await request(app)
      .get(`${path}/history`)
      .query(query)
      .set({ ...host, Cookie: admin })
      .expect(200);
    await request(app)
      .put(path)
      .query(query)
      .set({ ...mutation, Cookie: admin })
      .send({ days: 30, expectedVersion: 0 })
      .expect(200);
    expect(writes).toHaveLength(2);
    setAvailable(false);
    await request(app)
      .get(path)
      .query(query)
      .set({ ...host, Cookie: admin })
      .expect(503, { error: "service_unavailable" });
    await request(app).get("/ready").set(host).expect(503);
    await request(app).get("/ready").set(host).expect(503);
    expect(readinessProbes()).toBe(1);
  });
});
