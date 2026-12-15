import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Route } from "@playwright/test";
import {
  createDefaultAuthDependencies,
  hashPassword,
  type LoginFailureRecord,
} from "@aster/auth";
import type { SessionRecord } from "@aster/contracts";
import { NONCLINICAL_SCOPE } from "@aster/runtime";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "../../apps/api/src/nonclinical-app.js";
import { createNonclinicalLambdaHandler } from "../../apps/api/src/nonclinical-lambda.js";
import {
  adaptRest,
  checkedAssets,
} from "../../apps/api/src/nonclinical-rest.js";

// Every request is fulfilled in-process: the hostname is never resolved. Using the generated
// HTTPS host means the browser sends the real Origin and keeps the Secure session cookie.
const apiId = "abcdefghij";
const host = `${apiId}.execute-api.ap-south-1.amazonaws.com`;
const origin = `https://${host}`;
const basic = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const passphrase = "fixture-password-only";
const publicDir = "apps/web/public";
const legacyShell = "<html><body><div id=root>legacy shell</div></body></html>";
const principal = {
  userId: "fixture-admin",
  displayName: "Fixture Admin",
  roleId: "nonclinical-admin",
  permissions: ["dashboard.read", "admin.write"],
  scope: {
    authorizedUnits: [NONCLINICAL_SCOPE],
    patientDetail: false,
    phiExport: false,
    reportIds: [],
    exportIds: [],
    actionIds: [],
    admin: true,
  },
};
const me = {
  displayName: "Fixture Admin",
  profile: {
    role: "admin",
    patientDetail: true,
    exportAndEmail: true,
    admin: true,
  },
  pages: ["command-center", "compliance", "settings"],
  landing: "command-center",
  units: [{ key: "test-unit", label: "Contract test unit" }],
};
const payload = JSON.parse(
  readFileSync("scripts/octa-mock/fixture.json", "utf8"),
) as unknown;

const entry = (bytes: Buffer, mime: string) => ({
  body: bytes.toString("base64"),
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  mime,
});
const mimeOf = (name: string) =>
  name.endsWith(".js")
    ? "application/javascript; charset=utf-8"
    : name.endsWith(".css")
      ? "text/css; charset=utf-8"
      : name.endsWith(".html")
        ? "text/html; charset=utf-8"
        : "text/plain; charset=utf-8";

