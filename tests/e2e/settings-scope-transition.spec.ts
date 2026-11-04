import { expect, test } from "@playwright/test";

test("a unit switch never renders the prior unit's threshold draft", async ({
  page,
}) => {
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
    root.render(
      React.createElement(SettingsSurface, { state, serviceWindowScope: null }),
    );
    Object.assign(window, {
      switchSettingsScope() {
        flushSync(() =>
          root.render(
            React.createElement(SettingsSurface, {
              state: { ...state, unit: "KOCHI" },
              serviceWindowScope: null,
            }),
          ),
        );
        return (host.querySelector('input[type="text"]') as HTMLInputElement)
          .value;
      },
    });
  });
  const threshold = page.locator('input[type="text"]').first();
  await threshold.fill("83");
  await expect(threshold).toHaveValue("83");
  const firstValueAfterSwitch = await page.evaluate(() =>
    (
      window as unknown as { switchSettingsScope(): string }
    ).switchSettingsScope(),
  );
  expect(firstValueAfterSwitch).toBe("");
});
