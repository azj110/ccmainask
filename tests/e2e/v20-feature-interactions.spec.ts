import { expect, test } from "@playwright/test";
import {
  expectLoginScreen,
  login,
  loginAndWaitForSummary,
} from "./auth-helper.js";

test("preserves safe compliance modal, drill, and mode interactions without protected fetches", async ({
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

  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(summaryRequests).toHaveLength(0);

  await page.getByRole("button", { name: "Trendline" }).click();
  await expect(
    page.getByRole("heading", { name: "Trendline", level: 2 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Point in Time" }).click();

  await page.getByRole("button", { name: "Capture, not billed" }).click();
  await expect(
    page.getByRole("dialog", { name: "Recon — captured but not billed" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Billed, not captured" }).click();
  await expect(
    page.getByRole("dialog", { name: "Recon — billed but not captured" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page
    .getByRole("button", { name: "Department drill unavailable" })
    .click();
  await expect(
    page.getByText("Doctor-level compliance detail is not connected."),
  ).toBeVisible();
  await page.locator(".surface-drill-row").click();
  await expect(
    page.getByText("Doctor-level compliance detail is not connected."),
  ).toHaveCount(0);
  await expect(summaryRequests).toHaveLength(0);
});

test("preserves safe conversion tabs, chooser, sort, and modal mechanics", async ({
  page,
}) => {
  await page.goto("/?view=conversion");
  await expectLoginScreen(page);
  await login(page);

  await page.getByRole("tab", { name: "Conversion - OPP" }).click();
  await expect(
    page.getByRole("heading", { name: "OPP conversion report", level: 2 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Why scripts leak outside" }).click();
  await expect(
    page.getByRole("dialog", { name: "Why prescriptions are filled outside" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();

  await page.getByRole("tab", { name: "Conversion - Admission" }).click();
  await page.getByRole("button", { name: "Reconcile admission data" }).click();
  await expect(
    page.getByRole("dialog", { name: "Reconcile — admitted without advice" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Choose columns" }).click();
  await expect(
    page.getByRole("group", { name: "Choose columns to display" }),
  ).toBeVisible();

  const opdBilled = page.getByLabel("OPD Billed");
  await opdBilled.uncheck();
  await expect(
    page.getByRole("columnheader", { name: /OPD Billed/i }),
  ).toHaveCount(0);
  await opdBilled.check();
  await expect(
    page.getByRole("columnheader", { name: /OPD Billed/i }),
  ).toBeVisible();

  const admittedHeader = page.getByRole("columnheader", {
    name: /Admitted \(HIS\)/i,
  });
  await admittedHeader.click();
  await expect(admittedHeader).toHaveAttribute("aria-sort", "descending");
  await admittedHeader.click();
  await expect(admittedHeader).toHaveAttribute("aria-sort", "ascending");

  await page.getByRole("button", { name: "Lead Lost Details" }).click();
  await expect(
    page.getByRole("dialog", { name: "Lost leads — UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Lead Source" }).click();
  await expect(
    page.getByRole("dialog", { name: "Lead Source — UHID detail" }),
  ).toBeVisible();
});

test("preserves safe pipeline, advised, and slm interaction shells", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByRole("button", { name: "Pipeline" }).click();
  await page.getByRole("button", { name: "Trendline" }).click();
  await expect(
    page.getByRole("heading", { name: "Trendline", level: 2 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Point in Time" }).click();
  await expect(
    page.getByRole("heading", { name: "Point in Time", level: 2 }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Pipeline Value" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pipeline value — UHID detail" }),
  ).toBeVisible();
  await page
    .locator(".surface-dialog__backdrop")
    .click({ position: { x: 2, y: 2 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Stale share (>14 d)" }).click();
  await expect(
    page.getByRole("dialog", { name: "Stale leads — UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Estimate coverage" }).click();
  await expect(
    page.getByRole("dialog", { name: "Estimate coverage — UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Lead age distribution" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pipeline by lead age — UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Challenge-wise pipeline" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Pipeline by challenge — UHID detail",
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "full UHID detail" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pipeline — UHID-level detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Advised" }).click();
  await page.getByRole("button", { name: "OP to Pharmacy" }).click();
  await expect(
    page.getByRole("heading", {
      name: "OP to Pharmacy - Advisory Overview",
      level: 2,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Advised department drill unavailable" })
    .click();
  await expect(
    page.getByText("Doctor-level advisory detail is not connected."),
  ).toBeVisible();
  await page.getByRole("button", { name: "OP to Lab" }).click();
  await expect(
    page.getByRole("heading", {
      name: "OP to Lab - Advisory Overview",
      level: 2,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Doctor-level advisory detail is not connected."),
  ).toHaveCount(0);
  await page.locator(".surface-drill-row").click();
  await expect(
    page.getByText("Doctor-level advisory detail is not connected."),
  ).toBeVisible();

  await page.getByRole("button", { name: "SLM Performance" }).click();
  await page
    .getByRole("button", { name: "Call Coverage Full Detail View" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Call Coverage — Full Detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Total Leads Converted Full Detail View" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Total Leads Converted — Full Detail" }),
  ).toBeVisible();
});
