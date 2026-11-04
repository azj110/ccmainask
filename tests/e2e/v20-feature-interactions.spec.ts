import { expect, test, type Page } from "./fixture.js";
import {
  ADMIN_E2E_CREDENTIALS,
  expectLoginScreen,
  login,
  loginAndWaitForSummary,
} from "./auth-helper.js";

type DraftSideEffectSnapshot = {
  historyPush: number;
  historyReplace: number;
  localStorageWrites: number;
  sessionStorageWrites: number;
  clipboardWrites: number;
  navigationAttempts: number;
  mailtoClicks: number;
  downloadClicks: number;
};

async function installDraftSideEffectProbe(page: Page) {
  await page.addInitScript(() => {
    const counters = {
      historyPush: 0,
      historyReplace: 0,
      localStorageWrites: 0,
      sessionStorageWrites: 0,
      clipboardWrites: 0,
      navigationAttempts: 0,
      mailtoClicks: 0,
      downloadClicks: 0,
    };

    const wrapStorage = (
      storage: Storage,
      key: "localStorageWrites" | "sessionStorageWrites",
    ) => {
      const setItem = storage.setItem.bind(storage);
      const removeItem = storage.removeItem.bind(storage);
      const clear = storage.clear.bind(storage);

      storage.setItem = (...args) => {
        counters[key] += 1;
        return setItem(...args);
      };
      storage.removeItem = (...args) => {
        counters[key] += 1;
        return removeItem(...args);
      };
      storage.clear = () => {
        counters[key] += 1;
        return clear();
      };
    };

    wrapStorage(window.localStorage, "localStorageWrites");
    wrapStorage(window.sessionStorage, "sessionStorageWrites");

    const pushState = window.history.pushState.bind(window.history);
    window.history.pushState = (...args) => {
      counters.historyPush += 1;
      return pushState(...args);
    };

    const replaceState = window.history.replaceState.bind(window.history);
    window.history.replaceState = (...args) => {
      counters.historyReplace += 1;
      return replaceState(...args);
    };

    if (navigator.clipboard) {
      if (typeof navigator.clipboard.writeText === "function") {
        const writeText = navigator.clipboard.writeText.bind(
          navigator.clipboard,
        );
        navigator.clipboard.writeText = (...args) => {
          counters.clipboardWrites += 1;
          return writeText(...args);
        };
      }

      if (typeof navigator.clipboard.write === "function") {
        const write = navigator.clipboard.write.bind(navigator.clipboard);
        navigator.clipboard.write = (...args) => {
          counters.clipboardWrites += 1;
          return write(...args);
        };
      }
    }

    const open = window.open.bind(window);
    window.open = (...args) => {
      counters.navigationAttempts += 1;
      return open(...args);
    };

    const anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (...args) {
      const href = this.getAttribute("href") ?? "";

      if (href.startsWith("mailto:")) {
        counters.mailtoClicks += 1;
      }

      if (this.hasAttribute("download")) {
        counters.downloadClicks += 1;
      }

      return anchorClick.apply(this, args);
    };

    window.addEventListener("beforeunload", () => {
      counters.navigationAttempts += 1;
    });

    Object.defineProperty(window, "__draftSideEffects", {
      configurable: false,
      enumerable: false,
      value: {
        reset() {
          for (const key of Object.keys(counters) as Array<
            keyof typeof counters
          >) {
            counters[key] = 0;
          }
        },
        snapshot() {
          return { ...counters };
        },
      },
    });
  });
}

async function resetDraftSideEffectProbe(page: Page) {
  await page.evaluate(() => {
    const probe = (
      window as typeof window & {
        __draftSideEffects: { reset: () => void };
      }
    ).__draftSideEffects;
    probe.reset();
  });
}

