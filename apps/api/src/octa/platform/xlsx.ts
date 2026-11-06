import { crc32, deflateRawSync } from "node:zlib";

/**
 * Minimal native XLSX writer on node:zlib, with no dependency added to the Lambda package.
 * One worksheet of inline strings, numbers and dates. It never writes a <f> element.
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

/** Remove what XML 1.0 forbids, including lone surrogates. */
const legalText = (value: string) =>
  value
    // eslint-disable-next-line no-control-regex -- XML 1.0 illegal characters
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "")
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
const escapeXml = (value: string) =>
  value.replace(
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
const xmlText = (value: string) => escapeXml(legalText(value));
/** Cut before escaping: a cut through "&amp;" makes a file Excel refuses to open. */
const clip = (value: string, limit: number) =>
  value.slice(
    0,
    value.charCodeAt(limit - 1) >> 10 === 0x36 ? limit - 1 : limit,
  );
/** Excel decodes _xHHHH_ in shared text, so a literal one needs its underscore escaped. */
const literalEscapes = (value: string) =>
  value.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_");

const DATE_COLUMN = /\bdate\b/i;
const QUANTITY_COLUMN = /\b(amount|estimate|lead age)\b/i;
const IDENTIFIER_COLUMN = /\b(year|id|code|uhid)\b/i;
const NUMERIC_TEXT = /^-?\d{1,15}(\.\d+)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in a date column, as UTC milliseconds. */
function columnDate(value: string, header: string): number | undefined {
  const match = DATE_COLUMN.test(header) ? ISO_DATE.exec(value.trim()) : null;
  if (!match) return undefined;
  const ms = Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!);
  return new Date(ms).toISOString().startsWith(value.trim()) ? ms : undefined;
}
/** pg returns NUMERIC as text. Identifier columns and free text stay as written. */
const columnNumber = (value: Cell, header: string): Cell =>
  typeof value === "string" &&
  QUANTITY_COLUMN.test(header) &&
  NUMERIC_TEXT.test(value.trim())
    ? Number(value)
    : value;
const groupsDigits = (value: number, header: string) =>
  Math.abs(value) >= 1000 && !IDENTIFIER_COLUMN.test(header);

/** The same value as shown text, for the PDF: dd/mm/yyyy dates and lakh grouping. */
export function displayCell(raw: Cell, header: string): string {
  if (raw === null || raw === undefined) return "";
  const value = columnNumber(raw, header);
  if (typeof value === "number")
    return groupsDigits(value, header)
      ? value.toLocaleString("en-IN", { maximumFractionDigits: 2 })
      : String(value);
  const ms = columnDate(value!, header);
  return ms === undefined
    ? value!
    : new Date(ms).toISOString().slice(0, 10).split("-").reverse().join("/");
}

const columnName = (index: number) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

const STYLE = {
  plain: 0,
  bold: 1,
  date: 2,
  whole: 3,
  wholeNegative: 4,
  decimal: 5,
  decimalNegative: 6,
} as const;
const lakhs = (decimals: string) =>
  `[>=10000000]##\\,##\\,##\\,##0${decimals};[>=100000]##\\,##\\,##0${decimals};##,##0${decimals}`;
const negativeLakhs = (decimals: string) =>
  `[<=-10000000]-##\\,##\\,##\\,##0${decimals};[<=-100000]-##\\,##\\,##0${decimals};##,##0${decimals}`;
const NUMBER_FORMATS = [
  "dd/mm/yyyy",
  lakhs(""),
  negativeLakhs(""),
  lakhs(".00"),
  negativeLakhs(".00"),
];
const FIRST_CUSTOM_FORMAT = 164;
const DAYS_TO_UNIX_EPOCH = 25569;
const FIRST_SAFE_SERIAL = 61; // Excel's serials before March 1900 are off by its leap-year bug.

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
  const text = clip(legalText(neutralizeFormula(String(value))), MAX_CELL_TEXT);
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(literalEscapes(text))}</t></is></c>`;
}

/** Typed by column, so a date sorts as a date and an amount adds up. */
function dataCell(raw: Cell, column: number, row: number, header: string) {
  const value = columnNumber(raw, header);
  if (typeof value === "string") {
    const ms = columnDate(value, header);
    const serial = ms === undefined ? 0 : ms / 86_400_000 + DAYS_TO_UNIX_EPOCH;
    return serial >= FIRST_SAFE_SERIAL
      ? cellXml(serial, column, row, STYLE.date)
      : cellXml(value, column, row);
  }
  if (typeof value !== "number" || !groupsDigits(value, header))
    return cellXml(value, column, row);
  const whole = Number.isInteger(value);
  return cellXml(
    value,
    column,
    row,
    value > 0
      ? whole
        ? STYLE.whole
        : STYLE.decimal
      : whole
        ? STYLE.wholeNegative
        : STYLE.decimalNegative,
  );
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
      `<row r="${at}">${row.map((v, i) => dataCell(v, i, at, book.columns[i] ?? "")).join("")}</row>`,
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
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    (cols ? `<cols>${cols}</cols>` : "") +
    `<sheetData>${parts.join("")}</sheetData>` +
    `<autoFilter ref="A${headerRow}:${last}${at}"/>` +
    `</worksheet>`
  );
}

/** Excel refuses a whole workbook whose sheet name starts or ends with an apostrophe. */
const sheetName = (name: string) => {
  const edges = /^[\s']+|[\s']+$/g;
  const safe = legalText(name).replace(/[\\/?*[\]:]/g, " ");
  return clip(safe.replace(edges, ""), 31).replace(edges, "") || "Export";
};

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
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets><sheet name="${xmlText(sheetName(book.sheetName))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      `${XML}<styleSheet xmlns="${MAIN}">` +
        `<numFmts count="${NUMBER_FORMATS.length}">${NUMBER_FORMATS.map((code, i) => `<numFmt numFmtId="${FIRST_CUSTOM_FORMAT + i}" formatCode="${escapeXml(code)}"/>`).join("")}</numFmts>` +
        `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
        `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
        `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
        `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="${2 + NUMBER_FORMATS.length}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>${NUMBER_FORMATS.map((_, i) => `<xf numFmtId="${FIRST_CUSTOM_FORMAT + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join("")}</cellXfs>` +
        `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
        `</styleSheet>`,
    ],
    ["xl/worksheets/sheet1.xml", sheetXml(book)],
  ]);
}
