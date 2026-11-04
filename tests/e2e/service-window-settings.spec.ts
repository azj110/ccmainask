import { expect, test } from "@playwright/test";

test("authorized service-window edit is versioned, visible, and session-safe", async ({
  page,
}) => {
  let expired = false;
  let rejectNextWrite = false;
  let anomalousNextWrite = false;
  let currentValue: {
    days: number;
    version: number;
    source: "default" | "configured";
    approvedByUserId?: string;
    approvedAt?: string;
  } = { days: 7, version: 0, source: "default" };
  const writes: Array<{ body: unknown; csrf: string | undefined }> = [];
  const principal = {
    userId: "admin-1",
    displayName: "Test Admin",
    roleId: "admin",
    permissions: ["dashboard.read", "admin.write"],
    scope: {
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      ],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: true,
    },
  };
  await page.route("**/auth/session", async (route) => {
    await route.fulfill({
      status: expired ? 401 : 200,
      json: expired ? { error: "unauthenticated" } : { principal },
    });
  });
  await page.route("**/api/v1/operational-summary/**", async (route) => {
    await route.fulfill({
      status: 503,
      json: { error: "service_unavailable" },
    });
  });
  await page.route("**/api/v1/settings/service-window/**", async (route) => {
    const scope = {
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    };
    if (
      route.request().method() === "GET" &&
      route.request().url().includes("/history")
    ) {
      await route.fulfill({
        status: expired ? 401 : 200,
        json: expired
          ? { error: "unauthenticated" }
          : {
              scope,
              entries:
                currentValue.source === "configured"
                  ? [
                      {
                        previousVersion: currentValue.version - 1,
                        version: currentValue.version,
                        days: currentValue.days,
                        actorUserId: currentValue.approvedByUserId,
                        approvedByUserId: currentValue.approvedByUserId,
                        approvedAt: currentValue.approvedAt,
                      },
                    ]
                  : [],
              nextBeforeVersion: null,
            },
      });
      return;
    }
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: expired ? 401 : 200,
        json: expired
          ? { error: "unauthenticated" }
          : { scope, ...currentValue },
      });
      return;
    }
    if (route.request().method() === "PUT") {
      writes.push({
        body: route.request().postDataJSON(),
        csrf: route.request().headers()["x-aster-csrf"],
      });
      if (rejectNextWrite) {
        currentValue = {
          days: 15,
          version: 2,
          source: "configured",
          approvedByUserId: "other-admin",
          approvedAt: "2026-10-14T00:01:00.000Z",
        };
        await route.fulfill({
          status: 409,
          json: { error: "version_conflict" },
        });
        return;
      }
      if (anomalousNextWrite) {
        await route.fulfill({ status: 200, json: { scope, ...currentValue } });
        return;
      }
      currentValue = {
        days: 14,
        version: 1,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      };
      await route.fulfill({ status: 200, json: { scope, ...currentValue } });
      return;
    }
    await route.fulfill({ status: 405 });
  });

  await page.goto("/?cluster=south&unit=HITECH&view=settings");
  const input = page.getByRole("spinbutton", { name: "Window (days)" });
  await expect(input).toHaveValue("7");
  await expect(
    page.getByRole("button", { name: "Prepare 7-day group value" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Change log", level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByText("No approved changes for this unit."),
  ).toBeVisible();
  await input.fill("14");
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(page.getByText("Approved setting saved")).toBeVisible();
  await expect(page.getByText(/Approved version 1 by admin-1/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Prepare 7-day group value" }),
  ).toBeVisible();
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([
    { body: { days: 14, expectedVersion: 0 }, csrf: "governed-mutation" },
  ]);
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(input).toHaveValue("14");
  await expect(page.getByText(/Approved version 1 by admin-1/)).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  const sizes = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(sizes.document).toBeLessThanOrEqual(sizes.viewport);
  rejectNextWrite = true;
  await input.fill("21");
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(
    page.getByText(
      "Version conflict. Reload the current setting before retrying.",
    ),
  ).toBeVisible();
  await expect(page.getByText(/Approved version 1 by admin-1/)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  expect(writes[1]?.body).toEqual({ days: 21, expectedVersion: 1 });
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(input).toHaveValue("15");
  await expect(
    page.getByText(/Approved version 2 by other-admin/),
  ).toBeVisible();
  rejectNextWrite = false;
  anomalousNextWrite = true;
  await input.fill("21");
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(
    page.getByText("Save not confirmed. Reload before retrying."),
  ).toBeVisible();
  await expect(page.getByText(/Approved version 2 by other-admin/)).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  expect(writes[2]?.body).toEqual({ days: 21, expectedVersion: 2 });
  expired = true;
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(page.locator(".auth-page")).toBeVisible();
});

test("change log loads a second bounded page for the selected unit", async ({
  page,
}) => {
  const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
  const principal = {
    userId: "admin-1",
    displayName: "Test Admin",
    roleId: "admin",
    permissions: ["dashboard.read", "admin.write"],
    scope: {
      authorizedUnits: [scope],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: true,
    },
  };
  const cursorUrls: string[] = [];
  let holdFirstCursor = true;
  let releaseCursor: (() => void) | undefined;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ status: 200, json: { principal } }),
  );
  await page.route("**/api/v1/operational-summary/**", (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/settings/service-window/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes("/history")) {
      cursorUrls.push(url.pathname + url.search);
      const nextPage = url.pathname.endsWith("/history/2");
      if (nextPage && holdFirstCursor) {
        holdFirstCursor = false;
        await new Promise<void>((resolve) => {
          releaseCursor = resolve;
        });
        try {
          await route.abort("aborted");
        } catch {
          /* request was already aborted by refresh */
        }
        return;
      }
      const versions = nextPage
        ? [1]
        : Array.from({ length: 20 }, (_, index) => 21 - index);
      await route.fulfill({
        status: 200,
        json: {
          scope,
          entries: versions.map((version) => ({
            previousVersion: version - 1,
            version,
            days: 14,
            actorUserId: "admin-1",
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          })),
          nextBeforeVersion: nextPage ? null : 2,
        },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      json: {
        scope,
        days: 14,
        version: 21,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
    });
  });
  await page.goto("/?cluster=south&unit=HITECH&view=settings");
  await expect(
    page.getByText("Version 21 · 14 days", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Version 2 · 14 days", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect.poll(() => cursorUrls.length).toBe(2);
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Refresh change log" }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: "Load more" })).toBeEnabled();
  releaseCursor?.();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  expect(cursorUrls).toEqual([
    "/api/v1/settings/service-window/HITECH/history?orgId=aster-india&clusterId=south",
    "/api/v1/settings/service-window/HITECH/history/2?orgId=aster-india&clusterId=south",
    "/api/v1/settings/service-window/HITECH/history?orgId=aster-india&clusterId=south",
    "/api/v1/settings/service-window/HITECH/history/2?orgId=aster-india&clusterId=south",
  ]);
});

test("restoring older approved days waits for explicit save and keeps audit history", async ({
  page,
}) => {
  const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
  const principal = {
    userId: "admin-1",
    displayName: "Test Admin",
    roleId: "admin",
    permissions: ["dashboard.read", "admin.write"],
    scope: {
      authorizedUnits: [scope],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: true,
    },
  };
  const audit = [
    {
      previousVersion: 1,
      version: 2,
      days: 21,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T01:00:00.000Z",
    },
    {
      previousVersion: 0,
      version: 1,
      days: 14,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    },
  ];
  let value = {
    days: 21,
    version: 2,
    source: "configured",
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T01:00:00.000Z",
  };
  const writes: unknown[] = [];
  let holdNextWrite = false;
  let releaseWrite: (() => void) | undefined;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ status: 200, json: { principal } }),
  );
  await page.route("**/api/v1/operational-summary/**", (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/settings/service-window/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/history")) {
      await route.fulfill({
        status: 200,
        json: { scope, entries: audit, nextBeforeVersion: null },
      });
    } else if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, json: { scope, ...value } });
    } else if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (holdNextWrite) {
        holdNextWrite = false;
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
      }
      const previousVersion = value.version;
      value = {
        days: body.days,
        version: previousVersion + 1,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T02:00:00.000Z",
      };
      audit.unshift({
        previousVersion,
        version: value.version,
        days: value.days,
        actorUserId: "admin-1",
        approvedByUserId: "admin-1",
        approvedAt: value.approvedAt,
        ...(body.restoreFromVersion === undefined
          ? {}
          : { restoredFromVersion: body.restoreFromVersion }),
      });
      await route.fulfill({ status: 200, json: { scope, ...value } });
    }
  });
  await page.goto("/?cluster=south&unit=HITECH&view=settings");
  await expect(
    page.getByText("Version 1 · 14 days", { exact: true }),
  ).toBeVisible();
  const input = page.getByRole("spinbutton", { name: "Window (days)" });
  await input.fill("30");
  await page.getByRole("button", { name: "Use version 2's days" }).click();
  await expect(input).toHaveValue("21");
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Use version 1's days" }).click();
  await expect(
    page.getByRole("spinbutton", { name: "Window (days)" }),
  ).toHaveValue("14");
  await expect(
    page.getByText(
      "Prepared 14 days from version 1. Approve & save to create a new version.",
    ),
  ).toBeVisible();
  expect(writes).toEqual([]);
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(page.getByText(/Approved version 3 by admin-1/)).toBeVisible();
  await expect(
    page.getByText("Version 3 · 14 days", { exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([
    { days: 14, expectedVersion: 2, restoreFromVersion: 1 },
  ]);
  await expect(page.getByText("Restored from version 1")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  await input.fill("30");
  await page.getByRole("button", { name: "Use version 1's days" }).click();
  await expect(input).toHaveValue("14");
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeEnabled();
  await input.fill("15");
  await input.fill("14");
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Use version 1's days" }).click();
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeEnabled();
  expect(writes).toHaveLength(1);
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(page.getByText(/Approved version 4 by admin-1/)).toBeVisible();
  await expect(
    page.getByText("Version 4 · 14 days", { exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([
    { days: 14, expectedVersion: 2, restoreFromVersion: 1 },
    { days: 14, expectedVersion: 3, restoreFromVersion: 1 },
  ]);
  await expect(
    page.getByText("Version 2 · 21 days", { exact: true }),
  ).toBeVisible();
  holdNextWrite = true;
  await page.getByRole("button", { name: "Use version 1's days" }).click();
  await expect(input).toHaveValue("14");
  await input.fill("18");
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect.poll(() => typeof releaseWrite).toBe("function");
  await expect(
    page.getByRole("button", { name: "Use version 4's days" }),
  ).toBeDisabled();
  releaseWrite?.();
  await expect(page.getByText(/Approved version 5 by admin-1/)).toBeVisible();
  expect(writes[2]).toEqual({ days: 18, expectedVersion: 4 });
  await expect(page.getByText("Restored from version 1")).toHaveCount(2);
  await expect(input).toHaveValue("18");
  await expect(
    page.getByRole("button", { name: "Approve & save", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Use version 1's days" }).click();
  await expect(input).toHaveValue("14");
  await expect(
    page.getByText(
      "Prepared 14 days from version 1. Approve & save to create a new version.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Prepare 7-day group value" }).click();
  await expect(input).toHaveValue("7");
  await expect(
    page.getByText(
      "Prepared 7 days as a new approved unit override. Approve & save to create a new version.",
    ),
  ).toBeVisible();
  expect(writes).toHaveLength(3);
  await page
    .getByRole("button", { name: "Approve & save", exact: true })
    .click();
  await expect(page.getByText(/Approved version 6 by admin-1/)).toBeVisible();
  await expect(
    page.getByText("Version 6 · 7 days", { exact: true }),
  ).toBeVisible();
  expect(writes[3]).toEqual({ days: 7, expectedVersion: 5 });
  await expect(
    page.getByText(/Group default · 7 days · not overridden/),
  ).toHaveCount(0);
});
