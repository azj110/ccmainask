import { expect, test } from "@playwright/test";
import type { ConversionSavedView } from "@aster/contracts";

test("owner-private view save, reload, apply and fail-closed states", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
  const principal = {
    userId: "owner@domain#1",
    displayName: "Owner",
    roleId: "operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [scope],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: false,
    },
  };
  const id = "00000000-0000-4000-8000-000000000001";
  let views: ConversionSavedView[] = [];
  let conflict = false;
  let malformed = false;
  let expired = false;
  const writes: Array<{
    method: string;
    body: unknown;
    csrf?: string;
    origin?: string;
  }> = [];
  const calls: string[] = [];
  await page.route("**/auth/session", async (route) =>
    route.fulfill({
      status: expired ? 401 : 200,
      json: expired ? { error: "unauthenticated" } : { principal },
    }),
  );
  await page.route("**/api/v1/operational-summary/**", async (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/capabilities/pet/**", async (route) =>
    route.fulfill({ status: 200, json: { scope, enabled: false } }),
  );
  await page.route("**/api/v1/conversion/saved-views/**", async (route) => {
    const req = route.request();
    calls.push(req.url());
    if (expired) {
      await route.fulfill({ status: 401, json: { error: "unauthenticated" } });
      return;
    }
    if (req.method() === "GET") {
      await route.fulfill({
        status: 200,
        json: malformed
          ? {
              views: [{ ...views[0], ownerUserId: "foreign" }],
              nextCursor: null,
            }
          : { views, nextCursor: null },
      });
      return;
    }
    const body = req.postDataJSON() as {
      name: string;
      config: ConversionSavedView["config"];
    };
    writes.push({
      method: req.method(),
      body,
      csrf: req.headers()["x-aster-csrf"],
      origin: req.headers()["origin"],
    });
    if (conflict) {
      await route.fulfill({ status: 409, json: { error: "version_conflict" } });
      return;
    }
    const view = {
      id,
      scope,
      ownerUserId: principal.userId,
      version: req.method() === "POST" ? 1 : views[0]!.version + 1,
      updatedAt: "2026-10-14T00:00:00.000Z",
      name: body.name,
      config: body.config,
    };
    views = [view];
    await route.fulfill({
      status: req.method() === "POST" ? 201 : 200,
      json: view,
    });
  });
  await page.goto(
    "/?view=conversion&cluster=south&unit=HITECH&period=CUSTOM&datePreset=custom-range&from=2026-08-01&to=2026-08-27&filterPayor=ehs",
  );
  await page.getByRole("button", { name: "Choose columns" }).click();
  await page.getByRole("textbox", { name: "Name this view" }).fill("Admission");
  await page
    .getByRole("group", { name: "Choose columns to display" })
    .getByRole("checkbox", { name: "OPD Billed" })
    .uncheck();
  await page.getByRole("button", { name: "Save new view" }).click();
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    id,
  );
  expect(writes[0]).toMatchObject({
    method: "POST",
    body: {
      name: "Admission",
      config: {
        tab: "admission",
        hiddenColumns: ["opd-billed"],
        datePreset: "custom-range",
        from: "2026-08-01",
        to: "2026-08-27",
        filterPayor: "ehs",
      },
    },
    csrf: "governed-mutation",
  });
  expect(writes[0]?.origin).toBe(new URL(page.url()).origin);
  await page.reload();
  await page.getByRole("button", { name: "Choose columns" }).click();
  await expect(
    page.getByRole("combobox", { name: "Saved view" }),
  ).toContainText("Admission");
  await page.getByRole("combobox", { name: "Saved view" }).selectOption(id);
  await page.getByRole("button", { name: "Apply view" }).click();
  await expect(
    page
      .getByRole("group", { name: "Choose columns to display" })
      .getByRole("checkbox", { name: "OPD Billed" }),
  ).not.toBeChecked();
  await expect(page).toHaveURL(
    /datePreset=custom-range.*from=2026-08-01.*to=2026-08-27.*filterPayor=ehs/,
  );
  await page.getByRole("button", { name: "Update selected view" }).click();
  expect(writes[1]).toMatchObject({
    method: "PUT",
    body: { expectedVersion: 1 },
  });
  conflict = true;
  await page.getByRole("button", { name: "Update selected view" }).click();
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    "",
  );
  conflict = false;
  malformed = true;
  await page.getByRole("button", { name: "Reload views" }).click();
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeDisabled();
  malformed = false;
  await page.getByRole("button", { name: "Reload views" }).click();
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeEnabled();
  await page.setViewportSize({ width: 320, height: 720 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeVisible();
  const before = calls.length;
  await page.goto("/?view=conversion&scopeLevel=group");
  await page.getByRole("button", { name: "Choose columns" }).click();
  await expect(
    page.getByRole("button", { name: "Save new view" }),
  ).toBeDisabled();
  expect(calls.length).toBe(before);
  await page.goto("/?view=conversion&cluster=south&unit=HITECH");
  await expect(
    page.getByRole("combobox", { name: "Saved view" }),
  ).toBeEnabled();
  expired = true;
  await page.getByRole("button", { name: "Reload views" }).click();
  await expect(page.locator(".auth-page")).toBeVisible();
});

test("named-user ACL replacement and recipient direct-apply fixture", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
  const owner = "owner@domain#1";
  const recipient = "recipient@domain#2";
  const id = "00000000-0000-4000-8000-000000000001";
  const principal = {
    userId: owner,
    displayName: "Owner",
    roleId: "operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [scope],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: false,
    },
  };
  const config = {
    tab: "admission",
    hiddenColumns: ["opd-billed"],
    sort: { key: "department", direction: "asc" },
    datePreset: "custom-range",
    from: "2026-08-01",
    to: "2026-08-27",
    filterPayor: "ehs",
  };
  let view = {
    id,
    scope,
    ownerUserId: owner,
    version: 1,
    updatedAt: "2026-10-14T00:00:00.000Z",
    name: "Admission",
    config,
  };
  let acl = {
    id,
    scope,
    ownerUserId: owner,
    version: 1,
    updatedAt: view.updatedAt,
    sharedWithUserIds: [recipient, "other@domain#3"],
  };
  let directReads = 0;
  let directStatus: 200 | 403 | 404 = 200;
  let putBody: unknown;
  let stale = false;
  let holdWrite = false;
  let releaseWrite: (() => void) | undefined;
  let forbiddenAcl = false;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ status: 200, json: { principal } }),
  );
  await page.route("**/api/v1/operational-summary/**", (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/capabilities/pet/**", (route) =>
    route.fulfill({ status: 200, json: { scope, enabled: false } }),
  );
  await page.route("**/api/v1/conversion/shared-views/**", (route) => {
    if (
      route.request().url().includes(encodeURIComponent(owner)) &&
      route.request().url().includes(id)
    ) {
      directReads += 1;
      return route.fulfill(
        directStatus === 200
          ? {
              status: 200,
              json: stale ? { ...view, version: view.version + 1 } : view,
            }
          : {
              status: directStatus,
              json: { error: directStatus === 403 ? "forbidden" : "not_found" },
            },
      );
    }
    return route.fulfill({
      status: 200,
      json: {
        scope,
        views: [view],
        nextCursor: null,
      },
    });
  });
  await page.route("**/api/v1/conversion/saved-views/**", async (route) => {
    const req = route.request();
    if (req.url().includes("/shares")) {
      if (req.method() === "GET")
        return route.fulfill(
          forbiddenAcl
            ? { status: 403, json: { error: "forbidden" } }
            : { status: 200, json: acl },
        );
      putBody = req.postDataJSON();
      if (holdWrite)
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
      acl = { ...acl, version: 2, sharedWithUserIds: [recipient] };
      view = { ...view, version: 2 };
      return route.fulfill({ status: 200, json: acl });
    }
    return route.fulfill({
      status: 200,
      json: {
        views: principal.userId === owner ? [view] : [],
        nextCursor: null,
      },
    });
  });
  await page.goto("/?view=conversion&cluster=south&unit=HITECH");
  await page
    .getByRole("combobox", { name: "Saved view", exact: true })
    .selectOption(id);
  await page.getByRole("button", { name: "Manage sharing" }).click();
  await expect(
    page.getByLabel("Recipient IDs (one per line; replacement list)"),
  ).toHaveValue(`${recipient}\nother@domain#3`);
  await page
    .getByLabel("Recipient IDs (one per line; replacement list)")
    .fill(recipient);
  await expect(
    page.getByText("Confirm removal of: other@domain#3"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Replace recipients" }),
  ).toBeDisabled();
  await page.getByRole("checkbox", { name: /Confirm removal of/ }).check();
  holdWrite = true;
  await page.getByRole("button", { name: "Replace recipients" }).click();
  await expect.poll(() => Boolean(releaseWrite)).toBe(true);
  await expect(
    page.getByRole("button", { name: "Manage sharing" }),
  ).toBeDisabled();
  releaseWrite?.();
  holdWrite = false;
  await expect(
    page.getByText(`Currently shared with: ${recipient}.`),
  ).toBeVisible();
  expect(putBody).toEqual({
    expectedVersion: 1,
    sharedWithUserIds: [recipient],
  });
  forbiddenAcl = true;
  await page.getByRole("button", { name: "Manage sharing" }).click();
  await expect(
    page.getByRole("combobox", { name: "Saved view", exact: true }),
  ).toBeDisabled();
  principal.userId = recipient;
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Manage sharing" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Reload shared views" }).click();
  await page
    .getByRole("combobox", { name: "Shared with me" })
    .selectOption(`${owner}:${id}`);
  await page.getByRole("button", { name: "Apply shared view" }).click();
  await expect(page).toHaveURL(
    /datePreset=custom-range.*from=2026-08-01.*to=2026-08-27.*filterPayor=ehs/,
  );
  expect(directReads).toBe(1);
  await page.goto(
    "/?view=conversion&cluster=south&unit=HITECH&period=CUSTOM&datePreset=custom-range&from=2026-09-01&to=2026-09-30&filterPayor=all",
  );
  await page
    .getByRole("combobox", { name: "Shared with me" })
    .selectOption(`${owner}:${id}`);
  await page.getByRole("button", { name: "Choose columns" }).click();
  const opdBilled = page
    .getByRole("group", { name: "Choose columns to display" })
    .getByRole("checkbox", { name: "OPD Billed" });
  await page.getByRole("button", { name: "Department" }).click();
  const department = page.getByRole("columnheader", { name: /Department/ });
  const beforeRevocation = page.url();
  const shareWrite = putBody;
  for (const status of [403, 404] as const) {
    directStatus = status;
    await page.getByRole("button", { name: "Apply shared view" }).click();
    await expect(
      page.getByRole("button", { name: "Apply shared view" }),
    ).toBeDisabled();
    await expect(opdBilled).toBeChecked();
    await expect(department).toHaveAttribute("aria-sort", "descending");
    await expect(page).toHaveURL(beforeRevocation);
    await expect(
      page.getByRole("button", { name: "Manage sharing" }),
    ).toBeDisabled();
    expect(putBody).toEqual(shareWrite);
    await page.getByRole("button", { name: "Reload shared views" }).click();
    await page
      .getByRole("combobox", { name: "Shared with me" })
      .selectOption(`${owner}:${id}`);
  }
  expect(directReads).toBe(3);
  directStatus = 200;
  stale = true;
  await page.getByRole("button", { name: "Apply shared view" }).click();
  await expect(
    page.getByRole("button", { name: "Apply shared view" }),
  ).toBeDisabled();
  expect(directReads).toBe(4);
  await page.goto("/?view=conversion&scopeLevel=group");
  await expect(
    page.getByRole("combobox", { name: "Shared with me" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Manage sharing" }),
  ).toBeDisabled();
});
