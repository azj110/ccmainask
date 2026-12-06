import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import {
  createMetricsLoader as billedLoader,
  type AggregateSource,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));

// Runs the emitted SQL over synthetic rows, adapting only Redshift casts and date arithmetic.
// This proves cohort logic, NOT that Redshift accepts the statements.
type Row = (string | number | null)[];
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.function("regexp_replace", (value, pattern, replacement) =>
    value === null
      ? null
      : String(value).replace(
          new RegExp(
            String(pattern).replace("[[:cntrl:]]", "[\\x00-\\x1f\\x7f]"),
            "g",
          ),
          String(replacement),
        ),
  );
  db.function("regexp_instr", (value, pattern) =>
    value === null
      ? null
      : String(value).search(new RegExp(String(pattern))) + 1,
  );
  db.function("initcap", (value) =>
    value === null
      ? null
      : String(value)
          .toLowerCase()
          .replace(/(^|[^a-z0-9])([a-z])/g, (_, a, b) => a + b.toUpperCase()),
  );
  db.exec(`ATTACH DATABASE ':memory:' AS care;
    CREATE TABLE care.doc(unit,op_doc,octa_doc,bi_doc,department_bi,octa_dep,op_dep);
    CREATE TABLE care.arpd(unit,odep,arpd);
    CREATE TABLE care.opd_captured_ultimate(location,rank_in_concat,"captured by",doctor,admissiontype,cons_date,uhid,admission,"admission converted","admission lost",lead_lost_reason,admission_rev,assigned,department,petct,ctscan,mri,pharmacy,lab);
    CREATE VIEW care.octa_list_leads AS SELECT *,NULL usg,NULL opp,NULL "opp converted",NULL servicename FROM care.opd_captured_ultimate;
    CREATE TABLE care.opvisit(unitname,date,registrationno,doctorname);
    CREATE TABLE care.admission_report(facility,admissiondate,admission_from,registrationno,doctorname,speciality,ernumber GENERATED ALWAYS AS (CASE WHEN UPPER(admission_from) LIKE '%EMERGENCY%' THEN 'ER-'||registrationno END) VIRTUAL);
    CREATE TABLE care.master("facility name","invoice date","advising doctor","registration no","sub department name","department name");`);
  const insert = (table: string, rows: Row[]) => {
    for (const row of rows)
      db.prepare(
        `INSERT INTO care.${table} VALUES (${row.map(() => "?").join(",")})`,
      ).run(...row);
  };
  const statements: string[] = [];
  const source: AggregateSource = async (text, params) => {
    statements.push(text);
    const binds: (string | number | null)[] = [];
    const sql = text
      .replace(/(MIN|MAX)\(admissiondate\)::date/g, "date($1(admissiondate))")
      .replace(
        /date\(MIN\(admissiondate\)\)-45/g,
        "date(MIN(admissiondate),'-45 days')",
      )
      .replace(/w\.f-45/g, "date(w.f,'-45 days')")
      .replace(/a\.a_date-45/g, "date(a.a_date,'-45 days')")
      .replace(
        /current_date-cons_date::date/g,
        "julianday(current_date)-julianday(cons_date)",
      )
      .replace(/current_date-90/g, "date(current_date,'-90 days')")
      .replace(/((?:\w+\.)?(?:"[^"]+"|\$\d+|\w+))::date/g, "date($1)")
      .replace(/date\(([^()]+)\)\+(\d+)/g, "date($1,'+$2 days')")
      .replace(/date\(([^()]+)\)-45/g, "date($1,'-45 days')")
      .replace(/w\.t\+1/g, "date(w.t,'+1 days')")
      .replace(/(bounds\.t|a\.dt|v\.dt)\+7/g, "date($1,'+7 days')")
      .replace(/::(?:varchar|float|integer)/g, "")
      .replace(/\$(\d+)/g, (_, n) => {
        binds.push(params[Number(n) - 1] as string | number | null);
        return "?";
      });
    return db.prepare(sql).all(...binds);
  };
  return { db, insert, source, statements };
}

const LOCATION = "hitech";
const FACILITY = "CARE Hospital Hi-Tech City";
const OP = "HITECH CITY";
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  base: "op",
  payor: "All",
  casemix: "All",
};
const lead = (
  doctor: string,
  uhid: string,
  over: {
    date?: string;
    converted?: number;
    lost?: number;
    advised?: number;
    reason?: string | null;
  } = {},
): Row => [
  LOCATION,
  1,
  "normal",
  doctor,
  "MM",
  over.date ?? "2026-03-10",
  uhid,
  over.advised ?? 1,
  over.converted ?? 0,
  over.lost ?? 0,
  over.reason ?? null,
  0,
  "SLM",
  "Raw " + doctor,
  0,
  0,
  0,
  0,
  0,
];

