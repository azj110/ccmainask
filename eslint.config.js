import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      "**/dist/**",
      "**/dist-ts/**",
      "**/coverage/**",
      "infra/cdk/cdk.out/**",
      "node_modules/**",
    ],
  },
  {
    files: [
      "scripts/**/*.test.ts",
      "tests/**/*.ts",
      "apps/**/test/**/*.ts",
      "packages/**/test/**/*.ts",
    ],
    languageOptions: {
      parserOptions: { projectService: false },
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ["apps/**/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { projectService: true },
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: ["**/*.mjs", "vitest.config.ts"],
    languageOptions: {
      parserOptions: { projectService: false },
      globals: { ...globals.node },
    },
  },
);
