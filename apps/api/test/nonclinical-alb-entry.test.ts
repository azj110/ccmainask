import { describe, expect, it } from "vitest";
import { createNonclinicalAlbEntry } from "../src/nonclinical-entry.js";
import { createDefaultAuthDependencies, hashPassword } from "@aster/auth";
import type { NonclinicalRuntimeDependencies } from "@aster/runtime";
import type { Principal, SessionRecord } from "@aster/contracts";

const arn =
  "arn:aws:elasticloadbalancing:ap-south-1:417675911859:targetgroup/stage1/0123456789abcdef";
const origin = "origin.example.test";
const viewer = "https://example.test";
const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  NODE_ENV: "production",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
  ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
  APP_RELEASE_ID: "test",
  ALLOWED_ORIGIN: viewer,
  ALB_ORIGIN_HOST: origin,
  ALB_TARGET_GROUP_ARN: arn,
};
const scope = {
  orgId: "nonclinical",
  clusterId: "sandbox",
  unitId: "unit-1",
} as const;
const path = "/api/v1/settings/service-window/unit-1";
const event = (
  route: string,
  method = "GET",
  headers: Record<string, string[]> = {},
  body?: object,
) => ({
  requestContext: { elb: { targetGroupArn: arn } },
  path: route,
  httpMethod: method,
  multiValueHeaders: {
    host: [origin],
    ...(body ? { "content-type": ["application/json"] } : {}),
    ...headers,
  },
  multiValueQueryStringParameters: route.startsWith("/api/")
    ? { orgId: [scope.orgId], clusterId: [scope.clusterId] }
    : {},
  isBase64Encoded: false,
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const mutation = { origin: [viewer], "x-aster-csrf": ["governed-mutation"] };

describe("ALB entry with injected nonclinical storage", () => {
  it("fails closed on absent/ambiguous configuration and forged/direct invocation", async () => {
    for (const config of [
      { ...env, ALB_TARGET_GROUP_ARN: undefined },
      { ...env, API_GATEWAY_HOST: "abc.execute-api.ap-south-1.amazonaws.com" },
      { ...env, ALB_ORIGIN_HOST: "bad:443" },
      {
        ...env,
        ALB_TARGET_GROUP_ARN: arn.replace("417675911859", "111111111111"),
      },
    ])
      expect(
        (await createNonclinicalAlbEntry(config)(event("/version"))).statusCode,
      ).toBe(503);
    const ready = createNonclinicalAlbEntry(env, async () => dependencies());
    expect(
      (await ready({ ...event("/version"), requestContext: {} })).statusCode,
    ).toBe(403);
    expect(
      (
        await ready({
          ...event("/version"),
          multiValueHeaders: { host: ["bad.test"] },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await ready({
          ...event("/version"),
          multiValueHeaders: { host: [origin, origin] },
        })
      ).statusCode,
    ).toBe(400);
    expect((await ready(event("/version"))).statusCode).toBe(200);
    const forwardedHost = createNonclinicalAlbEntry(
      { ...env, ALB_ORIGIN_HOST: "example.test" },
      async () => dependencies(),
    );
    expect(
      (
        await forwardedHost({
          ...event("/version"),
          multiValueHeaders: { host: ["example.test"] },
        })
      ).statusCode,
    ).toBe(200);
    expect((await forwardedHost(event("/version"))).statusCode).toBe(403);
    expect((await ready(event("/api/patient"))).statusCode).toBe(404);
    expect((await ready(event(path, "HEAD"))).statusCode).toBe(404);
    expect(
      (
        await ready({
          ...event(path),
          multiValueQueryStringParameters: {
            orgId: ["nonclinical", "other"],
            clusterId: ["sandbox"],
          },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("activates, logs in and persists versioned Settings/audit across fresh sessions with scope and CSRF isolation", async () => {
    const fixturePassphrase = "synthetic-nonclinical-only";
    const hash = await hashPassword(fixturePassphrase);
    let active = false;
    let current:
      | {
          days: number;
          version: number;
          source: "configured";
          approvedByUserId: string;
          approvedAt: string;
        }
      | undefined;
    const audit: Array<{
      previousVersion: number;
      version: number;
      days: number;
      actorUserId: string;
      approvedByUserId: string;
      approvedAt: string;
    }> = [];
    const sessions = new Map<string, SessionRecord>();
    const principal = (user: string): Principal => ({
      userId: user,
      displayName: user,
      roleId: user === "admin" ? "nonclinical-admin" : "nonclinical-viewer",
      permissions:
        user === "admin"
          ? ["dashboard.read", "admin.write"]
          : ["dashboard.read"],
      scope: {
        authorizedUnits: [scope],
        patientDetail: false,
        phiExport: false,
        reportIds: [],
        exportIds: [],
        actionIds: [],
        admin: user === "admin",
      },
    });
    const auth = createDefaultAuthDependencies({
      env: "production",
      sessionSecret: "a".repeat(64),
      roleIds: ["nonclinical-admin", "nonclinical-viewer"],
      session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
      users: {
        async findByUsername(username) {
          return active && ["admin", "viewer"].includes(username)
            ? { username, passwordHash: hash, principal: principal(username) }
            : null;
        },
        async findPrincipalByUserId(id) {
          return active && ["admin", "viewer"].includes(id)
            ? principal(id)
            : null;
        },
        async findLoginFailures() {
          return null;
        },
        async recordLoginFailure() {},
        async clearLoginFailures() {},
      },
      sessions: {
        async create(record) {
          sessions.set(record.tokenHash, record);
        },
        async findByTokenHash(key) {
          return sessions.get(key) ?? null;
        },
        async updateIdleExpiry(id, at) {
          for (const record of sessions.values())
            if (record.sessionId === id)
              record.idleExpiresAt = at.toISOString();
        },
        async revoke(id, at) {
          for (const record of sessions.values())
            if (record.sessionId === id) record.revokedAt = at.toISOString();
        },
      },
    });
    const deps: NonclinicalRuntimeDependencies = {
      profile: "nonclinical",
      scope,
      auth,
      async activateFirstUser() {
        if (active) return false;
        active = true;
        return true;
      },
      async limitActivation() {
        return true;
      },
      async limitLogin() {
        return true;
      },
      governanceRateLimiter: {
        async consume() {
          return true;
        },
      },
      readinessChecks: [{ name: "nonclinical-dynamodb", async check() {} }],
      serviceWindowRepository: {
        async findServiceWindowConfig() {
          return current ?? { days: 7, version: 0, source: "default" };
        },
        async listServiceWindowAudit() {
          return { entries: [...audit].reverse(), nextBeforeVersion: null };
        },
        async saveServiceWindowConfig(input) {
          if (input.expectedVersion !== (current?.version ?? 0))
            return { status: "conflict" };
          current = {
            days: input.days,
            version: input.expectedVersion + 1,
            source: "configured",
            approvedByUserId: input.actorUserId,
            approvedAt: input.approvedAt,
          };
          audit.push({
            previousVersion: input.expectedVersion,
            version: current.version,
            days: current.days,
            actorUserId: input.actorUserId,
            approvedByUserId: current.approvedByUserId,
            approvedAt: current.approvedAt,
          });
          return { status: "updated", value: current };
        },
      },
    };
    const entry = () => createNonclinicalAlbEntry(env, async () => deps);
    const first = entry();
    expect((await first(event("/auth/session"))).statusCode).toBe(401);
    const activated = await first(
      event("/auth/activate", "POST", mutation, {
        token: "x".repeat(43),
        password: fixturePassphrase,
      }),
    );
    expect(activated).toMatchObject({ statusCode: 204 });
    const login = (name: string) =>
      first(
        event(
          "/auth/login",
          "POST",
          { origin: [viewer], "x-forwarded-for": ["1.2.3.4"] },
          { username: name, password: fixturePassphrase },
        ),
      );
    const admin = await login("admin");
    const other = await login("viewer");
    expect(admin.statusCode).toBe(200);
    expect(other.statusCode).toBe(200);
    const cookie = (response: typeof admin) =>
      response.multiValueHeaders["set-cookie"]![0]!.split(";")[0]!;
    const as = (token: string) => ({ cookie: [token] });
    const clientUrl = new URL(
      "/api/units/unit-1/operational-summary?orgId=nonclinical&clusterId=sandbox&period=MTD&from=2026-10-01&to=2026-10-15&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a&caseMix=Medical",
      viewer,
    );
    const summaryQuery = Object.fromEntries(
      [...new Set(clientUrl.searchParams.keys())].map((key) => [
        key,
        clientUrl.searchParams.getAll(key),
      ]),
    );
    const summaryEvent = {
      ...event(clientUrl.pathname, "GET", as(cookie(other))),
      multiValueQueryStringParameters: summaryQuery,
    };
    const summaryResult = (await first(summaryEvent)) as {
      statusCode: number;
      body: string;
    };
    expect(summaryResult.statusCode).toBe(200);
    expect(JSON.parse(summaryResult.body)).toMatchObject({
      sourceStatus: "unavailable",
    });
    expect(
      (
        await first({
          ...summaryEvent,
          multiValueQueryStringParameters: {
            ...summaryQuery,
            orgId: ["foreign"],
          },
        })
      ).statusCode,
    ).toBe(403);
    for (const bad of [
      { ...summaryQuery, caseMix: ["Medical", "Medical"] },
      { ...summaryQuery, payorIds: ["payor-a", "bad&scope=other"] },
      { ...summaryQuery, foreign: ["yes"] },
      { ...summaryQuery, payorIds: Array(17).fill("payor-a") },
    ])
      expect(
        (await first({ ...summaryEvent, multiValueQueryStringParameters: bad }))
          .statusCode,
      ).toBe(400);
    expect(
      (
        await first({
          ...event(path, "GET", as(cookie(admin))),
          multiValueQueryStringParameters: summaryQuery,
        })
      ).statusCode,
    ).toBe(400);
    expect((await first(event(path))).statusCode).toBe(401);
    expect(
      (await first(event(path, "GET", as(cookie(other))))).statusCode,
    ).toBe(403);
    expect(
      (
        await first(
          event(path.replace("unit-1", "other"), "GET", as(cookie(admin))),
        )
      ).statusCode,
    ).toBe(403);
    expect(
      JSON.parse((await first(event(path, "GET", as(cookie(admin))))).body)
        .version,
    ).toBe(0);
    const headers = {
      ...as(cookie(admin)),
      ...mutation,
      "content-type": ["application/json"],
    };
    const body = { days: 10, expectedVersion: 0 };
    expect(
      (
        await first(
          event(path, "PUT", { ...headers, "x-aster-csrf": [] }, body),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await first(
          event(
            path,
            "PUT",
            { ...headers, origin: ["https://bad.test"] },
            body,
          ),
        )
      ).statusCode,
    ).toBe(403);
    expect((await first(event(path, "PUT", headers, body))).statusCode).toBe(
      200,
    );
    expect((await first(event(path, "PUT", headers, body))).statusCode).toBe(
      409,
    );
    const fresh = entry();
    expect(
      JSON.parse((await fresh(event(path, "GET", as(cookie(admin))))).body)
        .version,
    ).toBe(1);
    expect(
      JSON.parse(
        (await fresh(event(`${path}/history`, "GET", as(cookie(admin))))).body,
      ).entries,
    ).toHaveLength(1);
    expect(
      (
        await first(
          event("/auth/logout", "POST", { ...as(cookie(admin)), ...mutation }),
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (await fresh(event(path, "GET", as(cookie(admin))))).statusCode,
    ).toBe(401);
  });
});

function dependencies(): NonclinicalRuntimeDependencies {
  return {
    profile: "nonclinical",
    scope,
    auth: {
      cookie: {
        name: "aster_sid",
        secure: true,
        httpOnly: true,
        sameSite: "strict",
        path: "/",
      },
      sessionSecret: "a".repeat(64),
    },
    serviceWindowRepository: {},
    governanceRateLimiter: {},
    activateFirstUser: async () => false,
    limitActivation: async () => false,
    limitLogin: async () => false,
    readinessChecks: [{ name: "nonclinical-dynamodb" }],
  } as unknown as NonclinicalRuntimeDependencies;
}