afterEach(() => vi.restoreAllMocks());

it("emits no correlated EXISTS or TRY_CAST in any metrics statement", async () => {
  const f = fixture();
  const load = createMetricsLoader(f.source);
  for (const base of ["op", "advised"] as const)
    await load({ ...filter, base, doctor: "Doctor A" }, true);
  // Labels are shared; visits, leads, headline and service differ with the window list and base.
  expect(new Set(f.statements).size).toBeGreaterThanOrEqual(5);
  for (const sql of f.statements) {
    expect(sql).not.toMatch(/\bEXISTS\b/i);
    expect(sql).not.toMatch(/\bTRY_CAST\b/i);
  }
});

it("treats a non-numeric or overflowing captured UHID as unmatched instead of failing", async () => {
  const f = fixture();
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
  ]);
  f.insert("opvisit", [[OP, "2026-03-10", "1", "OP A"]]);
  f.insert("admission_report", [
    [FACILITY, "2026-03-10", "EMERGENCY", 7, "OP A", "CARDIO"],
    [FACILITY, "2026-03-10", "EMERGENCY", 8, "OP A", "CARDIO"],
  ]);
  f.insert("opd_captured_ultimate", [
    lead("A", "0007"),
    lead("A", "12AB"),
    lead("A", "123456789012345678901234567890"),
  ]);
  const rows = await f.source(
    `WITH scope AS (SELECT 'hitech' unit_key,'hitech' loc,LOWER($5) adm,'hitech' doc_unit), ${(await import("../src/octa/data/cohort.js")).headlineCtes(`SELECT 'hitech' unit_key,'hitech' doc_unit,a.* FROM care.admission_report a`)} SELECT registrationno,op_match FROM er_attribution ORDER BY registrationno`,
    [
      null,
      null,
      null,
      LOCATION,
      FACILITY,
      null,
      "HITECH",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  );
  // Leading zeros still match the numeric PBI key; bad text never does.
  expect(rows).toEqual([
    { registrationno: 7, op_match: 1 },
    { registrationno: 8, op_match: 0 },
  ]);
});

it("logs a failed core query by class and message, never values or parameters", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  class DatabaseError extends Error {
    code = "22P02";
  }
  const source: AggregateSource = async (_, params) => {
    throw new DatabaseError(
      `invalid input syntax for integer: "SECRETUHID" at 9988776 ${params.length > 99 ? "" : "'SECRETVALUE'"}`,
    );
  };
  const result = await createMetricsLoader(source)({
    ...filter,
    doctor: "Dr Secret Name",
  });
  expect(result.units[0].metrics.G1.status).toBe("unavailable");
  // One line per failed statement, OPP/LINAC/USG's own read included.
  expect(spy).toHaveBeenCalledTimes(6);
  const line = String(spy.mock.calls[0][0]);
  expect(JSON.parse(line)).toMatchObject({
    event: "octa_metrics_source_failed",
    kind: "labels",
    errorClass: "DatabaseError",
    sqlState: "22P02",
  });
  expect(line).toContain("invalid input syntax");
  for (const secret of [
    "SECRETUHID",
    "SECRETVALUE",
    "9988776",
    "Dr Secret Name",
    "SELECT",
  ])
    expect(line).not.toContain(secret);
});

it("logs one line per failed grouped batch rather than one per replayed window", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const source: AggregateSource = async (sql) => {
    if (sql.includes("period_id")) throw new Error("period failed");
    return [];
  };
  await createMetricsLoader(source)(filter, true);
  const failed = spy.mock.calls
    .map(([line]) => JSON.parse(String(line)))
    .filter((line) => line.message === "period failed");
  expect(failed.map((line) => line.kind).sort()).toEqual([
    "flags",
    "headline",
    "leads",
    "service",
    "visits",
  ]);
});

