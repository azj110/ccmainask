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

  // Excel would not open these files: found by opening real output in Excel.
  it.each([32764, 32765, 32766, 32767])(
    "never cuts an XML entity at the cell limit, with %i characters before it",
    (length) => {
      const { raw, rows } = readSheet(
        buildXlsx({
          sheetName: "Synthetic",
          meta: [],
          columns: ["Remarks"],
          rows: [["y".repeat(length) + "&&&&&&&&"]],
        }),
      );
      expect(raw).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
      expect(String(rows.at(-1)![0]).length).toBe(32767);
    },
  );

  it("does not leave half of a surrogate pair at the cell limit", () => {
    const { rows } = readSheet(
      buildXlsx({
        sheetName: "Synthetic",
        meta: [],
        columns: ["Remarks"],
        rows: [["y".repeat(32766) + "\u{1F600}"]],
      }),
    );
    expect(String(rows.at(-1)![0])).toBe("y".repeat(32766));
  });

  it.each([
    ["'Synthetic report'", "Synthetic report"],
    ["''", "Export"],
    ["\u0001", "Export"],
    ["x".repeat(30) + "' y", "x".repeat(30)],
    ["Synth & co", "Synth &amp; co"],
  ])("makes %j a sheet name Excel accepts", (given, expected) => {
    const workbook = unzip(
      buildXlsx({ sheetName: given, meta: [], columns: ["A"], rows: [] }),
    )
      .get("xl/workbook.xml")!
      .toString();
    expect(workbook).toContain(`<sheet name="${expected}"`);
  });

  it("keeps a literal _xHHHH_ from being decoded by Excel", () => {
    const { raw } = readSheet(build([["code _x0041_ and _x_ here", 1]]));
    expect(raw).toContain("code _x005F_x0041_ and _x_ here");
  });

  const typed = (columns: string[], row: (string | number | null)[]) => {
    const { raw, rows } = readSheet(
      buildXlsx({ sheetName: "Synthetic", meta: [], columns, rows: [row] }),
    );
    const styles = [...raw.matchAll(/<c r="[A-Z]+2"( s="(\d+)")?/g)].map(
      (match) => Number(match[2] ?? 0),
    );
    return { values: rows.at(-1)!, styles };
  };

  it("stores a date column as a real date", () => {
    expect(
      typed(
        ["Date", "Last activity date", "Remarks"],
        ["2026-06-02", "2024-02-29", "2026-06-02"],
      ),
    ).toEqual({ values: [46175, 45351, "2026-06-02"], styles: [2, 2, 0] });
  });

  it("leaves anything that is not a calendar date as text", () => {
    const { values } = typed(
      ["Date", "Date", "Date"],
      ["2026-02-30", "02/06/2026", "Pending"],
    );
    expect(values).toEqual(["2026-02-30", "02/06/2026", "Pending"]);
  });

  it("stores pg NUMERIC text in an amount column as a number, and keeps identifiers as text", () => {
    expect(
      typed(["Estimate amount", "Lead age", "UHID"], ["125000.00", "12", "007"])
        .values,
    ).toEqual([125000, 12, "007"]);
    expect(typed(["Estimate amount"], ["Not given"]).values).toEqual([
      "Not given",
    ]);
  });

  it("groups quantities in lakhs and crores, but not years or small values", () => {
    expect(
      typed(
        ["Amount", "Amount", "Amount", "Amount", "Amount", "Year"],
        [1234567, 1234567.5, -250000, -1234.5, 999, 2026],
      ).styles,
    ).toEqual([3, 5, 4, 6, 0, 0]);
    const styles = unzip(build([])).get("xl/styles.xml")!.toString();
    expect(styles).toContain('formatCode="dd/mm/yyyy"');
    expect(styles).toContain(
      'formatCode="[&gt;=10000000]##\\,##\\,##\\,##0;[&gt;=100000]##\\,##\\,##0;##,##0"',
    );
    expect(styles).toContain('<cellXfs count="7">');
  });

  it("declares the workbook view its sheet refers to", () => {
    expect(unzip(build([])).get("xl/workbook.xml")!.toString()).toContain(
      "<bookViews><workbookView/></bookViews>",
    );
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
