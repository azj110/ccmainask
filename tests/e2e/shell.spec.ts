import { expect, test } from "@playwright/test";
import { getDatePresetRange } from "../../apps/web/src/shell/date.js";
import { DEFAULT_SHELL_STATE } from "../../apps/web/src/shell/url-state.js";
import {
  expectLoginScreen,
  login,
  loginAndWaitForSummary,
} from "./auth-helper.js";

const LAST_30_DAYS = getDatePresetRange("last-30-days", DEFAULT_SHELL_STATE.to);

test("exposes every top-level v20 shell route and canonicalizes the command alias", async ({
  page,
}) => {
  await page.goto("/?view=command");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL("/?cluster=south&unit=HITECH");

  for (const route of [
    {
      label: "Compliance",
      title: "Prescription Capture Compliance",
      note: "Governed compliance metrics are not connected in this worktree.",
    },
    {
      label: "Conversion",
      title: "Conversion Analysis",
      note: "Governed conversion metrics are not connected in this worktree.",
    },
    {
      label: "Advised",
      title: "Admission Advisory",
      note: "Governed advised workflow records are not connected in this worktree.",
    },
    {
      label: "Pipeline",
      title: "Admission Pipeline",
      note: "Governed pipeline records are not connected in this worktree.",
    },
    {
      label: "SLM Performance",
      title: "SLM Conversion Analysis",
      note: "Governed SLM records are not connected in this worktree.",
    },
    {
      label: "Reports",
      title: "Reports",
      note: "The report builder shell is available, but governed report generation is pending.",
    },
    {
      label: "Settings",
      title: "Settings",
      note: "Governed settings and access-management writes are pending.",
    },
  ]) {
    await page
      .getByLabel("Dashboard views")
      .getByRole("button", { name: route.label, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: route.title, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(route.note).first()).toBeVisible();
    await expect(page).not.toHaveURL(/comparison=|basis=/);
  }
});

test("restores navigation and filters through browser history and shell back", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Compliance" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/view=compliance/);

  await page
    .getByLabel("Payor")
    .getByRole("button", { name: "CTI", exact: true })
    .click();
  await expect(page.locator(".pet-chip")).toContainText("OP to PET");

  await page.getByRole("button", { name: "Open doctor view" }).click();
  await expect(
    page.getByRole("heading", { name: "Doctor performance", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Back to Prescription Capture Compliance",
    }),
  ).toBeVisible();

  await page.goBack();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Payor").getByRole("button", {
      name: "CTI",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");

  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Doctor performance", level: 1 }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Back to Prescription Capture Compliance/ })
    .click();
  await expect(page).toHaveURL(/view=compliance/);
  await expect(page).not.toHaveURL(/comparison=|basis=/);
});

test("sanitizes invalid query state and never renders fake targets", async ({
  page,
}) => {
  await page.goto(
    "/?view=hacked&scopeLevel=doctor&cluster=cluster-void&unit=patient-000123&doctor=doctor-void&period=FOREVER&comparison=sideways&datePreset=never&from=oops&to=2026-99-99&payor=%3Cscript%3E&caseMix=acute&basis=hack&department=unknown&serviceLine=none&filterDoctor=doctor-void&filterPayor=bad&filterLeadAge=eternal&filterChallenge=none&slmStatus=stuck",
  );
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Scope level")).toHaveValue("unit");
  await expect(page.getByLabel("Unit")).toHaveValue("HITECH");
  await expect(page.getByLabel("Base availability")).toHaveValue(
    "Unavailable in live overview",
  );
  await expect(page.getByLabel("Period availability")).toHaveValue(
    "Unavailable in live overview",
  );
  await expect(page).not.toHaveURL(
    /patient-000123|doctor-void|FOREVER|%3Cscript%3E|sideways|never|bad|eternal|stuck/,
  );
  await expect(page).not.toHaveURL(/2026-99-99/);
});

test("uses supported global filters and custom date apply-cancel semantics", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page
    .getByLabel("Payor")
    .getByRole("button", { name: "Non-CTI", exact: true })
    .click();
  await page
    .getByLabel("Case Mix")
    .getByRole("button", { name: "Medical (MM)", exact: true })
    .click();
  await page.getByRole("button", { name: "Date range" }).click();
  await page.getByRole("button", { name: "Last 30 days" }).click();

  await expect(page).toHaveURL(
    new RegExp(
      `period=CUSTOM.*datePreset=last-30-days.*from=${LAST_30_DAYS?.from}.*payor=non-cti.*caseMix=medical`,
    ),
  );

  await page.getByRole("button", { name: "Date range" }).click();
  await page.getByLabel("Date from").fill("2026-08-27");
  await page.getByLabel("Date to").fill("2026-08-20");
  await page.getByRole("button", { name: "Cancel" }).click();

  await expect(page).toHaveURL(/datePreset=last-30-days/);
  await page.getByRole("button", { name: "Date range" }).click();
  await page.getByLabel("Date from").fill("2026-08-27");
  await page.getByLabel("Date to").fill("2026-08-20");
  await page.getByRole("button", { name: "Apply" }).click();

  await expect(page).toHaveURL(
    /period=CUSTOM.*datePreset=custom-range.*from=2026-08-20.*payor=non-cti.*caseMix=medical/,
  );
  await expect(page).not.toHaveURL(/comparison=|basis=/);
});