const headlineFixture = () => {
  const f = fixture();
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
    ["HITECH", "OP N", "N", null, null, "Raw N", "NULLDEPT"],
  ]);
  f.insert("opvisit", [
    [OP, "2026-03-10", "1", "OP A"],
    [OP, "2026-03-10", "2", "OP A"],
    [OP, "2026-03-10", "3", "OP D"],
    [OP, "2026-03-10", "4", "OP N"],
    [OP, "2026-03-10", "5", "Not In Doc"],
  ]);
  f.insert("admission_report", [
    [FACILITY, "2026-03-10", "OP", 11, "OP A", "CARDIO"],
    [FACILITY, "2026-03-10", "OP", 12, "OP D", "DENTAL"],
    [FACILITY, "2026-03-10", "OP", 13, "Not In Doc", "CARDIO"],
    [FACILITY, "2026-03-10", "EMERGENCY", 14, "OP A", "CARDIO"],
    [FACILITY, "2026-03-10", "EMERGENCY", 15, "OP A", "CARDIO"],
    [FACILITY, "2026-03-10", "EMERGENCY", 16, "OP A", null],
  ]);
  f.insert("opd_captured_ultimate", [
    lead("A", "14"),
    lead("Not In Doc", "15"),
    lead("A", "12AB"),
  ]);
  return f;
};

it("keeps unmapped and blank-specialty rows, as the inverted PBI filter does", async () => {
  const f = headlineFixture();
  const { metrics, facts } = (await createMetricsLoader(f.source)(filter))
    .units[0];
  // K21 (OP to IP without ER, the headline rule, X4):
  // Billed: 1,2 (Cardiology) + 4 (blank bi_doc) + 5 (not in doc); 3 is Dental.
  // Admitted: 11, 13 (not in doc) and 14 (ER with a matching OP row). 12 is Dental;
  // 15 and 16 are "ER" per the DAX flag: an unmapped candidate simply does not match.
  expect(metrics.X4).toMatchObject({ numerator: 3, denominator: 4, value: 75 });
  expect(facts.headlineAdmitted).toBe(3);
  expect(facts.headlineBilled).toBe(4);
  // K20 (with ER) on the OP base: every admission but dialysis (11-16) over OPD billed (1, 2, 3,
  // and 5, whose doctor has no care.doc row: counted on the unmapped row, owner decision).
  expect(metrics.G1).toMatchObject({
    numerator: 6,
    denominator: 4,
    value: 150,
  });
});

it("counts a conflicting mapping and notes it instead of blocking the headline", async () => {
  const conflicted = headlineFixture();
  conflicted.insert("doc", [
    ["HITECH", "OP A", "A2", "Neurology", "Dr A", "Raw A2", "NEURO"],
  ]);
  const visit = (await createMetricsLoader(conflicted.source)(filter)).units[0];
  expect(visit.metrics.G1.status).toBe("available");
  expect(visit.metrics.G1.note).toContain("conflicting care.doc mappings");
  expect(visit.facts.headlineConflicts).toBeGreaterThan(0);
  // A conflict on a captured row (its doctor in two departments) keeps that ER admission out.
  const linked = headlineFixture();
  linked.insert("doc", [
    ["HITECH", "OP X", "Not In Doc", "Cardiology", "Dr X", "Raw X", "CARDIO"],
    ["HITECH", "OP Y", "Not In Doc", "Neurology", "Dr Y", "Raw Y", "NEURO"],
  ]);
  const held = (await createMetricsLoader(linked.source)(filter)).units[0];
  expect(held.metrics.G1.status).toBe("available");
  linked.db.exec("DELETE FROM care.opd_captured_ultimate WHERE uhid='15'");
  const clean = (await createMetricsLoader(linked.source)(filter)).units[0];
  expect(clean.metrics.X4.value).toBe(75);
  expect(clean.metrics.X4.note).toBeUndefined();
  expect(clean.metrics.G1.note).toBeUndefined();
  expect(held.metrics.X4.numerator).toBe(clean.metrics.X4.numerator);
});

