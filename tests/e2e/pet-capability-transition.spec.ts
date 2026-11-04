import { expect, test } from "@playwright/test";

test("PET revocation moves selection and focus without restoring a stale PET tab", async ({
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
    const { React, createRoot, ConversionSurface, createDefaultShellState } =
      await import("/src/e2e-component-harness.ts");
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    const root = createRoot(host);
    const state = {
      ...createDefaultShellState(new Date("2026-10-14T00:00:00Z")),
      view: "conversion",
    };
    Object.assign(window, {
      renderPetCapability(enabled: boolean) {
        root.render(
          React.createElement(ConversionSurface, {
            state,
            petEnabled: enabled,
          }),
        );
      },
    });
  });
  const render = async (enabled: boolean) =>
    page.evaluate((value) => {
      (
        window as unknown as { renderPetCapability(enabled: boolean): void }
      ).renderPetCapability(value);
    }, enabled);
  await render(true);
  const pet = page.getByRole("tab", { name: "Conversion - PET-CT" });
  const admission = page.getByRole("tab", { name: "Conversion - Admission" });
  await pet.click();
  await expect(pet).toHaveAttribute("aria-selected", "true");
  await pet.focus();
  await render(false);
  await expect(pet).toHaveCount(0);
  await expect(admission).toHaveAttribute("aria-selected", "true");
  await expect(admission).toBeFocused();
  await render(true);
  await expect(admission).toHaveAttribute("aria-selected", "true");
  await expect(pet).toHaveAttribute("aria-selected", "false");
  await pet.focus();
  await expect(pet).toBeFocused();
  await render(false);
  await expect(pet).toHaveCount(0);
  await expect(admission).toHaveAttribute("aria-selected", "true");
  await expect(admission).toBeFocused();
});

test("Advised PET revocation repairs focus and clears stale selection", async ({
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
    const { React, createRoot, AdvisedSurface, createDefaultShellState } =
      await import("/src/e2e-component-harness.ts");
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    const root = createRoot(host);
    const state = {
      ...createDefaultShellState(new Date("2026-10-14T00:00:00Z")),
      view: "advised",
    };
    Object.assign(window, {
      renderAdvisedPet(enabled: boolean) {
        root.render(
          React.createElement(AdvisedSurface, { state, petEnabled: enabled }),
        );
      },
    });
  });
  const render = async (enabled: boolean) =>
    page.evaluate((value) => {
      (
        window as unknown as { renderAdvisedPet(enabled: boolean): void }
      ).renderAdvisedPet(value);
    }, enabled);
  await render(true);
  const pet = page.getByRole("button", { name: "OP to PET-CT" });
  const opip = page.getByRole("button", { name: "OP to IP", exact: true });
  await pet.click();
  await expect(pet).toHaveAttribute("aria-pressed", "true");
  await render(false);
  await expect(pet).toHaveCount(0);
  await expect(opip).toHaveAttribute("aria-pressed", "true");
  await expect(opip).toBeFocused();
  await render(true);
  await expect(pet).toHaveAttribute("aria-pressed", "false");
  await pet.focus();
  await render(false);
  await expect(opip).toBeFocused();
});
