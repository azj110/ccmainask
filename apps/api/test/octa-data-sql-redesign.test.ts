import { afterEach, expect, it, vi } from "vitest";
import {
  createMetricsLoader as billedLoader,
  type AggregateSource,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { metricFixture, leadRow } from "./fixtures/metric-sqlite.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));

const FACILITY = "CARE Hospital Hi-Tech City";
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  base: "op",
  payor: "All",
  casemix: "All",
};
const seed = () => {
  const f = metricFixture("2026-04-01");
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "RAW A"],
    ["HITECH", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
    ["BANJARA", "OP B", "B", "Neurology", "Dr B", "Raw B", "RAW B"],
    ["BANJARA", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
  ]);
  f.insert("arpd", [["Hi-Tech", "cardiology", 1000]]);
  f.insert("opvisit", [
    ["HITECH CITY", "2026-03-10", "1", "OP A", "CASH PATIENT"],
    ["HITECH CITY", "2026-03-11", "2", "OP A", "TPA Credit"],
    ["HITECH CITY", "2026-03-12", "3", "OP A", "ESI/CGHS Cash"],
    ["Banjara", "2026-03-10", "1", "OP B", "CASH PATIENT"],
  ]);
  f.insert("opd_captured_ultimate", [
    leadRow("hitech", "A", "1", { date: "2026-03-10", converted: 1 }),
    // Payor from the admission wins over the visit's.
    leadRow("hitech", "A", "2", { date: "2026-03-11", payor: "ESI/CGHS Cash" }),
    // No admission payor: the visit decides.
    leadRow("hitech", "A", "3", { date: "2026-03-12" }),
    // No payor anywhere counts as everything else.
    leadRow("hitech", "A", "9", { date: "2026-03-13" }),
    leadRow("banjaraip", "B", "1", { date: "2026-03-10", converted: 1 }),
  ]);
  f.insert("admission_report", [
    [FACILITY, "2026-03-10", "OPD", 1, "OP A", "RAW A", "CASH PAYING"],
    [FACILITY, "2026-03-11", "OPD", 2, "OP A", "RAW A", "MEDI TPA (Credit)"],
    [FACILITY, "2026-03-12", "OPD", 3, "OP A", "RAW A", "STAFF CO"],
    [FACILITY, "2026-03-13", "OPD", 4, "OP A", "RAW A", "UNKNOWN CO"],
    [FACILITY, "2026-03-14", "OPD", 5, "OP A", "RAW A", "TWO TYPE CO"],
  ]);
  f.insert("master", [
    [
      FACILITY,
      "2026-03-10 09:00:00",
      "OP A",
      "1",
      "CT SCAN",
      "IMAGING",
      "CASH PAYING",
      "CASH PATIENT",
    ],
    [
      FACILITY,
      "2026-03-11",
      "OP A",
      "2",
      "CT SCAN",
      "IMAGING",
      "MEDI TPA (Credit)",
      "TPA Credit",
    ],
    [
      FACILITY,
      "2026-03-12",
      "OP A",
      "3",
      "MRI",
      "IMAGING",
      "STAFF CO",
      "ESI/CGHS Cash",
    ],
    [
      FACILITY,
      "2026-03-13",
      "OP A",
      "1",
      "OTHER",
      "LABORATORY",
      "TWO TYPE CO",
      "TPA Credit",
    ],
    [
      FACILITY,
      "2026-03-14",
      "OP A",
      "1",
      "OTHER",
      "LABORATORY",
      "TWO TYPE CO",
      "ESI/CGHS Cash",
    ],
  ]);
  return f;
};

afterEach(() => vi.restoreAllMocks());

