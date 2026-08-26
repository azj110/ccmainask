import { defineConfig } from "@playwright/test";

const webServerCommand =
  process.platform === "win32"
    ? "cmd /c npm --workspace apps/web run preview:e2e"
    : "npm --workspace apps/web run preview:e2e";

export default defineConfig({
  testDir: "./tests/e2e",
  use: {
    baseURL: "http://127.0.0.1:4183",
    browserName: "chromium",
    headless: true,
  },
  webServer: {
    command: webServerCommand,
    port: 4183,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
