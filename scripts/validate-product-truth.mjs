import {
  EXPECTED_METRIC_IDS,
  validateMetricContracts,
} from "./product-truth/metric-contracts.mjs";
import { readCsvRows } from "./product-truth/csv.mjs";
import { validateInteractionLedgerFile } from "./product-truth/interaction-ledger.mjs";
import { validateM5ExecutionPartitions } from "./product-truth/m5-execution-partitions.mjs";
import { validateM5InteractionGapLedger } from "./product-truth/m5-interaction-gap-ledger.mjs";

const requirementRows = readCsvRows(
  "docs/product_truth/requirement_ledger.csv",
);
const ids = requirementRows.map((row) => row.id);
const uniqueIds = new Set(ids);

if (ids.length !== EXPECTED_METRIC_IDS.length) {
  throw new Error(
    `Expected ${EXPECTED_METRIC_IDS.length} requirement IDs, found ${ids.length}`,
  );
}
if (uniqueIds.size !== ids.length) {
  throw new Error("Duplicate requirement IDs found");
}

const foreignIds = ids.filter((id) => !EXPECTED_METRIC_IDS.includes(id));
if (foreignIds.length > 0) {
  throw new Error(`Foreign requirement IDs found: ${foreignIds.join(", ")}`);
}

const missingIds = EXPECTED_METRIC_IDS.filter((id) => !uniqueIds.has(id));
if (missingIds.length > 0) {
  throw new Error(`Missing requirement IDs: ${missingIds.join(", ")}`);
}

const requiredRequirementColumns = [
  "id",
  "view_level",
  "name",
  "description",
  "status",
  "business_decision_linkage",
  "ui_evidence",
  "api_evidence",
  "sql_evidence",
  "auth_evidence",
  "audit_evidence",
  "test_evidence",
  "uat_evidence",
  "release_evidence",
];
const requirementHeaders = Object.keys(requirementRows[0] ?? {});
for (const column of requiredRequirementColumns) {
  if (!requirementHeaders.includes(column)) {
    throw new Error(`Missing requirement ledger column: ${column}`);
  }
}

const metricContracts = validateMetricContracts();
const interactions = validateInteractionLedgerFile();
const m5Interactions = validateM5InteractionGapLedger();
const m5ExecutionPartitions = validateM5ExecutionPartitions();

console.log(
  `product truth validation passed: ${ids.length} requirement IDs, ${metricContracts.count} metric contracts, ${interactions.rowCount} interactions (sourceVerified=${interactions.sourceVerified}), ${m5Interactions.rowCount} m5 interaction classifications, ${m5ExecutionPartitions.partitionCount} partitioned interactions`,
);
