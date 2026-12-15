import { expect, it } from "vitest";
import { reportMatrix } from "../src/octa/platform/report-matrix.js";
import { FLASH_HEADERS } from "../src/octa/data/payload.js";

// Owner request 2026-12-05: totals on every report, departments once with their doctors beneath.

it("Flash: department totals, doctors beneath without the department, a grand total", () => {
  const rows = [
    ["Cardiology", "Dr A", 100, 10, 4, 3, 1.5, 40, 50, 5, 6, -1, 2, 20],
    [
      "Cardiology",
      "Dr B",
      50,
      0,
      0,
      0,
      null,
      null,
      null,
      2,
      null,
      null,
      0,
      null,
    ],
    ["Urology", "Dr C", 20, 5, 1, 1, 0.5, 20, null, 10, 4, 6, 3, 60],
  ];
  const m = reportMatrix(FLASH_HEADERS, rows);
  expect(m.map((r) => [r[0], r[1]])).toEqual([
    ["Cardiology", "Total"],
    ["", "Dr A"],
    ["", "Dr B"],
    ["Urology", "Total"],
    ["", "Dr C"],
    ["Total", ""],
  ]);
  const card = m[0]!;
  expect(card.slice(2, 7)).toEqual([150, 10, 4, 3, 1.5]);
  expect(card[7]).toBe(40); // 4 ÷ 10, Dr B advised none
  expect(card[8]).toBeNull(); // LMTD can't be rebuilt
  expect(card[9]).toBeCloseTo((5 * 100 + 2 * 50) / 150, 10); // HIS ÷ billed: 6 ÷ 150 × 100
  expect(card[11]).toBeNull();
  expect(card[12]).toBe(2);
  expect(card[13]).toBe(20);
  const grand = m.at(-1)!;
  expect(grand.slice(2, 7)).toEqual([170, 15, 5, 4, 2]);
  expect(grand[7]).toBeCloseTo((5 / 15) * 100, 10);
  expect(grand[13]).toBeCloseTo((5 / 15) * 100, 10);
});

it("MoM: month pairs add, rates are rebuilt from their parts, a masked count stays unknown", () => {
  const headers = [
    "Department",
    "Doctor",
    "Apr 26 Adv-Adm",
    "OPD Billed",
    "OPD Captured",
    "Compliance %",
    "Advised from Captured",
    "Advised %",
    "Revenue",
    "Pipeline Remarks",
  ];
  const rows = [
    ["Cardiology", "Dr A", "3-1", 10, 8, 0.8, 4, 0.5, null, "x"],
    ["Cardiology", "Dr B", "2-2", 30, 12, 0.4, 6, 0.5, 100000, null],
  ];
  const [dept] = reportMatrix(headers, rows);
  expect(dept).toEqual([
    "Cardiology",
    "Total",
    "5-3",
    40,
    20,
    0.5, // (8 + 12) matched ÷ 40 billed
    10,
    0.5,
    100000,
    null,
  ]);
  expect(reportMatrix(headers, rows)).toHaveLength(3); // one department: no grand total
  const masked = reportMatrix(headers, [
    ["Cardiology", "Dr A", "1-0", null, 2, null, 1, 0.5, 0, null],
  ]);
  expect(masked[0]![3]).toBeNull();
  expect(masked[0]![5]).toBeNull();
});

it("a grid that is not Department × Doctor is left as it came", () => {
  const rows = [["x", 1]];
  expect(reportMatrix(["Lead", "Value"], rows)).toBe(rows);
});
