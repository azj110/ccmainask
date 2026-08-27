import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  EXPECTED_INTERACTION_LEDGER_ROWS,
  INTERACTION_LEDGER_PATH,
} from "./interaction-ledger.mjs";
import { parseCsvLine } from "./csv.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const M5_INTERACTION_GAP_LEDGER_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "m5_interaction_implementation_ledger.csv",
);
export const EXPECTED_M5_INTERACTION_GAP_LEDGER_ROWS =
  EXPECTED_INTERACTION_LEDGER_ROWS;
export const REQUIRED_M5_INTERACTION_GAP_COLUMNS = [
  "interaction_id",
  "category",
  "expected_behavior",
  "disposition",
  "current_status",
  "evidence_refs",
  "gap",
  "implementation_owner",
  "recommended_layer",
];
export const ALLOWED_M5_CURRENT_STATUSES = new Set([
  "conforming",
  "partial",
  "missing",
  "intentionally_blocked",
]);

const REQUIRED_SOURCE_MATCH_COLUMNS = [
  "interaction_id",
  "category",
  "expected_behavior",
  "disposition",
];
const EMPTY_GAP_PATTERN = /^(?:|n\/a|na|none|null|tbd|-)+$/iu;
const SOURCE_LEDGER_REF_PATTERN =
  /docs[\\/]product_truth[\\/]interaction_ledger\.csv:\d+/u;
const REPO_LINE_REF_PATTERN =
  /(?:^|[;\s])([A-Za-z0-9_.()[\] /\\-]+\.(?:ts|tsx|js|mjs|json|md|csv|sql)):(\d+)(?=$|[;\s])/gu;
const NAMED_TEST_REF_PATTERN = /test:[A-Za-z0-9_.()[\] /\\:-]+/u;

function readCsvWithHeaders(path) {
  if (!existsSync(path)) {
    throw new Error(
      `M5 interaction implementation-gap ledger not found: ${path}`,
    );
  }

  const content = readFileSync(path, "utf8").trim();
  if (!content) {
    throw new Error(
      `M5 interaction implementation-gap ledger is empty: ${path}`,
    );
  }

  const [headerLine, ...lines] = content.split(/\r?\n/u);
  const headers = parseCsvLine(headerLine);
  const rows = lines.map((line) => {
    const cells = parseCsvLine(line);
    return Object.fromEntries(
      headers.map((header, index) => [header, cells[index] ?? ""]),
    );
  });

  return { headers, rows };
}

function assertExactHeaders(headers) {
  if (headers.length !== REQUIRED_M5_INTERACTION_GAP_COLUMNS.length) {
    throw new Error("M5 ledger has unexpected extra or missing columns");
  }

  for (const [
    index,
    expectedHeader,
  ] of REQUIRED_M5_INTERACTION_GAP_COLUMNS.entries()) {
    if (headers[index] !== expectedHeader) {
      throw new Error(
        `Unexpected M5 ledger header at column ${index + 1}: ${headers[index] ?? "<missing>"}`,
      );
    }
  }
}

function countBy(rows, key) {
  return rows.reduce((counts, row) => {
    const value = row[key] || "<empty>";
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});
}

function formatCounts(counts) {
  return Object.entries(counts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
}

function hasConcreteGap(gap) {
  return !EMPTY_GAP_PATTERN.test(gap.trim());
}

function resolveEvidencePath(refPath) {
  const normalizedRef = normalize(refPath.trim());
  return join(REPO_ROOT, normalizedRef);
}

function hasValidRepoLineReference(evidenceRefs) {
  let found = false;
  for (const match of evidenceRefs.matchAll(REPO_LINE_REF_PATTERN)) {
    const evidencePath = resolveEvidencePath(match[1]);
    const lineNumber = Number(match[2]);
    if (
      Number.isInteger(lineNumber) &&
      lineNumber > 0 &&
      existsSync(evidencePath) &&
      readFileSync(evidencePath, "utf8").split(/\r?\n/u).length >= lineNumber
    ) {
      found = true;
    }
  }
  return found;
}

function hasRequiredEvidence(evidenceRefs) {
  return (
    NAMED_TEST_REF_PATTERN.test(evidenceRefs) ||
    hasValidRepoLineReference(evidenceRefs)
  );
}

function assertUniqueInteractionIds(rows) {
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.interaction_id)) {
      throw new Error(`Duplicate M5 interaction ID: ${row.interaction_id}`);
    }
    seen.add(row.interaction_id);
  }
}

