import { describe, expect, it, vi } from "vitest";
import { adaptAlb } from "../src/nonclinical-alb.js";
import type {
  HttpApiV2Event,
  HttpApiV2Response,
} from "../src/nonclinical-lambda.js";

const targetGroupArn =
  "arn:aws:elasticloadbalancing:ap-south-1:111111111111:targetgroup/stage1/0123456789abcdef";
const host = "stage1.example.test";
const options = { targetGroupArn, host };
const event = () => ({
  requestContext: { elb: { targetGroupArn } },
  httpMethod: "GET",
  path: "/auth/session",
  multiValueHeaders: { host: [host], cookie: ["aster_sid=synthetic"] },
  multiValueQueryStringParameters: {},
  isBase64Encoded: false,
});
const ok: HttpApiV2Response = {
  statusCode: 200,
  headers: { "cache-control": "no-store", "content-type": "application/json" },
  body: "{}",
  isBase64Encoded: false,
};
const invoke = vi.fn(async (event: HttpApiV2Event) => {
  void event;
  return ok;
});
const run = (
  input: unknown,
  handler: (event: HttpApiV2Event) => Promise<HttpApiV2Response> = invoke,
) => adaptAlb(input, handler, options);

describe("nonclinical ALB multi-value adapter", () => {
  it("passes the operational-summary client query, including repeated filters, to the handler", async () => {
    invoke.mockClear();
    const result = await run({
      ...event(),
      path: "/api/units/unit-1/operational-summary",
      multiValueQueryStringParameters: {
        orgId: ["nonclinical"],
        clusterId: ["sandbox"],
        period: ["MTD"],
        from: ["2026-10-01"],
        to: ["2026-10-27"],
        payorIds: ["payor-a", "payor-b"],
        payorGroupIds: ["group-a", "group-b"],
        caseMix: ["Medical"],
      },
    });
    expect(result.statusCode).toBe(200);
    expect(invoke.mock.calls[0]?.[0].rawQueryString).toBe(
      "orgId=nonclinical&clusterId=sandbox&period=MTD&from=2026-10-01&to=2026-10-27&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a&payorGroupIds=group-b&caseMix=Medical",
    );
  });

  it("preserves session and Settings route, query, cookie, mutation headers and body without viewer IP", async () => {
    invoke.mockClear();
    expect(
      (
        await run({
          ...event(),
          multiValueHeaders: {
            ...event().multiValueHeaders,
            "x-forwarded-for": ["1.2.3.4"],
          },
        })
      ).statusCode,
    ).toBe(200);
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      version: "2.0",
      rawPath: "/auth/session",
      rawQueryString: "",
      cookies: ["aster_sid=synthetic"],
      requestContext: { http: { method: "GET", sourceIp: "0.0.0.0" } },
    });
    expect(
      invoke.mock.calls[0]?.[0].headers["x-forwarded-for"],
    ).toBeUndefined();
    invoke.mockClear();
    const body = '{"days":5,"expectedVersion":0}';
    expect(
      (
        await run({
          ...event(),
          path: "/api/v1/settings/service-window/unit-1",
          httpMethod: "PUT",
          multiValueQueryStringParameters: {
            orgId: ["org-1"],
            clusterId: ["cluster-1"],
          },
          multiValueHeaders: {
            host: [host],
            cookie: ["aster_sid=synthetic"],
            origin: [`https://${host}`],
            "x-aster-csrf": ["governed-mutation"],
            "content-type": ["application/json"],
          },
          body,
        })
      ).statusCode,
    ).toBe(200);
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      rawPath: "/api/v1/settings/service-window/unit-1",
      rawQueryString: "orgId=org-1&clusterId=cluster-1",
      body,
      headers: {
        origin: `https://${host}`,
        "x-aster-csrf": "governed-mutation",
      },
    });
  });

  it("rejects ambiguous headers, cookies and query without invoking the app", async () => {
    for (const input of [
      { ...event(), headers: { host } },
      { ...event(), multiValueHeaders: { host: [host, host] } },
      { ...event(), multiValueHeaders: { host: [host], Host: [host] } },
      {
        ...event(),
        multiValueHeaders: {
          host: [host],
          cookie: ["aster_sid=a; aster_sid=b"],
        },
      },
      {
        ...event(),
        multiValueHeaders: {
          host: [host],
          cookie: ["aster_sid=a", "aster_sid=b"],
        },
      },
      { ...event(), multiValueQueryStringParameters: { orgId: ["a", "b"] } },
      {
        ...event(),
        multiValueQueryStringParameters: { orgId: ["a"], "org%49d": ["b"] },
      },
      { ...event(), queryStringParameters: { orgId: "a" } },
    ]) {
      invoke.mockClear();
      expect((await run(input)).statusCode).toBe(400);
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("rejects malformed shape, target, host, method, path and body", async () => {
    for (const [input, status] of [
      [null, 403],
      [{ ...event(), requestContext: { elb: {} } }, 403],
      [
        {
          ...event(),
          requestContext: { elb: { targetGroupArn: targetGroupArn + "x" } },
        },
        403,
      ],
      [{ ...event(), multiValueHeaders: { host: ["attacker.test"] } }, 403],
      [{ ...event(), multiValueHeaders: undefined }, 400],
      [{ ...event(), path: "/auth%2fsession" }, 400],
      [{ ...event(), httpMethod: "HEAD" }, 404],
      [{ ...event(), path: "/api/patient" }, 404],
      [{ ...event(), body: "%%%%", isBase64Encoded: true }, 400],
      [{ ...event(), body: "YQ", isBase64Encoded: true }, 400],
      [{ ...event(), body: "a".repeat(16385) }, 413],
      [
        {
          ...event(),
          body: Buffer.alloc(16385).toString("base64"),
          isBase64Encoded: true,
        },
        413,
      ],
    ] as const) {
      invoke.mockClear();
      expect((await run(input)).statusCode).toBe(status);
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("routes login and activation without trusting spoofed forwarded identity", async () => {
    for (const path of ["/auth/login", "/auth/activate"]) {
      invoke.mockClear();
      expect(
        (
          await run({
            ...event(),
            path,
            httpMethod: "POST",
            multiValueHeaders: {
              host: [host],
              "x-forwarded-for": ["203.0.113.1"],
            },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        invoke.mock.calls[0]?.[0].headers["x-forwarded-for"],
      ).toBeUndefined();
    }
  });

  it("preserves status, base64 body and separate Set-Cookie fields through multiValueHeaders", async () => {
    for (const statusCode of [401, 403, 404]) {
      const result = await run(event(), async () => ({
        ...ok,
        statusCode,
        body: '{"error":"denied"}',
        cookies: ["aster_sid=a; Secure; HttpOnly", "nonce=b; Secure; HttpOnly"],
      }));
      expect(result).toMatchObject({
        statusCode,
        body: '{"error":"denied"}',
        isBase64Encoded: false,
        multiValueHeaders: {
          "set-cookie": [
            "aster_sid=a; Secure; HttpOnly",
            "nonce=b; Secure; HttpOnly",
          ],
          "cache-control": ["no-store"],
        },
      });
      expect(result).not.toHaveProperty("headers");
    }
    expect(
      await run(event(), async () => ({
        ...ok,
        body: "AAEC",
        isBase64Encoded: true,
      })),
    ).toMatchObject({ body: "AAEC", isBase64Encoded: true });
  });
});
