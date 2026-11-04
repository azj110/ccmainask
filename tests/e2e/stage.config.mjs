import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: ["stage-url.spec.ts", "rest-bridge.spec.ts"],
  workers: 1,
  use: { browserName: "chromium", headless: true },
});