it("reads every selected unit in one statement per fact table, never per unit", async () => {
  const f = seed();
  try {
    const load = createMetricsLoader(f.source);
    const unitKeys = ["hitech", "banjara", "copc", "nampally", "raipur"];
    // Five fact tables, and OPP/LINAC/USG's read of the lists' copy.
    await load({ ...filter, unitKeys });
    expect(f.statements).toHaveLength(6);
    f.statements.length = 0;
    await load({ ...filter, unitKeys }, true);
    expect(f.statements).toHaveLength(6);
    for (const { sql } of f.statements) {
      // A second reference would evaluate the whole view again.
      expect(
        sql.split("care.opd_captured_ultimate").length,
      ).toBeLessThanOrEqual(2);
      expect(sql).not.toMatch(/"invoice date"::date BETWEEN/);
    }
  } finally {
    f.close();
  }
});

it("reads history apart from the current window, without the pipeline snapshot", async () => {
  const f = seed();
  try {
    const load = createMetricsLoader(f.source);
    const full = await load(filter, true);
    f.statements.length = 0;
    const history = await load(filter, "history");
    expect(history.units).toEqual([]);
    expect(f.statements).toHaveLength(6);
    expect(
      f.statements.some(({ sql }) => sql.includes("'open'::varchar")),
    ).toBe(false);
    expect(history.periods!.months).toEqual(full.periods!.months);
    expect(history.periods!.previous).toEqual(full.periods!.previous);
  } finally {
    f.close();
  }
});

it("a failed statement blanks only its own metrics", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const f = seed();
  const failing =
    (marker: string): AggregateSource =>
    async (sql, params) => {
      if (sql.includes(marker)) throw new Error("private");
      return f.source(sql, params);
    };
  try {
    const noHeadline = (
      await createMetricsLoader(failing("headline_admissions"))(filter)
    ).units[0];
    expect(noHeadline.metrics.C3.value).toBe(3);
    expect(noHeadline.metrics.G3.status).toBe("available");
    expect(noHeadline.metrics.C4.status).toBe("available");
    for (const id of ["G1", "C2", "X4"])
      expect(noHeadline.metrics[id]).toMatchObject({
        value: null,
        status: "unavailable",
        reason: "Aggregate source query failed",
      });

    const noLeads = (await createMetricsLoader(failing("scan AS"))(filter))
      .units[0];
    expect(noLeads.metrics.C3.value).toBe(3);
    expect(noLeads.metrics.G3.status).toBe("available");
    expect(noLeads.metrics.C7.status).toBe("unavailable");
    expect(noLeads.metrics.U11.status).toBe("unavailable");
    expect(noLeads.metrics.U12.status).toBe("unavailable");

    const noVisits = (
      await createMetricsLoader(failing("headline_op_rows"))(filter)
    ).units[0];
    expect(noVisits.metrics.C3.status).toBe("unavailable");
    expect(noVisits.facts.captured).toBe(4);

    const noLabels = (
      await createMetricsLoader(failing("label_profile"))(filter)
    ).units[0];
    // Without the label profile K21 can't be applied.
    expect(noLabels.metrics.X4).toMatchObject({
      value: null,
      status: "unavailable",
      reason: "Aggregate source query failed",
    });
    // Lead metrics, the pipeline included (owner decision 2026-12-02), count every specialty: no labels needed.
    expect(noLabels.metrics.C6.status).toBe("available");
    expect(noLabels.metrics.C6.value).toEqual(noVisits.metrics.C6.value);
    expect(noLabels.metrics.C7.status).toBe("available");
    expect(noLabels.metrics.C7.value).toBe(noVisits.metrics.C7.value);
    expect(noLabels.metrics.C3.value).toBe(3);
  } finally {
    f.close();
  }
});

