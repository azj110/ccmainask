import { expect, test } from "./fixture.js";
import {
  E2E_USERNAME,
  expectLoginScreen,
  getDefaultSummaryPath,
  loginAndWaitForSummary,
} from "./auth-helper.js";

const hitechSummaryPath = getDefaultSummaryPath();

test("traces authenticated browser to API policy and aggregate data for HITECH", async ({
  page,
}) => {
  const requests: string[] = [];
  const responses: Array<{ url: string; method: string; status: number }> = [];

  page.on("request", (request) => {
    requests.push(request.url());
  });
  page.on("response", (response) => {
    responses.push({
      url: response.url(),
      method: response.request().method(),
      status: response.status(),
    });
  });

  await page.goto("/");
  await expectLoginScreen(page);
  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Operational Summary", level: 2 }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(async (path) => {
      const response = await fetch(path, { credentials: "include" });
      return response.status;
    }, hitechSummaryPath),
  ).toBe(401);

  await loginAndWaitForSummary(page);

  expect(
    responses.some(
      (response) =>
        response.url.endsWith("/auth/login") &&
        response.method === "POST" &&
        response.status === 200,
    ),
  ).toBe(true);
  expect(
    responses.some(
      (response) =>
        response.url.endsWith("/auth/session") &&
        response.method === "GET" &&
        response.status === 200,
    ),
  ).toBe(true);
  expect(
    responses.some(
      (response) =>
        response.url.includes("/api/units/HITECH/operational-summary?") &&
        response.method === "GET" &&
        response.status === 200,
    ),
  ).toBe(true);

  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / South Cluster / Hitech City",
  );
  await expect(
    page.getByRole("heading", { name: "OP to IP %", level: 3 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Admission Volume", level: 3 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "OPD Billed", level: 3 }),
  ).toBeVisible();
  await expect(page.getByRole("article", { name: "OP to IP %" })).toHaveText(
    /0\.25/,
  );
  await expect(
    page.getByRole("article", { name: "Admission Volume" }),
  ).toHaveText(/42/);
  await expect(page.getByRole("article", { name: "OPD Billed" })).toHaveText(
    /280/,
  );
  // The server has no PET approval repository; its summary masks U15 and
  // the viewer gate hides that card even when the source fixture contains it.
  const governedSummary = await page.evaluate(async (path) => {
    const response = await fetch(path, { credentials: "include" });
    return response.json();
  }, hitechSummaryPath);
  expect(governedSummary.capabilities.pet).toBe("not_eligible");
  expect(
    governedSummary.metrics.find(
      (metric: { metricId: string }) => metric.metricId === "U15",
    ),
  ).toMatchObject({
    value: null,
    numerator: null,
    denominator: null,
    quality: { status: "unavailable", reason: "pet_capability_unapproved" },
  });
  expect(
    responses.some(
      (response) =>
        response.url.includes("/api/v1/capabilities/pet/HITECH?") &&
        response.method === "GET" &&
        response.status === 404,
    ),
  ).toBe(true);
  await expect(
    page.locator(".summary-card").filter({ hasText: "U15" }),
  ).toHaveCount(0);
  await expect(page.locator(".status-card__metric dt").first()).toHaveText(
    "Value",
  );
  await expect(
    page.locator(".status-card__metric").getByText("Target", { exact: true }),
  ).toHaveCount(3);
  // Approved sandbox targets are presentation fixtures, not API target approval.
  for (const [name, target] of [
    ["OP to IP %", "16.0%"],
    ["Admission Volume", "1,450"],
    ["OPD Billed", "28,000"],
  ]) {
    await expect(
      page
        .getByRole("article", { name, exact: true })
        .locator(".status-card__metric > div")
        .filter({ has: page.getByText("Target", { exact: true }) })
        .locator("dd"),
    ).toHaveText(target);
  }

  const visibleText = await page.locator("body").innerText();
  expect(visibleText).not.toMatch(
    /\b(MRN|UHID|patient\s*id|pt-\d{3,}|patient-\d{3,})\b/i,
  );

  await expect(page.locator('[aria-label="Cluster"] option')).toHaveText([
    "Not scoped",
    "South Cluster",
  ]);
  await expect(page.locator('[aria-label="Unit"] option')).toHaveText([
    "Not scoped",
    "Hitech City",
  ]);
  await expect(page.locator('[aria-label="Scope level"] option')).toHaveText([
    "Group",
    "Cluster",
    "Unit",
  ]);
  expect(
    requests.some((url) =>
      url.includes("/api/units/KOCHI/operational-summary"),
    ),
  ).toBe(false);
  expect(
    requests.some((url) =>
      url.includes("/api/units/DELHI/operational-summary"),
    ),
  ).toBe(false);

  await page.locator(".octa-user .ou-btn").click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expectLoginScreen(page);
  await expect(page.getByText("0.25")).toHaveCount(0);
  expect(
    await page.evaluate(async (path) => {
      const response = await fetch(path, { credentials: "include" });
      return response.status;
    }, hitechSummaryPath),
  ).toBe(401);
});

test("wrong login remains generic and clears the passphrase input", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);

  await page.getByLabel("Username").fill(E2E_USERNAME);
  await page.getByLabel("Password").fill("not the e2e phrase");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(
    page.getByText("Unable to sign in with the provided credentials."),
  ).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveValue("");
  await expect(page.getByText(/not the e2e phrase/i)).toHaveCount(0);
});