async function harness() {
  const passwordHash = await hashPassword(passphrase);
  const sessions = new Map<string, SessionRecord>();
  const failures = new Map<string, LoginFailureRecord>();
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: "a".repeat(64),
    roleIds: ["nonclinical-admin"],
    session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
    users: {
      async findByUsername(username) {
        return username === "fixture-admin"
          ? { username, passwordHash, principal }
          : null;
      },
      async findPrincipalByUserId(id) {
        return id === principal.userId ? principal : null;
      },
      async findLoginFailures(username, source) {
        return failures.get(`${username}:${source}`) ?? null;
      },
      async recordLoginFailure(username, at, _policy, source) {
        failures.set(`${username}:${source}`, {
          username,
          failureCount: 1,
          firstFailedAt: at,
          lockedUntil: null,
        });
      },
      async clearLoginFailures(username, source) {
        failures.delete(`${username}:${source}`);
      },
    },
    sessions: {
      async create(record) {
        sessions.set(record.tokenHash, record);
      },
      async findByTokenHash(hash) {
        return sessions.get(hash) ?? null;
      },
      async updateIdleExpiry(id, at) {
        for (const [key, record] of sessions)
          if (record.sessionId === id)
            sessions.set(key, { ...record, idleExpiresAt: at.toISOString() });
      },
      async revoke(id, at) {
        for (const [key, record] of sessions)
          if (record.sessionId === id)
            sessions.set(key, { ...record, revokedAt: at.toISOString() });
      },
    },
  });
  const config = validateNonclinicalApiEnv({
    ASTER_RUNTIME_PROFILE: "nonclinical",
    NODE_ENV: "production",
    AWS_REGION: "ap-south-1",
    AWS_ACCOUNT_ID: "417675911859",
    ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
    ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
    ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
    APP_RELEASE_ID: "local-default-page",
    API_GATEWAY_HOST: host,
    ALLOWED_ORIGIN: origin,
  });
  const invoke = createNonclinicalLambdaHandler(
    () =>
      createNonclinicalApp(config, {
        profile: "nonclinical",
        scope: NONCLINICAL_SCOPE,
        auth,
        activateFirstUser: async () => false,
        limitActivation: async () => true,
        limitLogin: async () => true,
        governanceRateLimiter: { consume: async () => true },
        readinessChecks: [
          { name: "nonclinical-dynamodb", check: async () => {} },
        ],
        serviceWindowRepository: {
          async findServiceWindowConfig() {
            return { days: 7, version: 0, source: "default" as const };
          },
          async listServiceWindowAudit() {
            return { entries: [], nextBeforeVersion: null };
          },
          async saveServiceWindowConfig() {
            return { status: "conflict" as const };
          },
        },
      }),
    { allowedHost: host, apiGatewayHost: host },
  );
  const manifest: Record<string, ReturnType<typeof entry>> = {
    "/index.html": entry(Buffer.from(legacyShell), mimeOf(".html")),
    "/assets/v21.html": entry(
      readFileSync(join(publicDir, "assets/v21.html")),
      mimeOf(".html"),
    ),
  };
  for (const name of readdirSync(join(publicDir, "octa")))
    manifest[`/octa/${name}`] = entry(
      readFileSync(join(publicDir, "octa", name)),
      mimeOf(name),
    );
  const options = {
    apiId,
    digests: [
      createHash("sha256").update(basic).digest(),
      Buffer.alloc(32),
    ] as const,
    assets: checkedAssets(manifest),
  };
  const send = (
    method: string,
    path: string,
    extra: Record<string, string>,
    body?: string,
    query: Record<string, string[]> = {},
  ) => {
    const headers = { Host: host, Authorization: basic, ...extra };
    return adaptRest(
      {
        httpMethod: method,
        path,
        resource: path === "/" ? "/" : "/{proxy+}",
        requestContext: {
          apiId,
          stage: "uat",
          domainName: host,
          httpMethod: method,
          identity: { sourceIp: "127.0.0.1" },
        },
        headers,
        multiValueHeaders: Object.fromEntries(
          Object.entries(headers).map(([key, value]) => [key, [value]]),
        ),
        multiValueQueryStringParameters: Object.keys(query).length
          ? query
          : null,
        queryStringParameters: Object.fromEntries(
          Object.entries(query).map(([key, value]) => [key, value.at(-1)]),
        ),
        body,
        isBase64Encoded: false,
      },
      invoke,
      options,
    );
  };
  const paths: string[] = [];
  const bridge = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || !/^\/uat(?:\/|$)/.test(url.pathname))
      return route.fulfill({ status: 404 });
    const path = url.pathname.slice(4) || "/";
    paths.push(path);
    const seen = await request.allHeaders();
    const extra: Record<string, string> = {};
    for (const name of ["content-type", "cookie", "x-aster-csrf", "origin"])
      if (seen[name]) extra[name] = seen[name];
    // Only the OCTA data routes are stubbed; login, session and logout are the real handlers.
    if (path.startsWith("/api/octa/")) {
      const cookie = extra.cookie ? { cookie: extra.cookie } : undefined;
      const session = await send("GET", "/auth/session", cookie ?? {});
      if (session.statusCode !== 200)
        return route.fulfill({
          status: 401,
          json: { error: "unauthenticated" },
        });
      if (path.endsWith("/me")) return route.fulfill({ json: me });
      if (path.endsWith("/payload")) return route.fulfill({ json: payload });
      if (path.includes("/settings/"))
        return route.fulfill({
          json: { key: path.split("/").at(-1), version: 0, value: null },
        });
      return route.fulfill({ status: 204 });
    }
    const query = Object.fromEntries(
      [...url.searchParams.keys()].map((key) => [
        key,
        url.searchParams.getAll(key),
      ]),
    );
    const result = await send(
      request.method(),
      path,
      extra,
      request.postData() ?? undefined,
      query,
    );
    return route.fulfill({
      status: result.statusCode,
      headers: Object.fromEntries(
        Object.entries(result.multiValueHeaders).map(([key, values]) => [
          key,
          values.join("\n"),
        ]),
      ),
      body: result.isBase64Encoded
        ? Buffer.from(result.body, "base64")
        : result.body,
    });
  };
  return { bridge, paths, sessions, send };
}

