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
      // Byte-pinned upstream UMD, not application code; see docs/third-party/chartjs.md.
      "apps/web/public/octa/chart.js",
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
    // Classic scripts loaded by v21.html and the runtime's app loader.
    files: [
      "apps/web/public/octa/{octa-app,octa-rules,runtime,ask}.js",
      "apps/web/public/octa/wa-*.js",
    ],
    languageOptions: {
      sourceType: "script",
      globals: globals.browser,
    },
  },
  {
    files: ["apps/web/public/octa/octa-app.js"],
    languageOptions: {
      // Chart UMD, rules root export, runtime/app renderer, own getter.
      globals: {
        Chart: "readonly",
        OCTARules: "readonly",
        OCTA_RENDER: "readonly",
        MATRIX_KPIS: "readonly",
      },
    },
  },
  {
    files: ["apps/web/public/octa/runtime.js"],
    languageOptions: { globals: { OCTA_RENDER: "readonly" } },
  },
  {
    // The rules' guarded CommonJS export/CLI is also exercised in Node VMs.
    files: ["apps/web/public/octa/octa-rules.js"],
    languageOptions: {
      globals: { module: "readonly", require: "readonly", process: "readonly" },
    },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    files: ["scripts/octa-mock/*.cjs"],
    languageOptions: { sourceType: "commonjs", globals: globals.node },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // Browser globals occur inside Playwright evaluate/waitForFunction callbacks.
    files: ["scripts/octa-mock/{browser-check,quoted-name-check}.cjs"],
    languageOptions: {
      globals: { ...globals.browser, OCTA_RENDER: "readonly", go: "readonly" },
    },
  },
  {
    files: ["scripts/octa-mock/browser-check.cjs"],
    languageOptions: { globals: { OCTA: "readonly" } },
  },
  {
    files: ["scripts/octa-mock/quoted-name-check.cjs"],
    languageOptions: {
      // Declarations live in octa-app.js; only replaced bindings are writable.
      globals: {
        allDeptsOpp: "writable",
        deptNonComplianceDoctors: "writable",
        oppRows: "writable",
        ADVISED_SERVICES: "writable",
        openPipeDetail: "writable",
        LOSTLEAD_ROWS: "writable",
        DB: "readonly",
        ADVISED_DETAIL: "readonly",
        METRIC_OWNERS: "readonly",
        openOwnerModal: "readonly",
        renderAllDeptsModal: "readonly",
        renderCapGapBody: "readonly",
        fillAdvDeptTable: "readonly",
        renderLostModal: "readonly",
        renderAdvised: "readonly",
        octaStoreCache: "readonly",
        refreshConvTemplateSel: "readonly",
        renderPipeline: "readonly",
        STATUS_BANDS: "readonly",
        DIAG_CFG: "readonly",
        EXC_STATE: "readonly",
        renderSettings: "readonly",
        tableHTML: "readonly",
        mono: "readonly",
      },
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
