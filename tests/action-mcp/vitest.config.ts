import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** `npm run test:action-mcp`: every Action MCP test, on synthetic data only. */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    globals: false,
    include: [
      "tests/action-mcp/**/*.test.ts",
      "scripts/action-mcp/**/*.test.ts",
      "apps/api/src/action/**/*.test.ts",
      "apps/api/test/action/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/dist/**"],
    setupFiles: ["./apps/api/test/setup-reported-rules.ts"],
  },
});