test("opens an accessible date dialog, focuses it, closes on Escape, and returns focus", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  const trigger = page.getByRole("button", { name: "Date range" });
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "Date range" });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: "This month" })).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("closes the date dialog on outside click and keeps focus anchored to the trigger", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  const trigger = page.getByRole("button", { name: "Date range" });
  await trigger.click();
  await expect(page.getByRole("dialog", { name: "Date range" })).toBeVisible();

  await page.getByRole("heading", { name: "Command Center", level: 1 }).click();

  await expect(page.getByRole("dialog", { name: "Date range" })).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("shows PET capability only for eligible scopes", async ({ page }) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(page.locator(".pet-chip")).toContainText("OP to PET");
  await page.getByLabel("Unit").selectOption("KOCHI");
  await expect(page.locator(".pet-chip")).toHaveCount(0);

  await page.getByLabel("Scope level").selectOption("cluster");
  await page.getByLabel("Cluster").selectOption("south");
  await expect(page.locator(".pet-chip")).toContainText("OP to PET");
});

test("keeps canonical URLs and trails aligned to scope level semantics", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByLabel("Scope level").selectOption("group");
  await expect(page.locator(".scope-trail")).toHaveText("Aster India");
  await expect(page).toHaveURL("/?scopeLevel=group");
  await expect(page).not.toHaveURL(/cluster=|unit=|doctor=/);
  await expect(page.getByLabel("Cluster")).toBeDisabled();
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await expect(page.getByLabel("Doctor")).toBeDisabled();

  await page.getByLabel("Scope level").selectOption("cluster");
  await page.getByLabel("Cluster").selectOption("north");
  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / North Cluster",
  );
  await expect(page).toHaveURL("/?scopeLevel=cluster&cluster=north");
  await expect(page).not.toHaveURL(/unit=|doctor=/);
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await expect(page.getByLabel("Doctor")).toBeDisabled();
});

test("renders route-specific filter families and avoids protected summary fetches on non-overview routes", async ({
  page,
}) => {
  const summaryRequests: string[] = [];

  page.on("request", (request) => {
    if (request.url().includes("/operational-summary?")) {
      summaryRequests.push(request.url());
    }
  });

  await page.goto("/?view=pipeline");
  await expectLoginScreen(page);
  await login(page);
  await expect(
    page.getByRole("heading", { name: "Admission Pipeline", level: 1 }),
  ).toBeVisible();
  await expect(summaryRequests).toHaveLength(0);

  await expect(page.getByLabel("Department availability")).toBeDisabled();
  await expect(page.getByLabel("Doctor availability")).toBeDisabled();
  await page
    .getByLabel("Pipeline payor filter")
    .selectOption("tpa-star-health");
  await page.getByLabel("Lead age filter").selectOption("more-than-1-month");
  await page
    .getByLabel("Challenge filter")
    .selectOption("awaiting-tpa-approvals");
  await expect(
    page.getByText("Pipeline filters are shell-only in this worktree."),
  ).toBeVisible();
  await expect(summaryRequests).toHaveLength(0);

  await page.getByRole("button", { name: "SLM Performance" }).click();
  await expect(page.getByLabel("Department availability")).toBeDisabled();
  await expect(page.getByLabel("Doctor availability")).toBeDisabled();
  await expect(page.getByLabel("SLM availability")).toBeDisabled();
  await expect(page.getByLabel("Lead age filter")).toHaveCount(0);
  await expect(page.getByLabel("SLM status")).toHaveCount(0);
  await expect(summaryRequests).toHaveLength(0);

  await page.getByRole("button", { name: "Reports" }).click();
  await expect(page.getByLabel("Department availability")).toBeDisabled();
  await expect(page.getByLabel("Doctor availability")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Generate report (unavailable)" }),
  ).toBeDisabled();
  await expect(summaryRequests).toHaveLength(0);
  await expect(page).not.toHaveURL(
    /filterLeadAge|slmStatus|department=|filterDoctor=/,
  );
});

test("selecting doctor scope through the real dropdown chooses the current unit doctor", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.getByLabel("Scope level").selectOption("doctor");

  await expect(page.getByLabel("Doctor")).toHaveValue("doctor-hitech-01");
  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / South Cluster / Hitech City / Hitech Doctor 01",
  );
  await expect(page).toHaveURL(
    "/?scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-hitech-01",
  );
});

test.use({ viewport: { width: 390, height: 844 } });

test("prevents horizontal overflow on mobile", async ({ page }) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  const hasOverflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth > window.innerWidth;
  });

  expect(hasOverflow).toBe(false);
});
