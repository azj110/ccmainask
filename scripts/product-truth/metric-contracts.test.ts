import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  METRIC_CONTRACT_DIR,
  validateMetricContracts,
} from "./metric-contracts.mjs";

describe("metric contract validation", () => {
  it("requires exactly one unresolved-safe contract for each required metric id", () => {
    const result = validateMetricContracts(METRIC_CONTRACT_DIR);

    expect(result.count).toBe(56);
    expect(result.ids).toContain("F1");
    expect(result.ids).toContain("X4");
    expect(result.blockedIds).toEqual(["X1"]);
  });

  it("rejects a contract whose id does not match its filename", () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "aster-metrics-"));
    cpSync(METRIC_CONTRACT_DIR, fixtureDir, { recursive: true });

    try {
      const f1Path = join(fixtureDir, "F1.json");
      const f2Path = join(fixtureDir, "F2.json");
      const f1 = readFileSync(f1Path, "utf8");
      const f2 = readFileSync(f2Path, "utf8");
      writeFileSync(f1Path, f2);
      writeFileSync(f2Path, f1);

      expect(() => validateMetricContracts(fixtureDir)).toThrow(
        "filename/id mismatch",
      );
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