const nampally = {
  loc: "nampally",
  op: "NAMPALLY",
  fac: "CARE Hospital,Nampally",
  doc: "NAMPALLY",
};
const unitFixture = (labels: (string | null)[]) => {
  const f = fixture();
  labels.forEach((label, i) =>
    f.insert("doc", [
      [nampally.doc, "OP " + i, "D" + i, label, "Dr " + i, "Raw", "RAW"],
    ]),
  );
  f.insert("opvisit", [
    [nampally.op, "2026-03-10", "1", "OP 0"],
    [nampally.op, "2026-03-10", "2", "OP 0"],
  ]);
  f.insert("admission_report", [
    [nampally.fac, "2026-03-10", "OP", 11, "OP 0", "RAW"],
  ]);
  const row = lead("D0", "11");
  row[0] = nampally.loc;
  f.insert("opd_captured_ultimate", [row]);
  return f;
};
const unitHeadline = async (labels: (string | null)[]) =>
  (
    await createMetricsLoader(unitFixture(labels).source)({
      ...filter,
      unitKeys: ["nampally"],
    })
  ).units[0].metrics.X4;

it("computes the headline for any unit whose bi_doc labels map to the PBI specialties", async () => {
  expect(await unitHeadline(["Cardiology", "DENTAL"])).toMatchObject({
    value: 50,
    status: "available",
  });
  // Unrelated specialty names, including surgical oncology, are not variants.
  expect(
    await unitHeadline(["Surgical Oncology", "Rheumatology", "Dental"]),
  ).toMatchObject({ value: 50 });
  // The mapping sheet keeps these as their own lines; PBI's list leaves them in at Hitech.
  expect(
    await unitHeadline(["Medical Oncology", "Haemato Oncology", "Dental"]),
  ).toMatchObject({ value: 50 });
  // Bhubaneswar's lone haematology doctor stays in, beside Haemato Oncology (2026-11-09).
  expect(
    await unitHeadline(["Cardiology", "Dental", "Haematology"]),
  ).toMatchObject({ value: 50 });
});

it.each([
  ["no doc rows", []],
  ["all labels null", [null]],
  ["no recognised excluded label", ["Cardiology", "Neurology"]],
  ["a variant spelling", ["Cardiology", "Dental", "Dentistry"]],
  ["a split oncology label", ["Cardiology", "Dental", "Oncology"]],
  ["an unreviewed hematology spelling", ["Cardiology", "Dental", "Hematology"]],
])(
  "keeps a unit explicitly unavailable, not silently unexcluded: %s",
  async (_, labels) => {
    const metric = await unitHeadline(labels);
    expect(metric.value).toBeNull();
    expect(metric.status).toBe("unavailable");
    expect(metric.reason).toContain("bi_doc labels");
  },
);

it("does not second-guess the PBI reference unit's own labels as variants", async () => {
  const f = headlineFixture();
  f.insert("doc", [
    ["HITECH", "OP V", "V", "Dentistry", "Dr V", "Raw V", "RAW"],
  ]);
  expect(
    (await createMetricsLoader(f.source)(filter)).units[0].metrics.X4.value,
  ).toBe(75);
});

it("keeps COPC rolled into Banjara and requires COPC in the selection", async () => {
  const f = fixture();
  f.insert("doc", [
    ["BANJARA", "OP B", "B", "Cardiology", "Dr B", "Raw B", "RAW"],
    ["BANJARA", "OP E", "E", "Dental", "Dr E", "Raw E", "RAW"],
  ]);
  f.insert("opvisit", [
    ["Banjara", "2026-03-10", "1", "OP B"],
    ["COPC", "2026-03-10", "2", "OP B"],
    ["COPC", "2026-03-10", "3", "OP B"],
    ["COPC", "2026-03-10", "4", "OP B"],
  ]);
  f.insert("admission_report", [
    ["CARE Hospital Banjara Hills", "2026-03-10", "OP", 11, "OP B", "RAW"],
  ]);
  const row = lead("B", "11");
  row[0] = "banjaraip";
  f.insert("opd_captured_ultimate", [row]);
  const load = createMetricsLoader(f.source);
  const both = await load({ ...filter, unitKeys: ["banjara", "copc"] });
  // K21 (X4) keeps COPC's visits in Banjara's base.
  expect(both.units[0].metrics.X4).toMatchObject({
    numerator: 1,
    denominator: 4,
  });
  expect(both.units[1].metrics.G1.status).toBe("rolled-up");
  expect(both.units[1].metrics.C3.value).toBe(3);
  const alone = await load({ ...filter, unitKeys: ["banjara"] });
  expect(alone.units[0].metrics.G1.status).toBe("rolled-up");
  // COPC on its own (a cluster head picking it) keeps its own OPD figures: billed, captured and
  // compliance over its own billed. Conversion still rolls into Banjara.
  const copcRow = lead("B", "12");
  copcRow[0] = "banjaracopc";
  f.insert("opd_captured_ultimate", [copcRow]);
  const copc = await createMetricsLoader(f.source)({
    ...filter,
    unitKeys: ["copc"],
  });
  expect(copc.units[0].metrics.G1.status).toBe("rolled-up");
  expect(copc.units[0].metrics.U5.status).toBe("rolled-up");
  expect(copc.units[0].metrics.C3.value).toBe(3);
  // March 2026 is before the 1 Dec 2026 cut-over (owner decision 2026-12-03), so compliance is the
  // reported captured ÷ billed: COPC's one capture over its 3 bills. (From 1 Dec, matched ÷ billed
  // would give 0: that capture has no bill. octa-compliance-matched covers the new formula.)
  expect(copc.units[0].metrics.U4).toMatchObject({
    status: "available",
    numerator: 1,
    denominator: 3,
    value: 33.33,
  });
  expect(copc.units[0].facts.captured).toBe(1);
  expect(copc.units[0].facts.matched).toBe(1);
  expect(copc.units[0].facts.advised).toBeNull();
});

