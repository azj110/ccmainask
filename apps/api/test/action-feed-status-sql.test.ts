import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { feedStatusBlock } from "../../../data/cc_ai/feed-status-sql.js";

const root = join(__dirname, "..", "..", "..");
const read = (f: string) =>
  readFileSync(join(root, "data", "cc_ai", f), "utf8");

describe("feed_status SQL (US-0.4), generated, never applied", () => {
  const block = feedStatusBlock();

  it("fills the floor % per feed from the settings defaults, and refuses a bad one", () => {
    expect(block).toContain(
      "CASE g.feed WHEN 'opd' THEN 50 WHEN 'admission' THEN 50 WHEN 'advice' THEN 50 WHEN 'crm' THEN 50 END",
    );
    expect(
      feedStatusBlock({ opd: 60, admission: 40, advice: 50, crm: 25 }),
    ).toContain(
      "WHEN 'opd' THEN 60 WHEN 'admission' THEN 40 WHEN 'advice' THEN 50 WHEN 'crm' THEN 25",
    );
    expect(() =>
      feedStatusBlock({ opd: 150, admission: 50, advice: 50, crm: 50 }),
    ).toThrow();
    expect(block).not.toContain("{{");
  });

  it("lists every unit x day x feed so a feed with no rows is a 0, from the D-1 _next tables", () => {
    expect(block).toMatch(
      /FROM cc_ai\.unit_map um CROSS JOIN cal c CROSS JOIN feeds f/,
    );
    expect(block).toContain("COALESCE(k.row_count, 0)");
    for (const t of [
      "opd_visit_next",
      "admission_next",
      "advice_next",
      "octa_ticket_next",
    ])
      expect(block).toContain(`cc_ai.${t}`);
    expect(block).toContain("'opd'");
    expect(block).toContain("'crm'");
    // Same weekday over the 4 weeks before, and IST days.
    expect(block).toContain(
      "g.cal_day - 7, g.cal_day - 14, g.cal_day - 21, g.cal_day - 28",
    );
    expect(block).toContain("CONVERT_TIMEZONE('Asia/Kolkata', GETDATE())");
    expect(block).toContain(
      "WHERE g.cal_day >= (SELECT d - 14 FROM ist_today)",
    );
  });

  it("follows the Redshift procedure rules: no cursor, no month alias, no alias equal to a variable", () => {
    const sql = block.replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bFOR\b|\bLOOP\b|\bCURSOR\b|\bEXECUTE\b/i);
    expect(sql).not.toMatch(/\bAS\s+month\b/i);
    expect(sql).not.toMatch(/\)\s*month\b/i);
    const daily = read("03-daily.sql");
    const declared = [
      ...daily.matchAll(/^\s+(\w+)\s+(RECORD|VARCHAR|INTEGER)/gm),
    ].map((m) => m[1]!);
    expect(declared.length).toBeGreaterThan(0);
    const aliases = [...sql.matchAll(/\b(?:FROM|JOIN)\s+[\w.]+\s+(\w+)/gi)].map(
      (m) => m[1]!.toLowerCase(),
    );
    const ctes = [...sql.matchAll(/(\w+)\s+AS\s+\(/gi)].map((m) =>
      m[1]!.toLowerCase(),
    );
    for (const v of declared) {
      expect(aliases).not.toContain(v.toLowerCase());
      expect(ctes).not.toContain(v.toLowerCase());
    }
  });

  it("selects counts only: no patient column", () => {
    expect(block.replace(/--.*$/gm, "")).not.toMatch(
      /uhid|patient|phone|name\b/i,
    );
  });

  it("is wired into refresh_daily the way the generator does it: block, swap, masked copy", () => {
    const daily = read("03-daily.sql");
    expect(daily).toContain(block);
    expect(daily).toContain(
      "CREATE TABLE IF NOT EXISTS cc_ai.feed_status (placeholder SMALLINT);",
    );
    expect(daily).toContain(
      "ALTER TABLE cc_ai.feed_status_next RENAME TO feed_status;",
    );
    expect(daily).toContain(
      "GRANT SELECT ON cc_ai.feed_status TO GROUP cc_ai_readers;",
    );
    expect(daily).toMatch(/table_name IN \([^)]*'feed_status'\)/);
    // Built after every _next table it reads, before the swap renames them.
    const at = daily.indexOf("CREATE TABLE cc_ai.feed_status_next");
    expect(at).toBeGreaterThan(
      daily.indexOf("CREATE TABLE cc_ai.octa_ticket_next"),
    );
    expect(at).toBeGreaterThan(daily.indexOf("CREATE TABLE cc_ai.advice_next"));
    expect(at).toBeLessThan(
      daily.indexOf("ALTER TABLE cc_ai.opd_visit_next RENAME TO opd_visit;"),
    );
    // Exactly one open cursor in the whole procedure (the masked-copy loop).
    expect(daily.match(/FOR \w+ IN SELECT/g)).toHaveLength(1);
  });

  it("the generator reproduces 03-daily.sql byte for byte (the committed file is generated)", () => {
    const before = read("03-daily.sql");
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules", "tsx", "dist", "cli.mjs"),
        join(root, "data", "cc_ai", "build-sql.ts"),
      ],
      {
        cwd: root,
        stdio: "pipe",
      },
    );
    expect(read("03-daily.sql")).toBe(before);
  }, 120_000); // spawns the generator; slow when the whole suite runs in parallel

  it("ships an undo that drops only the feed tables, after the procedure is restored", () => {
    const undo = read("feed_status.undo.sql");
    const statements = undo
      .replace(/--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toEqual([
      "DROP TABLE IF EXISTS cc_ai.feed_status_next",
      "DROP TABLE IF EXISTS cc_ai.feed_status_old",
      "DROP TABLE IF EXISTS cc_ai.feed_status",
      "DROP TABLE IF EXISTS cc_ai_m.feed_status_next",
      "DROP TABLE IF EXISTS cc_ai_m.feed_status",
    ]);
    expect(undo).toContain("CREATE OR REPLACE PROCEDURE cc_ai.refresh_daily()");
  });
});
