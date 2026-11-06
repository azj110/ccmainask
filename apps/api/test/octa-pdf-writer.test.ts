import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildPdf } from "../src/octa/platform/pdf.js";

type Parsed = { pages: number; text: string; raw: string };

/** Test-only PDF check: xref offsets must hit their objects; streams must inflate. */
function parse(pdf: Buffer): Parsed {
  const raw = pdf.toString("latin1");
  expect(raw.startsWith("%PDF-1.4")).toBe(true);
  expect(raw.trimEnd().endsWith("%%EOF")).toBe(true);
  const start = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(raw)![1]);
  expect(raw.slice(start, start + 4)).toBe("xref");
  const [, first, count] = /^xref\r?\n(\d+) (\d+)/.exec(raw.slice(start))!;
  expect(first).toBe("0");
  const header = raw.indexOf("\n", start + 5) + 1;
  for (let i = 1; i < Number(count); i++) {
    const offset = Number(raw.slice(header + i * 20, header + i * 20 + 10));
    expect(raw.slice(offset, offset + `${i} 0 obj`.length)).toBe(`${i} 0 obj`);
  }
  let text = "";
  const pattern = /\nstream\n/g;
  for (let m = pattern.exec(raw); m; m = pattern.exec(raw)) {
    const from = m.index + m[0].length;
    const to = raw.indexOf("\nendstream", from);
    const content = inflateSync(pdf.subarray(from, to)).toString("latin1");
    for (const hex of content.matchAll(/<([0-9A-F]*)> Tj/g))
      text += Buffer.from(hex[1]!, "hex").toString("latin1") + "\n";
    pattern.lastIndex = to;
  }
  return {
    pages: Number(
      /\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(raw)![1],
    ),
    text,
    raw,
  };
}

const build = (rows: (string | number | null)[][], columns = ["Name", "N"]) =>
  buildPdf({
    title: "Synthetic title",
    meta: ["Unit: Synthetic", "Filters: Payor=All"],
    columns,
    rows,
  });

