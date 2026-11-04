import { createHash } from "node:crypto";
import { createServer, type ViteDevServer } from "vite";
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
import { expect, test } from "./fixture.js";

const apiId = "abcdefghij";
const host = `${apiId}.execute-api.ap-south-1.amazonaws.com`;
const origin = `https://${host}`;
const basic = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const fixturePassphrase = "fixture-password-only";
const scope = NONCLINICAL_SCOPE;
const principal = {
  userId: "fixture-admin",
  displayName: "Fixture Admin",
  roleId: "nonclinical-admin",
  permissions: ["dashboard.read", "admin.write"],
  scope: {
    authorizedUnits: [scope],
    patientDetail: false,
    phiExport: false,
    reportIds: [],
    exportIds: [],
    actionIds: [],
    admin: true,
  },
};
let vite: ViteDevServer;
let invoke: ReturnType<typeof createNonclinicalLambdaHandler>;
let value:
  | { days: number; version: number; source: "default" }
  | {
      days: number;
      version: number;
      source: "configured";
      approvedByUserId: string;
      approvedAt: string;
    } = { days: 7, version: 0, source: "default" };
let history: Array<{
  previousVersion: number;
  version: number;
  days: number;
  actorUserId: string;
  approvedByUserId: string;
  approvedAt: string;
}> = [];

// ponytail: in-memory auth/settings prove the bridge, not Dynamo persistence or hosted TLS.
test.beforeAll(async () => {
  const prior = process.env.VITE_RUNTIME_PROFILE;
  process.env.VITE_RUNTIME_PROFILE = "nonclinical";
  try {
    vite = await createServer({
      root: "apps/web",
      base: "/uat/",
      server: { host: "127.0.0.1", port: 4186, strictPort: true },
    });
    await vite.listen();
  } finally {
    if (prior === undefined) delete process.env.VITE_RUNTIME_PROFILE;
    else process.env.VITE_RUNTIME_PROFILE = prior;
  }
  const passwordHash = await hashPassword(fixturePassphrase);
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
      async recordLoginFailure(username, at, policy, source) {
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
  const env = {
    ASTER_RUNTIME_PROFILE: "nonclinical",
    NODE_ENV: "production",
    AWS_REGION: "ap-south-1",
    AWS_ACCOUNT_ID: "417675911859",
    ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
    ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
    ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
    APP_RELEASE_ID: "local-bridge",
    API_GATEWAY_HOST: host,
    ALLOWED_ORIGIN: origin,
  };
  invoke = createNonclinicalLambdaHandler(
    () =>
      createNonclinicalApp(validateNonclinicalApiEnv(env), {
        profile: "nonclinical",
        scope,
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
            return value;
          },
          async listServiceWindowAudit() {
            return { entries: history, nextBeforeVersion: null };
          },
          async saveServiceWindowConfig(input) {
            if (input.expectedVersion !== value.version)
              return { status: "conflict" as const };
            const previousVersion = value.version;
            value = {
              days: input.days,
              version: previousVersion + 1,
              source: "configured",
              approvedByUserId: input.actorUserId,
              approvedAt: input.approvedAt,
            };
            history = [
              {
                previousVersion,
                version: value.version,
                days: value.days,
                actorUserId: input.actorUserId,
                approvedByUserId: input.actorUserId,
                approvedAt: input.approvedAt,
              },
              ...history,
            ];
            return { status: "updated" as const, value };
          },
        },
      }),
    { allowedHost: host, apiGatewayHost: host },
  );
});
test.afterAll(async () => {
  await vite?.close();
});

