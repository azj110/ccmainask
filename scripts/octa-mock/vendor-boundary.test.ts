import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { ESLint } from "eslint";
import { getFileInfo } from "prettier";
import { expect, it } from "vitest";

const vendor = "apps/web/public/octa/chart.js";
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

it("pins the unmodified upstream UMD payload, distributed MIT license and runtime version", () => {
  const bytes = readFileSync(vendor);
  const prefix =
    Buffer.from(`/* Chart.js v4.4.1 inlined for offline/sandboxed use */
`);
  expect(bytes.subarray(0, prefix.length).equals(prefix)).toBe(true);
  expect(bytes.at(-1)).toBe(10);
  expect(hash(bytes)).toBe(
    "ca8b2dea40c2dadcb94e1734e475be2ee4cb3eb81161b2c7acd169b758724b52",
  );
  expect(hash(bytes.subarray(prefix.length, -1))).toBe(
    "74401d738dd3e03ee5dfb3b6841210fe2c4ead8a960c4011ca4ba0b78a9fd8f3",
  );
  expect(hash(readFileSync("apps/web/public/octa/chart.LICENSE.txt"))).toBe(
    "5a0877ad6d818529be4f33009d0942cdf7e2ed7656156f4aba7308459a546030",
  );
  const context = createContext({});
  runInContext(bytes.toString("utf8"), context);
  expect(context.Chart.version).toBe("4.4.1");
});

it("excludes only the pinned vendor from lint and format, never owned or future public scripts", async () => {
  const eslint = new ESLint();
  for (const file of [
    vendor,
    "apps/web/public/octa/octa-app.js",
    "apps/web/public/octa/octa-rules.js",
    "apps/web/public/octa/runtime.js",
    "apps/web/public/owned.js",
    "apps/web/public/octa/chart-new.js",
    "apps/web/public/octa/nested/chart.js",
  ]) {
    expect(await eslint.isPathIgnored(file)).toBe(file === vendor);
    expect(
      (await getFileInfo(file, { ignorePath: ".prettierignore" })).ignored,
    ).toBe(file === vendor);
  }
});
