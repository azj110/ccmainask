import { expect, test } from "@playwright/test";
import { expectLoginScreen, login } from "./auth-helper.js";

const E2E_BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:4183";

test.use({ viewport: { width: 390, height: 844 } });

test("keeps conversion mobile overflow inside the report table wrapper", async ({
  page,
}) => {
  await page.goto(`${E2E_BASE_URL}/?view=conversion`);
  await expectLoginScreen(page);
  await login(page);

  await expect(
    page.getByRole("heading", { name: "Conversion Analysis", level: 1 }),
  ).toBeVisible();

  const metrics = await page
    .locator(".surface-table-wrap")
    .first()
    .evaluate((wrapper) => {
      const element = wrapper as HTMLElement;
      const { overflowX } = window.getComputedStyle(element);

      return {
        documentScrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        wrapperClientWidth: element.clientWidth,
        wrapperOverflowX: overflowX,
        wrapperScrollWidth: element.scrollWidth,
      };
    });

  expect(
    metrics.documentScrollWidth,
    `expected document scrollWidth <= innerWidth, got ${metrics.documentScrollWidth}px at ${metrics.innerWidth}px viewport`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
  expect(metrics.wrapperScrollWidth).toBeGreaterThan(
    metrics.wrapperClientWidth,
  );
  expect(["auto", "scroll"]).toContain(metrics.wrapperOverflowX);
});