it("keeps COPC's OPD billed in Banjara's K20 OP to IP denominator", async () => {
  const f = fixture();
  f.insert("doc", [
    ["BANJARA", "OP B", "B", "Cardiology", "Dr B", "Raw B", "RAW"],
    ["BANJARA", "OP E", "E", "Dental", "Dr E", "Raw E", "RAW"],
  ]);
  f.insert("opvisit", [
    ["Banjara", "2026-03-10", "1", "OP B"],
    ["COPC", "2026-03-10", "2", "OP B"],
    ["COPC", "2026-03-10", "3", "OP B"],
    ["COPC", "2026-03-10", "4", "OP B"],
  ]);
  f.insert("admission_report", [
    ["CARE Hospital Banjara Hills", "2026-03-10", "OP", 11, "OP B", "RAW"],
  ]);
  const both = await createMetricsLoader(f.source)({
    ...filter,
    unitKeys: ["banjara", "copc"],
  });
  // COPC's G1 is "rolled-up" into Banjara's, so Banjara's OP base must hold COPC's visits too,
  // or COPC's three billed visits leave K20 altogether.
  expect(both.units[1].metrics.G1.status).toBe("rolled-up");
  expect(both.units[0].metrics.G1).toMatchObject({
    numerator: 1,
    denominator: 4,
  });
});

it("counts every admission but dialysis as HIS admissions (K19), the OP-base G1 numerator", async () => {
  const f = headlineFixture();
  f.insert("admission_report", [
    [FACILITY, "2026-03-10", "DIALYSIS", 17, "OP A", "CARDIO"],
    [FACILITY, "2026-03-10", "OPP", 18, "OP A", "CARDIO"],
  ]);
  const load = createMetricsLoader(f.source);
  const { metrics, facts } = (await load(filter)).units[0];
  // K19: 11-16 and OPP 18, Dental and ER included; only DIALYSIS 17 is out.
  expect(metrics.C2.value).toBe(7);
  expect(metrics.U2.value).toBe(7);
  expect(facts.hisAdm).toBe(metrics.G1.numerator);
  // K21's headline admissions keep the page filters: 11, 13, 14.
  expect(facts.headlineAdmitted).toBe(3);
  // Grouped history uses the same cohort.
  const history = await load(filter, true);
  const march = history.periods!.months.at(-1)!;
  expect(march.units[0].metrics.C2.value).toBe(7);
});

it("reports HIS admissions (K19) and K20 when labels do not map, but holds K21 back", async () => {
  const unmapped = (
    await createMetricsLoader(unitFixture(["Cardiology"]).source)({
      ...filter,
      unitKeys: ["nampally"],
    })
  ).units[0];
  // K19 has no specialty filter, so unmapped bi_doc labels don't matter to it.
  expect(unmapped.facts.hisAdm).toBe(1);
  expect(unmapped.metrics.C2).toMatchObject({ value: 1, status: "available" });
  expect(unmapped.metrics.G1).toMatchObject({
    status: "available",
    numerator: 1,
    denominator: 2,
  });
  // K21 (X4) applies the ten-department filter, which needs the labels.
  expect(unmapped.metrics.X4).toMatchObject({
    value: null,
    status: "unavailable",
  });
  expect(unmapped.metrics.X4.reason).toContain("bi_doc labels");
  expect(unmapped.facts.headlineAdmitted).toBeNull();
});

