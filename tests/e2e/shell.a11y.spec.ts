import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  ADMIN_E2E_CREDENTIALS,
  REPORTS_E2E_CREDENTIALS,
  expectLoginScreen,
  login,
  loginAndWaitForSummary,
} from "./auth-helper.js";

test("login screen has no automated accessibility violations", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("authenticated populated summary has no automated accessibility violations", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("date dialog has no automated accessibility violations when opened", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);
  await page.getByRole("button", { name: "Date range" }).click();
  await expect(page.getByRole("dialog", { name: "Date range" })).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("feature dialogs have no automated accessibility violations when opened", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByRole("button", { name: "Compliance" }).click();
  await page.getByRole("button", { name: "Capture, not billed" }).click();
  await expect(
    page.getByRole("dialog", { name: "Recon \u2014 captured but not billed" }),
  ).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("standard authenticated feature roots have no automated accessibility violations", async ({
  page,
}) => {
  await page.goto("/?view=compliance");
  await expectLoginScreen(page);
  await login(page);

  for (const view of [
    "compliance",
    "conversion",
    "advised",
    "pipeline",
    "slm",
  ]) {
    await page.goto(`/?view=${view}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const results = await new AxeBuilder({ page }).analyze();

    expect(results.violations).toEqual([]);
  }
});

test("reports route has no automated accessibility violations for an entitled principal", async ({
  page,
}) => {
  await page.goto("/?view=reports");
  await expectLoginScreen(page);
  await login(page, REPORTS_E2E_CREDENTIALS);

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("settings route has no automated accessibility violations for an admin principal", async ({
  page,
}) => {
  await page.goto("/?view=settings");
  await expectLoginScreen(page);
  await login(page, ADMIN_E2E_CREDENTIALS);

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});

test("source-proven help tooltips have no automated accessibility violations when shown", async ({
  page,
}) => {
  await page.goto("/?view=compliance");
  await expectLoginScreen(page);
  await login(page);
  const trigger = page.getByRole("button", { name: "About OPD Billed" });
  await expect(trigger).not.toHaveAttribute("aria-describedby", /.+/);
  await trigger.focus();
  await expect(trigger).toHaveAttribute("aria-describedby", /.+/);
  await expect(
    page
      .getByRole("tooltip")
      .filter({ hasText: "OPD consults billed in HIS during the window." }),
  ).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();

  expect(results.violations).toEqual([]);
});
