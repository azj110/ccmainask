import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCsvLine, readCsvRows } from "./csv.mjs";

const ledgerPath = new URL(
  "../../docs/product_truth/requirement_ledger.csv",
  import.meta.url,
);
const mappingPath = new URL(
  "../../docs/product_truth/v21_metric_reconciliation.csv",
  import.meta.url,
);
const contractDirectory = new URL(
  "../../data/contracts/metrics/",
  import.meta.url,
);
const headers = [
  "id",
  "legacy_name",
  "v21_name",
  "decision_ref",
  "disposition",
  "source_status",
  "proof_ref",
  "approval_status",
];

// Exact visible-name cells from S §E:344-369. S is an intake attachment outside
// the reviewed checkpoint, so the snapshot keeps the gate runnable offline.
// V21_SPEC_PATH additionally checks the original document when available.
const sectionE = new Map<number, string>([
  [346, "Compliance %"],
  [347, "Advised %"],
  [348, "OP to IP % / Advised to IP %"],
  [349, "OP to OPP % / Advised to OPP %"],
  [350, "OP to PET % / Advised to PET-CT %"],
  [351, "OP to CT % / Advised to CT %"],
  [352, "OP to MRI % / Advised to MRI %"],
  [353, "OP to LINAC % / Advised to LINAC %"],
  [354, "Pharmacy conversion"],
  [355, "Lab conversion"],
  [356, "Admission Volume"],
  [357, "Revenue"],
  [358, "Open pipeline (count)"],
  [359, "Pipeline value"],
  [360, "Stale share"],
  [361, "SLM to Pipeline Ratio"],
  [362, "Aged out"],
  [363, "Follow-up Completed"],
  [364, "Call Not Attempted"],
  [365, "Follow-up Attempted but Not Completed"],
  [366, "Organic Conversion"],
  [367, "Inorganic Conversion"],
  [368, "How You Compare"],
  [369, "Procedure Mix"],
]);

function readMapping(content: string) {
  const [header, ...lines] = content.trimEnd().split(/\r?\n/u);
  expect(parseCsvLine(header)).toEqual(headers);
  for (const line of lines)
    expect(parseCsvLine(line)).toHaveLength(headers.length);
  return lines.map((line) =>
    Object.fromEntries(
      headers.map((key, index) => [key, parseCsvLine(line)[index]]),
    ),
  );
}

const ledger = readCsvRows(ledgerPath);
const mapping = readMapping(readFileSync(mappingPath, "utf8"));
const retained = ledger.filter(
  (row: { id: string }) => !row.id.startsWith("X"),
);
const deferred = ledger.filter((row: { id: string }) => row.id.startsWith("X"));

describe("v2.1 metric reconciliation — draft, not PM approval", () => {
  it("enumerates the actual ledger and contracts: 52 distinct retained IDs plus all four deferred IDs", () => {
    expect(retained).toHaveLength(52);
    expect(deferred.map((row: { id: string }) => row.id)).toEqual([
      "X1",
      "X2",
      "X3",
      "X4",
    ]);
    expect(mapping).toHaveLength(56);
    expect(new Set(mapping.map((row) => row.id)).size).toBe(56);
    expect(mapping.slice(0, 52).map((row) => row.id)).toEqual(
      retained.map((row: { id: string }) => row.id),
    );
    expect(mapping.slice(52).map((row) => row.id)).toEqual(
      deferred.map((row: { id: string }) => row.id),
    );
    const contracts = readdirSync(contractDirectory).filter((name) =>
      name.endsWith(".json"),
    );
    expect(
      new Set(contracts.map((name) => name.replace(/\.json$/u, ""))),
    ).toEqual(new Set(ledger.map((row: { id: string }) => row.id)));
    for (const [index, row] of mapping.entries()) {
      const source = ledger[index] as { id: string; name: string };
      expect(row.legacy_name).toBe(source.name);
      expect(row.proof_ref).toContain(`L:${index + 2}; M/${row.id}.json; S:`);
      expect(
        JSON.parse(
          readFileSync(new URL(`${row.id}.json`, contractDirectory), "utf8"),
        ).name,
      ).toBe(source.name);
    }
  });

  it("references real Section E names only, and leaves non-equivalences blocked", () => {
    for (const row of mapping.slice(0, 52)) {
      expect(row.decision_ref).toContain("OPEN-5");
      expect(["retained", "revised", "blocked"]).toContain(row.disposition);
      const lines = [...row.proof_ref.matchAll(/S:E:(\d+)(?:-(\d+))?/gu)];
      expect(lines).toHaveLength(1);
      const start = Number(lines[0][1]);
      const end = Number(lines[0][2] ?? start);
      expect(start).toBeGreaterThanOrEqual(340);
      expect(end).toBeLessThanOrEqual(371);
      if (row.disposition === "blocked") {
        expect(row.v21_name).toBe("UNRESOLVED");
      } else {
        expect(start).toBeGreaterThanOrEqual(346);
        expect(end).toBeLessThanOrEqual(369);
        const names = Array.from({ length: end - start + 1 }, (_, i) =>
          sectionE.get(start + i),
        );
        expect(names).not.toContain(undefined);
        for (const name of row.v21_name.split(" / ")) {
          // The full Section E visible cell can itself contain a slash.
          expect(names.some((candidate) => candidate?.includes(name))).toBe(
            true,
          );
        }
      }
    }
    // The input does not prove prescription capture equals written-prescription
    // compliance or advised-to-admit equals advised share.
    for (const id of ["C4", "U4", "C5", "U5"]) {
      expect(mapping.find((row) => row.id === id)?.disposition).toBe("blocked");
    }
  });

  it("keeps every unapproved source and semantic decision explicitly unresolved", () => {
    for (const row of mapping) {
      expect(row.source_status).toBe("UNRESOLVED");
      expect(row.approval_status).toBe("UNRESOLVED");
      expect(row.decision_ref).not.toBe("");
      expect(row.proof_ref).not.toBe("");
    }
    for (const row of mapping.slice(52)) {
      expect(row.disposition).toBe("deferred");
      expect(row.decision_ref).toContain("D-36");
    }
    const x4 = mapping.find((row) => row.id === "X4");
    expect(x4?.decision_ref).toContain("D-09");
    expect(x4?.v21_name).toContain("UNRESOLVED");
    expect(x4?.proof_ref).toContain("CONFLICT unresolved");
    expect(mapping.filter((row) => row.id === "X4")).toHaveLength(1);
  });

  it("checks the original S Section E and decision wording when provided", () => {
    if (!process.env.V21_SPEC_PATH) return;
    const spec = readFileSync(process.env.V21_SPEC_PATH, "utf8").split(
      /\r?\n/u,
    );
    for (const [line, name] of sectionE) {
      expect(spec[line - 1]?.split("|")[1]?.trim()).toBe(name);
    }
    expect(spec[370]).toContain("OPEN-5");
    expect(spec[582]).toContain("D-09");
    expect(spec[609]).toContain("D-36");
  });
});
