import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { adaptRest, checkedAssets } from "../src/nonclinical-rest.js";

const licensePath = "/octa/chart.LICENSE.txt";
const plain = "text/plain; charset=utf-8";
const license = readFileSync(
  new URL("../../web/public/octa/chart.LICENSE.txt", import.meta.url),
);
const asset = (bytes: Buffer, mime: string) => ({
  body: bytes.toString("base64"),
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  mime,
});
const manifest = {
  "/index.html": asset(
    Buffer.from("<html></html>"),
    "text/html; charset=utf-8",
  ),
  [licensePath]: asset(license, plain),
};

it("admits only the named Chart.js license as plain text and checks its integrity", () => {
  expect(checkedAssets(manifest).get(licensePath)?.bytes).toEqual(license);
  for (const path of [
    "/octa/other.txt",
    "/assets/other.txt",
    "/octa/chart.license.txt",
    "/octa/nested/chart.LICENSE.txt",
    "/octa/chart.js.map",
  ]) {
    expect(() =>
      checkedAssets({ ...manifest, [path]: asset(license, plain) }),
    ).toThrow("Assets unavailable");
  }
  for (const change of [
    { sha256: "0".repeat(64) },
    { size: license.length + 1 },
    { body: "invalid base64!" },
  ]) {
    expect(() =>
      checkedAssets({
        ...manifest,
        [licensePath]: { ...manifest[licensePath], ...change },
      }),
    ).toThrow("Assets unavailable");
  }
});

it("serves exact license bytes through GET/HEAD without widening REST admission or routes", async () => {
  const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
  const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
  const options = {
    apiId: "abcdefghij",
    digests: [
      createHash("sha256").update(authorization).digest(),
      Buffer.alloc(32),
    ] as const,
    assets: checkedAssets(manifest),
  };
  const invoke = async (): Promise<never> => {
    throw new Error("Static asset must not invoke API");
  };
  const event = (path = licensePath, method = "GET") => ({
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
    headers: { Host: host, Authorization: authorization },
    multiValueHeaders: { Host: [host], Authorization: [authorization] },
    multiValueQueryStringParameters: null,
    queryStringParameters: null,
    isBase64Encoded: false,
  });
  for (const method of ["GET", "HEAD"]) {
    const response = await adaptRest(
      event(licensePath, method),
      invoke,
      options,
    );
    expect(response.statusCode).toBe(200);
    expect(response.multiValueHeaders).toEqual({
      "content-type": [plain],
      // Kept by the browser and revalidated by tag, like the scripts it belongs to.
      "cache-control": ["no-cache"],
      etag: [
        `"${createHash("sha256").update(license).digest("hex").slice(0, 32)}"`,
      ],
      "x-content-type-options": ["nosniff"],
    });
    expect(response.isBase64Encoded).toBe(method === "GET");
    expect(Buffer.from(response.body, "base64")).toEqual(
      method === "GET" ? license : Buffer.alloc(0),
    );
  }
  for (const [input, status] of [
    [
      {
        ...event(),
        headers: { Host: host },
        multiValueHeaders: { Host: [host] },
      },
      401,
    ],
    [
      {
        ...event(),
        multiValueQueryStringParameters: { version: ["1"] },
        queryStringParameters: { version: "1" },
      },
      400,
    ],
    [
      {
        ...event(),
        requestContext: { ...event().requestContext, stage: "prod" },
      },
      403,
    ],
    [event(licensePath, "POST"), 404],
    ...[
      "/octa/",
      "/octa/other.txt",
      "/octa/chart.license.txt",
      "/octa/nested/chart.LICENSE.txt",
      "/octa/chart.js.map",
    ].map((path) => [event(path), 404]),
    ...[
      "/octa/../chart.LICENSE.txt",
      "/octa/%2e%2e/chart.LICENSE.txt",
      "/octa//chart.LICENSE.txt",
    ].map((path) => [event(path), 400]),
  ] as const) {
    expect((await adaptRest(input, invoke, options)).statusCode).toBe(status);
  }
  expect(
    (await adaptRest(event(), invoke, { ...options, assets: new Map() }))
      .statusCode,
  ).toBe(404);
});
