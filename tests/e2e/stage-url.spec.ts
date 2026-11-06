import { createServer, type ViteDevServer } from "vite";
import { expect, test } from "./fixture.js";

let vite: ViteDevServer;

test.beforeAll(async () => {
  const previousProfile = process.env.VITE_RUNTIME_PROFILE;
  process.env.VITE_RUNTIME_PROFILE = "nonclinical";
  try {
    vite = await createServer({
      root: "apps/web",
      base: "/uat/",
      server: { host: "127.0.0.1", port: 4185, strictPort: true },
    });
    await vite.listen();
  } finally {
    if (previousProfile === undefined) delete process.env.VITE_RUNTIME_PROFILE;
    else process.env.VITE_RUNTIME_PROFILE = previousProfile;
  }
});

test.afterAll(async () => {
  await vite?.close();
});

// Vite serves the legacy React shell here directly. The deployed /uat/ serves v21: default-page.spec.ts.
test("legacy shell keeps login, API, history, reload and share paths staged under Vite (mock transport)", async ({
  page,
}) => {
  const requests: string[] = [];
  const principal = {
    userId: "synthetic-admin",
    displayName: "Synthetic Admin",
    roleId: "nonclinical-admin",
    permissions: ["dashboard.read", "admin.write"],
    scope: {
      authorizedUnits: [
        { orgId: "nonclinical", clusterId: "sandbox", unitId: "unit-1" },
      ],
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
      admin: true,
    },
  };
  let authenticated = false;
  await page.route("**/*", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (/^\/(?:uat\/)?(?:auth|api)\//.test(pathname)) requests.push(pathname);
    if (pathname === "/uat/auth/session") {
      await route.fulfill(
        authenticated
          ? { status: 200, json: { principal } }
          : { status: 401, json: {} },
      );
    } else if (pathname === "/uat/auth/login") {
      authenticated = true;
      await route.fulfill({ status: 200, json: { principal } });
    } else if (pathname.startsWith("/uat/api/")) {
      await route.fulfill({ status: 503, json: {} });
    } else if (pathname.startsWith("/auth/") || pathname.startsWith("/api/")) {
      await route.fulfill({ status: 500, body: "unstaged request" });
    } else {
      await route.continue();
    }
  });

  await page.goto("http://127.0.0.1:4185/uat/?view=command");
  await expect(
    page.getByRole("heading", { name: "Sign in", level: 1 }),
  ).toBeVisible();
  await page.getByLabel("Username").fill("synthetic-admin");
  await page.getByLabel("Password").fill("transport-mock-only");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/uat\/\?cluster=sandbox&unit=unit-1$/);
  const share = await page
    .getByRole("button", { name: "Settings" })
    .getAttribute("data-href");
  expect(share).toMatch(/^\/uat\/\?view=settings/);
  const conversion = page.getByRole("button", {
    name: "Conversion",
    exact: true,
  });
  await expect(conversion).toBeVisible();
  await expect(conversion).toHaveAttribute(
    "data-href",
    "/uat/?view=conversion&cluster=sandbox&unit=unit-1",
  );
  // Sandbox navigation does not confer report or PET entitlements.
  await expect(
    page.getByRole("button", { name: "Reports", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/uat\/\?view=settings/);
  await page.goto(`http://127.0.0.1:4185${share}`);
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/uat\/\?view=settings/);
  expect(requests).toContain("/uat/auth/login");
  expect(requests.filter((path) => path === "/uat/auth/session")).toHaveLength(
    3,
  );
  expect(requests.some((path) => path.startsWith("/uat/api/"))).toBe(true);
  expect(requests.filter((path) => /^\/(?:auth|api)\//.test(path))).toEqual([]);
});
