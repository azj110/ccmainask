import { test as base } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

export const E2E_FIXED_NOW_ISO = "2026-08-27T00:00:00.000Z";

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.clock.setFixedTime(new Date(E2E_FIXED_NOW_ISO));
    await use(page);
  },
});
