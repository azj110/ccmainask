import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: [
    "default-page.spec.ts",
    "stage-url.spec.ts",
    "rest-bridge.spec.ts",
  ],
  workers: 1,
  use: { browserName: "chromium", headless: true },
});
