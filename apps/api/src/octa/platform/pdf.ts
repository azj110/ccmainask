import { deflateSync } from "node:zlib";
import type { Cell } from "./xlsx.js";

/**
 * Minimal native table PDF on node:zlib: no browser, font files or dependency, so it
 * fits a 256 MB Lambda. It uses the built-in Helvetica in WinAnsi encoding, so text
 * outside Latin-1 (for example Telugu or the rupee sign) is drawn as "?" and counted in
 * a printed notice. Excel remains the exact-text format.
 */
export const PDF_CONTENT_TYPE = "application/pdf";
export type PdfTable = {
  title: string;
  meta: string[];
  columns: string[];
  rows: Cell[][];
};

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 30;
const USABLE_W = PAGE_W - 2 * MARGIN;
const FONT = 8;
const LINE = 10;
const PAD = 3;
const MIN_COLUMN = 30;
const FOOTER_Y = 16;
const BOTTOM = 30;

// Adobe Helvetica advance widths for U+0020..U+007E, per 1000 em.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];
const BOLD_FACTOR = 1.08;
const charWidth = (code: number) => WIDTHS[code - 32] ?? 556;
const textWidth = (bytes: number[], size: number, bold = false) =>
  (bytes.reduce((sum, b) => sum + charWidth(b), 0) *
    size *
    (bold ? BOLD_FACTOR : 1)) /
  1000;

const WIN_ANSI: Record<string, number> = {
  "€": 0x80,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "…": 0x85,
};

function encoder() {
  let replaced = 0;
  return {
    encode(text: string): number[] {
      const out: number[] = [];
      for (const char of text) {
        const code = char.codePointAt(0)!;
        if (code >= 0x20 && code <= 0x7e) out.push(code);
        else if (code >= 0xa0 && code <= 0xff) out.push(code);
        else if (WIN_ANSI[char] !== undefined) out.push(WIN_ANSI[char]);
        else if (char === "\t" || char === "\n" || char === "\r")
          out.push(0x20);
        else {
          replaced++;
          out.push(0x3f);
        }
      }
      return out;
    },
    replaced: () => replaced,
  };
}

/** Wrap on spaces, hard-breaking anything wider than the column. Words are never dropped. */
function wrap(bytes: number[], width: number, size: number, bold = false) {
  const lines: number[][] = [];
  let line: number[] = [];
  let used = 0;
  const unit = (size * (bold ? BOLD_FACTOR : 1)) / 1000;
  const flush = () => {
    lines.push(line);
    line = [];
    used = 0;
  };
  let word: number[] = [];
  const place = () => {
    if (!word.length) return;
    const wordWidth = word.reduce((sum, b) => sum + charWidth(b) * unit, 0);
    if (line.length && used + wordWidth > width) flush();
    for (const b of word) {
      const w = charWidth(b) * unit;
      if (line.length && used + w > width) flush();
      line.push(b);
      used += w;
    }
    word = [];
  };
  for (const b of bytes) {
    if (b === 0x20) {
      place();
      if (line.length) {
        line.push(b);
        used += charWidth(b) * unit;
      }
    } else word.push(b);
  }
  place();
  if (line.length) flush();
  for (const l of lines) while (l.at(-1) === 0x20) l.pop();
  return lines.length ? lines : [[]];
}

const hex = (bytes: number[]) =>
  bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
const textOp = (
  bytes: number[],
  x: number,
  y: number,
  size: number,
  bold = false,
) =>
  `BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td <${hex(bytes)}> Tj ET`;
const rule = (y: number) =>
  `0.8 G 0.4 w ${MARGIN} ${y.toFixed(2)} m ${PAGE_W - MARGIN} ${y.toFixed(2)} l S 0 G`;

function columnWidths(natural: number[]): number[] {
  const total = natural.reduce((sum, w) => sum + w, 0);
  if (total <= USABLE_W) return natural;
  // Fix columns that would fall below the floor, and share the rest proportionally.
  const scaled = natural.map((w) => (w * USABLE_W) / total);
  const small = scaled.map((w) => w < MIN_COLUMN);
  const fixed = small.filter(Boolean).length * MIN_COLUMN;
  const flexible = natural.reduce((sum, w, i) => (small[i] ? sum : sum + w), 0);
  return natural.map((w, i) =>
    small[i] ? MIN_COLUMN : (w * Math.max(0, USABLE_W - fixed)) / flexible,
  );
}

