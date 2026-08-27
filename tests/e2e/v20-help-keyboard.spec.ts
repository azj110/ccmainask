import { expect, test } from "@playwright/test";
import { expectLoginScreen, login } from "./auth-helper.js";

const PIPELINE_NOT_MARKED_TOOLTIP =
  "Leads with challenge = 'Not marked' — pure CRM indiscipline.";

test("shows only source-proven help tooltips on current feature cards without summary fetches on non-overview routes", async ({
  page,
}) => {
  const summaryRequests: string[] = [];

  page.on("request", (request) => {
    if (request.url().includes("/operational-summary?")) {
      summaryRequests.push(request.url());
    }
  });

  await page.goto("/?view=compliance");
  await expectLoginScreen(page);
  await login(page);

  await page.getByRole("button", { name: "About OPD Billed" }).hover();
  await expect(
    page
      .getByRole("tooltip")
      .filter({ hasText: "OPD consults billed in HIS during the window." }),
  ).toBeVisible();

  await page.getByRole("button", { name: "About OPD Captured" }).focus();
  await expect(
    page
      .getByRole("tooltip")
      .filter({ hasText: "Prescriptions digitised through OCTA." }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Pipeline" }).click();
  await page.getByRole("button", { name: "About Not marked" }).hover();
  await expect(
    page.getByRole("tooltip").filter({
      hasText: PIPELINE_NOT_MARKED_TOOLTIP,
    }),
  ).toBeVisible();

  await page.getByRole("button", { name: "SLM Performance" }).click();
  await page.getByRole("button", { name: "About SLM Incentive" }).focus();
  await expect(
    page.getByRole("tooltip").filter({
      hasText:
        "Binds to the SLM payout model once incentive rules are configured in CarePro.",
    }),
  ).toBeVisible();

  await expect(summaryRequests).toHaveLength(0);
});

test("keeps hidden tooltip accessibility wiring off until open and closes local Escape on the focused trigger", async ({
  page,
}) => {
  await page.goto("/?view=pipeline");
  await expectLoginScreen(page);
  await login(page);

  const trigger = page.getByRole("button", { name: "About Not marked" });
  await expect(trigger).not.toHaveAttribute("aria-describedby", /.+/);
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await trigger.focus();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-describedby", /.+/);
  await expect(
    page.getByRole("tooltip").filter({ hasText: PIPELINE_NOT_MARKED_TOOLTIP }),
  ).toBeVisible();

  await page.keyboard.press("Escape");

  await expect(trigger).toBeFocused();
  await expect(trigger).not.toHaveAttribute("aria-describedby", /.+/);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("limits Escape handling to authoritative dialogs and leaves non-authoritative controls alone", async ({
  page,
}) => {
  await page.goto("/?view=conversion");
  await expectLoginScreen(page);
  await login(page);

  await page.getByRole("button", { name: "Choose columns" }).click();
  const opdBilled = page.getByLabel("OPD Billed");
  await opdBilled.focus();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("group", { name: "Choose columns to display" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Choose columns" }).click();
  await expect(
    page.getByRole("group", { name: "Choose columns to display" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Lead Lost Details" }).click();
  await expect(
    page.getByRole("dialog", { name: "Lost leads \u2014 UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Operational Summary", level: 2 }),
  ).toBeVisible();
  const dateTrigger = page.getByRole("button", { name: "Date range" });
  await dateTrigger.click();
  await page.getByRole("button", { name: "Custom range" }).click();
  await page.getByLabel("Date from").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Date range" })).toHaveCount(0);
  await expect(dateTrigger).toBeFocused();
});

test("keeps tooltip help visible and inside the viewport on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=pipeline");
  await expectLoginScreen(page);
  await login(page);

  await page.getByRole("button", { name: "About Not marked" }).click();
  const tooltip = page.getByRole("tooltip").filter({
    hasText: PIPELINE_NOT_MARKED_TOOLTIP,
  });
  await expect(tooltip).toBeVisible();

  const box = await tooltip.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});
