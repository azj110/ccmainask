import { expect, test } from "@playwright/test";

test("exact-unit OPP status distinguishes unset, approved empty, and opaque IDs without writes", async ({
  page,
}) => {
  const south = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
  const north = { ...south, clusterId: "north" };
  let mode: "unset" | "empty" | "configured" | "unavailable" | "expired" =
    "unset";
  let hold = false;
  let release: (() => void) | undefined;
  const requests: Array<{ method: string; url: string }> = [];
  await page.route("**/api/v1/settings/opp-services/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push({
      method: route.request().method(),
      url: route.request().url(),
    });
    if (hold && url.searchParams.get("clusterId") === "south") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const scope = {
      orgId: url.searchParams.get("orgId"),
      clusterId: url.searchParams.get("clusterId"),
      unitId: "HITECH",
    };
    await route.fulfill(
      mode === "expired"
        ? { status: 401, json: { error: "unauthenticated" } }
        : mode === "unavailable"
          ? { status: 503, json: { error: "service_unavailable" } }
          : {
              status: 200,
              json: {
                scope,
                ...(mode === "unset"
                  ? { source: "unset", version: 0 }
                  : {
                      source: "configured",
                      serviceIds:
                        mode === "empty"
                          ? []
                          : scope.clusterId === "north"
                            ? ["OPP:NORTH"]
                            : ["OPP.CONSULT", "OPP:LAB"],
                      version: 2,
                      approvedByUserId: "admin-1",
                      approvedAt: "2026-10-14T00:00:00.000Z",
                    }),
              },
            },
    );
  });
  await page.route("**/api/v1/settings/service-window/**", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.route("**/api/v1/settings/pet-capability/**", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.route("http://127.0.0.1:4184/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body></body></html>",
    }),
  );
  await page.goto("http://127.0.0.1:4184/");
  await page.evaluate(async () => {
    const {
      React,
      createRoot,
      flushSync,
      SettingsSurface,
      createDefaultShellState,
    } = await import("/src/e2e-component-harness.ts");
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    const root = createRoot(host);
    const state = {
      ...createDefaultShellState(new Date("2026-10-14T00:00:00Z")),
      scopeLevel: "unit",
      cluster: "south",
      unit: "HITECH",
      view: "settings",
    };
    const render = (scope: {
      orgId: string;
      clusterId: string;
      unitId: string;
    }) =>
      flushSync(() =>
        root.render(
          React.createElement(SettingsSurface, {
            state: { ...state, cluster: scope.clusterId },
            serviceWindowScope: scope,
            onSessionExpired: () => {
              (window as unknown as { oppExpired: boolean }).oppExpired = true;
            },
          }),
        ),
      );
    render({ orgId: "aster-india", clusterId: "south", unitId: "HITECH" });
    Object.assign(window, { switchOppScope: render, oppExpired: false });
  });
  const region = page.getByRole("region", { name: "OPP service list" });
  await expect(region.getByText("Not approved for this unit.")).toBeVisible();
  mode = "empty";
  await region
    .getByRole("button", { name: "Refresh OPP service list" })
    .click();
  await expect(
    region.getByText("Approved empty list for this unit."),
  ).toBeVisible();
  await expect(region.getByText(/Approved version 2 by admin-1/)).toBeVisible();
  mode = "configured";
  await region
    .getByRole("button", { name: "Refresh OPP service list" })
    .click();
  await expect(region.getByText("OPP.CONSULT")).toBeVisible();
  await expect(region.getByText("OPP:LAB")).toBeVisible();
  expect(await region.getByRole("listitem").count()).toBe(2);
  expect(await region.getByRole("button").allTextContents()).toEqual([
    "Refresh OPP service list",
  ]);

  mode = "unavailable";
  await region
    .getByRole("button", { name: "Refresh OPP service list" })
    .click();
  await expect(region.getByText("OPP.CONSULT")).toHaveCount(0);
  await expect(
    region.getByText("OPP service list unavailable. No approved value shown."),
  ).toBeVisible();
  mode = "configured";
  hold = true;
  await region
    .getByRole("button", { name: "Refresh OPP service list" })
    .click();
  await expect(region.getByText("Loading OPP service list")).toBeVisible();
  await expect.poll(() => Boolean(release)).toBe(true);
  const current = north;
  await page.evaluate(
    (scope) =>
      (
        window as unknown as { switchOppScope: (scope: typeof north) => void }
      ).switchOppScope(scope),
    current,
  );
  await expect(region.getByText("OPP:NORTH")).toBeVisible();
  release!();
  await expect(region.getByText("OPP.CONSULT")).toHaveCount(0);
  await expect(region.getByText("OPP:NORTH")).toHaveCount(1);
  expect(
    requests.some(
      ({ url }) => new URL(url).searchParams.get("clusterId") === "north",
    ),
  ).toBe(true);
  expect(requests.every(({ method }) => method === "GET")).toBe(true);
  mode = "expired";
  await region
    .getByRole("button", { name: "Refresh OPP service list" })
    .click();
  await expect(region.getByText("OPP.CONSULT")).toHaveCount(0);
  await expect(
    region.getByText("Session expired. Sign in again."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { oppExpired: boolean }).oppExpired,
    ),
  ).toBe(true);
});
