import { expect, test } from "@playwright/test";

const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
const principal = {
  userId: "admin-1",
  displayName: "Test Admin",
  roleId: "admin",
  permissions: ["dashboard.read", "admin.write"],
  scope: {
    authorizedUnits: [scope, { ...scope, unitId: "KOCHI" }],
    patientDetail: false,
    reportIds: [],
    exportIds: [],
    admin: true,
  },
};

async function fixture(page: import("@playwright/test").Page) {
  let value: Record<string, unknown> = { source: "unset", version: 0 };
  let status = 200;
  let expired = false;
  let historyStatus = 200;
  let historyEntries: Array<Record<string, unknown>> = [];
  const historyRequests: string[] = [];
  const writes: Array<{
    body: unknown;
    csrf: string | undefined;
    url: string;
  }> = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      status: expired ? 401 : 200,
      json: expired ? { error: "unauthenticated" } : { principal },
    }),
  );
  await page.route("**/api/v1/operational-summary/**", (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/settings/service-window/**", (route) =>
    route.fulfill({ status: 503, json: { error: "service_unavailable" } }),
  );
  await page.route("**/api/v1/capabilities/pet/**", (route) => {
    const unitId = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/").pop()!,
    );
    return route.fulfill({
      status: expired ? 401 : 200,
      json: expired
        ? { error: "unauthenticated" }
        : {
            scope: { ...scope, unitId },
            enabled:
              unitId === "HITECH" &&
              value.source === "configured" &&
              value.enabled === true,
          },
    });
  });
  await page.route("**/api/v1/settings/pet-capability/**", async (route) => {
    const historyUrl = new URL(route.request().url());
    if (historyUrl.pathname.includes("/history")) {
      historyRequests.push(route.request().url());
      const unitId = decodeURIComponent(historyUrl.pathname.split("/")[5]!);
      const cursor = historyUrl.pathname.split("/history/")[1];
      const entries = historyEntries
        .filter((entry) => !cursor || Number(entry.version) < Number(cursor))
        .slice(0, 2);
      const remaining = historyEntries.filter(
        (entry) => !cursor || Number(entry.version) < Number(cursor),
      );
      return route.fulfill({
        status: expired ? 401 : historyStatus,
        json: expired
          ? { error: "unauthenticated" }
          : historyStatus === 200
            ? {
                scope: { ...scope, unitId },
                entries,
                nextBeforeVersion:
                  remaining.length > entries.length
                    ? Number(entries.at(-1)!.version)
                    : null,
              }
            : { error: "unavailable" },
      });
    }
    const request = route.request();
    const url = new URL(request.url());
    const responseScope = {
      ...scope,
      unitId: decodeURIComponent(url.pathname.split("/").pop()!),
    };
    if (request.method() === "PUT") {
      writes.push({
        body: request.postDataJSON(),
        csrf: request.headers()["x-aster-csrf"],
        url: request.url(),
      });
      if (status === 200)
        value = {
          source: "configured",
          enabled: (request.postDataJSON() as { enabled: boolean }).enabled,
          version: Number(value.version) + 1,
          approvedByUserId: "admin-1",
          approvedAt: "2026-10-14T00:00:00.000Z",
        };
      if (status === 200)
        historyEntries.unshift({
          previousVersion: Number(value.version) - 1,
          version: value.version,
          enabled: value.enabled,
          actorUserId: "admin-1",
          approvedByUserId: "admin-1",
          approvedAt: value.approvedAt,
        });
      await route.fulfill({
        status,
        json:
          status === 200
            ? { scope: responseScope, ...value }
            : { error: "unconfirmed" },
      });
    } else
      await route.fulfill({
        status: expired ? 401 : 200,
        json: expired
          ? { error: "unauthenticated" }
          : { scope: responseScope, ...value },
      });
  });
  return {
    writes,
    historyRequests,
    setHistory: (entries: Array<Record<string, unknown>>, code = 200) => {
      historyEntries = entries;
      historyStatus = code;
    },
    setValue: (next: Record<string, unknown>) => {
      value = next;
    },
    setStatus: (next: number) => {
      status = next;
    },
    expire: () => {
      expired = true;
    },
  };
}

async function open(page: import("@playwright/test").Page) {
  await page.goto("/?cluster=south&unit=HITECH&view=settings");
  await expect(
    page.getByRole("region", { name: "PET capability" }),
  ).toBeVisible();
}

test("unset needs an explicit choice and approval; configured false and true remain distinct", async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);
  const editor = page.getByRole("region", { name: "PET capability" });
  await expect(editor.getByText("Not approved for this unit.")).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Approve & save PET" }),
  ).toBeDisabled();
  expect(state.writes).toHaveLength(0);
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("disabled");
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(
    editor.getByText(/Approved version 1 by admin-1 · Disabled/),
  ).toBeVisible();
  expect(
    state.writes.map((write) => ({ body: write.body, csrf: write.csrf })),
  ).toEqual([
    { body: { enabled: false, expectedVersion: 0 }, csrf: "governed-mutation" },
  ]);
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("enabled");
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(
    editor.getByText(/Approved version 2 by admin-1 · Enabled/),
  ).toBeVisible();
  expect(state.writes[1]?.body).toEqual({ enabled: true, expectedVersion: 1 });
  await expect(page.locator(".pet-chip")).toContainText("1 eligible");
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("disabled");
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(
    editor.getByText(/Approved version 3 by admin-1 · Disabled/),
  ).toBeVisible();
  expect(state.writes[2]?.body).toEqual({ enabled: false, expectedVersion: 2 });
  await expect(page.locator(".pet-chip")).toHaveCount(0);
});

test("conflict and ambiguous response block edits until reload; expired session signs out", async ({
  page,
}) => {
  const state = await fixture(page);
  state.setValue({
    source: "configured",
    enabled: false,
    version: 2,
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  });
  await open(page);
  const editor = page.getByRole("region", { name: "PET capability" });
  await expect(
    editor.getByText(/Approved version 2 by admin-1 · Disabled/),
  ).toBeVisible();
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("enabled");
  state.setStatus(409);
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(
    editor.getByText(
      "Version conflict. Reload the PET setting before retrying.",
    ),
  ).toBeVisible();
  await expect(editor.getByText(/Approved version 2 by admin-1/)).toHaveCount(
    0,
  );
  await expect(
    editor.getByRole("button", { name: "Approve & save PET" }),
  ).toBeDisabled();
  state.setStatus(200);
  await editor.getByRole("button", { name: "Reload PET" }).click();
  await expect(
    editor.getByText(/Approved version 2 by admin-1 · Disabled/),
  ).toBeVisible();
  state.setValue({
    source: "configured",
    enabled: false,
    version: 2,
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  });
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("enabled");
  state.setStatus(503);
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(
    editor.getByText("Save not confirmed. Reload before retrying."),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Approve & save PET" }),
  ).toBeDisabled();
  state.expire();
  await editor.getByRole("button", { name: "Reload PET" }).click();
  await expect(page.locator(".auth-page")).toBeVisible();
});

test("scope change does not show another unit's approval or carry its draft", async ({
  page,
}) => {
  const state = await fixture(page);
  state.setValue({
    source: "configured",
    enabled: true,
    version: 1,
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  });
  await open(page);
  const editor = page.getByRole("region", { name: "PET capability" });
  await expect(
    editor.getByText(/Approved version 1 by admin-1 · Enabled/),
  ).toBeVisible();
  state.setValue({ source: "unset", version: 0 });
  await page.goto("/?cluster=south&unit=KOCHI&view=settings");
  await expect(editor.getByText("Not approved for this unit.")).toBeVisible();
  await expect(editor.getByText(/Approved version 1 by admin-1/)).toHaveCount(
    0,
  );
  expect(state.writes).toHaveLength(0);
});

const entry = (version: number, enabled = true) => ({
  previousVersion: version - 1,
  version,
  enabled,
  actorUserId: "admin-1",
  approvedByUserId: "admin-1",
  approvedAt: "2026-10-14T00:00:00.000Z",
});

test("PET history is scoped, newest-first, paginated, refreshable, and read-only", async ({
  page,
}) => {
  const state = await fixture(page);
  state.setHistory([entry(3), entry(2, false), entry(1)]);
  await open(page);
  const log = page.getByRole("region", { name: "PET change log" });
  await expect(log.locator("li")).toHaveCount(2);
  await expect(log.locator("li").first()).toContainText("Version 3 · Enabled");
  await expect(log.locator("li").nth(1)).toContainText("Version 2 · Disabled");
  await expect(log.getByText("Approved by admin-1").first()).toBeVisible();
  await log.getByRole("button", { name: "Load more" }).click();
  await expect(log.locator("li")).toHaveCount(3);
  await expect(log.locator("li").last()).toContainText("Version 1 · Enabled");
  expect(state.historyRequests.map((raw) => new URL(raw).pathname)).toEqual([
    "/api/v1/settings/pet-capability/HITECH/history",
    "/api/v1/settings/pet-capability/HITECH/history/2",
  ]);
  expect([
    ...new URL(state.historyRequests[1]!).searchParams.entries(),
  ]).toEqual([
    ["orgId", scope.orgId],
    ["clusterId", scope.clusterId],
  ]);
  expect(state.writes).toHaveLength(0);
  state.setHistory([]);
  await log.getByRole("button", { name: "Refresh PET change log" }).click();
  await expect(
    log.getByText("No approved PET changes for this unit."),
  ).toBeVisible();
  await expect(log.locator("li")).toHaveCount(0);
});

test("PET history handles forbidden, unavailable and expired session without stale rows", async ({
  page,
}) => {
  const state = await fixture(page);
  state.setHistory([entry(1)]);
  await open(page);
  const log = page.getByRole("region", { name: "PET change log" });
  await expect(log.locator("li")).toHaveCount(1);
  state.setHistory([entry(1)], 403);
  await log.getByRole("button", { name: "Refresh PET change log" }).click();
  await expect(
    log.getByText("PET change log not authorized for this unit."),
  ).toBeVisible();
  await expect(log.locator("li")).toHaveCount(0);
  state.setHistory([entry(1)], 503);
  await log.getByRole("button", { name: "Refresh PET change log" }).click();
  await expect(
    log.getByText("PET change log unavailable. No history shown."),
  ).toBeVisible();
  state.expire();
  await log.getByRole("button", { name: "Refresh PET change log" }).click();
  await expect(page.locator(".auth-page")).toBeVisible();
});

test("PET history resets on scope change and refreshes after confirmed approval", async ({
  page,
}) => {
  const state = await fixture(page);
  state.setHistory([entry(1)]);
  await open(page);
  const log = page.getByRole("region", { name: "PET change log" });
  await expect(log.locator("li")).toHaveCount(1);
  state.setHistory([]);
  await page.goto("/?cluster=south&unit=KOCHI&view=settings");
  await expect(
    log.getByText("No approved PET changes for this unit."),
  ).toBeVisible();
  expect(new URL(state.historyRequests.at(-1)!).pathname).toBe(
    "/api/v1/settings/pet-capability/KOCHI/history",
  );
  const editor = page.getByRole("region", { name: "PET capability" });
  await editor
    .getByRole("combobox", { name: "PET setting" })
    .selectOption("disabled");
  await editor.getByRole("button", { name: "Approve & save PET" }).click();
  await expect(log.locator("li")).toHaveCount(1);
  await expect(log.locator("li").first()).toContainText("Version 1 · Disabled");
});