const daysAgo = (n: number) =>
  new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const leadFixture = () => {
  const f = fixture();
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
    // Blank specialty passes Not In, but blank bi_Doc fails the Pipeline page's extra filter.
    ["HITECH", "OP N", "N", null, null, "Raw N", "BLANK"],
    // octa_doc is the many-to-many key: one surviving doc row keeps the doctor.
    ["HITECH", "OP M1", "M", "Dental", "Dr M", "Raw M", "DENTAL"],
    ["HITECH", "OP M2", "M", "Cardiology", "Dr M", "Raw M", "CARDIO"],
  ]);
  f.insert("opvisit", [
    [OP, "2026-03-10", "1", "OP A"],
    [OP, "2026-03-10", "2", "OP A"],
    [OP, "2026-03-10", "3", "OP D"],
    [OP, "2026-03-10", "4", "OP D"],
  ]);
  f.insert("admission_report", [
    [FACILITY, "2026-03-10", "OP", 11, "OP A", "CARDIO"],
  ]);
  for (const doctor of ["A", "D", "N", "M", "Not In Doc"]) {
    const converted = lead(doctor, "1", { converted: 1 });
    converted[11] = 100000;
    f.insert("opd_captured_ultimate", [
      converted,
      lead(doctor, "2", { lost: 1, reason: "LAMA" }),
      lead(doctor, "3", { advised: 0 }),
      // Open, advised on or after the pipeline's 1 Dec 2026 cut-over (every doctor's lead counts).
      lead(doctor, "4", { date: daysAgo(1) }),
      lead(doctor, "5", { date: daysAgo(120) }),
    ]);
  }
  return f;
};

it("counts every specialty on lead metrics (K08-K13), the pipeline included", async () => {
  const f = leadFixture();
  const load = createMetricsLoader(f.source);
  const { metrics, facts } = (await load({ ...filter, base: "advised" }))
    .units[0];
  // All five doctors count: A, N, M, Dental D and "Not In Doc" (no 11-specialty page filter).
  expect(facts.advised).toBe(10);
  expect(facts.admitted).toBe(5);
  expect(metrics.G1).toMatchObject({
    numerator: 5,
    denominator: 10,
    value: 50,
  });
  expect(metrics.C7.value).toBe(5);
  expect(metrics.U8.value).toBe(5);
  expect(metrics.G9.value).toEqual([{ reason: "LAMA", count: 5 }]);
  // K09 Advised % on the advised base: advised over OPD captured (K02, the Compliance figure).
  // "Not In Doc" has no care.doc row, so its captures count (unmapped row, owner decision).
  expect(facts.captured).toBe(12);
  expect(metrics.C5).toMatchObject({ numerator: 10, denominator: 12 });
  expect(metrics.D3).toMatchObject({ numerator: 10, denominator: 15 });
  // Med/surg is a split of admitted, so it must still add up to it.
  expect(metrics.C9.value).toEqual({ medical: 5, surgical: 0 });
  // Owner decision 2026-12-02: every open lead, whoever the doctor (A, N, M, Dental D, "Not In Doc"),
  // advised from 1 Dec 2026. Older open leads advised before it keep the Pipeline page doctor rule
  // (owner decision 2026-12-03): A and M only, until 120 days ago is itself December.
  expect(metrics.C6.value).toMatchObject({
    volume: 5,
    olderOpen: daysAgo(120) >= "2026-12-01" ? 5 : 2,
  });
  expect(metrics.U7.value).toMatchObject({ volume: 5 });
});

