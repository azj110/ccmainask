import { deflateSync } from "node:zlib";
import { displayCell, type Cell } from "./xlsx.js";

/**
 * Minimal native table PDF on node:zlib: no browser, font files or dependency, so it
 * fits a 256 MB Lambda. It uses the built-in Helvetica in WinAnsi encoding, so text
 * outside it (for example Telugu or Hindi) is drawn as "?" and counted in a printed
 * notice. The rupee sign prints as "Rs.". Excel remains the exact-text format.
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
const COLUMNS_PER_SECTION = Math.floor(USABLE_W / MIN_COLUMN);
// A column grows to keep its longest word whole, up to this; longer words break.
const MAX_WORD_WIDTH = 120;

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
  "‚": 0x82,
  ƒ: 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  ˆ: 0x88,
  "‰": 0x89,
  Š: 0x8a,
  "‹": 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  š: 0x9a,
  "›": 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};
const RUPEE = [0x52, 0x73, 0x2e]; // "Rs."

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
        else if (char === "₹") out.push(...RUPEE);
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

/** One line that fits the width, ending in "..." when it was cut. */
function fit(bytes: number[], width: number, size: number) {
  if (textWidth(bytes, size) <= width) return bytes;
  const dots = [0x2e, 0x2e, 0x2e];
  const kept = [...bytes];
  while (kept.length && textWidth([...kept, ...dots], size) > width) kept.pop();
  return [...kept, ...dots];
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

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

/**
 * Whole words first, then the spare width shared evenly among columns that still want
 * more. Shrinking in proportion let one long remark starve every other column, which
 * split names and amounts mid-word.
 */
function columnWidths(natural: number[], words: number[]): number[] {
  if (sum(natural) <= USABLE_W) return natural;
  // When words cannot all stay whole, only the longest give way, so amounts and dates keep theirs.
  let cap = MAX_WORD_WIDTH;
  while (cap > MIN_COLUMN && sum(words.map((w) => Math.min(w, cap))) > USABLE_W)
    cap--;
  const widths = words.map((w) => Math.min(w, cap));
  let left = USABLE_W - sum(widths);
  let open = widths.map((_, i) => i).filter((i) => natural[i]! > widths[i]!);
  while (left > 0.01 && open.length) {
    const step = Math.min(
      left / open.length,
      ...open.map((i) => natural[i]! - widths[i]!),
    );
    for (const i of open) widths[i]! += step;
    left -= step * open.length;
    open = open.filter((i) => natural[i]! - widths[i]! > 0.01);
  }
  return widths;
}

const longestWord = (bytes: number[], size: number, bold = false) => {
  let longest = 0;
  let word: number[] = [];
  for (const b of [...bytes, 0x20])
    if (b === 0x20) {
      longest = Math.max(longest, textWidth(word, size, bold));
      word = [];
    } else word.push(b);
  return longest;
};

/** More columns than a page can hold print as sections, each repeating the first column. */
function columnSections(count: number): number[][] {
  const first = Array.from(
    { length: Math.min(count, COLUMNS_PER_SECTION) },
    (_, i) => i,
  );
  const sections = [first];
  for (let at = first.length; at < count; at += COLUMNS_PER_SECTION - 1) {
    const end = Math.min(count, at + COLUMNS_PER_SECTION - 1);
    sections.push([0, ...Array.from({ length: end - at }, (_, i) => at + i)]);
  }
  return sections;
}

export function buildPdf(table: PdfTable): Buffer {
  const enc = encoder();
  const header = table.columns.map((c) => enc.encode(c));
  // Column width comes from the first rows; later rows wrap inside it.
  // Encode rows on demand and deflate each finished page: at the 10,000 row ceiling,
  // keeping every operator in memory until the end exceeds a 256 MB Lambda.
  const encodeCell = (row: Cell[], c: number, using = enc) =>
    using.encode(displayCell(row[c], table.columns[c]!));
  // A separate encoder: sampled rows are drawn later and must not count twice.
  const sizing = encoder();
  const sample = table.rows.slice(0, 500);
  const layoutOf = (indexes: number[]) => {
    const cells = indexes.map((c) =>
      sample.map((row) => encodeCell(row, c, sizing)),
    );
    const padded = (width: number) => width + 2 * PAD + 1;
    const natural = indexes.map((c, i) =>
      Math.max(
        MIN_COLUMN,
        padded(textWidth(header[c]!, FONT, true)),
        ...cells[i]!.map((cell) => padded(textWidth(cell, FONT))),
      ),
    );
    const words = indexes.map((c, i) =>
      Math.min(
        natural[i]!,
        Math.max(
          MIN_COLUMN,
          Math.min(MAX_WORD_WIDTH, padded(longestWord(header[c]!, FONT, true))),
          ...cells[i]!.map((cell) =>
            Math.min(MAX_WORD_WIDTH, padded(longestWord(cell, FONT))),
          ),
        ),
      ),
    );
    const widths = columnWidths(natural, words);
    const xs = widths.reduce<number[]>(
      (acc, w, i) => [...acc, acc[i]! + w],
      [MARGIN],
    );
    const headerLines = indexes.map((c, i) =>
      wrap(header[c]!, widths[i]! - 2 * PAD, FONT, true),
    );
    return {
      indexes,
      widths,
      xs,
      headerLines,
      headerHeight: Math.max(1, ...headerLines.map((l) => l.length)) * LINE,
    };
  };

  const pages: Buffer[] = [];
  let page: string[] | null = null;
  let y = 0;
  let layout: ReturnType<typeof layoutOf>;
  const seal = () => {
    if (page) pages.push(deflateSync(Buffer.from(page.join("\n"), "latin1")));
  };
  const startPage = () => {
    seal();
    page = [];
    y = PAGE_H - MARGIN;
  };
  const drawHeader = () => {
    layout.headerLines.forEach((lines, c) =>
      lines.forEach((line, n) =>
        page!.push(
          textOp(line, layout.xs[c]! + PAD, y - FONT - n * LINE, FONT, true),
        ),
      ),
    );
    y -= layout.headerHeight + 2;
    page!.push(rule(y));
  };
  const newPage = () => {
    startPage();
    drawHeader();
  };
  const sections = columnSections(table.columns.length);
  startPage();
  for (const line of wrap(enc.encode(table.title), USABLE_W, 13, true)) {
    page!.push(textOp(line, MARGIN, y - 13, 13, true));
    y -= 16;
  }
  y -= 6;
  for (const line of table.meta)
    for (const wrapped of wrap(enc.encode(line), USABLE_W, FONT + 1)) {
      if (y - LINE - 1 < BOTTOM) startPage();
      page!.push(textOp(wrapped, MARGIN, y - FONT - 1, FONT + 1));
      y -= LINE + 1;
    }
  y -= 6;
  sections.forEach((indexes, section) => {
    layout = layoutOf(indexes);
    if (section > 0) startPage();
    if (sections.length > 1) {
      const from = section === 0 ? 1 : indexes[1]! + 1;
      const label = `Columns ${from} to ${indexes.at(-1)! + 1} of ${table.columns.length}${section ? ", with the first column repeated" : ""}`;
      page!.push(
        textOp(enc.encode(label), MARGIN, y - FONT - 1, FONT + 1, true),
      );
      y -= LINE + 4;
    }
    if (y - layout.headerHeight - LINE < BOTTOM) startPage();
    drawHeader();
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
      const lines = indexes.map((c, i) =>
        wrap(encodeCell(source, c), layout.widths[i]! - 2 * PAD, FONT),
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
          // At least one line, so an absurdly tall header can never stall the build.
          room = Math.max(1, Math.floor((y - BOTTOM - 4) / LINE));
        }
        const take = Math.min(room, height - done);
        lines.forEach((cell, c) => {
          for (let n = 0; n < take; n++) {
            const line = cell[done + n];
            if (line?.length)
              page!.push(
                textOp(
                  line,
                  layout.xs[c]! + PAD,
                  y - FONT - 1 - n * LINE,
                  FONT,
                ),
              );
          }
        });
        done += take;
        y -= take * LINE + 3;
        if (done < height) newPage();
      }
      page!.push(rule(y + 1));
    }
  });
  seal();

  const replaced = enc.replaced();
  // A second small stream per page, because the page total is only known now.
  const footers = pages.map((_, i) => {
    const content = [
      textOp(
        fit(enc.encode(table.title), USABLE_W - 70, 7),
        MARGIN,
        FOOTER_Y,
        7,
      ),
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
          MARGIN,
          FOOTER_Y + 8,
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
