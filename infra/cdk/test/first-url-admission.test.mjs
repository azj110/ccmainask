import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import test from "node:test";
import { firstUrlSource } from "../src/first-url-source.mjs";

const host = "commandcenter.aretehealth.tech";
const arn =
  "arn:aws:cloudfront::417675911859:key-value-store/12345678-1234-1234-1234-123456789abc";
const password = "A".repeat(43); // synthetic test-only password
const basic = `Basic ${Buffer.from(`aster-uat:${password}`).toString("base64")}`;
const digest = createHash("sha256").update(basic).digest("hex");
const source = firstUrlSource(host, arn);
function harness(
  store = { "basic-sha256-active": digest, "basic-sha256-previous": digest },
) {
  let reads = 0;
  const kvs = {
    get: async (key) => {
      reads++;
      if (!Object.hasOwn(store, key)) throw Error("missing");
      return store[key];
    },
  };
  const context = createContext({
    cf: { kvs: () => kvs },
    require: () => ({ createHash }),
    atob,
    btoa,
  });
  new Script(
    source.replace(/import cf from ["']cloudfront["'];\n/, ""),
  ).runInContext(context);
  return { run: (event) => context.handler(event), reads: () => reads };
}
function event(uri = "/", method = "GET", authorization = basic) {
  return {
    version: "1.0",
    context: { eventType: "viewer-request" },
    viewer: { ip: "192.0.2.1" },
    request: {
      method,
      uri,
      querystring: {},
      cookies: {},
      headers: {
        host: { value: host },
        authorization: { value: authorization },
        "x-forwarded-for": { value: "1.2.3.4" },
        "x-aster-viewer-ip": { value: "1.2.3.4" },
        forwarded: { value: "for=1.2.3.4" },
        "x-forwarded-host": { value: "evil.invalid" },
      },
    },
  };
}
const status = async (h, e) => (await h.run(e)).statusCode;

test("configuration must be literal and KVS-associated", () => {
  for (const bad of [
    undefined,
    "",
    "PLACEHOLDER",
    "site.example",
    "d123.cloudfront.net",
    "HTTP://bad.net",
    "bad.net:443",
    "bad..net",
  ])
    assert.throws(() => firstUrlSource(bad, arn));
  for (const bad of [
    undefined,
    "",
    "kvs",
    "arn:aws:cloudfront::417675911859:key-value-store/not-an-id",
  ])
    assert.throws(() => firstUrlSource(host, bad));
  assert.match(source, /commandcenter\.aretehealth\.tech/);
  assert.ok(Buffer.byteLength(source) < 10_000);
  assert.ok(!source.includes("__FIRST_URL_CANONICAL_HOST__"));
  assert.equal(
    readFileSync(
      new URL("../src/first-url-admission.mjs", import.meta.url),
      "utf8",
    ).includes(password),
    false,
  );
});

test("host and credential fail closed before cache lookup or origin", async () => {
  const h = harness();
  for (const value of [
    "d123.cloudfront.net",
    "other.aretehealth.tech",
    `${host}:443`,
    `${host},${host}`,
  ]) {
    const e = event();
    e.request.headers.host = { value };
    assert.equal(await status(h, e), 403);
  }
  assert.equal(h.reads(), 0);
  for (const auth of [
    undefined,
    "Bearer token",
    basic.toLowerCase(),
    basic + ",Basic x",
    basic + "\r\nX: x",
    "Basic " + Buffer.from("other:" + password).toString("base64"),
    "Basic " + Buffer.from("aster-uat:" + "a".repeat(129)).toString("base64"),
  ]) {
    const e = event();
    if (auth === undefined) delete e.request.headers.authorization;
    else e.request.headers.authorization = { value: auth };
    assert.equal(await status(h, e), 401);
  }
  const multi = event();
  multi.request.headers.authorization.multiValue = [{ value: basic }];
  assert.equal(await status(h, multi), 401);
  const duplicateHost = event();
  duplicateHost.request.headers.host.multiValue = [{ value: host }];
  assert.equal(await status(h, duplicateHost), 403);
  assert.equal(
    await status(harness({ "basic-sha256-active": "not-a-digest" }), event()),
    403,
  );
  assert.equal(await status(harness({}), event()), 403);
  assert.equal(
    await status(harness({ "basic-sha256-active": digest }), event()),
    403,
  );
  assert.equal(
    await status(
      harness({
        "basic-sha256-active": digest,
        "basic-sha256-previous": "BAD",
      }),
      event(),
    ),
    403,
  );
  assert.equal(
    await status(
      harness({ "basic-sha256-active": digest.slice(0, -1) + "0" }),
      event(),
    ),
    403,
  );
  assert.equal(
    await status(
      harness({
        "basic-sha256-active": digest,
        "basic-sha256-previous": digest,
      }),
      event(undefined, undefined, basic.replace(/.$/, "A")),
    ),
    401,
  );
});

test("rotation allows either valid digest and denies revoked old digest", async () => {
  const other = `Basic ${Buffer.from(`aster-uat:${"B".repeat(43)}`).toString("base64")}`;
  const nextDigest = createHash("sha256").update(other).digest("hex");
  const overlap = harness({
    "basic-sha256-active": nextDigest,
    "basic-sha256-previous": digest,
  });
  assert.equal((await overlap.run(event())).uri, "/");
  assert.equal((await overlap.run(event("/", "GET", other))).uri, "/");
  assert.equal(overlap.reads(), 4);
  assert.equal(
    await status(
      harness({
        "basic-sha256-active": nextDigest,
        "basic-sha256-previous": nextDigest,
      }),
      event(),
    ),
    401,
  );
});

test("supported static and API events remove authorization and spoofed forwarding", async () => {
  const h = harness();
  for (const [uri, method, expected] of [
    ["/", "GET", "/"],
    ["/settings", "GET", "/index.html"],
    ["/main.js", "GET", "/main.js"],
    ["/auth/login", "POST", "/auth/login"],
    ["/auth/activate", "POST", "/auth/activate"],
    ["/auth/logout", "POST", "/auth/logout"],
    ["/auth/session", "GET", "/auth/session"],
    ["/health", "GET", "/health"],
    ["/ready", "GET", "/ready"],
    ["/version", "GET", "/version"],
  ]) {
    const e = event(uri, method);
    const result = await h.run(e);
    assert.equal(result.uri, expected);
    assert.equal(result.headers.host.value, host);
    for (const key of [
      "authorization",
      "forwarded",
      "x-forwarded-for",
      "x-forwarded-host",
      "x-aster-viewer-ip",
    ])
      assert.equal(Object.hasOwn(result.headers, key), false);
  }
  for (const [uri, method] of [
    ["/api/v1/settings/service-window/u-1", "GET"],
    ["/api/v1/settings/service-window/u-1", "PUT"],
    ["/api/v1/settings/service-window/u-1/history", "GET"],
    ["/api/v1/settings/service-window/u-1/history/2", "GET"],
  ]) {
    const e = event(uri, method);
    e.request.querystring = {
      orgId: { value: "o-1" },
      clusterId: { value: "c-1" },
    };
    assert.equal((await h.run(e)).uri, uri);
  }
  // The actual secure-app.tsx query includes mandatory dates and optional repeated filters.
  const summary = event("/api/units/u-1/operational-summary");
  summary.request.querystring = {
    orgId: { value: "o-1" },
    clusterId: { value: "c-1" },
    period: { value: "QTD" },
    from: { value: "2026-07-01" },
    to: { value: "2026-07-31" },
    caseMix: { value: "Medical" },
    payorIds: {
      value: "payor-a",
      multiValue: [{ value: "payor-a" }, { value: "payor-b" }],
    },
    payorGroupIds: { value: "group-a" },
  };
  assert.equal(
    (await h.run(summary)).querystring.payorIds.multiValue.length,
    2,
  );
  for (const uri of ["/", "/settings"]) {
    const reload = event(uri);
    reload.request.querystring = {
      view: { value: "settings" },
      payorIds: {
        value: "payor-a",
        multiValue: [{ value: "payor-a" }, { value: "payor-b" }],
      },
    };
    const result = await h.run(reload);
    assert.equal(result.uri, uri === "/" ? "/" : "/index.html");
    assert.equal(Object.keys(result.querystring).length, 0);
  }
  // Same static URI must admit again on a warm hit; the local harness cannot model CloudFront's cache.
  assert.equal((await h.run(event("/main.js"))).uri, "/main.js");
  assert.equal(h.reads(), 36);
  assert.equal(
    await status(
      h,
      event(
        "/",
        "GET",
        "Basic " +
          Buffer.from(`aster-uat:${"B".repeat(43)}`).toString("base64"),
      ),
    ),
    401,
  );
});

test("deny API aliases, unsupported methods, encoded paths and ambiguous queries", async () => {
  const h = harness();
  for (const uri of [
    "/api",
    "/api/",
    "/auth",
    "/m2/protected",
    "/API/v1/settings",
    "/api%2fsecret",
    "/%61pi/private",
    "/%2e%2e/api",
    "/static%2fapi",
    "/x//api",
    "/x/../api",
    "/.env",
    "/authentic",
    "/api/v1/settings/service-window/u/history/0",
  ])
    assert.equal(await status(h, event(uri)), 403, uri);
  for (const [uri, method] of [
    ["/", "HEAD"],
    ["/index.html", "POST"],
    ["/auth/login", "GET"],
    ["/auth/session", "POST"],
    ["/health", "HEAD"],
    ["/auth/login", "OPTIONS"],
    ["/auth/logout", "DELETE"],
  ])
    assert.equal(await status(h, event(uri, method)), 403, `${method} ${uri}`);
  const api = event("/api/units/u/operational-summary");
  assert.equal(await status(h, api), 403);
  api.request.querystring = {
    orgId: { value: "o" },
    clusterId: { value: "c", multiValue: [{ value: "c" }, { value: "d" }] },
  };
  assert.equal(await status(h, api), 403);
  api.request.querystring.clusterId = { value: "c" };
  api.request.querystring.extra = { value: "z" };
  assert.equal(await status(h, api), 403);
  api.request.querystring = {
    orgId: { value: "o" },
    clusterId: { value: "c" },
    period: { value: "MTD" },
    from: { value: "2026-10-01" },
    to: { value: "2026-10-27" },
    caseMix: { value: "All" },
  };
  assert.equal((await h.run(api)).uri, api.request.uri);
  const repeated = event("/api/units/u/operational-summary");
  repeated.request.querystring = {
    ...api.request.querystring,
    payorIds: { value: "a", multiValue: [{ value: "a" }, { value: "b" }] },
  };
  assert.equal(
    (await h.run(repeated)).querystring.payorIds.multiValue.length,
    2,
  );
  const malformed = event("/api/units/u/operational-summary");
  malformed.request.querystring = {
    ...repeated.request.querystring,
    payorIds: { value: "a", multiValue: [{ value: "a" }, { value: "" }] },
  };
  assert.equal(await status(h, malformed), 403);
  malformed.request.querystring.payorIds = {
    value: "a",
    multiValue: [{ value: "a" }, { value: "b" }],
  };
  malformed.request.querystring.period = {
    value: "MTD",
    multiValue: [{ value: "MTD" }, { value: "QTD" }],
  };
  assert.equal(await status(h, malformed), 403);
  const invalidMulti = event("/api/units/u/operational-summary");
  invalidMulti.request.querystring = {
    ...api.request.querystring,
    payorIds: { value: "a", multiValue: null },
  };
  assert.equal(await status(h, invalidMulti), 403);
  const staticWithQuery = event("/index.html");
  staticWithQuery.request.querystring = { view: { value: "settings" } };
  assert.equal(
    Object.keys((await h.run(staticWithQuery)).querystring).length,
    0,
  );
  const oversized = event("/index.html");
  oversized.request.querystring = { view: { value: "x".repeat(257) } };
  assert.equal(await status(h, oversized), 403);
  const scoped = event("/api/v1/settings/service-window/u");
  scoped.request.querystring = {
    orgId: { value: "o" },
    clusterId: { value: "c" },
    extra: { value: "x" },
  };
  assert.equal(await status(h, scoped), 403);
});
