import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  M5_EXECUTION_PARTITIONS_PATH,
  validateM5ExecutionPartitions,
} from "./m5-execution-partitions.mjs";

function validateMutatedPartitions(
  mutate: (content: string) => string,
): () => void {
  const directory = mkdtempSync(join(tmpdir(), "m5-partitions-"));
  const path = join(directory, "m5_execution_partitions.md");
  const content = readFileSync(M5_EXECUTION_PARTITIONS_PATH, "utf8");

  writeFileSync(path, mutate(content), "utf8");

  return () => validateM5ExecutionPartitions({ partitionsPath: path });
}

describe("m5 execution partitions", () => {
  it("covers the exact authoritative 204 interaction IDs with no omissions", () => {
    const result = validateM5ExecutionPartitions({
      partitionsPath: M5_EXECUTION_PARTITIONS_PATH,
    });

    expect(result.sourceCount).toBe(204);
    expect(result.partitionCount).toBe(204);
    expect(result.missingIds).toEqual([]);
    expect(result.foreignIds).toEqual([]);
  });

  it("rejects markdown that does not contain exactly the five named Interaction IDs sections", () => {
    expect(
      validateMutatedPartitions((content) =>
        content.replace(
          "### 4. Help, Focus, And Keyboard Semantics",
          "### 4. Keyboard Semantics",
        ),
      ),
    ).toThrow(/Unexpected partition 4/u);
  });

  it("rejects declared per-section counts that do not match parsed IDs", () => {
    expect(
      validateMutatedPartitions((content) =>
        content.replace("- Rows: 67", "- Rows: 66"),
      ),
    ).toThrow(/Partition 2 declares 66 rows but lists 67/u);
  });

  it("rejects duplicate interaction IDs even when the global count still matches", () => {
    expect(
      validateMutatedPartitions((content) =>
        content.replace("INT-L1047-7130B498EE", "INT-L1036-D706AB99B6"),
      ),
    ).toThrow(/Duplicate partition interaction IDs/u);
  });

  it("rejects foreign interaction IDs outside the authoritative ledger set", () => {
    expect(
      validateMutatedPartitions((content) =>
        content.replace("INT-L1047-7130B498EE", "INT-L9999-FFFFFFFFFF"),
      ),
    ).toThrow(/Foreign partition interaction IDs/u);
  });
});
