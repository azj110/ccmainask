import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_INTERACTION_LEDGER_ROWS,
  EXPECTED_SOURCE_HASH,
  INTERACTION_LEDGER_PATH,
  SOURCE_PATH,
  generateInteractionRows,
  validateInteractionLedgerFile,
} from "./interaction-ledger.mjs";

describe("interaction ledger generation", () => {
  it.skipIf(process.env.ASTER_PRODUCT_TRUTH_MODE === "portable")(
    "derives deterministic rows from the exact attached v20 source",
    () => {
      const result = validateInteractionLedgerFile({
        sourcePath: SOURCE_PATH,
        ledgerPath: INTERACTION_LEDGER_PATH,
      });

      expect(result.sourceVerified).toBe(true);
      expect(result.sourceHash).toBe(EXPECTED_SOURCE_HASH);
      expect(result.rowCount).toBe(EXPECTED_INTERACTION_LEDGER_ROWS);
      expect(result.categories).toContain("keyboard");
    },
  );

  it.skipIf(process.env.ASTER_PRODUCT_TRUTH_MODE === "portable")(
    "uses stable evidence-derived ids instead of positional numbering",
    () => {
      const rows = generateInteractionRows(SOURCE_PATH);
      const ids = rows.map((row) => row.interaction_id);

      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id) => /^INT-L\d+-[A-F0-9]{10}$/.test(id))).toBe(true);
    },
  );

  it("portable mode validates committed ledger without source-path access", () => {
    const result = validateInteractionLedgerFile({
      sourcePath: "does-not-exist-at-this-path.html",
      ledgerPath: INTERACTION_LEDGER_PATH,
      mode: "portable",
    });

    expect(result.sourceVerified).toBe(false);
    expect(result.rowCount).toBe(EXPECTED_INTERACTION_LEDGER_ROWS);
  });

  it("portable mode rejects ledger artifacts with an unexpected SHA-256 digest", () => {
    const brokenLedgerPath = join(
      tmpdir(),
      `interaction-ledger-${Date.now()}-${Math.random()}.csv`,
    );
    const originalRows = readFileSync(INTERACTION_LEDGER_PATH, "utf8");
    const mutatedRows = originalRows.replace("TBD", "XXX");

    writeFileSync(brokenLedgerPath, mutatedRows);

    try {
      expect(() =>
        validateInteractionLedgerFile({
          mode: "portable",
          ledgerPath: brokenLedgerPath,
          sourcePath: "does-not-exist-at-this-path.html",
        }),
      ).toThrow(/interaction ledger artifact digest/);
    } finally {
      unlinkSync(brokenLedgerPath);
    }
  });
});
