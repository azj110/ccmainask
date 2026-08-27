import { expect, test } from "@playwright/test";
import { expectLoginScreen, loginAndWaitForSummary } from "./auth-helper.js";

test("restores navigation and filters through browser history and shell back", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Compliance" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/view=compliance/);

  await page.getByLabel("Scope level").selectOption("cluster");
  await page.getByLabel("Cluster").selectOption("south");
  await page.getByLabel("Payor").selectOption("cti");
  await expect(page.locator(".pet-chip")).toContainText("OP to PET");

  await page.getByRole("link", { name: "Open doctor view" }).click();
  await expect(
    page.getByRole("heading", { name: "Doctor performance", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Back to Prescription Capture Compliance",
    }),
  ).toBeVisible();

  await page.goBack();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Scope level")).toHaveValue("cluster");
  await expect(page.getByLabel("Cluster")).toHaveValue("south");
  await expect(page.getByLabel("Payor")).toHaveValue("cti");

  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Doctor performance", level: 1 }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Back to Prescription Capture Compliance/ })
    .click();
  await expect(page).toHaveURL(/view=compliance/);
});

test("sanitizes invalid query state and never renders fake targets", async ({
  page,
}) => {
  await page.goto(
    "/?view=hacked&scopeLevel=doctor&cluster=cluster-void&unit=patient-000123&doctor=doctor-void&period=FOREVER&from=oops&to=2026-99-99&payor=%3Cscript%3E&caseMix=acute&basis=hack&department=unknown&serviceLine=none",
  );
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Scope level")).toHaveValue("unit");
  await expect(page.getByLabel("Unit")).toHaveValue("HITECH");
  await expect(page.getByLabel("Date from")).toHaveValue("2026-07-01");
  await expect(page.getByLabel("Date to")).toHaveValue("2026-07-04");
  await expect(
    page.locator(".status-card__metric").getByText("Target", { exact: true }),
  ).toHaveCount(4);
  await expect(
    page
      .locator(".status-card__metric")
      .getByText("Not configured", { exact: true }),
  ).toHaveCount(4);
  await expect(page).not.toHaveURL(
    /patient-000123|doctor-void|FOREVER|%3Cscript%3E/,
  );
  await expect(page).not.toHaveURL(/2026-99-99/);
});

test("shows PET capability only for eligible scopes", async ({ page }) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(page.locator(".pet-chip")).toContainText("OP to PET");
  await page.getByLabel("Unit").selectOption("KOCHI");
  await expect(page.locator(".pet-chip")).toHaveCount(0);

  await page.getByLabel("Scope level").selectOption("cluster");
  await page.getByLabel("Cluster").selectOption("south");
  await expect(page.locator(".pet-chip")).toContainText("OP to PET");
});

test("keeps canonical URLs and trails aligned to scope level semantics", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByLabel("Scope level").selectOption("group");
  await expect(page.locator(".scope-trail")).toHaveText("Aster India");
  await expect(page).toHaveURL("/?scopeLevel=group");
  await expect(page).not.toHaveURL(/cluster=|unit=|doctor=/);
  await expect(page.getByLabel("Cluster")).toBeDisabled();
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await expect(page.getByLabel("Doctor")).toBeDisabled();

  await page.getByLabel("Scope level").selectOption("cluster");
  await page.getByLabel("Cluster").selectOption("north");
  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / North Cluster",
  );
  await expect(page).toHaveURL("/?scopeLevel=cluster&cluster=north");
  await expect(page).not.toHaveURL(/unit=|doctor=/);
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await expect(page.getByLabel("Doctor")).toBeDisabled();
});

test("selecting doctor scope through the real dropdown chooses the current unit doctor", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByLabel("Scope level").selectOption("doctor");

  await expect(page.getByLabel("Doctor")).toHaveValue("doctor-hitech-01");
  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / South Cluster / Hitech City / Hitech Doctor 01",
  );
  await expect(page).toHaveURL(
    "/?scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-hitech-01",
  );
});

test.use({ viewport: { width: 390, height: 844 } });

test("prevents horizontal overflow on mobile", async ({ page }) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  const hasOverflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth > window.innerWidth;
  });

  expect(hasOverflow).toBe(false);
});