async function readDraftSideEffectProbe(
  page: Page,
): Promise<DraftSideEffectSnapshot> {
  return page.evaluate(() => {
    const probe = (
      window as typeof window & {
        __draftSideEffects: { snapshot: () => DraftSideEffectSnapshot };
      }
    ).__draftSideEffects;
    return probe.snapshot();
  });
}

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
    page.getByRole("dialog", { name: "Recon \u2014 captured but not billed" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Billed, not captured" }).click();
  await expect(
    page.getByRole("dialog", { name: "Recon \u2014 billed but not captured" }),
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

test("implements accessible conversion tab keyboard semantics and safe modal mechanics", async ({
  page,
}) => {
  await page.goto("/?view=conversion");
  await expectLoginScreen(page);
  await login(page);

  const serviceTab = page.getByRole("tab", { name: "Service" });
  const admissionTab = page.getByRole("tab", {
    name: "Conversion - Admission",
  });
  const oppTab = page.getByRole("tab", { name: "Conversion - OPP" });
  const mriTab = page.getByRole("tab", { name: "Conversion - MRI" });

  await expect(admissionTab).toHaveAttribute("aria-selected", "true");
  await expect(admissionTab).toHaveAttribute("tabindex", "0");
  await expect(
    page.getByRole("tabpanel", { name: "Conversion - Admission" }),
  ).toBeVisible();

  await admissionTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(oppTab).toBeFocused();
  await expect(oppTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tabpanel", { name: "Conversion - OPP" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "OPP conversion report", level: 2 }),
  ).toBeVisible();

  await page.keyboard.press("End");
  await expect(mriTab).toBeFocused();
  await expect(mriTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tabpanel", { name: "Conversion - MRI" }),
  ).toBeVisible();

  await page.keyboard.press("Home");
  await expect(serviceTab).toBeFocused();
  await expect(serviceTab).toHaveAttribute("aria-selected", "true");

  await oppTab.click();
  await page.getByRole("button", { name: "Why scripts leak outside" }).click();
  await expect(
    page.getByRole("dialog", { name: "Why prescriptions are filled outside" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();

  await admissionTab.click();
  await page.getByRole("button", { name: "Reconcile admission data" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Reconcile \u2014 admitted without advice",
    }),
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
});

test("proves draft-only reports, settings, and conversion controls stay local after bootstrap", async ({
  page,
}) => {
  await installDraftSideEffectProbe(page);

  let requestCount = 0;
  let consoleCount = 0;
  let downloadCount = 0;
  let navigationCount = 0;

  page.on("request", (request) => {
    if (!request.isNavigationRequest()) {
      requestCount += 1;
    }
  });
  page.on("console", (message) => {
    if (["log", "warning", "error"].includes(message.type())) {
      consoleCount += 1;
    }
  });
  page.on("download", () => {
    downloadCount += 1;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      navigationCount += 1;
    }
  });

  const expectNoDraftSideEffects = async () => {
    const snapshot = await readDraftSideEffectProbe(page);

    expect(requestCount).toBe(0);
    expect(consoleCount).toBe(0);
    expect(downloadCount).toBe(0);
    expect(navigationCount).toBe(0);
    expect(snapshot).toEqual({
      historyPush: 0,
      historyReplace: 0,
      localStorageWrites: 0,
      sessionStorageWrites: 0,
      clipboardWrites: 0,
      navigationAttempts: 0,
      mailtoClicks: 0,
      downloadClicks: 0,
    });
  };

  const resetSideEffects = async () => {
    requestCount = 0;
    consoleCount = 0;
    downloadCount = 0;
    navigationCount = 0;
    await resetDraftSideEffectProbe(page);
  };

  await page.goto("/?view=reports");
  await expectLoginScreen(page);
  await login(page, ADMIN_E2E_CREDENTIALS);
  await expect(
    page.getByRole("heading", { name: "Reports", level: 1 }),
  ).toBeVisible();
  // Route bootstrap may log unavailable governed endpoints; draft actions must not.
  await page.waitForLoadState("networkidle");
  await resetSideEffects();

  await expect(page.locator("#rep-unit")).toBeDisabled();
  await expect(page.locator("#cb-chart-metric")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Generate report (unavailable)" }),
  ).toBeDisabled();
  await page.getByLabel("Chart type").selectOption("bar");
  await page.getByLabel("Group by").selectOption("doctor");
  await expect(page.getByLabel("Chart type")).toHaveValue("bar");
  await expect(page.getByLabel("Group by")).toHaveValue("doctor");
  await expectNoDraftSideEffects();

  await page.goto("/?view=settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await resetSideEffects();

  await expect(
    page.getByRole("button", { name: "+ Add user unavailable" }),
  ).toBeDisabled();
  await page.getByLabel("On track threshold").fill("95.4");
  await page.getByLabel("Watch threshold").fill("88");
  await page.getByLabel("1. Specialty volume threshold").first().fill("17");
  await page.getByLabel("1. Specialty volume threshold").nth(1).fill("9.5");
  await page.getByLabel("4. Stale pipeline threshold").first().fill("11");
  await page.getByLabel("4. Stale pipeline threshold").nth(1).fill("2.5");
  await expectNoDraftSideEffects();

  await page.goto("/?view=conversion");
  await expect(
    page.getByRole("heading", { name: "Conversion Analysis", level: 1 }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await resetSideEffects();

  await page.getByRole("button", { name: "Choose columns" }).click();
  await expect(page.locator("#conv-tpl-sel")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Download view (Excel) unavailable" }),
  ).toBeDisabled();
  const opdBilled = page.getByLabel("OPD Billed");
  await opdBilled.uncheck();
  await page.getByLabel("Name this view").fill("Scoped admission draft");
  await expect(
    page.getByText("Views unavailable. Reload before saving."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Update selected view" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Reset (all columns)" }).click();
  await expect(opdBilled).toBeChecked();
  await expect(page.getByLabel("Name this view")).toHaveValue("");

  await page.getByRole("tab", { name: "Conversion - OPP" }).click();
  await expect(page.locator("#opp-dept")).toBeDisabled();
  await page.locator("#opp-ful").selectOption("outside");
  await expect(page.locator("#opp-ful")).toHaveValue("outside");
  await expectNoDraftSideEffects();
});

test("resets only route-local draft state on same-view scope changes", async ({
  page,
}) => {
  await page.goto("/?view=reports");
  await expectLoginScreen(page);
  await login(page, ADMIN_E2E_CREDENTIALS);
  await expect(
    page.getByRole("heading", { name: "Reports", level: 1 }),
  ).toBeVisible();

  await page.getByLabel("Chart type").selectOption("line");
  await page.getByLabel("Group by").selectOption("doctor");
  await page.getByLabel("Scope level").selectOption("group");
  await expect(page).toHaveURL(/view=reports&scopeLevel=group/);
  await expect(page.getByLabel("Chart type")).toHaveValue("");
  await expect(page.getByLabel("Group by")).toHaveValue("dept");

  await page.goto("/?view=conversion");
  await expect(
    page.getByRole("heading", { name: "Conversion Analysis", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Trendline" }).click();
  await page.getByRole("button", { name: "Choose columns" }).click();
  await page.getByLabel("OPD Billed").uncheck();
  await page.getByLabel("Name this view").fill("Scope reset draft");
  await page.getByLabel("Scope level").selectOption("group");
  await expect(page).toHaveURL(/view=conversion&scopeLevel=group/);
  await expect(
    page.getByRole("heading", { name: "Trendline", level: 2 }),
  ).toBeVisible();
  await expect(page.getByLabel("Name this view")).toHaveValue("");
  await expect(
    page.getByRole("columnheader", { name: /OPD Billed/i }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Save view unavailable outside an authorized unit or session.",
    ),
  ).toBeVisible();
  await expect(page.locator("#conv-tpl-sel")).toBeDisabled();
  await page.getByLabel("Scope level").selectOption("unit");
  await expect(
    page.getByRole("heading", { name: "Trendline", level: 2 }),
  ).toBeVisible();
  await expect(page.getByLabel("Name this view")).toHaveValue("");
  await expect(
    page.getByRole("columnheader", { name: /OPD Billed/i }),
  ).toBeVisible();

  await page.goto("/?view=settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  await page.getByLabel("On track threshold").fill("91");
  await page.getByLabel("4. Stale pipeline threshold").nth(1).fill("4");
  await page.getByLabel("Scope level").selectOption("group");
  await expect(page).toHaveURL(/view=settings&scopeLevel=group/);
  await expect(page.getByLabel("On track threshold")).toHaveValue("");
  await expect(
    page.getByLabel("4. Stale pipeline threshold").nth(1),
  ).toHaveValue("");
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
    page.getByRole("dialog", { name: "Pipeline value \u2014 UHID detail" }),
  ).toBeVisible();
  await page
    .locator(".surface-dialog__backdrop")
    .click({ position: { x: 2, y: 2 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Stale share (>14 d)" }).click();
  await expect(
    page.getByRole("dialog", { name: "Stale leads \u2014 UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Estimate coverage" }).click();
  await expect(
    page.getByRole("dialog", { name: "Estimate coverage \u2014 UHID detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Lead age distribution" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Pipeline by lead age \u2014 UHID detail",
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Challenge-wise pipeline" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Pipeline by challenge \u2014 UHID detail",
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "full UHID detail" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pipeline \u2014 UHID-level detail" }),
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
    page.getByRole("dialog", { name: "Call Coverage \u2014 Full Detail" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Total Leads Converted Full Detail View" })
    .click();
  await expect(
    page.getByRole("dialog", {
      name: "Total Leads Converted \u2014 Full Detail",
    }),
  ).toBeVisible();
});
