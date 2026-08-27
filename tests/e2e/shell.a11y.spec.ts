import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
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
    page.getByRole("dialog", { name: "Recon — captured but not billed" }),
  ).toBeVisible();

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
