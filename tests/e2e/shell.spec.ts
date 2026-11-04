import { expect, test, type Page } from "./fixture.js";
import { getDatePresetRange } from "../../apps/web/src/shell/date.js";
import {
  ADMIN_E2E_CREDENTIALS,
  DEFAULT_E2E_CREDENTIALS,
  E2E_SHELL_STATE,
  REPORTS_E2E_CREDENTIALS,
  expectLoginScreen,
  login,
  loginAndWaitForSummary,
} from "./auth-helper.js";

const LAST_30_DAYS = getDatePresetRange("last-30-days", E2E_SHELL_STATE.to);

async function expectSandboxMasters(page: Page) {
  for (const [label, options] of [
    [
      "Department availability",
      [
        "All departments",
        "Cardiology",
        "Orthopaedics",
        "Oncology",
        "Neurology",
        "Gastroenterology",
        "Urology",
        "General Surgery",
        "Pulmonology",
      ],
    ],
    [
      "Doctor availability",
      [
        "All doctors",
        "Dr. Meera Nair",
        "Dr. Arjun Rao",
        "Dr. Kavitha Iyer",
        "Dr. Sanjay Menon",
        "Dr. Priya Sharma",
        "Dr. Rahul Verma",
      ],
    ],
  ] as const) {
    const select = page.getByLabel(label, { exact: true });
    await expect(select).toBeEnabled();
    await expect(select.locator("option")).toHaveText([...options]);
    await select.selectOption(options[1]);
    await expect(select).toHaveValue(options[1]);
  }
  // Demo filters are local drafts; they do not grant doctor scope.
  await expect(page.getByLabel("Doctor", { exact: true })).toBeDisabled();
}

