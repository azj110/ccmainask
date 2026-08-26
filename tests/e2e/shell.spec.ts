import { expect, test } from "@playwright/test";

test("foundation shell renders from the built preview", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Aster Hospitals Command Center" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText(
    "Authorized scope denied",
  );
  await expect(page.getByText("No live patient data loaded")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await expect(page.locator(".top-nav__item")).toHaveCount(8);
});