it("keeps the Compliance page off the specialty filter, but on PBI's bi_Doc filter", async () => {
  const f = leadFixture();
  const { metrics, facts } = (
    await createMetricsLoader(f.source)({ ...filter, base: "advised" })
  ).units[0];
  // Dental stays (no specialty filter here); N (blank department_bi) drops, as every unit report's
  // bi_Doc is not (Blank) page filter drops it. "Not In Doc" has no care.doc row at all, so it is
  // counted on the unmapped row (owner decision, approved build).
  expect(facts.captured).toBe(12);
  // March 2026 is before the 1 Dec 2026 cut-over (owner decision 2026-12-03): compliance is the
  // reported captured ÷ billed, 12 / 4. From 1 Dec it would be matched ÷ billed, 3 / 4 (bills 1-3
  // meet a capture on their own doctor and date; octa-compliance-matched covers that formula).
  expect(facts.matched).toBe(12);
  expect(metrics.C4).toMatchObject({
    numerator: 12,
    denominator: 4,
    value: 300,
  });
  // Decision 2026-11-01 item 4 cites the unfiltered figure.
  expect(metrics.C8.value).toBe(5);
});

it("uses OPD billed (K01, every specialty) as the OP-base Advised % denominator", async () => {
  const f = leadFixture();
  const { metrics, facts } = (await createMetricsLoader(f.source)(filter))
    .units[0];
  // Visits 1-4, Dental 3 and 4 included.
  expect(facts.billed).toBe(4);
  expect(metrics.C5).toMatchObject({ numerator: 10, denominator: 4 });
});

it("does not hide a selected doctor's own leads behind the page filter", async () => {
  const f = leadFixture();
  const { metrics } = (
    await createMetricsLoader(f.source)({
      ...filter,
      base: "advised",
      doctor: "D",
    })
  ).units[0];
  expect(metrics.D3).toMatchObject({ numerator: 2, denominator: 3 });
  expect(metrics.D6.value).toBe(1);
  expect(metrics.D4.value).toMatchObject({ volume: 1 });
});

it("gives grouped history the same filtered lead cohort", async () => {
  const f = leadFixture();
  const load = createMetricsLoader(f.source);
  const history = await load({ ...filter, base: "advised" }, true);
  const march = history.periods!.months.at(-1)!.units[0];
  expect(march.facts.advised).toBe(10);
  expect(march.metrics.C7.value).toBe(5);
  expect(march.metrics.G9.value).toEqual([{ reason: "LAMA", count: 5 }]);
});

it("counts the pipeline even when a unit's labels do not map, as every lead metric", async () => {
  const unmapped = (
    await createMetricsLoader(unitFixture(["Cardiology"]).source)({
      ...filter,
      base: "advised",
      unitKeys: ["nampally"],
    })
  ).units[0];
  // Owner decision 2026-12-02: the pipeline counts every open lead, so labels never blank it.
  for (const id of ["C6", "U7", "D4", "U6"])
    expect(unmapped.metrics[id].reason ?? "").not.toContain("bi_doc labels");
  // Its one lead aged out (below): no open lead, a real zero.
  expect(unmapped.facts.pipeline).toBe(0);
  expect(unmapped.facts.stale).toBe(0);
  // Window lead metrics count every specialty (K08-K13), so they need no labels.
  expect(unmapped.facts.advised).toBe(1);
  for (const id of ["G1", "C5", "C7", "U5", "U8", "D3", "G9"])
    expect(unmapped.metrics[id].reason ?? "").not.toContain("bi_doc labels");
  expect(unmapped.metrics.G1.status).toBe("available");
  // Its one lead, open since March, is past day 91: Lost, reason Aged out (D-53).
  expect(unmapped.metrics.C7.value).toBe(1);
  // Compliance has no page filter, so it stays.
  expect(unmapped.metrics.C4.status).toBe("available");
});

const pricedFixture = (doctors: string[]) => {
  const f = fixture();
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    ["HITECH", "OP B", "B", "Neurology", "Dr B", "Raw B", "NEURO"],
    ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
  ]);
  f.insert("arpd", [["Hi-Tech", "Cardiology", 150000]]);
  f.insert(
    "opd_captured_ultimate",
    doctors.map((d, i) => lead(d, String(i), { date: daysAgo(3) })),
  );
  return f;
};
const pipelineMetric = async (doctors: string[]) =>
  (
    await createMetricsLoader(pricedFixture(doctors).source)({
      ...filter,
      base: "advised",
    })
  ).units[0];

