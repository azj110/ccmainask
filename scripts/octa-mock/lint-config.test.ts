import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();
const messages = async (filePath: string, source: string) =>
  (await eslint.lintText(source, { filePath }))[0].messages;

describe("OCTA lint runtime boundaries", () => {
  it("accepts classic browser APIs and traced exports, not unknown names or Node APIs", async () => {
    const file = "apps/web/public/octa/octa-app.js";
    expect(
      await messages(
        file,
        "document.title = String(Chart.version); OCTARules.evaluate({}); OCTA_RENDER.refetch(); MATRIX_KPIS.forEach(console.log);",
      ),
    ).toEqual([]);
    expect(
      (await messages(file, "unknownOctaName(); require('fs');")).filter(
        (m) => m.ruleId === "no-undef",
      ),
    ).toHaveLength(2);
    expect(
      (await messages(file, "Chart = {};")).some(
        (m) => m.ruleId === "no-global-assign",
      ),
    ).toBe(true);
  });

  it("accepts CommonJS only in the harness and guarded rules bridge", async () => {
    expect(
      await messages(
        "scripts/octa-mock/core-safety-check.cjs",
        "const fs = require('node:fs'); console.log(fs, __dirname, process.pid);",
      ),
    ).toEqual([]);
    expect(
      (
        await messages(
          "scripts/octa-mock/core-safety-check.cjs",
          "document.title = 'no browser here';",
        )
      ).some((m) => m.ruleId === "no-undef"),
    ).toBe(true);
    expect(
      await messages(
        "apps/web/public/octa/octa-rules.js",
        "if (typeof module !== 'undefined') module.exports = require('node:fs');",
      ),
    ).toEqual([]);
  });

  it("permits traced browser test substitutions, not arbitrary globals", async () => {
    const file = "scripts/octa-mock/quoted-name-check.cjs";
    expect(
      await messages(
        file,
        "allDeptsOpp = () => []; ADVISED_SERVICES = []; DB.pipeline = {}; document.title = ''; go('pipeline');",
      ),
    ).toEqual([]);
    expect(
      (await messages(file, "DB = {}; unknownOctaName();")).map(
        (m) => m.ruleId,
      ),
    ).toEqual(expect.arrayContaining(["no-global-assign", "no-undef"]));
  });

  it("keeps substantive rules and all owned public JS inside lint scope", async () => {
    for (const file of [
      "apps/web/public/octa/octa-app.js",
      "apps/web/public/octa/octa-rules.js",
      "apps/web/public/octa/runtime.js",
      "apps/web/public/owned.js",
    ]) {
      expect(await eslint.isPathIgnored(file)).toBe(false);
      const rules = (
        await messages(
          file,
          "const unused = 1; console.log([, 1]); try { unknownOctaName(); } catch (e) { throw e; }",
        )
      ).map((m) => m.ruleId);
      expect(rules).toEqual(
        expect.arrayContaining([
          "@typescript-eslint/no-unused-vars",
          "no-sparse-arrays",
          "no-useless-catch",
          "no-undef",
        ]),
      );
    }
  });
});
