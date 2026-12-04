import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["**/node_modules/**", "**/dist/**", "infra/cdk/**"],
    globals: false,
    include: ["**/*.test.ts", "**/*.test.tsx"],
    setupFiles: ["./apps/api/test/setup-reported-rules.ts"],
  },
});