it("sums priced leads like PBI and shows the unpriced count beside the value", async () => {
  const unit = await pipelineMetric(["A", "A", "B"]);
  expect(unit.facts.pipelineValueL).toBe(3);
  expect(unit.facts.unpriced).toBe(1);
  expect(unit.metrics.C6).toMatchObject({
    status: "partial",
    value: { volume: 3, valueL: 3, unpriced: 1 },
  });
  expect(unit.metrics.C6.reason).toContain("1 pipeline lead");
});

it("is fully available when every lead is priced, matching doctor case-insensitively", async () => {
  const unit = await pipelineMetric(["A", "a"]);
  expect(unit.metrics.C6).toMatchObject({
    status: "available",
    value: { valueL: 3, unpriced: 0 },
  });
});

it("has no value to report when no lead is priced", async () => {
  const unit = await pipelineMetric(["B"]);
  expect(unit.facts.pipelineValueL).toBeNull();
  expect(unit.metrics.C6).toMatchObject({
    status: "partial",
    value: { volume: 1, valueL: null, unpriced: 1 },
  });
});

const matrixFixture = () => {
  const f = fixture();
  f.insert("doc", [
    ["HITECH", "OP A", "A", "CARDIOLOGY", "DR A KUMAR", "Raw A", "CARDIO"],
    ["HITECH", "OP D", "D", "dental", "dr d rao", "Raw D", "DENTAL"],
    ["HITECH", "OP N", "N", null, null, "Raw N", "BLANK"],
  ]);
  const secondDepartment = lead("A", "9");
  secondDepartment[13] = "Interventional";
  f.insert("opd_captured_ultimate", [
    lead("A", "1", { converted: 1 }),
    lead("A", "2", { lost: 1, reason: "LAMA" }),
    secondDepartment,
    lead("D", "3"),
    lead("N", "4"),
    lead("Not In Doc", "5"),
  ]);
  return f;
};

it("groups U12 by the doc mapping, in PBI's proper case, with the same totals", async () => {
  const load = createMetricsLoader(matrixFixture().source);
  const { metrics } = (await load({ ...filter, base: "advised" })).units[0];
  expect(metrics.U12.value).toEqual([
    {
      // N has no department_bi, so PBI's bi_Doc filter drops it from captured. "Not In Doc" has no
      // doc row, so its capture counts here (owner decision). Advice counts for both.
      department: "(blank)",
      doctor: "(unmapped)",
      captured: 1,
      advised: 2,
      admitted: 0,
      // Open since March: past day 91, so Lost, reason Aged out (D-53). Won + Lost = Advised.
      lost: 2,
      conversionPct: 0,
    },
    {
      department: "Cardiology",
      doctor: "Dr A Kumar",
      captured: 3,
      advised: 3,
      admitted: 1,
      lost: 2,
      conversionPct: 33.33,
    },
    {
      department: "Dental",
      doctor: "Dr D Rao",
      captured: 1,
      advised: 1,
      admitted: 0,
      lost: 1,
      conversionPct: 0,
    },
  ]);
});

it("leaves the G8/C11 heatmap on raw captured departments, which have no PBI measure", async () => {
  const load = createMetricsLoader(matrixFixture().source);
  const { metrics } = (await load({ ...filter, base: "advised" })).units[0];
  const names = (metrics.G8.value as { department: string }[]).map(
    (d) => d.department,
  );
  expect(names).toEqual(
    expect.arrayContaining(["Raw A", "Interventional", "Raw D"]),
  );
});

it("gives grouped history the same U12 mapping", async () => {
  const load = createMetricsLoader(matrixFixture().source);
  const history = await load({ ...filter, base: "advised" }, true);
  const march = history.periods!.months.at(-1)!.units[0];
  expect(march.metrics.U12).toEqual(history.units[0].metrics.U12);
});

it.each([
  ["leads", "matrix_doc AS"],
  ["service", "master_source_rows"],
  ["headline", "headline_admissions"],
  ["visits", "headline_op_rows"],
  ["labels", "label_profile"],
])(
  "logs a failed %s query too, since first Redshift contact may reject any statement",
  async (kind, marker) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const source: AggregateSource = async (sql) => {
      if (sql.includes(marker)) throw new Error("not supported");
      return [];
    };
    await createMetricsLoader(source)({ ...filter, base: "advised" });
    expect(
      spy.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter((line) => line.message === "not supported")
        .map((line) => line.kind),
    ).toEqual([kind]);
  },
);