export function buildPdf(table: PdfTable): Buffer {
  const enc = encoder();
  const header = table.columns.map((c) => enc.encode(c));
  // Column width comes from the first rows; later rows wrap inside it.
  // Encode rows on demand and deflate each finished page: at the 10,000 row ceiling,
  // keeping every operator in memory until the end exceeds a 256 MB Lambda.
  const encodeRow = (row: Cell[], using = enc) =>
    table.columns.map((_, i) => {
      const value = row[i];
      return using.encode(
        value === null || value === undefined ? "" : String(value),
      );
    });
  // A separate encoder: sampled rows are drawn later and must not count twice.
  const sizing = encoder();
  const sample = table.rows.slice(0, 500).map((row) => encodeRow(row, sizing));
  const natural = table.columns.map((_, i) =>
    Math.max(
      MIN_COLUMN,
      textWidth(header[i]!, FONT, true) + 2 * PAD + 1,
      ...sample.map((row) => textWidth(row[i]!, FONT) + 2 * PAD + 1),
    ),
  );
  const widths = columnWidths(natural);
  const xs = widths.reduce<number[]>(
    (acc, w, i) => [...acc, acc[i]! + w],
    [MARGIN],
  );
  const headerLines = header.map((h, i) =>
    wrap(h, widths[i]! - 2 * PAD, FONT, true),
  );
  const headerHeight = Math.max(1, ...headerLines.map((l) => l.length)) * LINE;

  const pages: Buffer[] = [];
  let page: string[] | null = null;
  let y = 0;
  const seal = () => {
    if (page) pages.push(deflateSync(Buffer.from(page.join("\n"), "latin1")));
  };
  const drawHeader = () => {
    headerLines.forEach((lines, c) =>
      lines.forEach((line, n) =>
        page!.push(textOp(line, xs[c]! + PAD, y - FONT - n * LINE, FONT, true)),
      ),
    );
    y -= headerHeight + 2;
    page!.push(rule(y));
  };
  const newPage = (first = false) => {
    seal();
    const fresh: string[] = [];
    page = fresh;
    y = PAGE_H - MARGIN;
    if (first) {
      fresh.push(textOp(enc.encode(table.title), MARGIN, y - 13, 13, true));
      y -= 22;
      for (const line of table.meta)
        for (const wrapped of wrap(enc.encode(line), USABLE_W, FONT + 1)) {
          fresh.push(textOp(wrapped, MARGIN, y - FONT - 1, FONT + 1));
          y -= LINE + 1;
        }
      y -= 6;
    }
    drawHeader();
  };
  newPage(true);
  if (!table.rows.length)
    page!.push(
      textOp(
        enc.encode("No rows for this selection"),
        MARGIN + PAD,
        y - FONT - 3,
        FONT,
      ),
    );
  for (const source of table.rows) {
    const lines = encodeRow(source).map((cell, i) =>
      wrap(cell, widths[i]! - 2 * PAD, FONT),
    );
    const height = Math.max(1, ...lines.map((l) => l.length));
    // A row taller than a whole page flows across pages rather than being cut.
    let done = 0;
    while (done < height) {
      let room = Math.floor((y - BOTTOM - 4) / LINE);
      // Keep an ordinary row together; only a very tall one starts on a partly used page.
      if (
        room < 1 ||
        (done === 0 && height > room && height * LINE < PAGE_H / 2)
      ) {
        newPage();
        room = Math.floor((y - BOTTOM - 4) / LINE);
      }
      const take = Math.min(room, height - done);
      lines.forEach((cell, c) => {
        for (let n = 0; n < take; n++) {
          const line = cell[done + n];
          if (line?.length)
            page!.push(
              textOp(line, xs[c]! + PAD, y - FONT - 1 - n * LINE, FONT),
            );
        }
      });
      done += take;
      y -= take * LINE + 3;
      if (done < height) newPage();
    }
    page!.push(rule(y + 1));
  }
  seal();

  const replaced = enc.replaced();
  // A second small stream per page, because the page total is only known now.
  const footers = pages.map((_, i) => {
    const content = [
      textOp(enc.encode(table.title), MARGIN, FOOTER_Y, 7),
      textOp(
        enc.encode(`Page ${i + 1} of ${pages.length}`),
        PAGE_W - MARGIN - 50,
        FOOTER_Y,
        7,
      ),
    ];
    if (replaced && i === pages.length - 1)
      content.push(
        textOp(
          enc.encode(
            `${replaced} characters could not be drawn in this font and show as "?". Use the Excel download for exact text.`,
          ),
          MARGIN + 180,
          FOOTER_Y,
          7,
        ),
      );
    return deflateSync(Buffer.from(content.join("\n"), "latin1"));
  });
  return assemble(pages, footers);
}

function assemble(pages: Buffer[], footers: Buffer[]): Buffer {
  const objects: Buffer[] = [];
  const dictionary = (id: number, body: string) => {
    objects[id] = Buffer.from(`${id} 0 obj\n${body}\nendobj\n`, "latin1");
  };
  const FIRST_PAGE = 5;
  const pageIds = pages.map((_, i) => FIRST_PAGE + i * 3);
  dictionary(1, "<< /Type /Catalog /Pages 2 0 R >>");
  dictionary(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );
  dictionary(
    3,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );
  dictionary(
    4,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  );
  const stream = (id: number, data: Buffer) => {
    objects[id] = Buffer.concat([
      Buffer.from(
        `${id} 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`,
        "latin1",
      ),
      data,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ]);
  };
  pages.forEach((content, i) => {
    const pageId = pageIds[i]!;
    dictionary(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents [${pageId + 1} 0 R ${pageId + 2} 0 R] >>`,
    );
    stream(pageId + 1, content);
    stream(pageId + 2, footers[i]!);
  });
  const chunks: Buffer[] = [
    Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1"),
  ];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = offset;
    chunks.push(objects[id]!);
    offset += objects[id]!.length;
  }
  const entries = offsets
    .slice(1)
    .map((at) => `${String(at).padStart(10, "0")} 00000 n \n`)
    .join("");
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      "latin1",
    ),
  );
  return Buffer.concat(chunks);
}
