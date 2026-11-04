import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCsvLine, readCsvRows } from "./csv.mjs";

// This is an offline traceability check, NOT v21 attachment parity, live UAT,
// clinical data validation, or approval of provisional classifications.
const PATH = "docs/product_truth/v21_interaction_delta.csv";
const HEADERS = [
  "v21_id",
  "v20_id_or_new",
  "decision_ref",
  "spec_range",
  "behavior",
  "disposition",
  "automated_test",
  "evidence_status",
];
const SCENARIOS = [
  ...Array.from(
    { length: 32 },
    (_, index) => `P${String(index + 1).padStart(2, "0")}`,
  ),
  ..."ABCDEF".split("").map((suffix) => `P28${suffix}`),
];
const DISPOSITIONS = new Set([
  "retained",
  "changed",
  "added",
  "superseded",
  "open",
]);
const EVIDENCE = new Set(["CODE", "UNVERIFIED", "BLOCKED"]);
const SECTIONS = new Set([
  "B",
  "C",
  "D.1",
  "D.3",
  "D.8",
  "D.10",
  "F",
  "G",
  "H",
  "L",
]);
const v20Ids = new Set(
  readCsvRows("docs/product_truth/interaction_ledger.csv").map(
    (row: { interaction_id: string }) => row.interaction_id,
  ),
);

// Curated partial evidence, not proof of the full v21 scenario. File existence
// alone cannot establish that an E2E test exercises the claimed behavior.
const PARTIAL_PROOF = {
  "V21-P11": {
    path: "tests/e2e/shell.spec.ts",
    anchor: 'name: "Back to Conversion Analysis"',
    limit: "fixture checks only one doctor-to-Conversion Back",
  },
  "V21-P31": {
    path: "tests/e2e/pet-capability-viewer.spec.ts",
    anchor: '.selectOption("KOCHI")',
    limit: "fixture checks only unit-level PET controls",
  },
  "V21-P32": {
    path: "tests/e2e/shell.spec.ts",
    anchor: "root.scrollWidth > window.innerWidth",
    limit: "fixture checks only document horizontal overflow",
  },
} as const;

// These v20 controls are easy to confuse with nearby v21 scenarios. NEW means
// no defensible old control was linked, not that the v21 behavior is approved.
const V20_SEMANTIC_GUARDS = {
  "V21-P13": { id: "INT-L3005-12F1B10559", handler: "onclick:togglecardio" },
  "V21-P14": { id: "NEW", handler: "" },
  "V21-P22": { id: "NEW", handler: "" },
  "V21-P28A": { id: "NEW", handler: "" },
  "V21-P30": { id: "NEW", handler: "" },
} as const;

type Row = Record<(typeof HEADERS)[number], string>;

function validate(rows: Row[]) {
  const seen = new Set<string>();
  const covered = new Set<string>();
  const codeLinks = new Set<string>();
  const ledger = readCsvRows(
    "docs/product_truth/interaction_ledger.csv",
  ) as Array<{
    interaction_id: string;
    [key: string]: string;
  }>;
  for (const row of rows) {
    expect(row.v21_id, "stable versioned ID").toMatch(/^V21-[A-Z0-9-]+$/);
    expect(seen.has(row.v21_id), `duplicate ${row.v21_id}`).toBe(false);
    seen.add(row.v21_id);
    expect(
      row.v20_id_or_new === "NEW" || v20Ids.has(row.v20_id_or_new),
      `${row.v21_id}: unknown v20 reference`,
    ).toBe(true);
    // Version-qualified S references prevent collisions with the older OPEN IDs.
    const decision = /^S-v2\.1:(?:D-(\d{2})|(.+))$/.exec(row.decision_ref);
    expect(
      decision,
      `${row.v21_id}: versioned decision reference`,
    ).not.toBeNull();
    if (decision?.[1]) {
      const number = Number(decision[1]);
      expect(
        number,
        `${row.v21_id}: decision in register`,
      ).toBeGreaterThanOrEqual(1);
      expect(number, `${row.v21_id}: decision in register`).toBeLessThanOrEqual(
        53,
      );
      expect([2, 51], `${row.v21_id}: superseded decision`).not.toContain(
        number,
      );
    } else {
      expect(
        SECTIONS.has(decision?.[2] ?? ""),
        `${row.v21_id}: known section`,
      ).toBe(true);
    }
    const range = /^S:(\d+)-(\d+)$/.exec(row.spec_range);
    expect(range, `${row.v21_id}: source line range`).not.toBeNull();
    if (range) {
      expect(Number(range[1])).toBeLessThanOrEqual(Number(range[2]));
      expect(Number(range[1])).toBeGreaterThanOrEqual(1);
      expect(Number(range[2])).toBeLessThanOrEqual(715);
    }
    expect(
      row.behavior.trim().length,
      `${row.v21_id}: behavior`,
    ).toBeGreaterThan(8);
    expect(
      DISPOSITIONS.has(row.disposition),
      `${row.v21_id}: disposition`,
    ).toBe(true);
    if (row.disposition === "added") {
      expect(row.v20_id_or_new, `${row.v21_id}: new behavior needs NEW`).toBe(
        "NEW",
      );
    }
    expect(EVIDENCE.has(row.evidence_status), `${row.v21_id}: evidence`).toBe(
      true,
    );
    if (row.automated_test === "NONE") {
      expect(row.evidence_status, `${row.v21_id}: no code proof`).not.toBe(
        "CODE",
      );
    } else {
      expect(row.automated_test, `${row.v21_id}: test path`).toMatch(
        /^(?:tests\/e2e\/|apps\/web\/src\/shell\/)[\w/-]+\.test\.ts$|^tests\/e2e\/[\w/-]+\.spec\.ts$/,
      );
      expect(
        existsSync(row.automated_test),
        `${row.v21_id}: test file exists`,
      ).toBe(true);
      expect(row.evidence_status, `${row.v21_id}: linked fixture proof`).toBe(
        "CODE",
      );
    }
    if (row.evidence_status === "CODE") {
      const proof = PARTIAL_PROOF[row.v21_id as keyof typeof PARTIAL_PROOF];
      expect(
        proof,
        `${row.v21_id}: review partial proof before claiming CODE`,
      ).toBeDefined();
      if (proof) {
        expect(row.automated_test, `${row.v21_id}: matching fixture`).toBe(
          proof.path,
        );
        expect(row.behavior, `${row.v21_id}: disclose partial scope`).toContain(
          proof.limit,
        );
        expect(
          readFileSync(proof.path, "utf8"),
          `${row.v21_id}: fixture anchor`,
        ).toContain(proof.anchor);
      }
      codeLinks.add(row.v21_id);
    }
    const guard =
      V20_SEMANTIC_GUARDS[row.v21_id as keyof typeof V20_SEMANTIC_GUARDS];
    if (guard) {
      expect(row.v20_id_or_new, `${row.v21_id}: audited old control`).toBe(
        guard.id,
      );
      if (guard.handler) {
        expect(
          Object.values(
            ledger.find((entry) => entry.interaction_id === guard.id) ?? {},
          ).join("|"),
          `${row.v21_id}: old handler identity`,
        ).toContain(guard.handler);
      }
    }
    const scenario = /^V21-(P(?:0[1-9]|[12][0-9]|3[0-2]|28[A-F]))$/.exec(
      row.v21_id,
    )?.[1];
    if (scenario) {
      covered.add(scenario);
      expect(
        row.behavior
          .toUpperCase()
          .startsWith(scenario.replace(/^P0/, "P") + " "),
      ).toBe(true);
      // No scenario is silently treated as accepted. CODE links only a partial
      // offline test; human exact-role / direct-API proof is still outstanding.
      expect(["CODE", "UNVERIFIED", "BLOCKED"]).toContain(row.evidence_status);
    }
  }
  expect([...covered].sort()).toEqual([...SCENARIOS].sort());
  expect([...codeLinks].sort()).toEqual(Object.keys(PARTIAL_PROOF).sort());
  expect(rows).toHaveLength(40);
}

