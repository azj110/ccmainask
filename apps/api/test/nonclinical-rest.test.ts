import { createHash } from "node:crypto";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { createNonclinicalLambdaHandler } from "../src/nonclinical-lambda.js";
import { adaptRest, checkedAssets } from "../src/nonclinical-rest.js";
import { createRestEntry } from "../src/nonclinical-rest-entry.js";
import {
  REST_ADMISSION_ARN,
  REST_NONCLINICAL_TABLES,
  type loadAdmissionDigests,
} from "@aster/runtime";

const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const digest = createHash("sha256").update(authorization).digest();
const assets = checkedAssets(
  Object.fromEntries(
    ["/index.html", "/assets/app.js"].map((path) => {
      const bytes = Buffer.from(
        path === "/index.html" ? "<html>gate</html>" : "console.log(1)",
      );
      return [
        path,
        {
          body: bytes.toString("base64"),
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          mime: path.endsWith("html")
            ? "text/html; charset=utf-8"
            : "application/javascript; charset=utf-8",
        },
      ];
    }),
  ),
);
const options = {
  apiId: "abcdefghij",
  digests: [digest, Buffer.alloc(32)] as const,
  assets,
};
const event = (path = "/assets/app.js", method = "GET") => ({
  httpMethod: method,
  path,
  resource: path === "/" ? "/" : "/{proxy+}",
  requestContext: {
    apiId: options.apiId,
    stage: "uat",
    domainName: host,
    httpMethod: method,
    identity: { sourceIp: "203.0.113.7" },
  },
  headers: { Host: host, Authorization: authorization },
  multiValueHeaders: { Host: [host], Authorization: [authorization] },
  multiValueQueryStringParameters: null,
  queryStringParameters: null,
  isBase64Encoded: false,
});
const app = express();
app.get("/api/v1/summary", (req, res) => {
  res.setHeader("Set-Cookie", [
    "one=a; Secure; HttpOnly",
    "two=b; Secure; HttpOnly",
  ]);
  res.json({
    url: req.originalUrl,
    cookies: req.headers.cookie,
    auth: req.headers.authorization ?? null,
  });
});
for (const path of [
  "/mcp",
  "/.well-known/oauth-protected-resource/uat/mcp",
  "/oauth/authorize",
])
  app.all(path, (req, res) => {
    res.json({ url: req.originalUrl, auth: req.headers.authorization ?? null });
  });
const invoke = createNonclinicalLambdaHandler(() => app, { allowedHost: host });

