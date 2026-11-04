import { expect, test } from "@playwright/test";

const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
const principal = (authorizedUnits: (typeof scope)[]) => ({
  userId: "pet-viewer",
  displayName: "PET Viewer",
  roleId: "viewer",
  permissions: ["dashboard.read"],
  scope: {
    authorizedUnits,
    patientDetail: false,
    reportIds: [],
    exportIds: [],
    admin: false,
  },
});

test("viewer GET alone gates PET across selection, revocation and session changes", async ({
  page,
}) => {
  let enabled = true;
  let authorizedUnits = [scope, { ...scope, unitId: "KOCHI" }];
  let status = 200;
  const requested: string[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      status: 200,
      json: { principal: principal(authorizedUnits) },
    }),
  );
  await page.route("**/api/units/**/operational-summary?**", (route) =>
    route.fulfill({ status: 503, json: { error: "unavailable" } }),
  );
  await page.route("**/api/v1/capabilities/pet/**", (route) => {
    const url = new URL(route.request().url());
    requested.push(url.pathname + url.search);
    const unitId = decodeURIComponent(url.pathname.split("/").at(-1)!);
    return route.fulfill({
      status,
      json:
        status === 200
          ? {
              scope: { ...scope, unitId },
              enabled: unitId === "HITECH" && enabled,
            }
          : { error: "unavailable" },
    });
  });
  await page.goto("/?view=conversion&cluster=south&unit=HITECH");
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toBeVisible();
  await expect(page.locator(".pet-chip")).toContainText("1 eligible");
  expect(requested).toContain(
    "/api/v1/capabilities/pet/HITECH?orgId=aster-india&clusterId=south",
  );
  await page
    .getByRole("combobox", { name: "Unit", exact: true })
    .selectOption("KOCHI");
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toHaveCount(0);
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Unit", exact: true })
    .selectOption("HITECH");
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toBeVisible();
  await expect(page.locator(".pet-chip")).toContainText("1 eligible");
  enabled = false;
  await page.getByRole("button", { name: "Advised", exact: true }).click();
  await expect(page.getByRole("button", { name: "OP to PET-CT" })).toHaveCount(
    0,
  );
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  status = 503;
  await page.getByRole("button", { name: "Conversion", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toHaveCount(0);
  authorizedUnits = [{ ...scope, unitId: "KOCHI" }];
  status = 200;
  enabled = true;
  await page.reload();
  await expect(
    page.getByRole("tab", { name: "Conversion - PET-CT" }),
  ).toHaveCount(0);
});
