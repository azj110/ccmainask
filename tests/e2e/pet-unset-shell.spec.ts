import { expect, test } from "@playwright/test";

test("unconfigured PET does not appear in the authorized shell", async ({
  page,
}) => {
  await page.route("**/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        principal: {
          userId: "pet-shell-check",
          displayName: "PET shell check",
          roleId: "viewer",
          permissions: ["dashboard.read"],
          scope: {
            authorizedUnits: [
              { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
            ],
            patientDetail: false,
            reportIds: [],
            exportIds: [],
            admin: false,
          },
        },
      },
    });
  });
  await page.route("**/api/units/*/operational-summary?*", async (route) => {
    await route.fulfill({
      status: 503,
      json: { error: "service_unavailable" },
    });
  });
  await page.route("**/api/v1/capabilities/pet/**", (route) =>
    route.fulfill({
      status: 200,
      json: {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        enabled: false,
      },
    }),
  );
  await page.goto("/?cluster=south&unit=HITECH");
  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  await page.getByRole("button", { name: "Pipeline", exact: true }).click();
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  await page.getByRole("button", { name: "Conversion", exact: true }).click();
  const tabs = page
    .getByRole("tablist", { name: "Conversion service tabs" })
    .getByRole("tab");
  await expect(tabs).toHaveCount(6);
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toHaveCount(0);
  await tabs.first().focus();
  await tabs.first().press("End");
  await expect(tabs.last()).toBeFocused();
  await page.getByRole("button", { name: "Advised", exact: true }).click();
  await expect(page.getByRole("button", { name: "OP to PET-CT" })).toHaveCount(
    0,
  );
});