describe("REST v1 stage and Basic boundary", () => {
  it("passes the isolated admission parameter to the REST loader", async () => {
    const load = vi.fn(
      async (...args: Parameters<typeof loadAdmissionDigests>) => {
        expect(args).toHaveLength(3);
        return options.digests;
      },
    );
    const entry = createRestEntry(
      {
        ASTER_RUNTIME_PROFILE: "nonclinical",
        AWS_REGION: "ap-south-1",
        AWS_ACCOUNT_ID: "417675911859",
        ASTER_AUTH_TABLE_NAME: REST_NONCLINICAL_TABLES.auth,
        ASTER_GOVERNANCE_TABLE_NAME: REST_NONCLINICAL_TABLES.governance,
        ASTER_GOVERNANCE_CONFIG_TABLE_NAME: REST_NONCLINICAL_TABLES.config,
        REST_API_ID: options.apiId,
        API_GATEWAY_HOST: host,
        ALLOWED_ORIGIN: `https://${host}`,
        APP_RELEASE_ID: "offline-test",
        ADMISSION_PARAMETER_VERSION: "1",
        NODE_ENV: "production",
      },
      undefined,
      load,
      new URL("file:///nonexistent-assets.json"),
    );
    expect((await entry(event())).statusCode).toBe(403);
    expect(load.mock.calls[0]?.[2]).toBe(REST_ADMISSION_ARN);
  });
  it("gates root and assets before bytes or API invocation", async () => {
    const spy = vi.fn(invoke);
    for (const path of ["/", "/assets/app.js", "/api/v1/summary"]) {
      const denied = await adaptRest(
        {
          ...event(path),
          headers: { Host: host },
          multiValueHeaders: { Host: [host] },
        },
        spy,
        options,
      );
      expect(denied.statusCode).toBe(401);
      expect(denied.body).not.toContain("gate");
      expect(denied.multiValueHeaders["www-authenticate"]).toEqual([
        'Basic realm="Aster UAT"',
      ]);
    }
    expect(spy).not.toHaveBeenCalled();
    const asset = await adaptRest(event(), spy, options);
    expect(asset.isBase64Encoded).toBe(true);
    expect(Buffer.from(asset.body, "base64").toString()).toBe("console.log(1)");
  });

  it("scripts carry a strong ETag and answer 304 without a body when the browser has them; the page is never kept", async () => {
    const first = await adaptRest(event(), invoke, options);
    const etag = first.multiValueHeaders.etag?.[0];
    expect(etag).toMatch(/^"[a-f0-9]{32}"$/);
    expect(first.multiValueHeaders["cache-control"]).toEqual(["no-cache"]);
    const input = event();
    const again = await adaptRest(
      {
        ...input,
        headers: { ...input.headers, "If-None-Match": etag },
        multiValueHeaders: {
          ...input.multiValueHeaders,
          "If-None-Match": [etag],
        },
      },
      invoke,
      options,
    );
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
    expect(again.multiValueHeaders.etag).toEqual([etag]);
    expect(again.multiValueHeaders["content-type"]).toBeUndefined();
    const other = await adaptRest(
      {
        ...input,
        headers: { ...input.headers, "If-None-Match": '"0000"' },
        multiValueHeaders: {
          ...input.multiValueHeaders,
          "If-None-Match": ['"0000"'],
        },
      },
      invoke,
      options,
    );
    expect(other.statusCode).toBe(200);
  });

  it("preserves repeated query and cookies, strips Basic, and emits separate Set-Cookie", async () => {
    const input = event("/api/v1/summary");
    const result = await adaptRest(
      {
        ...input,
        headers: { ...input.headers, Cookie: "one=a; two=b" },
        multiValueHeaders: {
          ...input.multiValueHeaders,
          Cookie: ["one=a; two=b"],
        },
        multiValueQueryStringParameters: { payorIds: ["one", "two"] },
        queryStringParameters: { payorIds: "two" },
      },
      invoke,
      options,
    );
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({
      url: "/api/v1/summary?payorIds=one&payorIds=two",
      cookies: "one=a; two=b",
      auth: null,
    });
    expect(result.multiValueHeaders["set-cookie"]).toHaveLength(2);
  });

  it("lets the Claude connector's own paths through without the site password, keeping its bearer token", async () => {
    const bearer = "Bearer abc_DEF-123";
    const connector = (
      path: string,
      method = "GET",
      query?: Record<string, string>,
    ) => {
      const input = event(path, method);
      return adaptRest(
        {
          ...input,
          headers: { Host: host, Authorization: bearer },
          multiValueHeaders: { Host: [host], Authorization: [bearer] },
          multiValueQueryStringParameters: query
            ? Object.fromEntries(
                Object.entries(query).map(([k, v]) => [k, [v]]),
              )
            : null,
          queryStringParameters: query ?? null,
        },
        invoke,
        options,
      );
    };
    const mcp = await connector("/mcp", "POST");
    expect(mcp.statusCode).toBe(200);
    expect(JSON.parse(mcp.body).auth).toBe(bearer);
    const meta = await connector(
      "/.well-known/oauth-protected-resource/uat/mcp",
    );
    expect(meta.statusCode).toBe(200);
    const authorize = await connector("/oauth/authorize", "GET", {
      response_type: "code",
      client_id: "x".repeat(600),
      code_challenge_method: "S256",
    });
    expect(authorize.statusCode).toBe(200);
    // Every other path still needs the site password, and other dot paths stay refused.
    expect((await connector("/api/v1/summary")).statusCode).toBe(401);
    expect((await connector("/.well-known/security.txt")).statusCode).toBe(401);
  });

  it("rejects conflicting headers, host, stage, and duplicate cookies", async () => {
    const input = event();
    for (const bad of [
      {
        ...input,
        multiValueHeaders: {
          ...input.multiValueHeaders,
          Authorization: [authorization, authorization],
        },
      },
      { ...input, requestContext: { ...input.requestContext, stage: "prod" } },
      { ...input, headers: { ...input.headers, Host: "wrong.example" } },
      {
        ...input,
        headers: { ...input.headers, Cookie: "session=a; session=b" },
        multiValueHeaders: {
          ...input.multiValueHeaders,
          Cookie: ["session=a; session=b"],
        },
      },
    ])
      expect(
        (await adaptRest(bad, invoke, options)).statusCode,
      ).toBeGreaterThanOrEqual(400);
  });
});
