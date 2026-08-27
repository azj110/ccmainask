import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readCsvRows, stringifyCsv } from "./csv.mjs";
import {
  M5_INTERACTION_GAP_LEDGER_PATH,
  REQUIRED_M5_INTERACTION_GAP_COLUMNS,
  validateM5InteractionGapLedger,
} from "./m5-interaction-gap-ledger.mjs";

describe("m5 interaction implementation-gap ledger", () => {
  function makeRows() {
    return readCsvRows("docs/product_truth/interaction_ledger.csv").map(
      (row) => ({
        interaction_id: row.interaction_id,
        category: row.category,
        expected_behavior: row.expected_behavior,
        disposition: row.disposition,
        current_status: "missing",
        evidence_refs: "",
        gap: "Fixture gap for validator coverage.",
        implementation_owner: "m5-ledger",
        recommended_layer: "frontend-feature",
      }),
    );
  }

  function withTempLedger(
    rows: Array<Record<string, string>>,
    callback: (ledgerPath: string) => void,
  ) {
    const directory = mkdtempSync(join(tmpdir(), "m5-ledger-"));
    const ledgerPath = join(directory, "ledger.csv");
    writeFileSync(
      ledgerPath,
      stringifyCsv(rows, REQUIRED_M5_INTERACTION_GAP_COLUMNS),
    );

    try {
      callback(ledgerPath);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }

  it("rejects a missing row", () => {
    withTempLedger(makeRows().slice(1), (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /Expected 204 M5 interaction rows/,
      );
    });
  });

  it("rejects a duplicate interaction ID", () => {
    const rows = makeRows();
    rows[1].interaction_id = rows[0].interaction_id;

    withTempLedger(rows, (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /Duplicate M5 interaction ID/,
      );
    });
  });

  it("rejects an unknown status", () => {
    const rows = makeRows();
    rows[0].current_status = "unknown";

    withTempLedger(rows, (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /Unexpected M5 current_status/,
      );
    });
  });

  it("rejects missing conforming evidence and missing nonconforming gap text", () => {
    const rowsWithMissingEvidence = makeRows();
    rowsWithMissingEvidence[0].current_status = "conforming";

    withTempLedger(rowsWithMissingEvidence, (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /requires repo path:line or named automated test evidence/,
      );
    });

    const rowsWithMissingGap = makeRows();
    rowsWithMissingGap[0].gap = "";

    withTempLedger(rowsWithMissingGap, (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /requires a concrete gap/,
      );
    });
  });

  it("rejects source ID mismatches even when row count is correct", () => {
    const rows = makeRows();
    rows[0].interaction_id = "INT-L1036-AAAAAAAAAA";

    withTempLedger(rows, (ledgerPath) => {
      expect(() => validateM5InteractionGapLedger({ ledgerPath })).toThrow(
        /source mismatch/,
      );
    });
  });

  it("validates the real implementation-gap ledger", () => {
    const result = validateM5InteractionGapLedger({
      ledgerPath: M5_INTERACTION_GAP_LEDGER_PATH,
    });

    expect(result.rowCount).toBe(204);
    expect(
      Object.values(result.byStatus).reduce((sum, count) => sum + count, 0),
    ).toBe(204);
    expect(result.byStatus).toEqual({
      conforming: 25,
      missing: 128,
      partial: 51,
    });
    expect(readFileSync(M5_INTERACTION_GAP_LEDGER_PATH, "utf8")).toContain(
      "current_status",
    );
  });
});
