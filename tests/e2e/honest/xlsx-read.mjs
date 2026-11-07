/* Reads a downloaded .xlsx with no library: real ZIP central directory, real inflate, real sheet XML.
   A stub or a truncated file fails here, unlike a check on the request body. */
import zlib from "node:zlib";

function unzip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a zip: no end-of-central-directory");
  const entries = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < entries; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50)
      throw new Error("bad central directory");
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30);
    const comment = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const dataAt =
      local +
      30 +
      buffer.readUInt16LE(local + 26) +
      buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(dataAt, dataAt + size);
    files.set(name, method === 8 ? zlib.inflateRawSync(raw) : raw);
    at += 46 + nameLength + extra + comment;
  }
  return files;
}
const decode = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const columnIndex = (ref) => {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)[0]) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

/** Every sheet row as an array of strings or numbers, in sheet order. */
export function readXlsx(buffer) {
  const files = unzip(buffer);
  const sheetName = [...files.keys()].find((k) =>
    /^xl\/worksheets\/sheet\d*\.xml$/.test(k),
  );
  if (!sheetName) throw new Error("no worksheet in file");
  const shared = files.has("xl/sharedStrings.xml")
    ? [
        ...files
          .get("xl/sharedStrings.xml")
          .toString("utf8")
          .matchAll(/<si>([\s\S]*?)<\/si>/g),
      ].map((m) =>
        decode(
          [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
            .map((t) => t[1])
            .join(""),
        ),
      )
    : [];
  const xml = files.get(sheetName).toString("utf8");
  return [...xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)].map(
    (row) => {
      const out = [];
      for (const c of (row[1] ?? "").matchAll(
        /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
      )) {
        const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1];
        const type = /t="(\w+)"/.exec(c[1])?.[1];
        const body = c[2] ?? "";
        const text = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body)?.[1];
        const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const cell =
          type === "s"
            ? shared[Number(value)]
            : text !== undefined
              ? decode(text)
              : value === undefined
                ? ""
                : type === "str"
                  ? decode(value)
                  : Number(value);
        if (ref) out[columnIndex(ref)] = cell;
        else out.push(cell);
      }
      return Array.from(out, (x) => x ?? "");
    },
  );
}

/** Splits a patient file into the filter lines above its header row and the rows under it. */
export function patientFile(buffer) {
  const rows = readXlsx(buffer);
  const header = rows.findIndex((r) => r.includes("UHID"));
  if (header < 0) throw new Error("no UHID header row");
  const columns = rows[header];
  return {
    meta: rows.slice(0, header).flat().map(String).filter(Boolean),
    columns,
    rows: rows
      .slice(header + 1)
      .map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]))),
  };
}