test("v21 is the default page at /uat/ through the real REST adapter and auth", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { bridge, paths, sessions, send } = await harness();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", bridge);
  const form = page.locator("#octa-login");
  const signIn = async (username: string, password: string) => {
    await form.getByLabel("User ID, email or phone").fill(username);
    await form.getByLabel("Password").fill(password);
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/uat/auth/login"),
    );
    await form.getByRole("button", { name: "Sign in" }).click();
    return (await response).status();
  };
  const dashboard = page.locator(".octa-user .ou-btn");

  // First visit: v21 markup and its login form, never the React root.
  const first = await page.goto(`${origin}/uat/`);
  expect(first?.status()).toBe(200);
  expect(first?.headers()["cache-control"]).toBe("no-store");
  expect(first?.headers()["x-content-type-options"]).toBe("nosniff");
  await expect(page).toHaveTitle(/CarePro Command Center/);
  await expect(form).toBeVisible();
  await expect(page.locator("#root")).toHaveCount(0);
  await expect(page.locator(".page")).toBeHidden();

  // Wrong password and unknown user: the handler answers 401 and no dashboard appears.
  expect(await signIn("fixture-admin", "wrong-password")).toBe(401);
  await expect(form).toBeVisible();
  expect(await signIn("no-such-user", "wrong-password")).toBe(401);
  await expect(form).toBeVisible();
  await expect(dashboard).toHaveCount(0);

  // Good credentials: reload lands on v21's dashboard with the app script loaded.
  expect(await signIn("fixture-admin", passphrase)).toBe(200);
  await expect(dashboard).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  await expect(page.locator("#view-group")).toContainText("56");

  // A logged-in visitor and an old shell bookmark both get v21.
  await page.goto(`${origin}/uat/?view=settings&cluster=sandbox`);
  await expect(dashboard).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#root")).toHaveCount(0);

  // Expired session: the server forgets it, the next call returns to the form and clears data.
  sessions.clear();
  await page.evaluate(() =>
    (
      window as unknown as {
        OCTA: { request(path: string): Promise<unknown> };
      }
    ).OCTA.request("/api/octa/me").catch(() => null),
  );
  await expect(form).toBeVisible();
  await expect(page.locator(".page")).toBeHidden();
  await expect(page.locator("#view-group")).toBeEmpty();

  // Sign in again, then sign out: the session ends and the form returns.
  await page.goto(`${origin}/uat/`);
  expect(await signIn("fixture-admin", passphrase)).toBe(200);
  await expect(dashboard).toBeVisible({ timeout: 60_000 });
  await dashboard.click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(form).toBeVisible();
  await page.reload();
  await expect(form).toBeVisible();

  // The legacy shell has no route, and v21 never asked for it.
  expect((await page.goto(`${origin}/uat/index.html`))?.status()).toBe(404);
  expect(paths.filter((path) => path === "/index.html")).toEqual([
    "/index.html",
  ]);
  expect(
    paths.filter(
      (path) => path.startsWith("/assets/") && path !== "/assets/v21.html",
    ),
  ).toEqual([]);

  // The Origin gate still rejects a foreign origin before login runs.
  const foreign = await send(
    "POST",
    "/auth/login",
    { "content-type": "application/json", origin: "https://evil.example" },
    JSON.stringify({ username: "fixture-admin", password: passphrase }),
  );
  expect(foreign.statusCode).toBe(403);
  expect(errors).toEqual([]);
});