function assertSourceAlignment(rows, sourceRows) {
  if (rows.length !== EXPECTED_M5_INTERACTION_GAP_LEDGER_ROWS) {
    throw new Error(
      `Expected ${EXPECTED_M5_INTERACTION_GAP_LEDGER_ROWS} M5 interaction rows, found ${rows.length}`,
    );
  }

  if (sourceRows.length !== EXPECTED_M5_INTERACTION_GAP_LEDGER_ROWS) {
    throw new Error(
      `Expected ${EXPECTED_M5_INTERACTION_GAP_LEDGER_ROWS} source interaction rows, found ${sourceRows.length}`,
    );
  }

  for (const [index, row] of rows.entries()) {
    const sourceRow = sourceRows[index];
    for (const column of REQUIRED_SOURCE_MATCH_COLUMNS) {
      if (row[column] !== sourceRow[column]) {
        throw new Error(
          `M5 ledger source mismatch at row ${index + 2} column ${column}: expected ${sourceRow[column]}, found ${row[column]}`,
        );
      }
    }
  }
}

function assertRowRules(rows) {
  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const status = row.current_status;

    if (!ALLOWED_M5_CURRENT_STATUSES.has(status)) {
      throw new Error(
        `Unexpected M5 current_status at row ${rowNumber}: ${status}`,
      );
    }

    if (!row.implementation_owner.trim()) {
      throw new Error(`M5 row ${rowNumber} missing implementation_owner`);
    }

    if (!row.recommended_layer.trim()) {
      throw new Error(`M5 row ${rowNumber} missing recommended_layer`);
    }

    if (
      (status === "conforming" || status === "partial") &&
      !hasRequiredEvidence(row.evidence_refs)
    ) {
      throw new Error(
        `M5 row ${rowNumber} ${status} status requires repo path:line or named automated test evidence`,
      );
    }

    if (status === "conforming" && row.gap.trim()) {
      throw new Error(
        `M5 row ${rowNumber} conforming status must not carry a gap`,
      );
    }

    if (
      (status === "partial" ||
        status === "missing" ||
        status === "intentionally_blocked") &&
      !hasConcreteGap(row.gap)
    ) {
      throw new Error(
        `M5 row ${rowNumber} ${status} status requires a concrete gap`,
      );
    }

    if (
      status === "intentionally_blocked" &&
      (row.disposition !== "REPLACED-SECURELY" ||
        !SOURCE_LEDGER_REF_PATTERN.test(row.evidence_refs))
    ) {
      throw new Error(
        `M5 row ${rowNumber} intentionally_blocked requires REPLACED-SECURELY source governance evidence`,
      );
    }
  }
}

export function validateM5InteractionGapLedger({
  ledgerPath = M5_INTERACTION_GAP_LEDGER_PATH,
  sourceLedgerPath = INTERACTION_LEDGER_PATH,
} = {}) {
  const { headers, rows } = readCsvWithHeaders(ledgerPath);
  const { rows: sourceRows } = readCsvWithHeaders(sourceLedgerPath);

  assertExactHeaders(headers);
  assertUniqueInteractionIds(rows);
  assertSourceAlignment(rows, sourceRows);
  assertRowRules(rows);

  return {
    rowCount: rows.length,
    byStatus: countBy(rows, "current_status"),
    byCategory: countBy(rows, "category"),
    byLayer: countBy(rows, "recommended_layer"),
  };
}

function printValidationSummary(result) {
  console.log(
    `m5 interaction implementation-gap ledger passed: ${result.rowCount} rows`,
  );
  console.log(`status totals: ${formatCounts(result.byStatus)}`);
  console.log(`category totals: ${formatCounts(result.byCategory)}`);
  console.log(`layer totals: ${formatCounts(result.byLayer)}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = validateM5InteractionGapLedger();
  printValidationSummary(result);
}