test("exposes only authorized default-user routes and canonicalizes the command alias", async ({
  page,
}) => {
  await page.goto("/?view=command");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page, DEFAULT_E2E_CREDENTIALS);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL("/?cluster=south&unit=HITECH");
  await expect(page.getByRole("button", { name: "Reports" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);

  for (const route of [
    {
      label: "Compliance",
      title: "Prescription Capture Compliance",
      note: "Sandbox department and doctor masters (synthetic demo data).",
    },
    {
      label: "Conversion",
      title: "Conversion Analysis",
      note: "Sandbox department and doctor masters (synthetic demo data).",
    },
    {
      label: "Advised",
      title: "Admission Advisory",
      note: "Sandbox advised rate for the selected window.",
    },
    {
      label: "Pipeline",
      title: "Admission Pipeline",
      note: "Pipeline filters are shell-only in this worktree.",
    },
    {
      label: "SLM Performance",
      title: "SLM Conversion Analysis",
      note: "Governed SLM output metrics are not connected in this worktree.",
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
    if (route.label === "Advised") {
      await expect(
        page.getByRole("cell", { name: "Cardiology", exact: true }),
      ).toBeVisible();
    }
    if (route.label === "SLM Performance") {
      await expect(
        page.getByRole("cell", { name: "Advised Leads", exact: true }),
      ).toBeVisible();
    }
    await expect(page).not.toHaveURL(/comparison=|basis=/);
  }
});

test("shows reports only for report-entitled users", async ({ page }) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page, REPORTS_E2E_CREDENTIALS);

  await expect(page.getByRole("button", { name: "Reports" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
  await page.getByRole("button", { name: "Reports" }).click();
  await expect(
    page.getByRole("heading", { name: "Reports", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Custom Report Builder")).toBeVisible();
  await expectSandboxMasters(page);
});

test("rejects direct reports URLs for users without exact report entitlements", async ({
  page,
}) => {
  await page.goto("/?view=reports");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page, DEFAULT_E2E_CREDENTIALS);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL("/?cluster=south&unit=HITECH");
  await expect(page.getByRole("button", { name: "Reports" })).toHaveCount(0);
  await expect(page.getByText("Custom Report Builder")).toHaveCount(0);
});

test("shows settings only for admins", async ({ page }) => {
  await page.goto("/?view=settings");
  await expectLoginScreen(page);
  await login(page, ADMIN_E2E_CREDENTIALS);

  await expect(page.getByRole("button", { name: "Reports" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Access control")).toBeVisible();
});

test("restores navigation and filters through browser history and shell navigation", async ({
  page,
}) => {
  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await page
    .getByLabel("Payor")
    .getByRole("button", { name: "CTI", exact: true })
    .click();
  await page.getByRole("button", { name: "Compliance" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/view=compliance/);

  await page.getByRole("button", { name: "Pipeline" }).click();
  await expect(
    page.getByRole("heading", { name: "Admission Pipeline", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL(/view=pipeline/);
  // Without exact-unit PET approval, navigation must never reveal its chip.
  await expect(page.locator(".pet-chip")).toHaveCount(0);

  await page.goBack();
  await expect(
    page.getByRole("heading", {
      name: "Prescription Capture Compliance",
      level: 1,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Payor availability")).toHaveValue(
    "Overview only",
  );

  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Admission Pipeline", level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".pet-chip")).toHaveCount(0);
  await expect(page.getByLabel("Payor availability")).toHaveValue(
    "Overview only",
  );
  await page.goBack();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Payor").getByRole("button", {
      name: "CTI",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(/comparison=|basis=/);
});

test("fails closed to the authorized HITECH tuple and hides unauthorized scope inventory", async ({
  page,
}) => {
  await page.goto(
    "/?view=settings&scopeLevel=doctor&cluster=north&unit=DELHI&doctor=foreign-doctor&period=FOREVER&comparison=sideways&datePreset=never&from=oops&to=2026-99-99&payor=%3Cscript%3E&caseMix=acute&basis=hack&department=unknown&serviceLine=none&filterDoctor=doctor-void&filterPayor=bad&filterLeadAge=eternal&filterChallenge=none&slmStatus=stuck",
  );
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await expect(
    page.getByRole("heading", { name: "Command Center", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL("/?cluster=south&unit=HITECH");
  await expect(page.getByLabel("Scope level")).toHaveValue("unit");
  await expect(page.getByLabel("Unit")).toHaveValue("HITECH");
  await expect(page.getByRole("button", { name: "Reports" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
  await expect(page.locator('[aria-label="Cluster"] option')).toHaveText([
    "Not scoped",
    "South Cluster",
  ]);
  await expect(page.locator('[aria-label="Unit"] option')).toHaveText([
    "Not scoped",
    "Hitech City",
  ]);
  await expect(page.locator('[aria-label="Scope level"] option')).toHaveText([
    "Group",
    "Cluster",
    "Unit",
  ]);
  await expect(page.locator("body")).not.toContainText("North Cluster");
  await expect(page.locator("body")).not.toContainText("Kochi");
  await expect(page.locator("body")).not.toContainText("Delhi");
  await expect(page.locator("body")).not.toContainText("foreign-doctor");
  await expect(page).not.toHaveURL(
    /patient-000123|doctor-void|FOREVER|%3Cscript%3E|sideways|never|bad|eternal|stuck|view=settings|scopeLevel=doctor|DELHI|north/,
  );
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

test("limits authorized scope options while preserving group and cluster canonical semantics", async ({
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
  await page.getByLabel("Cluster").selectOption("south");
  await expect(page.locator(".scope-trail")).toHaveText(
    "Aster India / South Cluster",
  );
  await expect(page).toHaveURL("/?scopeLevel=cluster&cluster=south");
  await expect(page).not.toHaveURL(/unit=|doctor=/);
  await expect(page.getByLabel("Unit")).toBeDisabled();
  await expect(page.getByLabel("Doctor")).toBeDisabled();
});

test("disables overview-only global payor and case mix on non-overview routes and avoids protected summary fetches", async ({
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

  await expect(page.getByLabel("Payor availability")).toHaveValue(
    "Overview only",
  );
  await expect(page.getByLabel("Case mix availability")).toHaveValue(
    "Overview only",
  );
  await expectSandboxMasters(page);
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
  await expectSandboxMasters(page);
  const slm = page.getByLabel("SLM availability");
  await expect(slm).toBeEnabled();
  await expect(slm.locator("option")).toHaveText([
    "All SLMs",
    "Anita Joseph",
    "Ravi Kumar",
    "Deepa Pillai",
    "Mohammed Faisal",
    "Lakshmi Devi",
  ]);
  await slm.selectOption("Anita Joseph");
  await expect(slm).toHaveValue("Anita Joseph");
  await expect(page.getByLabel("Lead age filter")).toHaveCount(0);
  await expect(page.getByLabel("SLM status")).toHaveCount(0);
  await expect(summaryRequests).toHaveLength(0);
});

test("doctor back button returns to the exact named parent after drill-local changes", async ({
  page,
}) => {
  const parentState = {
    ...E2E_SHELL_STATE,
    view: "conversion",
    cluster: "south",
    unit: "HITECH",
    filterPayor: "ehs",
  };

  await page.goto("/");
  await expectLoginScreen(page);
  await loginAndWaitForSummary(page);

  await page.evaluate((nextParentState) => {
    window.history.replaceState(
      {
        backView: "conversion",
        backState: nextParentState,
      },
      "",
      "/?view=doctor&cluster=south&unit=HITECH",
    );
    window.dispatchEvent(
      new PopStateEvent("popstate", {
        state: window.history.state,
      }),
    );
  }, parentState);

  await expect(
    page.getByRole("button", { name: "Back to Conversion Analysis" }),
  ).toBeVisible();
  await page.getByLabel("Scope level").selectOption("group");
  await page.getByRole("button", { name: "Date range" }).click();
  await page.getByRole("button", { name: "Last 30 days" }).click();

  await page
    .getByRole("button", { name: "Back to Conversion Analysis" })
    .click();

  await expect(
    page.getByRole("heading", { name: "Conversion Analysis", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /view=conversion&cluster=south&unit=HITECH.*filterPayor=ehs/,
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
