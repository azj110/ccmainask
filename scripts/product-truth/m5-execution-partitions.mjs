import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readCsvRows } from "./csv.mjs";
import { validateM5InteractionGapLedger } from "./m5-interaction-gap-ledger.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const M5_EXECUTION_PARTITIONS_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "m5_execution_partitions.md",
);

const INTERACTION_ID_PATTERN = /INT-L\d+-[A-Z0-9]+/gu;
const EXPECTED_PARTITIONS = [
  "Frontend Shell State And Route Completion",
  "Frontend Feature Interaction Surfaces",
  "Governed Configuration And Report Builder Surfaces",
  "Help, Focus, And Keyboard Semantics",
  "Governed Secure Replacements",
];

function parsePartitionSections(content) {
  const sectionPattern = /^### (\d+)\. (.+)$/gmu;
  const matches = [...content.matchAll(sectionPattern)];
  const interactionListHeadings =
    content.match(/^- Interaction IDs:$/gmu) ?? [];

  if (matches.length !== EXPECTED_PARTITIONS.length) {
    throw new Error(
      `Expected exactly ${EXPECTED_PARTITIONS.length} execution partitions, found ${matches.length}`,
    );
  }

  if (interactionListHeadings.length !== EXPECTED_PARTITIONS.length) {
    throw new Error(
      `Expected exactly ${EXPECTED_PARTITIONS.length} Interaction IDs lists, found ${interactionListHeadings.length}`,
    );
  }

  return matches.map((match, index) => {
    const ordinal = Number(match[1]);
    const title = match[2];
    const expectedTitle = EXPECTED_PARTITIONS[index];
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? content.length;
    const body = content.slice(start, end);
    const countMatch = body.match(
      /^- (?:Reviewed rows|Rows|Missing rows): (\d+)$/mu,
    );
    const idsHeadingIndex = body.search(/^- Interaction IDs:$/mu);

    if (ordinal !== index + 1 || title !== expectedTitle) {
      throw new Error(
        `Unexpected partition ${index + 1}: ${ordinal}. ${title}`,
      );
    }

    if (!countMatch) {
      throw new Error(`Missing declared row count for partition ${ordinal}`);
    }

    if (idsHeadingIndex < 0) {
      throw new Error(`Missing Interaction IDs list for partition ${ordinal}`);
    }

    const idsBody = body.slice(idsHeadingIndex);
    const nextBullet = idsBody
      .slice("- Interaction IDs:".length)
      .search(/^- [A-Z]/mu);

    if (nextBullet >= 0) {
      throw new Error(
        `Interaction IDs list for partition ${ordinal} is not the final section block`,
      );
    }

    const interactionIds = idsBody.match(INTERACTION_ID_PATTERN) ?? [];
    const declaredCount = Number(countMatch[1]);

    if (interactionIds.length !== declaredCount) {
      throw new Error(
        `Partition ${ordinal} declares ${declaredCount} rows but lists ${interactionIds.length} interaction IDs`,
      );
    }

    return {
      ordinal,
      title,
      declaredCount,
      interactionIds,
    };
  });
}

export function validateM5ExecutionPartitions({
  partitionsPath = M5_EXECUTION_PARTITIONS_PATH,
} = {}) {
  const sourceIds = readCsvRows(
    "docs/product_truth/interaction_ledger.csv",
  ).map((row) => row.interaction_id);
  const content = readFileSync(partitionsPath, "utf8");
  const sections = parsePartitionSections(content);
  const partitionIds = sections.flatMap((section) => section.interactionIds);
  const sourceSet = new Set(sourceIds);
  const seen = new Set();
  const duplicates = [];

  for (const interactionId of partitionIds) {
    if (seen.has(interactionId)) {
      duplicates.push(interactionId);
      continue;
    }

    seen.add(interactionId);
  }

  const missingIds = sourceIds.filter(
    (interactionId) => !seen.has(interactionId),
  );
  const foreignIds = partitionIds.filter(
    (interactionId) => !sourceSet.has(interactionId),
  );
  const sourceRowCountMatch = content.match(
    /Source interaction rows:\s+(\d+)/u,
  );
  const statusTotalsMatch = content.match(
    /Status totals:\s+conforming=(\d+), missing=(\d+), partial=(\d+)/u,
  );
  const ledgerSummary = validateM5InteractionGapLedger();

  if (duplicates.length > 0) {
    throw new Error(
      `Duplicate partition interaction IDs: ${duplicates.join(", ")}`,
    );
  }

  if (foreignIds.length > 0) {
    throw new Error(
      `Foreign partition interaction IDs: ${foreignIds.join(", ")}`,
    );
  }

  if (missingIds.length > 0) {
    throw new Error(
      `Missing partition interaction IDs: ${missingIds.join(", ")}`,
    );
  }

  if (seen.size !== sourceSet.size) {
    throw new Error("Partition interaction ID set size does not match source");
  }

  if (
    !sourceRowCountMatch ||
    Number(sourceRowCountMatch[1]) !== sourceIds.length
  ) {
    throw new Error(
      "Partition source interaction total does not match the ledger",
    );
  }

  if (
    !statusTotalsMatch ||
    Number(statusTotalsMatch[1]) !== (ledgerSummary.byStatus.conforming ?? 0) ||
    Number(statusTotalsMatch[2]) !== (ledgerSummary.byStatus.missing ?? 0) ||
    Number(statusTotalsMatch[3]) !== (ledgerSummary.byStatus.partial ?? 0)
  ) {
    throw new Error(
      "Partition status totals do not match the implementation ledger",
    );
  }

  return {
    sourceCount: sourceIds.length,
    partitionCount: partitionIds.length,
    missingIds,
    foreignIds,
  };
}