describe("native pdf writer", () => {
  it("writes a structurally valid A4 landscape document", () => {
    const parsed = parse(build([["Synthetic row", 1]]));
    expect(parsed.pages).toBe(1);
    expect(parsed.raw).toContain("/MediaBox [0 0 842 595]");
    expect(parsed.raw).toContain("/BaseFont /Helvetica");
    expect(parsed.raw).toContain("/WinAnsiEncoding");
    expect(parsed.text).toContain("Synthetic title");
    expect(parsed.text).toContain("Unit: Synthetic");
    expect(parsed.text).toContain("Filters: Payor=All");
    expect(parsed.text).toContain("Synthetic row");
    expect(parsed.text).toContain("Page 1 of 1");
  });

  it("paginates, repeats the column header, and numbers pages", () => {
    const parsed = parse(
      build(Array.from({ length: 500 }, (_, i) => [`Row ${i}`, i])),
    );
    expect(parsed.pages).toBeGreaterThan(5);
    expect(parsed.text.split("Name\n").length - 1).toBe(parsed.pages);
    expect(parsed.text).toContain(`Page ${parsed.pages} of ${parsed.pages}`);
    for (const i of [0, 250, 499]) expect(parsed.text).toContain(`Row ${i}\n`);
  });

  it("wraps long cells without losing any words", () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`);
    const { text } = parse(build([[words.join(" "), 1]]));
    for (const w of words) expect(text).toContain(w);
    const unbroken = "x".repeat(600);
    const hard = parse(build([[unbroken, 1]])).text;
    expect(hard.replace(/\n/g, "")).toContain(unbroken);
  });

  it("keeps many wide columns inside the page", () => {
    const columns = Array.from({ length: 20 }, (_, i) => `Column ${i}`);
    const { raw, text } = parse(
      build([columns.map((c) => `${c} value that is wide`)], columns),
    );
    expect(text).toContain("Column\n19\n");
    expect(raw).toContain("/Count 1");
  });

  it("encodes Latin-1 and punctuation, and declares what it could not draw", () => {
    const { text } = parse(
      build([["Caf\u00E9 \u2013 \u0C24\u0C46 \u20B9", 1]]),
    );
    expect(text).toContain("Caf\u00E9 \u0096 ?? Rs.");
    expect(text).toMatch(/2 characters could not be drawn/);
    expect(parse(build([["plain", 1]])).text).not.toMatch(/could not be drawn/);
  });

  it("draws every character WinAnsi has, rather than a question mark", () => {
    const { text } = parse(
      build([["\u0160 \u017E \u2122 \u0152 \u2030 \u2020", 1]]),
    );
    expect(text).toContain("\u008A \u009E \u0099 \u008C \u0089 \u0086");
    expect(text).not.toMatch(/could not be drawn/);
  });

  /** Every text position: nothing may start outside the page. */
  const positions = (pdf: Buffer) => {
    const inflated: string[] = [];
    const raw = pdf.toString("latin1");
    const pattern = /\nstream\n/g;
    for (let m = pattern.exec(raw); m; m = pattern.exec(raw)) {
      const from = m.index + m[0].length;
      const to = raw.indexOf("\nendstream", from);
      inflated.push(inflateSync(pdf.subarray(from, to)).toString("latin1"));
    }
    return [...inflated.join("\n").matchAll(/ ([\d.-]+) ([\d.-]+) Td/g)].map(
      (m) => [Number(m[1]), Number(m[2])] as const,
    );
  };

  it("prints every one of 64 columns, in sections, inside the page", () => {
    const columns = Array.from({ length: 64 }, (_, i) => `Col${i + 1}`);
    const pdf = build([columns.map((_, i) => `v${i + 1}`)], columns);
    const { text, pages } = parse(pdf);
    for (let i = 1; i <= 64; i++) expect(text).toContain(`\nv${i}\n`);
    expect(pages).toBe(3);
    expect(text).toContain("Columns 1 to 26 of 64");
    expect(text).toContain(
      "Columns 52 to 64 of 64, with the first column repeated",
    );
    for (const [x] of positions(pdf)) expect(x).toBeLessThan(812);
  });

  it("does not let one long remark split the short columns", () => {
    const { text } = parse(
      buildPdf({
        title: "Synthetic",
        meta: [],
        columns: ["Patient", "Estimate amount", "Remarks"],
        rows: [["Synthetic", 12345678, "remark ".repeat(400)]],
      }),
    );
    expect(text).toContain("\nSynthetic\n");
    expect(text).toContain("\n1,23,45,678\n");
  });

  it("keeps amounts whole even when other long words must break", () => {
    const columns = Array.from({ length: 14 }, (_, i) => `Text ${i}`);
    const { text } = parse(
      build(
        [[...columns.map(() => "x".repeat(200)), 12345678]],
        [...columns, "Estimate amount"],
      ),
    );
    expect(text).toContain("\n1,23,45,678\n");
  });

  it("shows dates as dd/mm/yyyy and amounts in lakhs, only in their own columns", () => {
    const { text } = parse(
      buildPdf({
        title: "Synthetic",
        meta: [],
        columns: ["Date", "Estimate amount", "Remarks", "Year"],
        rows: [["2026-06-02", "125000.00", "2026-06-02", 2026]],
      }),
    );
    expect(text).toContain("\n02/06/2026\n");
    expect(text).toContain("\n1,25,000\n");
    expect(text).toContain("\n2026-06-02\n");
    expect(text).toContain("\n2026\n");
  });

  it("wraps a long title and flows long meta onto a new page", () => {
    const pdf = buildPdf({
      title: "Synthetic long title ".repeat(20),
      meta: Array.from({ length: 80 }, (_, i) => `Filter line ${i}`),
      columns: ["A"],
      rows: [["x"]],
    });
    const { text, pages } = parse(pdf);
    expect(pages).toBe(2);
    expect(text).toContain("Filter line 79");
    for (const [x, y] of positions(pdf)) {
      expect(x).toBeLessThan(812);
      expect(y).toBeGreaterThan(0);
    }
  });

  it("keeps the footer title clear of the page number and the notice", () => {
    const pdf = buildPdf({
      title: "Synthetic title ".repeat(40),
      meta: [],
      columns: ["A"],
      rows: [["\u0C24\u0C46\u0C32\u0C41\u0C17\u0C41"]],
    });
    expect(parse(pdf).text).toMatch(/Synthetic title \S*\.\.\.\n/);
    expect(positions(pdf).filter(([, y]) => y === 24)).toHaveLength(1);
  });

  it("finishes when a header alone would fill the page", () => {
    const pdf = buildPdf({
      title: "Synthetic",
      meta: [],
      columns: Array.from({ length: 26 }, (_, i) =>
        `${i} ${"word ".repeat(150)}`.trim(),
      ),
      rows: [Array.from({ length: 26 }, () => "x")],
    });
    expect(parse(pdf).text).toContain("x");
  });

  it("cannot be broken out of its text operators", () => {
    const { raw, text } = parse(build([[") Tj ET (<x>) \\ %", 1]]));
    expect(text).toContain(") Tj ET (<x>) \\ %");
    expect(raw).not.toContain(") Tj ET (<x>)");
  });

  it("copes with no rows", () => {
    const { pages, text } = parse(build([]));
    expect(pages).toBe(1);
    expect(text).toContain("Name");
    expect(text).toContain("No rows for this selection");
  });

  it("builds the 10,000 row ceiling under the REST size limit", () => {
    const rows = Array.from({ length: 10000 }, (_, i) => [
      `Synthetic Doctor ${i} with a long department label`,
      i,
    ]);
    const pdf = build(rows);
    expect(pdf.length).toBeLessThan(4_000_000);
    expect(parse(pdf).pages).toBeGreaterThan(100);
  });
});