test("staged browser uses real REST v1 bridge for login, scoped settings and fresh session", async ({
  page,
  browser,
}) => {
  const urls: string[] = [];
  const assets = checkedAssets({
    "/index.html": (() => {
      const bytes = Buffer.from("<html>fixture</html>");
      return {
        body: bytes.toString("base64"),
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        mime: "text/html; charset=utf-8",
      };
    })(),
  });
  const options = {
    apiId,
    digests: [
      createHash("sha256").update(basic).digest(),
      Buffer.alloc(32),
    ] as const,
    assets,
  };
  const bridge = async (route: import("@playwright/test").Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!/^\/(?:uat\/)?(?:auth|api)\//.test(url.pathname))
      return route.continue();
    urls.push(url.pathname);
    if (!url.pathname.startsWith("/uat/"))
      return route.fulfill({ status: 500 });
    const headers: Record<string, string> = {
      Host: host,
      Authorization: basic,
    };
    for (const name of ["content-type", "cookie", "x-aster-csrf"])
      if (req.headers()[name]) headers[name] = req.headers()[name];
    if (req.headers().origin) headers.Origin = origin; // loopback stands in for the generated HTTPS host
    const path = url.pathname.slice(4);
    const query = Object.fromEntries(
      [...url.searchParams.keys()].map((key) => [
        key,
        url.searchParams.getAll(key),
      ]),
    );
    const event = {
      httpMethod: req.method(),
      path,
      resource: "/{proxy+}",
      requestContext: {
        apiId,
        stage: "uat",
        domainName: host,
        httpMethod: req.method(),
        identity: { sourceIp: "127.0.0.1" },
      },
      headers,
      multiValueHeaders: Object.fromEntries(
        Object.entries(headers).map(([key, val]) => [key, [val]]),
      ),
      multiValueQueryStringParameters: Object.keys(query).length ? query : null,
      queryStringParameters: Object.fromEntries(
        Object.entries(query).map(([key, val]) => [key, val.at(-1)]),
      ),
      body: req.postData() ?? undefined,
      isBase64Encoded: false,
    };
    const result = await adaptRest(event, invoke, options);
    const responseHeaders = Object.fromEntries(
      Object.entries(result.multiValueHeaders).map(([key, vals]) => [
        key,
        vals.join("\n"),
      ]),
    );
    await route.fulfill({
      status: result.statusCode,
      headers: responseHeaders,
      body: result.isBase64Encoded
        ? Buffer.from(result.body, "base64")
        : result.body,
    });
  };
  await page.route("**/*", bridge);
  await page.goto("http://127.0.0.1:4186/uat/?view=settings");
  await expect(
    page.getByRole("heading", { name: "Sign in", level: 1 }),
  ).toBeVisible();
  await page.getByLabel("Username").fill("fixture-admin");
  await page.getByLabel("Password").fill(fixturePassphrase);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  const input = page.getByRole("spinbutton", { name: "Window (days)" });
  await expect(input).toHaveValue("7");
  await input.fill("14");
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(page.getByText("Approved setting saved")).toBeVisible();
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(input).toHaveValue("14");
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toBeVisible();
  const fresh = await browser.newContext();
  try {
    const other = await fresh.newPage();
    await other.route("**/*", bridge);
    await other.goto("http://127.0.0.1:4186/uat/?view=settings");
    await expect(
      other.getByRole("heading", { name: "Sign in", level: 1 }),
    ).toBeVisible();
    const anonymous = await other.evaluate(
      async () =>
        (
          await fetch(
            "/uat/api/v1/settings/service-window/unit-1?orgId=nonclinical&clusterId=sandbox",
          )
        ).status,
    );
    expect(anonymous).toBe(401);
    await other.getByLabel("Username").fill("fixture-admin");
    await other.getByLabel("Password").fill(fixturePassphrase);
    await other.getByRole("button", { name: "Sign in" }).click();
    await expect(
      other.getByRole("spinbutton", { name: "Window (days)" }),
    ).toHaveValue("14");
    const foreign = await other.evaluate(
      async () =>
        (
          await fetch(
            "/uat/api/v1/settings/service-window/foreign?orgId=nonclinical&clusterId=sandbox",
          )
        ).status,
    );
    expect(foreign).toBe(403);
  } finally {
    await fresh.close();
  }
  expect(urls).toContain("/uat/auth/login");
  expect(urls).toContain("/uat/api/v1/settings/service-window/unit-1/history");
  expect(urls.some((url) => /^\/(auth|api)\//.test(url))).toBe(false);
});
