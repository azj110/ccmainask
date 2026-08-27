import { expect, type Page } from "@playwright/test";
import { createDefaultShellState } from "../../apps/web/src/shell/url-state.js";
import { E2E_FIXED_NOW_ISO } from "./fixture.js";

export const E2E_USERNAME = "m4.e2e.operator";
export const E2E_PHRASE = "m4 browser api policy data e2e only";
export const E2E_REPORTS_USERNAME = "m4.e2e.reporter";
export const E2E_REPORTS_PHRASE = "m4 browser reports policy data e2e only";
export const E2E_ADMIN_USERNAME = "m4.e2e.admin";
export const E2E_ADMIN_PHRASE = "m4 browser admin policy data e2e only";

type E2ECredentials = {
  username: string;
  password: string;
};

export const DEFAULT_E2E_CREDENTIALS: E2ECredentials = {
  username: E2E_USERNAME,
  password: E2E_PHRASE,
};

export const REPORTS_E2E_CREDENTIALS: E2ECredentials = {
  username: E2E_REPORTS_USERNAME,
  password: E2E_REPORTS_PHRASE,
};

export const ADMIN_E2E_CREDENTIALS: E2ECredentials = {
  username: E2E_ADMIN_USERNAME,
  password: E2E_ADMIN_PHRASE,
};

export const E2E_SHELL_STATE = createDefaultShellState(
  new Date(E2E_FIXED_NOW_ISO),
);

export function getDefaultSummaryPath(): string {
  const searchParams = new URLSearchParams();

  searchParams.set("orgId", "aster-india");
  searchParams.set("clusterId", E2E_SHELL_STATE.cluster ?? "");
  searchParams.set("period", E2E_SHELL_STATE.period);
  searchParams.set("from", E2E_SHELL_STATE.from);
  searchParams.set("to", E2E_SHELL_STATE.to);
  searchParams.set("caseMix", "All");

  return `/api/units/${E2E_SHELL_STATE.unit}/operational-summary?${searchParams.toString()}`;
}

function isDefaultSummaryResponse(urlText: string): boolean {
  const url = new URL(urlText);

  return (
    url.pathname === `/api/units/${E2E_SHELL_STATE.unit}/operational-summary` &&
    url.searchParams.get("orgId") === "aster-india" &&
    url.searchParams.get("clusterId") === E2E_SHELL_STATE.cluster &&
    url.searchParams.get("period") === E2E_SHELL_STATE.period &&
    url.searchParams.get("from") === E2E_SHELL_STATE.from &&
    url.searchParams.get("to") === E2E_SHELL_STATE.to &&
    url.searchParams.get("caseMix") === "All"
  );
}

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

export async function login(
  page: Page,
  credentials: E2ECredentials = DEFAULT_E2E_CREDENTIALS,
): Promise<void> {
  const loginResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/auth/login") &&
      response.request().method() === "POST",
  );

  await page.getByLabel("Username").fill(credentials.username);
  await page.getByLabel("Password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign in" }).click();

  expect((await loginResponse).status()).toBe(200);
}

export async function loginAndWaitForSummary(
  page: Page,
  credentials: E2ECredentials = DEFAULT_E2E_CREDENTIALS,
): Promise<void> {
  await login(page, credentials);

  const sessionResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/auth/session") &&
      response.request().method() === "GET",
  );
  const summaryResponse = page.waitForResponse(
    (response) =>
      isDefaultSummaryResponse(response.url()) &&
      response.request().method() === "GET",
  );

  await page.reload();

  expect((await sessionResponse).status()).toBe(200);
  expect((await summaryResponse).status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Operational Summary", level: 2 }),
  ).toBeVisible();
}
