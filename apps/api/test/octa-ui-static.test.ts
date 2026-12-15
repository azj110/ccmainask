import { format } from "prettier";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { adaptRest, checkedAssets } from "../src/nonclinical-rest.js";

const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const digest = createHash("sha256").update(authorization).digest();
const paths = [
  "chart.js",
  "octa-rules.js",
  "octa.css",
  "body.html",
  "runtime.js",
  "octa-app.js",
];
const event = (path: string, method = "GET") => ({
  httpMethod: method,
  path,
  resource: "/{proxy+}",
  requestContext: {
    apiId: "abcdefghij",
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
const assetMime = (path: string) =>
  path.endsWith(".css")
    ? "text/css; charset=utf-8"
    : path.endsWith(".html")
      ? "text/html; charset=utf-8"
      : "application/javascript; charset=utf-8";
const options = {
  apiId: "abcdefghij",
  digests: [digest, Buffer.alloc(32)] as const,
  assets: checkedAssets(
    Object.fromEntries(
      [
        "/index.html",
        ...paths.map((name) => `/octa/${name}`),
        "/octa/private.js",
        "/octa/nested/chart.js",
      ].map((path) => {
        const bytes = Buffer.from(`static fixture: ${path}`);
        return [
          path,
          {
            body: bytes.toString("base64"),
            size: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            mime: assetMime(path),
          },
        ];
      }),
    ),
  ),
};
const read = (path: string) =>
  readFileSync(new URL(`../../web/public/${path}`, import.meta.url), "utf8");

describe("OCTA static REST boundary", () => {
  it("serves only named assets with GET and HEAD without invoking the API", async () => {
    const invoke = vi.fn();
    for (const name of paths) {
      const path = `/octa/${name}`;
      const result = await adaptRest(event(path), invoke, options);
      expect(result.statusCode).toBe(200);
      expect(result.isBase64Encoded).toBe(true);
      expect(Buffer.from(result.body, "base64").toString()).toBe(
        `static fixture: ${path}`,
      );
      // body.html is a page fragment: never kept. Scripts and styles are kept and revalidated by tag.
      const page = path.endsWith(".html");
      expect(result.multiValueHeaders).toEqual({
        "content-type": [assetMime(path)],
        "cache-control": [page ? "no-store" : "no-cache"],
        "x-content-type-options": ["nosniff"],
        ...(page
          ? {}
          : {
              etag: [
                `"${createHash("sha256").update(`static fixture: ${path}`).digest("hex").slice(0, 32)}"`,
              ],
            }),
      });
      const head = await adaptRest(event(path, "HEAD"), invoke, options);
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe("");
      expect(head.isBase64Encoded).toBe(false);
      expect(head.multiValueHeaders).toEqual(result.multiValueHeaders);
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps admission, method, query, traversal and manifest boundaries", async () => {
    const invoke = vi.fn();
    for (const name of paths) {
      const input = event(`/octa/${name}`);
      expect(
        (
          await adaptRest(
            {
              ...input,
              headers: { Host: host },
              multiValueHeaders: { Host: [host] },
            },
            invoke,
            options,
          )
        ).statusCode,
      ).toBe(401);
      expect(
        (await adaptRest(event(input.path, "POST"), invoke, options))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await adaptRest(
            {
              ...input,
              multiValueQueryStringParameters: { version: ["1"] },
              queryStringParameters: { version: "1" },
            },
            invoke,
            options,
          )
        ).statusCode,
      ).toBe(400);
    }
    for (const path of [
      "/octa/private.js",
      "/octa/nested/chart.js",
      "/octa/",
      "/octa/payload",
      "/octa/CHART.js",
    ]) {
      expect((await adaptRest(event(path), invoke, options)).statusCode).toBe(
        404,
      );
    }
    for (const path of [
      "/octa/../index.html",
      "/octa/%2e%2e/index.html",
      "/octa//chart.js",
    ]) {
      expect((await adaptRest(event(path), invoke, options)).statusCode).toBe(
        400,
      );
    }
    expect(
      (
        await adaptRest(event("/octa/chart.js"), invoke, {
          ...options,
          assets: new Map(),
        })
      ).statusCode,
    ).toBe(404);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("OCTA extracted entrypoint", () => {
  it("loads ordered deferred dependencies and runtime, never the app or inline data", async () => {
    const html = read("assets/v21.html");
    expect(
      [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)].map(
        (match) => match[0],
      ),
    ).toEqual([
      '<script src="/uat/octa/chart.js" defer></script>',
      '<script src="/uat/octa/octa-rules.js" defer></script>',
      '<script src="/uat/octa/runtime.js" defer></script>',
      '<script src="/uat/octa/ask.js" defer></script>',
    ]);
    expect(html).toContain(
      '<link rel="stylesheet" href="/uat/octa/octa.css" />',
    );
    expect(html).not.toMatch(
      /<style\b|octa-app\.js|Hitech City|si-role|setPersona\(/,
    );
    const body = read("octa/body.html");
    expect(
      await format(html.split(/<body[^>]*>/)[1].split("</body>")[0], {
        parser: "html",
      }),
    ).toBe(await format(body, { parser: "html" }));
    expect(
      [...body.matchAll(/id="view-([^"]+)"/g)].map((match) => match[1]),
    ).toEqual([
      "command",
      "insights",
      "payorwise",
      "compliance",
      "conversion",
      "pipeline",
      "slm",
      "cluster",
      "advised",
      "group",
      "reports",
      "settings",
    ]);
    expect(body).toContain('id="modal-veil"');
    expect(body).toContain('id="gfilters"');
  });
});

// Chart bytes unchanged; owned rules/CSS/body pins include verified format-only normalization.
// Reviewed approved-only unit/group paths: no illustrative defaults or unapproved sibling targets.
it("pins reviewed formatted older-open rules, native-hidden CSS/body and unchanged chart", () => {
  expect(createHash("sha256").update(read("octa/chart.js")).digest("hex")).toBe(
    "ca8b2dea40c2dadcb94e1734e475be2ee4cb3eb81161b2c7acd169b758724b52",
  );
  expect(
    createHash("sha256").update(read("octa/octa-rules.js")).digest("hex"),
  ).toBe("c9180cb6b8871f3e83dcd5179f204550111fc6e7d546ea6dd6397582f1cb7aa8");
  expect(createHash("sha256").update(read("octa/octa.css")).digest("hex")).toBe(
    "ad83e195e30a05dd306b201271b67a6d582664f1dedce053bad7b4e4918f516a",
  );
  expect(
    createHash("sha256").update(read("octa/body.html")).digest("hex"),
  ).toBe("d09b321ae38a1a3bb418d4ae3d2883312c6d2e242900cb127dd527c00d2de0e5");
});

it("reads the extracted public files through the checked manifest and REST route", async () => {
  const files = [
    "/assets/v21.html",
    "/octa/chart.js",
    "/octa/octa-rules.js",
    "/octa/octa.css",
    "/octa/body.html",
  ];
  const manifest = Object.fromEntries(
    ["/index.html", ...files].map((path) => {
      const bytes = Buffer.from(
        read(path === "/index.html" ? "assets/v21.html" : path.slice(1)),
      );
      return [
        path,
        {
          body: bytes.toString("base64"),
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          mime: assetMime(path),
        },
      ];
    }),
  );
  const assets = checkedAssets(manifest);
  const invoke = vi.fn();
  for (const path of files) {
    const result = await adaptRest(event(path), invoke, { ...options, assets });
    expect(result.statusCode).toBe(200);
    expect(result.multiValueHeaders["content-type"]).toEqual([assetMime(path)]);
    expect(
      Buffer.from(result.body, "base64").equals(assets.get(path)!.bytes),
    ).toBe(true);
  }
  expect(invoke).not.toHaveBeenCalled();
});

describe("default page at the stage root", () => {
  const page = Buffer.from(read("assets/v21.html"));
  const legacy = Buffer.from("<html>legacy React shell</html>");
  const entry = (bytes: Buffer) => ({
    body: bytes.toString("base64"),
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime: "text/html; charset=utf-8",
  });
  const assets = checkedAssets({
    "/index.html": entry(legacy),
    "/assets/v21.html": entry(page),
  });
  const root = (method = "GET") => ({
    ...event("/", method),
    resource: "/",
  });

  it("serves v21 for GET and HEAD with the unchanged static headers", async () => {
    const invoke = vi.fn();
    const result = await adaptRest(root(), invoke, { ...options, assets });
    expect(result.statusCode).toBe(200);
    expect(Buffer.from(result.body, "base64").equals(page)).toBe(true);
    expect(result.multiValueHeaders).toEqual({
      "content-type": ["text/html; charset=utf-8"],
      "cache-control": ["no-store"],
      "x-content-type-options": ["nosniff"],
    });
    const head = await adaptRest(root("HEAD"), invoke, { ...options, assets });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("serves v21 for old shell bookmarks that carry a query", async () => {
    const result = await adaptRest(
      {
        ...root(),
        multiValueQueryStringParameters: { view: ["settings"] },
        queryStringParameters: { view: "settings" },
      },
      vi.fn(),
      { ...options, assets },
    );
    expect(Buffer.from(result.body, "base64").equals(page)).toBe(true);
  });

  it("gives the legacy shell no route and no fallback", async () => {
    const invoke = vi.fn();
    expect(
      (await adaptRest(event("/index.html"), invoke, { ...options, assets }))
        .statusCode,
    ).toBe(404);
    const missing = await adaptRest(root(), invoke, {
      ...options,
      assets: checkedAssets({ "/index.html": entry(legacy) }),
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toContain("legacy");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("references only allow-listed stage-absolute assets", () => {
    const urls = [
      ...page
        .toString()
        .matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g),
    ].map((match) => match[1]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls)
      expect(url).toMatch(
        /^\/uat\/octa\/(?:chart\.js|octa-rules\.js|octa\.css|runtime\.js|ask\.js)$/,
      );
  });
});

// Integrator (7 Dec): the workspace and Ask scripts runtime.js loads were missing from the route's list,
// so the deployed site answered 404 for them while local checks (a file server) passed.
it("serves every script and style runtime.js loads at run time", async () => {
  const runtime = read("octa/runtime.js");
  const loaded = [
    ...new Set(
      [...runtime.matchAll(/"((?:ws-[a-z]+|ask)\.js|ws\.css)"/g)].map(
        (m) => `/octa/${m[1]}`,
      ),
    ),
    "/octa/ws.css",
    "/octa/ask.js",
  ];
  expect(loaded).toContain("/octa/ws-journey.js");
  const files = [...new Set(loaded)];
  const manifest = Object.fromEntries(
    ["/index.html", ...files].map((path) => {
      const bytes = Buffer.from(
        read(path === "/index.html" ? "assets/v21.html" : path.slice(1)),
      );
      return [
        path,
        {
          body: bytes.toString("base64"),
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          mime: assetMime(path),
        },
      ];
    }),
  );
  const assets = checkedAssets(manifest);
  const invoke = vi.fn();
  for (const path of files) {
    const result = await adaptRest(event(path), invoke, { ...options, assets });
    expect([path, result.statusCode]).toEqual([path, 200]);
  }
  expect(invoke).not.toHaveBeenCalled();
});
