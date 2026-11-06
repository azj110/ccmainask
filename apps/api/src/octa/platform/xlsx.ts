import { crc32, deflateRawSync } from "node:zlib";

/**
 * Minimal native XLSX writer on node:zlib, with no dependency added to the Lambda package.
 * One worksheet of inline strings and plain numbers. It never writes a <f> element.
 */
export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export type Cell = string | number | null | undefined;
export type Workbook = {
  sheetName: string;
  /** Internal header lines: unit, period and every filter applied (PRD exports). */
  meta: string[];
  columns: string[];
  rows: Cell[][];
};

const MAX_CELL_TEXT = 32767;
// Text cells stay inert in Excel, but a later save-as-CSV re-arms them, so prefix too.
// Includes fullwidth variants, which spreadsheet apps can normalize to ASCII operators.
// eslint-disable-next-line no-control-regex -- intentional C0 formula-prefix defense
const FORMULA = /^[\s\x00-\x1f]*[=+\-@＝＋－＠]|^[\t\r\n]/;
export const neutralizeFormula = (value: string) =>
  FORMULA.test(value) ? `'${value}` : value;

/** Remove what XML 1.0 forbids, including lone surrogates, then escape. */
const xmlText = (value: string) =>
  value
    // eslint-disable-next-line no-control-regex -- XML 1.0 illegal characters
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "")
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[c]!,
    );

const columnName = (index: number) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

const STYLE = { plain: 0, bold: 1 } as const;
function cellXml(
  value: Cell,
  column: number,
  row: number,
  style: number = STYLE.plain,
): string {
  if (value === null || value === undefined || value === "") return "";
  const ref = `${columnName(column)}${row}`;
  const s = style ? ` s="${style}"` : "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid numeric cell");
    return `<c r="${ref}"${s}><v>${value}</v></c>`;
  }
  const text = xmlText(neutralizeFormula(String(value))).slice(
    0,
    MAX_CELL_TEXT,
  );
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

const widthOf = (value: Cell) =>
  value === null || value === undefined ? 0 : String(value).length;

function sheetXml(book: Workbook): string {
  const parts: string[] = [];
  let at = 0;
  for (const line of book.meta) {
    at++;
    parts.push(
      `<row r="${at}">${cellXml(line, 0, at, at === 1 ? STYLE.bold : STYLE.plain)}</row>`,
    );
  }
  if (book.meta.length) parts.push(`<row r="${++at}"/>`);
  const headerRow = ++at;
  parts.push(
    `<row r="${headerRow}">${book.columns.map((c, i) => cellXml(c, i, headerRow, STYLE.bold)).join("")}</row>`,
  );
  for (const row of book.rows) {
    at++;
    parts.push(
      `<row r="${at}">${row.map((v, i) => cellXml(v, i, at)).join("")}</row>`,
    );
  }
  const sample = book.rows.slice(0, 200);
  const cols = book.columns
    .map((c, i) => {
      const width = Math.min(
        50,
        Math.max(8, widthOf(c), ...sample.map((r) => widthOf(r[i]))) + 2,
      );
      return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
    })
    .join("");
  const last = columnName(Math.max(0, book.columns.length - 1));
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    (cols ? `<cols>${cols}</cols>` : "") +
    `<sheetData>${parts.join("")}</sheetData>` +
    `<autoFilter ref="A${headerRow}:${last}${at}"/>` +
    `</worksheet>`
  );
}

const sheetName = (name: string) =>
  name
    .replace(/[\\/?*[\]:]/g, " ")
    .trim()
    .slice(0, 31) || "Export";

/** ZIP with deflate, a fixed timestamp, UTF-8 names and no data descriptors. */
function zip(files: [string, string][]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const TIME = 0;
  const DATE = 0x5c21; // 2026-01-01: fixed so output is deterministic and carries no clock.
  for (const [name, content] of files) {
    const data = Buffer.from(content, "utf8");
    const packed = deflateRawSync(data, { level: 6 });
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(TIME, 10);
    local.writeUInt16LE(DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(TIME, 12);
    entry.writeUInt16LE(DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    chunks.push(local, nameBytes, packed);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL =
  "http://schemas.openxmlformats.org/package/2006/relationships";

export function buildXlsx(book: Workbook): Buffer {
  return zip([
    [
      "[Content_Types].xml",
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        `</Types>`,
    ],
    [
      "_rels/.rels",
      `${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${xmlText(sheetName(book.sheetName))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      `${XML}<styleSheet xmlns="${MAIN}">` +
        `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
        `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
        `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
        `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
        `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
        `</styleSheet>`,
    ],
    ["xl/worksheets/sheet1.xml", sheetXml(book)],
  ]);
}