it("filters every leg by the owner's payor groups, and the groups partition the total", async () => {
  const f = seed();
  try {
    const load = createMetricsLoader(f.source);
    const [all, cti, non] = await Promise.all(
      (["All", "CTI", "Non-CTI"] as const).map(
        async (payor) => (await load({ ...filter, payor })).units[0],
      ),
    );
    // Visits by comptype: cash and TPA are CTI, ESI/CGHS is not.
    expect(cti.facts.billed).toBe(2);
    expect(non.facts.billed).toBe(1);
    // Captured by its bill's payor (owner decision): leads 1 and 2 were billed CASH and TPA, lead 3
    // ESI/CGHS, lead 9 has no bill (Non-CTI). Other lead figures keep the admission payor first.
    expect(cti.facts.captured).toBe(2);
    expect(non.facts.captured).toBe(2);
    // Admissions by company name through master: an unknown or two-type name is Non-CTI.
    expect(cti.metrics.G1.status).toBeDefined();
    // Bill rows by company type.
    expect(cti.metrics.G4.numerator).toBe(2);
    expect(non.metrics.G4.numerator).toBe(0);
    for (const key of ["billed", "captured", "advised", "admitted", "lost"])
      expect(cti.facts[key]! + non.facts[key]!).toBe(all.facts[key]);
    expect(
      (cti.metrics.C2.value as number) + (non.metrics.C2.value as number),
    ).toBe(all.metrics.C2.value);
    expect(cti.metrics.C2.value).toBe(2);
    expect(cti.metrics.F2.value).toBe("CTI");
  } finally {
    f.close();
  }
});

it("gives a capture with no bill that day its patient's census payor, in either spelling of the ID", async () => {
  // Billing writes many registration numbers with a stray ".0"; both spellings are the same patient.
  for (const [id, type, group] of [
    ["9", "CASH PATIENT", "CTI"],
    ["9.0", "CASH PATIENT", "CTI"],
    ["9.0", "ESI/CGHS Cash", "Non-CTI"],
  ] as const) {
    const f = seed();
    try {
      f.insert("octa_census_payor", [[id, type, "2026-03-31"]]);
      const load = createMetricsLoader(f.source);
      const [all, cti, non] = await Promise.all(
        (["All", "CTI", "Non-CTI"] as const).map(
          async (payor) => (await load({ ...filter, payor })).units[0]!,
        ),
      );
      const captured = (u: { facts: Record<string, number | null> }) =>
        u.facts.captured!;
      // Lead 9 is the only capture with no bill and no admission payor: it moves with its census type.
      expect(captured(cti!)).toBe(group === "CTI" ? 3 : 2);
      expect(captured(cti!) + captured(non!)).toBe(all!.facts.captured);
    } finally {
      f.close();
    }
  }
});

it("does not read the payor sources when no payor is selected", async () => {
  const f = seed();
  try {
    await createMetricsLoader(f.source)(filter);
    for (const { sql } of f.statements) {
      expect(sql).not.toContain("visit_payor");
      expect(sql).not.toContain("company_type");
    }
  } finally {
    f.close();
  }
});

it("gives U12 per-doctor counts on both bases and for each history window", async () => {
  const f = seed();
  try {
    const load = createMetricsLoader(f.source);
    for (const base of ["op", "advised"] as const) {
      const result = await load({ ...filter, base }, true);
      expect(result.units[0].metrics.U12).toMatchObject({
        status: "available",
        value: [
          {
            department: "Cardiology",
            doctor: "Dr A",
            captured: 4,
            advised: 4,
            admitted: 1,
            conversionPct: 25,
          },
        ],
      });
      expect(result.periods!.months.at(-1)!.units[0].metrics.U12.status).toBe(
        "available",
      );
    }
    const op = await load(filter);
    expect(op.units[0].metrics.G8.status).toBe("unsupported");
    expect(op.units[0].metrics.C11.status).toBe("unsupported");
  } finally {
    f.close();
  }
});

it("exposes the Lab counts behind labPct so units can be pooled", async () => {
  const f = seed();
  try {
    const { facts } = (await createMetricsLoader(f.source)(filter)).units[0];
    expect(facts.labNumerator).toBe(1);
    expect(facts.labDenominator).toBe(3);
    expect(facts.labPct).toBe(33.33);
  } finally {
    f.close();
  }
});
