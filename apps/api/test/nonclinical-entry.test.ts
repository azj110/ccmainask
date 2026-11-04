import { describe, expect, it, vi } from "vitest";
import type { NonclinicalRuntimeDependencies } from "@aster/runtime";
import { createNonclinicalEntry } from "../src/nonclinical-entry.js";

const event = {
  version: "2.0" as const,
  rawPath: "/version",
  headers: { host: "example.test" },
  requestContext: { http: { method: "GET", sourceIp: "203.0.113.7" } },
};

const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  NODE_ENV: "production",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
  ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
  APP_RELEASE_ID: "test-deploy-identity",
  ALLOWED_ORIGIN: "https://example.test",
  API_GATEWAY_HOST: "abc123.execute-api.ap-south-1.amazonaws.com",
};

describe("deployable nonclinical Lambda entry", () => {
  it("initializes once, serves the exact release identity, and fails closed if SSM or Dynamo is unavailable", async () => {
    const dependencies = vi.fn(async () => {
      throw new Error("secret-material-must-not-leak");
    });
    const failed = createNonclinicalEntry(env, dependencies);
    const result = await failed(event);
    expect(result.statusCode).toBe(503);
    expect(result.body).not.toContain("secret-material-must-not-leak");
    expect(dependencies).toHaveBeenCalledTimes(1);

    const ready = createNonclinicalEntry(
      env,
      vi.fn(
        async () =>
          ({
            profile: "nonclinical",
            scope: {
              orgId: "nonclinical",
              clusterId: "sandbox",
              unitId: "unit-1",
            },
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
          }) as unknown as NonclinicalRuntimeDependencies,
      ),
    );
    const first = await ready(event);
    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      name: "aster-command-center-api",
      releaseId: "test-deploy-identity",
    });
    expect((await ready(event)).statusCode).toBe(200);
    const gatewayHost = "abc123.execute-api.ap-south-1.amazonaws.com";
    const proxied = createNonclinicalEntry(
      { ...env, API_GATEWAY_HOST: gatewayHost },
      async () =>
        ({
          profile: "nonclinical",
          scope: {
            orgId: "nonclinical",
            clusterId: "sandbox",
            unitId: "unit-1",
          },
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
        }) as unknown as NonclinicalRuntimeDependencies,
    );
    expect(
      (await proxied({ ...event, headers: { host: gatewayHost } })).statusCode,
    ).toBe(200);
    expect(
      (await proxied({ ...event, headers: { host: "attacker.test" } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await proxied({
          ...event,
          headers: { host: gatewayHost, origin: "https://attacker.test" },
        })
      ).statusCode,
    ).toBe(403);
    // An ALB event is not a v2 request; do not route it through the existing entry.
    expect(
      (
        await proxied({
          requestContext: { elb: { targetGroupArn: "synthetic-target" } },
          path: "/auth/session",
          httpMethod: "GET",
          multiValueHeaders: { host: [gatewayHost] },
        } as unknown as Parameters<typeof proxied>[0])
      ).statusCode,
    ).toBe(400);
    expect(
      (await proxied({ ...event, rawPath: "/api/patient" })).statusCode,
    ).toBe(404);
  });
});
