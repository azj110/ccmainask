import { readFileSync } from "node:fs";

export function parseCsvLine(line) {
  const out = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      quoted = !quoted;
      continue;
    }

    if (char === "," && !quoted) {
      out.push(cell);
      cell = "";
      continue;
    }

    cell += char;
  }

  out.push(cell);
  return out;
}

export function readCsvRows(path) {
  const content = readFileSync(path, "utf8").trim();
  const [headerLine, ...lines] = content.split(/\r?\n/);
  const headers = parseCsvLine(headerLine);

  return lines.map((line) => {
    const cells = parseCsvLine(line);
    return Object.fromEntries(
      headers.map((header, index) => [header, cells[index] ?? ""]),
    );
  });
}

export function escapeCsvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function stringifyCsv(rows, headers) {
  const body = rows.map((row) =>
    headers.map((header) => escapeCsvCell(row[header])).join(","),
  );
  return `${headers.join(",")}\n${body.join("\n")}\n`;
}
