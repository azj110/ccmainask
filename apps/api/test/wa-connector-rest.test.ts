// Lane wa-connector: the REST gate lets exactly Meta's webhook through without Basic, and nothing else.
import { createHash } from "node:crypto";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { createNonclinicalLambdaHandler } from "../src/nonclinical-lambda.js";
import { adaptRest, checkedAssets } from "../src/nonclinical-rest.js";

const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const digest = createHash("sha256").update(authorization).digest();
const page = Buffer.from("<html>gate</html>");
const assets = checkedAssets({
  "/index.html": {
    body: page.toString("base64"),
    size: page.length,
    sha256: createHash("sha256").update(page).digest("hex"),
    mime: "text/html; charset=utf-8",
  },
});
const options = {
  apiId: "abcdefghij",
  digests: [digest, Buffer.alloc(32)] as const,
  assets,
};

const app = express();
app.all(/.*/, express.raw({ type: () => true, limit: "16kb" }), (req, res) => {
  res.json({
    url: req.originalUrl,
    method: req.method,
    bytes: Buffer.isBuffer(req.body) ? req.body.length : 0,
    auth: req.headers.authorization ?? null,
  });
});
const invoke = createNonclinicalLambdaHandler(() => app, { allowedHost: host });

const event = (
  path: string,
  method = "GET",
  opts: {
    auth?: boolean;
    query?: Record<string, string[]>;
    body?: string;
    host?: string;
  } = {},
) => {
  const h = opts.host ?? host;
  const headers: Record<string, string> = { Host: h };
  if (opts.auth) headers.Authorization = authorization;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return {
    httpMethod: method,
    path,
    resource: "/{proxy+}",
    requestContext: {
      apiId: options.apiId,
      stage: "uat",
      domainName: host,
      httpMethod: method,
      identity: { sourceIp: "203.0.113.7" },
    },
    headers,
    multiValueHeaders: Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k, [v]]),
    ),
    multiValueQueryStringParameters: opts.query ?? null,
    queryStringParameters: opts.query
      ? Object.fromEntries(
          Object.entries(opts.query).map(([k, v]) => [k, v[0]]),
        )
      : null,
    body: opts.body ?? null,
    isBase64Encoded: false,
  };
};
const WEBHOOK = "/api/octa/whatsapp/webhook";
const hub = {
  "hub.mode": ["subscribe"],
  "hub.challenge": ["1158201444"],
  "hub.verify_token": ["token"],
};

describe("REST gate: Meta's webhook needs no Basic password", () => {
  it("lets Meta's GET verification through with exactly its hub.* keys", async () => {
    const r = await adaptRest(
      event(WEBHOOK, "GET", { query: hub }),
      invoke,
      options,
    );
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({
      url: `${WEBHOOK}?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=token`,
      auth: null,
    });
  });
  it("accepts Meta's underscore echoes of the hub keys and drops them (seen 7 Dec 2026)", async () => {
    const r = await adaptRest(
      event(WEBHOOK, "GET", {
        query: {
          ...hub,
          hub_mode: ["subscribe"],
          hub_challenge: ["1158201444"],
          hub_verify_token: ["token"],
        },
      }),
      invoke,
      options,
    );
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({
      url: `${WEBHOOK}?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=token`,
    });
    const other = await adaptRest(
      event("/api/octa/payload", "GET", {
        auth: true,
        query: { hub_mode: ["subscribe"] },
      }),
      invoke,
      options,
    );
    expect(other.statusCode).toBe(400);
  });
  it("lets Meta's signed POST through with its body, up to the usual 16 KB", async () => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [],
    });
    const r = await adaptRest(
      event(WEBHOOK, "POST", { body }),
      invoke,
      options,
    );
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({
      method: "POST",
      bytes: body.length,
    });
    const big = JSON.stringify({ pad: "x".repeat(16 * 1024) });
    const tooBig = await adaptRest(
      event(WEBHOOK, "POST", { body: big }),
      invoke,
      options,
    );
    expect(tooBig.statusCode).toBe(413);
  });
  it("refuses other query keys on the webhook, and any query on its POST", async () => {
    for (const bad of [
      event(WEBHOOK, "GET", { query: { ...hub, from: ["2026-11-01"] } }),
      event(WEBHOOK, "GET", { query: { "hub.other": ["x"] } }),
      event(WEBHOOK, "GET", { query: { "hub.mode": ["a", "b"] } }),
      event(WEBHOOK, "POST", { query: hub, body: "{}" }),
      event(WEBHOOK, "GET", { query: { "hub.challenge": ["x".repeat(257)] } }),
    ])
      expect((await adaptRest(bad, invoke, options)).statusCode).toBe(400);
  });
  it("still applies the host check to the webhook", async () => {
    const r = await adaptRest(
      event(WEBHOOK, "GET", { query: hub, host: "evil.example" }),
      invoke,
      options,
    );
    expect(r.statusCode).toBe(403);
  });
});

describe("REST gate: everything else still needs Basic", () => {
  it("asks for the password on every other path and method, without invoking the app", async () => {
    const spy = vi.fn(invoke);
    for (const [path, method] of [
      [WEBHOOK, "PUT"],
      [WEBHOOK, "DELETE"],
      [WEBHOOK, "HEAD"],
      [`${WEBHOOK}/`, "GET"],
      [`${WEBHOOK}x`, "POST"],
      [`${WEBHOOK}/../switch`, "GET"],
      ["/api/octa/whatsapp/switch", "GET"],
      ["/api/octa/whatsapp/connection", "PUT"],
      ["/API/octa/whatsapp/webhook", "GET"],
      ["/api/octa/payload", "GET"],
      ["/", "GET"],
    ] as const) {
      const r = await adaptRest(
        { ...event(path, method), resource: path === "/" ? "/" : "/{proxy+}" },
        spy,
        options,
      );
      expect(r.statusCode, `${method} ${path}`).toBe(401);
    }
    expect(spy).not.toHaveBeenCalled();
  });
  it("still refuses dotted query keys on every other path, even with the password", async () => {
    for (const path of [
      "/api/octa/payload",
      "/api/octa/whatsapp/switch",
      `${WEBHOOK}x`,
    ])
      for (const key of ["hub.mode", "hub.verify_token", "a.b"]) {
        const r = await adaptRest(
          event(path, "GET", { auth: true, query: { [key]: ["x"] } }),
          invoke,
          options,
        );
        expect(r.statusCode, `${path} ${key}`).toBe(400);
      }
  });
  it("leaves plain query keys working on other paths with the password", async () => {
    const r = await adaptRest(
      event("/api/octa/payload", "GET", {
        auth: true,
        query: { from: ["2026-11-01"] },
      }),
      invoke,
      options,
    );
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({
      url: "/api/octa/payload?from=2026-11-01",
    });
  });
});
