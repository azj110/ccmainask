import { expect, test } from "@playwright/test";
import {
  E2E_USERNAME,
  expectLoginScreen,
  loginAndWaitForSummary,
} from "./auth-helper.js";

const hitechSummaryPath =
  "/api/units/HITECH/operational-summary?orgId=aster-india&clusterId=south&period=MTD&from=2026-07-01&to=2026-07-04&caseMix=All";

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
  await expect(
    page.locator(".summary-card").filter({ hasText: "U15" }),
  ).toContainText("Unavailable");
  await expect(page.locator(".status-card__metric dt").first()).toHaveText(
    "Value",
  );
  await expect(
    page.locator(".status-card__metric").getByText("Target", { exact: true }),
  ).toHaveCount(4);
  await expect(
    page
      .locator(".status-card__metric")
      .getByText("Not configured", { exact: true }),
  ).toHaveCount(4);

  const visibleText = await page.locator("body").innerText();
  expect(visibleText).not.toMatch(
    /\b(MRN|UHID|patient\s*id|pt-\d{3,}|patient-\d{3,})\b/i,
  );

  const requestCountBeforeKochi = requests.filter((url) =>
    url.includes("/api/units/KOCHI/operational-summary"),
  ).length;
  await page.getByLabel("Unit").selectOption("KOCHI");
  await expect(
    page.getByRole("heading", { name: "Selected unit unavailable", level: 3 }),
  ).toBeVisible();
  await expect(
    page.getByText("You do not have access to this unit."),
  ).toBeVisible();
  expect(
    requests.filter((url) =>
      url.includes("/api/units/KOCHI/operational-summary"),
    ),
  ).toHaveLength(requestCountBeforeKochi);

  await page.getByRole("button", { name: "Sign out" }).click();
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
