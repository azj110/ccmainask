import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readCsvRows } from "./csv.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const METRIC_CONTRACT_DIR = join(
  REPO_ROOT,
  "data",
  "contracts",
  "metrics",
);
export const REQUIREMENT_LEDGER_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "requirement_ledger.csv",
);

export const EXPECTED_METRIC_IDS = [
  "F1",
  "F2",
  "F3",
  "G1",
  "G2",
  "G3",
  "G4",
  "G5",
  "G6",
  "G7",
  "G8",
  "G9",
  "G10",
  "C1",
  "C2",
  "C3",
  "C4",
  "C5",
  "C6",
  "C7",
  "C8",
  "C9",
  "C10",
  "C11",
  "U1",
  "U2",
  "U3",
  "U4",
  "U5",
  "U6",
  "U7",
  "U8",
  "U9",
  "U10",
  "U11",
  "U12",
  "U13",
  "U14",
  "U15",
  "U16",
  "U17",
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "X1",
  "X2",
  "X3",
  "X4",
];

export const REQUIRED_CONTRACT_FIELDS = [
  "id",
  "name",
  "view",
  "status",
  "business_decision_links",
  "grain",
  "numerator",
  "denominator",
  "event_date",
  "scope_dimensions",
  "filter_semantics",
  "source_dependencies",
  "null_zero_behavior",
  "target_fallback",
  "rounding",
  "drill_target",
  "sensitive_data_class",
  "owner",
  "version",
  "effective_date",
  "reconciliation_query",
];

export const SEMANTIC_CONTRACT_FIELDS = [
  "grain",
  "numerator",
  "denominator",
  "event_date",
  "scope_dimensions",
  "filter_semantics",
  "source_dependencies",
  "null_zero_behavior",
  "target_fallback",
  "rounding",
  "drill_target",
  "sensitive_data_class",
  "owner",
  "version",
  "effective_date",
  "reconciliation_query",
];

function unresolvedMarkerFor(metricId) {
  return metricId === "X1" ? "BLOCKED" : "TBD";
}

function isExplicitUnresolvedValue(value, marker) {
  if (value === null) {
    return true;
  }

  if (typeof value === "string") {
    return value === marker;
  }

  if (Array.isArray(value)) {
    return value.length > 0 && value.every((entry) => entry === marker);
  }

  return false;
}

export function extractBusinessDecisionLinks(text) {
  return [...new Set(text.match(/OQ\d+/g) ?? [])];
}

export function buildMetricContract(row) {
  const unresolved = unresolvedMarkerFor(row.id);

  return {
    id: row.id,
    name: row.name,
    view: row.view_level,
    status: row.status,
    business_decision_links: extractBusinessDecisionLinks(
      row.business_decision_linkage,
    ),
    grain: unresolved,
    numerator: unresolved,
    denominator: unresolved,
    event_date: unresolved,
    scope_dimensions: [unresolved],
    filter_semantics: [unresolved],
    source_dependencies: [unresolved],
    null_zero_behavior: unresolved,
    target_fallback: unresolved,
    rounding: unresolved,
    drill_target: unresolved,
    sensitive_data_class: unresolved,
    owner: unresolved,
    version: unresolved,
    effective_date: null,
    reconciliation_query: unresolved,
  };
}

export function buildMetricContractsFromRequirementLedger(
  requirementLedgerPath = REQUIREMENT_LEDGER_PATH,
) {
  return readCsvRows(requirementLedgerPath)
    .filter((row) => EXPECTED_METRIC_IDS.includes(row.id))
    .map((row) => buildMetricContract(row))
    .sort(
      (left, right) =>
        EXPECTED_METRIC_IDS.indexOf(left.id) -
        EXPECTED_METRIC_IDS.indexOf(right.id),
    );
}

function readMetricContract(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function validateMetricContracts(
  metricContractDir = METRIC_CONTRACT_DIR,
) {
  const allEntries = readdirSync(metricContractDir, { withFileTypes: true });
  const nonJsonEntries = allEntries
    .filter((entry) => !entry.isFile() || !entry.name.endsWith(".json"))
    .map((entry) => entry.name);

  if (nonJsonEntries.length > 0) {
    throw new Error(
      `Metric contract directory must contain only JSON files: ${nonJsonEntries.join(", ")}`,
    );
  }

  const fileNames = allEntries.map((entry) => entry.name).sort();
  if (fileNames.length !== EXPECTED_METRIC_IDS.length) {
    throw new Error(
      `Expected ${EXPECTED_METRIC_IDS.length} metric contract files, found ${fileNames.length}`,
    );
  }

  const ids = fileNames.map((fileName) => fileName.replace(/\.json$/u, ""));
  if (new Set(ids).size !== ids.length) {
    throw new Error("Duplicate metric contract filenames found");
  }

  const foreignIds = ids.filter((id) => !EXPECTED_METRIC_IDS.includes(id));
  if (foreignIds.length > 0) {
    throw new Error(
      `Foreign metric contract IDs found: ${foreignIds.join(", ")}`,
    );
  }

  const missingIds = EXPECTED_METRIC_IDS.filter((id) => !ids.includes(id));
  if (missingIds.length > 0) {
    throw new Error(`Missing metric contract IDs: ${missingIds.join(", ")}`);
  }

  const contracts = ids.map((id) =>
    readMetricContract(join(metricContractDir, `${id}.json`)),
  );

  for (const [index, contract] of contracts.entries()) {
    for (const field of REQUIRED_CONTRACT_FIELDS) {
      if (!(field in contract)) {
        throw new Error(
          `Metric contract ${contract.id} is missing field ${field}`,
        );
      }
    }

    if (`${contract.id}.json` !== fileNames[index]) {
      throw new Error(
        `Metric contract filename/id mismatch: ${fileNames[index]} contains ${contract.id}`,
      );
    }

    if (
      typeof contract.name !== "string" ||
      typeof contract.view !== "string" ||
      typeof contract.status !== "string"
    ) {
      throw new Error(
        `Metric contract ${contract.id} must use string name/view/status`,
      );
    }

    if (!Array.isArray(contract.business_decision_links)) {
      throw new Error(
        `Metric contract ${contract.id} must use an array for business_decision_links`,
      );
    }

    const unresolvedMarker = unresolvedMarkerFor(contract.id);
    for (const field of SEMANTIC_CONTRACT_FIELDS) {
      if (!isExplicitUnresolvedValue(contract[field], unresolvedMarker)) {
        throw new Error(
          `Metric contract ${contract.id} field ${field} must be explicit ${unresolvedMarker} or null`,
        );
      }
    }
  }

  const blockedIds = contracts
    .filter((contract) => contract.status.startsWith("BLOCKED"))
    .map((contract) => contract.id)
    .sort();

  return {
    count: contracts.length,
    ids: contracts.map((contract) => contract.id).sort(),
    blockedIds,
  };
}

export { SCRIPT_DIR, REPO_ROOT };
