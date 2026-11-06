import { crc32, inflateRawSync } from "node:zlib";

/** Test-only ZIP reader: walks the central directory and verifies every CRC. */
export function unzip(buffer: Buffer): Map<string, Buffer> {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("no end of central directory");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error("bad entry");
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const compressed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30);
    const comment = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error("bad local");
    const start =
      local +
      30 +
      buffer.readUInt16LE(local + 26) +
      buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (crc32(data) >>> 0 !== crc) throw new Error(`bad crc ${name}`);
    files.set(name, data);
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

export type ReadSheet = { rows: (string | number | null)[][]; raw: string };

/** Reads the single worksheet into rows (inline strings and numbers only). */
export function readSheet(buffer: Buffer): ReadSheet {
  const raw = unzip(buffer).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  const rows: (string | number | null)[][] = [];
  for (const row of raw.matchAll(/<row\b[^>]*?(?:\/>|>(.*?)<\/row>)/gs)) {
    const cells: (string | number | null)[] = [];
    for (const cell of (row[1] ?? "").matchAll(
      /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/gs,
    )) {
      const column =
        [...cell[1]!].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
      while (cells.length < column) cells.push(null);
      const body = cell[3] ?? "";
      const text = /<t\b[^>]*>(.*?)<\/t>/s.exec(body);
      const number = /<v>(.*?)<\/v>/s.exec(body);
      cells.push(text ? unescape(text[1]!) : number ? Number(number[1]) : null);
    }
    rows.push(cells);
  }
  return { rows, raw };
}
