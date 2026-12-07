/**
 * The masking SQL in data/cc_demo, read as text (nothing is run): the undo covers every file, the
 * demo user gets nothing outside cc_demo, the spec's defaults are the parameters' defaults, no seed
 * is written down, every table the demo server knows is built, and no real term from the code's
 * catalogue appears.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { realTermsFromCode } from "../../../apps/api/src/demo/install.js";
import { DEMO_TABLES, termMatcher } from "../../../apps/api/src/demo/text.js";

const dir = new URL("../../../data/cc_demo/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
const FILES = ["01-key.sql", "02-build.sql", "03-access.sql"];
const sql = Object.fromEntries(FILES.map((f) => [f, read(f)]));
const undo = read("99-undo.sql");
const code = (s: string) => s.replace(/--.*$/gm, "");

describe("data/cc_demo SQL", () => {
  it("has an undo line for every file and drops everything it creates", () => {
    for (const f of FILES) expect(undo).toContain(`-- undoes: ${f}`);
    expect(undo).toMatch(/DROP SCHEMA IF EXISTS cc_demo CASCADE/);
    expect(undo).toMatch(/DROP SCHEMA IF EXISTS cc_demo_key CASCADE/);
    expect(undo).toMatch(/DROP USER IF EXISTS cc_demo_reader/);
  });

  it("grants the demo user cc_demo only, and nothing on the key", () => {
    const all = FILES.map((f) => code(sql[f]!)).join("\n");
    const grants = all.match(/^\s*GRANT[^;]*;/gim) ?? [];
    expect(grants.length).toBeGreaterThan(0);
    for (const g of grants) expect(g).toMatch(/SCHEMA cc_demo TO/);
    expect(all).not.toMatch(/GRANT[^;]*cc_demo_key/i);
    expect(code(sql["03-access.sql"]!)).toMatch(/PASSWORD DISABLE/);
  });

  it("keeps the spec's defaults as parameters and writes no seed", () => {
    const key = code(sql["01-key.sql"]!);
    for (const d of [
      /share_min .*DEFAULT 0\.70/,
      /share_max .*DEFAULT 0\.90/,
      /factor_min .*DEFAULT 0\.85/,
      /factor_max .*DEFAULT 1\.15/,
      /units_left_out .*DEFAULT 3/,
      /offset_weeks_min .*DEFAULT 4/,
      /offset_weeks_max .*DEFAULT 26/,
    ])
      expect(key).toMatch(d);
    expect(key).toMatch(/RANDOM\(\)/);
    expect(key).not.toMatch(
      /INSERT INTO cc_demo_key\.params\s*\(seed\)\s*VALUES/i,
    );
  });

  it("builds every table the demo server reads", () => {
    for (const t of DEMO_TABLES)
      expect(sql["02-build.sql"]).toMatch(
        new RegExp(`CREATE TABLE cc_demo\\.${t}\\b`),
      );
  });

  it("names no real term from the code's catalogue", () => {
    const hits = termMatcher(realTermsFromCode());
    for (const f of [...FILES, "99-undo.sql", "README.md"])
      expect(hits(read(f)), f).toEqual([]);
  });
});
