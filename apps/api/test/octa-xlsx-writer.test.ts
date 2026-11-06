import { describe, expect, it } from "vitest";
import { buildXlsx, neutralizeFormula } from "../src/octa/platform/xlsx.js";
import { readSheet, unzip } from "./xlsx-reader.js";

const build = (rows: (string | number | null)[][]) =>
  buildXlsx({
    sheetName: "Synthetic",
    meta: ["Unit: Synthetic"],
    columns: ["A", "B"],
    rows,
  });

describe("native xlsx writer", () => {
  it("produces a valid package with the required parts and verified CRCs", () => {
    const parts = unzip(build([["x", 1]]));
    for (const part of [
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/worksheets/sheet1.xml",
      "xl/styles.xml",
    ])
      expect(parts.has(part), part).toBe(true);
    expect(parts.get("[Content_Types].xml")!.toString()).toContain(
      "spreadsheetml.sheet.main+xml",
    );
  });

  it("writes meta rows, a spacer, the column header row, then typed data", () => {
    const { rows, raw } = readSheet(
      build([
        ["x", 1.5],
        [null, 2],
      ]),
    );
    expect(rows).toEqual([
      ["Unit: Synthetic"],
      [],
      ["A", "B"],
      ["x", 1.5],
      [null, 2],
    ]);
    expect(raw).toContain('<autoFilter ref="A3:B5"');
    expect(raw).toContain('ySplit="3"');
  });

  it.each([
    ["=1+1"],
    ["+1"],
    ["-1"],
    ["@SUM(A1)"],
    [" \u0000=1"],
    ["\tplain"],
    ["\r=1"],
    ["＝1"],
    ["＋1"],
    ["－1"],
    ["＠SUM(1)"],
  ])("neutralizes formula prefix %j and never emits a formula", (value) => {
    const { rows, raw } = readSheet(build([[value, value]]));
    expect(String(rows[3]![0]).startsWith("'")).toBe(true);
    expect(raw).not.toMatch(/<f[ >]/);
    expect(raw).toMatch(/t="inlineStr"/);
  });

  it("keeps a numeric identifier-like string as text, and negative numbers numeric", () => {
    const { rows } = readSheet(build([["007", -3]]));
    expect(rows[3]).toEqual(["007", -3]);
  });

  it("leaves ordinary text unchanged", () => {
    expect(neutralizeFormula("Synthetic = name")).toBe("Synthetic = name");
  });

  it("escapes XML, drops illegal control characters and lone surrogates", () => {
    const { rows, raw } = readSheet(
      build([['<a href="x">&\'</a>\u0001\uD800￿', "ok"]]),
    );
    expect(rows[3]![0]).toBe('<a href="x">&\'</a>');
    expect(raw).not.toContain("<a href");
  });

  it("caps text at the Excel cell limit and sanitizes the sheet name", () => {
    const buffer = buildXlsx({
      sheetName: "a/b\\c?d*e[f]g:h" + "x".repeat(50),
      meta: [],
      columns: ["A"],
      rows: [["y".repeat(40000)]],
    });
    expect(String(readSheet(buffer).rows.at(-1)![0]).length).toBe(32767);
    const workbook = unzip(buffer).get("xl/workbook.xml")!.toString();
    const name = /<sheet name="([^"]+)"/.exec(workbook)![1]!;
    expect(name.length).toBeLessThanOrEqual(31);
    expect(name).not.toMatch(/[/\\?*[\]:]/);
  });

  it("refuses non-finite numbers rather than writing a corrupt cell", () => {
    expect(() => build([[Number.NaN, 1]])).toThrow();
  });

  it("stays small for the 10,000 row ceiling", () => {
    const rows = Array.from({ length: 10000 }, (_, i) => [
      `Synthetic Doctor ${i} with a reasonably long department label`,
      i,
    ]);
    const buffer = build(rows);
    expect(buffer.length).toBeLessThan(4_000_000);
    expect(readSheet(buffer).rows).toHaveLength(10003);
  });
});