describe("v21 provisional interaction delta / acceptance trace", () => {
  it("has exact schema and no malformed CSV rows", () => {
    const lines = readFileSync(PATH, "utf8").trimEnd().split(/\r?\n/);
    expect(parseCsvLine(lines[0])).toEqual(HEADERS);
    for (const [index, line] of lines.entries()) {
      expect(parseCsvLine(line), `CSV line ${index + 1}`).toHaveLength(
        HEADERS.length,
      );
    }
  });

  it("validates references and explicitly traces all 38 P scenarios", () => {
    const rows = readCsvRows(PATH) as Row[];
    validate(rows);
    // Matrix for human review: CODE is fixture/partial only; none is LIVE.
    const outstanding = rows.filter((row) => row.evidence_status !== "CODE");
    expect(outstanding.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.evidence_status !== "LIVE")).toBe(true);
  });

  it("rejects duplicates, invalid states, missing scenarios and invented old IDs", () => {
    const original = readCsvRows(PATH) as Row[];
    const mutate = (key: keyof Row, value: string) =>
      original.map((row, index) =>
        index === 0 ? { ...row, [key]: value } : row,
      );
    expect(() => validate(mutate("v21_id", original[1].v21_id))).toThrow();
    expect(() => validate(mutate("disposition", "approved"))).toThrow();
    expect(() => validate(mutate("evidence_status", "LIVE"))).toThrow();
    expect(() => validate(mutate("v20_id_or_new", "INT-FAKE"))).toThrow();
    expect(() =>
      validate(
        original.map((row, index) =>
          index === 3 ? { ...row, disposition: "added" } : row,
        ),
      ),
    ).toThrow();
    expect(() => validate(mutate("decision_ref", "S-v1:D-01"))).toThrow();
    expect(() => validate(original.slice(1))).toThrow();
    const alter = (id: string, field: keyof Row, value: string) =>
      original.map((row) =>
        row.v21_id === id ? { ...row, [field]: value } : row,
      );
    expect(() =>
      validate(alter("V21-P10", "evidence_status", "CODE")),
    ).toThrow();
    expect(() =>
      validate(
        alter(
          "V21-P21",
          "automated_test",
          "tests/e2e/v20-feature-interactions.spec.ts",
        ),
      ),
    ).toThrow();
    expect(() =>
      validate(
        alter(
          "V21-P26",
          "automated_test",
          "tests/e2e/v20-feature-interactions.spec.ts",
        ),
      ),
    ).toThrow();
    expect(() =>
      validate(alter("V21-P14", "v20_id_or_new", "INT-L3005-12F1B10559")),
    ).toThrow();
    expect(() =>
      validate(alter("V21-P30", "v20_id_or_new", "INT-L3025-78023BA5CA")),
    ).toThrow();
    expect(() =>
      validate(alter("V21-P31", "behavior", "P31 PET is hidden everywhere")),
    ).toThrow();
  });
});
