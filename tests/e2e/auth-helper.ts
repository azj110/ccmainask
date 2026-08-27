import { expect, type Page } from "@playwright/test";

export const E2E_USERNAME = "m4.e2e.operator";
export const E2E_PHRASE = "m4 browser api policy data e2e only";

export async function expectLoginScreen(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", { name: "Sign in", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Access to operational metrics requires an active authenticated session.",
    ),
  ).toBeVisible();
}

export async function login(page: Page): Promise<void> {
  const loginResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/auth/login") &&
      response.request().method() === "POST",
  );

  await page.getByLabel("Username").fill(E2E_USERNAME);
  await page.getByLabel("Password").fill(E2E_PHRASE);
  await page.getByRole("button", { name: "Sign in" }).click();

  expect((await loginResponse).status()).toBe(200);
}

export async function loginAndWaitForSummary(page: Page): Promise<void> {
  await login(page);

  const sessionResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/auth/session") &&
      response.request().method() === "GET",
  );
  const summaryResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/api/units/HITECH/operational-summary?") &&
      response.request().method() === "GET",
  );

  await page.reload();

  expect((await sessionResponse).status()).toBe(200);
  expect((await summaryResponse).status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Operational Summary", level: 2 }),
  ).toBeVisible();
}
