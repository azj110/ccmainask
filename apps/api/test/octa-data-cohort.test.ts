import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { headlineCtes, BILL_PAYOR } from "../src/octa/data/cohort.js";
import { SHEET_NON_ADMITTING } from "../src/octa/data/overview.js";

// Actual emitted predicates; only Redshift date/cast syntax is adapted.
it("attributes ER (an ER number) by UHID + the doctors' department + admission advised, inclusive calendar days", () => {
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
  db.exec(`ATTACH DATABASE ':memory:' AS care;
    CREATE TABLE care.doc(unit,octa_doc,op_doc,octa_dep,op_dep,bi_doc);
    CREATE TABLE care.opd_captured_ultimate(location,rank_in_concat,"captured by",uhid,doctor,department,cons_date,admission);
    CREATE TABLE o(registrationno,doctorname);
    CREATE TABLE admissions(registrationno,doctorname,speciality,admission_from,admissiondate,facility,ernumber);
    INSERT INTO care.doc VALUES ('HITECH','A','OP A','Cardio','CARDIO','Cardiology'),('HITECH','B','OP B','Neuro','NEURO','Neurology'),('HITECH','C','OP C','Cardio','CARDIO','Cardiology');
    INSERT INTO o VALUES ('op','OP A');`);
  const ids = new Map<string, number>();
  const idFor = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id)!;
  };
  const lead = db.prepare(
    "INSERT INTO care.opd_captured_ultimate VALUES ('hitech',1,'normal',?,?,?,?,?)",
  );
  const admit = db.prepare(
    "INSERT INTO admissions VALUES (?,'OP A','CARDIO',?,'2026-03-01','Hitech facility',?)",
  );
  // Owner decision 2026-12-02: same UHID and department, admission advised, within 45 days; any doctor.
  // As Power BI reads it: ER is an admission with an ER number, the department each doctor's bi_doc.
  for (const [id, doctor, specialty, date, advised] of [
    ["day45", "A", "Cardio", "2026-01-15 00:00:00", 1],
    ["day46", "A", "Cardio", "2026-01-14", 1],
    ["today", "A", "Cardio", "2026-03-01 23:59:59", 1],
    ["future", "A", "Cardio", "2026-03-02", 1],
    ["doctor", "C", "Cardio", "2026-02-01", 1],
    ["specialty", "B", "Cardio", "2026-02-01", 1],
    ["not-advised", "A", "Cardio", "2026-02-01", 0],
    ["unknown", "Missing", "Cardio", "2026-02-01", 1],
  ] as const) {
    lead.run(String(idFor(id)), doctor, specialty, date, advised);
    admit.run(idFor(id), "eMeRgEnCy transfer", "ER" + idFor(id));
  }
  admit.run(idFor("ordinary"), "OP", null);
  admit.run(idFor("dialysis"), "DIALYSIS", null);
  admit.run(idFor("opp"), "OPP", null);
  admit.run(idFor("no-capture"), "EMERGENCY", " 77 ");
  // An ER number makes any admission ER, and an Emergency one without it is not ER.
  admit.run(idFor("daycare-er"), "DAY CARE", "78");
  lead.run(String(idFor("daycare-er-advised")), "A", "Cardio", "2026-02-20", 1);
  admit.run(idFor("daycare-er-advised"), "DAY CARE", "79");
  admit.run(idFor("emergency-no-er"), "EMERGENCY", "  ");
  // Cross-unit matches and filtered imports cannot turn ER into OP-IP.
  lead.run(String(idFor("wrong-unit")), "A", "Cardio", "2026-02-01", 1);
  db.prepare(
    "UPDATE care.opd_captured_ultimate SET location='other' WHERE uhid=?",
  ).run(String(idFor("wrong-unit")));
  admit.run(idFor("wrong-unit"), "EMERGENCY", "80");
  let sql = `WITH scope AS (SELECT 'hitech' unit_key,'hitech' loc,'hitech facility' adm,'hitech' doc_unit), ${headlineCtes("SELECT 'hitech' unit_key,'hitech' doc_unit,0 period_id,a.* FROM admissions a")} SELECT registrationno,er_only,attribution_unknown,eligible FROM headline_admissions ORDER BY registrationno`;
  sql = sql
    .replace(/(MIN|MAX)\(admissiondate\)::date/g, "date($1(admissiondate))")
    .replace(
      /date\(MIN\(admissiondate\)\)-45/g,
      "date(MIN(admissiondate),'-45 days')",
    )
    .replace(/a\.a_date-45/g, "date(a.a_date,'-45 days')")
    .replace(/([\w.]+)::date/g, "date($1)")
    .replace(/date\(([^()]+)\)-45/g, "date($1,'-45 days')")
    .replace(/::varchar/g, "");
  const rows = db.prepare(sql).all();
  const byId = Object.fromEntries(
    rows.map((r) => [[...ids].find(([, n]) => n === r.registrationno)![0], r]),
  );
  // A different doctor in the same department counts; a doctor care.doc lacks has no department.
  for (const id of [
    "day45",
    "today",
    "ordinary",
    "doctor",
    "daycare-er-advised",
    "emergency-no-er",
  ])
    expect(byId[id], id).toMatchObject({
      er_only: 0,
      attribution_unknown: 0,
      eligible: 1,
    });
  for (const id of [
    "day46",
    "future",
    "specialty",
    "not-advised",
    "unknown",
    "no-capture",
    "daycare-er",
    "wrong-unit",
  ])
    expect(byId[id], id).toMatchObject({
      er_only: 1,
      attribution_unknown: 0,
      eligible: 0,
    });
  for (const id of ["dialysis", "opp"]) expect(byId[id].eligible).toBe(0);
  // Power Query trims/cleans admission doctor; two replacements preserve its exact space rule.
  db.prepare("UPDATE admissions SET doctorname=? WHERE registrationno=?").run(
    "  OP   A\u0001  ",
    idFor("day45"),
  );
  expect(
    db
      .prepare(sql)
      .all()
      .find((r) => r.registrationno === idFor("day45"))!.eligible,
  ).toBe(1);
  // The advised lead's doctor has two departments in care.doc: attribution unknown.
  db.exec(
    "INSERT INTO care.doc VALUES ('HITECH','A','OP A2','Cardio','CARDIO','Neurology')",
  );
  expect(
    db
      .prepare(sql)
      .all()
      .find((r) => r.registrationno === idFor("day45"))!.attribution_unknown,
  ).toBe(1);
  db.exec("DELETE FROM care.doc WHERE op_doc='OP A2'");
  // Numeric PBI UHID type permits leading zero text in the physical view.
  db.prepare("UPDATE care.opd_captured_ultimate SET uhid=? WHERE uhid=?").run(
    "000" + idFor("day45"),
    String(idFor("day45")),
  );
  expect(
    db
      .prepare(sql)
      .all()
      .find((r) => r.registrationno === idFor("day45"))!.eligible,
  ).toBe(1);
  // K21 filters the owner's ten non-admitting specialties (2026-12-02) and their spellings only;
  // Oncology/Haematology, Ophthalmology, Radiation Oncology and Emergency And Acute Care stay in.
  const kept = [
    idFor("day45"),
    idFor("today"),
    idFor("ordinary"),
    idFor("doctor"),
    idFor("daycare-er-advised"),
    idFor("emergency-no-er"),
  ].sort((a, b) => a - b);
  for (const [specialty, admitting] of [
    ...SHEET_NON_ADMITTING.map((s) => [s.toUpperCase(), false] as const),
    ["Clinical Psychology", false],
    ["Interventional Radiology", false],
    ["Oncology/Haematology", true],
    ["Ophthalmology", true],
    ["Radiation Oncology", true],
    ["Emergency And Acute Care", true],
  ] as const) {
    db.prepare("UPDATE care.doc SET bi_doc=? WHERE octa_doc IN ('A','C')").run(
      specialty,
    );
    const eligible = db
      .prepare(sql)
      .all()
      .filter((r) => r.eligible === 1)
      .map((r) => r.registrationno);
    expect(eligible, specialty).toEqual(admitting ? kept : []);
  }
  expect(SHEET_NON_ADMITTING).toHaveLength(13);
  db.close();
});

import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  base: "op",
  payor: "All",
  casemix: "All",
};
it("uses dedicated headline facts, preserving raw volume and unknown versus zero", async () => {
  const load = (overrides: Record<string, unknown> = {}) =>
    createMetricsLoader(async (sql) =>
      sql.includes("his_adm")
        ? [
            {
              billed: 100,
              conversion_billed: 100,
              his_adm: 50,
              admitted: 8,
              advised: 10,
              headline_billed: 80,
              headline_admitted: 0,
              er_only: 0,
              headline_op_rows: 100,
              headline_admission_rows: 50,
              headline_capture_rows: 10,
              headline_unknown: 0,
              headline_label_mapped: 20,
              headline_label_excluded: 5,
              headline_label_variant: 0,
              ...overrides,
            },
          ]
        : [],
    )(filter);
  const unit = (await load()).units[0];
  // K20 (with ER) on the OP base: HIS admissions over OPD billed.
  expect(unit.metrics.G1).toMatchObject({
    value: 50,
    status: "available",
    numerator: 50,
    denominator: 100,
  });
  expect(unit.metrics.C2.value).toBe(50);
  // K21 (without ER): the dedicated headline facts.
  expect(unit.metrics.X4).toMatchObject({
    value: 0,
    status: "available",
    numerator: 0,
    denominator: 80,
  });
  expect(unit.facts.headlineAdmitted).toBe(0);
  const other = await createMetricsLoader(async () => [
    {
      billed: 80,
      his_adm: 20,
      headline_billed: 80,
      headline_admitted: 20,
      headline_op_rows: 100,
      headline_admission_rows: 50,
      headline_capture_rows: 10,
      headline_unknown: 0,
      headline_label_mapped: 20,
      headline_label_excluded: 5,
      headline_label_variant: 0,
    },
  ])({ ...filter, unitKeys: ["nampally"] });
  expect(other.units[0].metrics.G1).toMatchObject({
    value: 25,
    status: "available",
  });
  expect(other.units[0].metrics.X4).toMatchObject({
    value: 25,
    status: "available",
  });
  expect(
    (await load({ headline_admitted: 20 })).units[0].metrics.X4.value,
  ).toBe(25);
  // Owner decision: conflicting mappings are counted and noted, not a blocker.
  const noted = (await load({ headline_unknown: 38, headline_admitted: 20 }))
    .units[0];
  expect(noted.metrics.X4).toMatchObject({ value: 25, status: "available" });
  expect(noted.metrics.X4.note).toContain("38 rows");
  expect(noted.metrics.G1).toMatchObject({ value: 50, status: "available" });
  expect(noted.metrics.G1.note).toContain("38 rows");
  expect(noted.facts.headlineConflicts).toBe(38);
  for (const override of [
    { headline_op_rows: 0 },
    { headline_admission_rows: 0 },
    { headline_capture_rows: 0 },
    { headline_unknown: null },
  ]) {
    const { metrics: m, facts } = (await load(override)).units[0];
    // K21 needs the headline legs; K20 reads HIS admissions and OPD billed only.
    expect(m.X4.value).toBeNull();
    expect(facts.headlineAdmitted).toBeNull();
    expect(m.G1.value).toBe(50);
  }
  expect(
    (
      await createMetricsLoader(async () => [{ admitted: 8, advised: 10 }])({
        ...filter,
        base: "advised",
      })
    ).units[0].metrics.G1.value,
  ).toBe(80);
});

import { isPbiReferenceUnit, unitLabelState } from "../src/octa/data/cohort.js";
import { UNITS } from "../src/octa/units.js";
import { createDrillLoader } from "../src/octa/data/drill.js";

it("exempts only the exact PBI reference tuple from the label-variant check", () => {
  expect(UNITS.filter(isPbiReferenceUnit).map((u) => u.key)).toEqual([
    "hitech",
  ]);
  const hitech = UNITS.find((u) => u.key === "hitech")!;
  for (const field of ["opvisit", "captured", "admission", "doc"] as const)
    expect(unitLabelState({ ...hitech, [field]: "NAMPALLY" }, 5, 1, 1)).toBe(
      "unmapped",
    );
  expect(unitLabelState(hitech, 5, 1, 1)).toBe("mapped");
  expect(unitLabelState(hitech, 5, 0, 0)).toBe("unmapped");
  expect(unitLabelState(hitech, null, 1, 0)).toBe("unknown");
});

it("applies one headline formula per unit, keeps COPC semantics and reads each drill payor once", async () => {
  for (const unit of UNITS) {
    const result = await createMetricsLoader(async () => [
      {
        billed: 80,
        his_adm: 20,
        headline_billed: 80,
        headline_admitted: 20,
        headline_op_rows: 100,
        headline_admission_rows: 50,
        headline_capture_rows: 10,
        headline_unknown: 0,
        headline_label_mapped: 20,
        headline_label_excluded: 5,
        headline_label_variant: 0,
      },
    ])({ ...filter, unitKeys: [unit.key] });
    // Banjara needs COPC in the selection; COPC itself is rolled into Banjara.
    for (const id of ["G1", "C1", "U1", "D2", "X4"])
      expect(result.units[0].metrics[id].value).toBe(
        unit.key === "banjara" || unit.key === "copc" ? null : 25,
      );
    for (const payor of ["CTI", "Non-CTI"] as const) {
      const statements: string[] = [];
      const source = async (sql: string) => {
        statements.push(sql);
        return [];
      };
      const scoped = { ...filter, unitKeys: [unit.key], payor };
      for (const kind of ["lost", "pipeline", "olderOpen"])
        expect(
          (await createDrillLoader(source)(scoped, kind, 1, 10, false)).status,
        ).toBe("available");
      expect(statements).toHaveLength(3);
      for (const sql of statements)
        expect(sql).toContain(
          `COALESCE(LOWER(TRIM(${BILL_PAYOR})),'') ${payor === "CTI" ? "IN" : "NOT IN"} (`,
        );
    }
  }
});

import {
  FEED_ABSENT_BLOCKER,
  headlineCaveats,
  LABEL_PROFILE,
  RETAINED_LABELS,
  VISIT_ELIGIBLE,
} from "../src/octa/data/cohort.js";

function labelDb(rows: [string, string | null][]) {
  const db = new DatabaseSync(":memory:");
  db.function("regexp_instr", (value, pattern) =>
    value === null
      ? null
      : String(value).search(new RegExp(String(pattern))) + 1,
  );
  db.exec(`ATTACH DATABASE ':memory:' AS care;
    CREATE TABLE care.doc(unit,bi_doc);`);
  const insert = db.prepare("INSERT INTO care.doc VALUES (?,?)");
  for (const [unit, label] of rows) insert.run(unit, label);
  return db;
}
const profile = (rows: [string, string | null][]) => {
  const db = labelDb(rows);
  const result = db
    .prepare(`WITH ${LABEL_PROFILE} SELECT * FROM label_profile`)
    .all()[0];
  db.close();
  return result;
};

it("accepts the oncology labels the mapping sheet keeps, and still flags an unreviewed look-alike", () => {
  // haematology joined RETAINED_LABELS on 2026-11-09; the American spelling stays a variant.
  for (const label of RETAINED_LABELS)
    expect(
      profile([
        ["Raipur", "Anaesthesiology"],
        ["Raipur", label],
      ]),
    ).toMatchObject({
      headline_label_mapped: 2,
      headline_label_excluded: 1,
      headline_label_variant: 0,
    });
  expect(
    profile([
      ["Bhubaneswar", "Anaesthesiology"],
      ["Bhubaneswar", "Medical Oncology"],
      ["Bhubaneswar", "Hematology"],
    ]),
  ).toMatchObject({ headline_label_excluded: 1, headline_label_variant: 1 });
  for (const label of ["Anaesthesia", "Oncology", "Diabetes"])
    expect(
      profile([
        ["Raipur", "Dental"],
        ["Raipur", label],
      ]).headline_label_variant,
    ).toBe(1);
  // Surgical Oncology stays out of the variant check, as at Hitech.
  expect(
    profile([
      ["Raipur", "Dental"],
      ["Raipur", "Surgical Oncology"],
    ]).headline_label_variant,
  ).toBe(0);
});

it("excludes the sheet's Endocrinology alias and keeps Medical Oncology in the cohort", () => {
  const db = new DatabaseSync(":memory:");
  const eligible = (label: string | null) =>
    db
      .prepare(
        `SELECT CASE WHEN ${VISIT_ELIGIBLE} THEN 1 ELSE 0 END e FROM (SELECT ? v) hs`,
      )
      .get(label)!.e;
  expect(eligible("diabetology")).toBe(0);
  expect(eligible("endocrinology")).toBe(0);
  expect(eligible("medical oncology")).toBe(1);
  expect(eligible("haemato oncology")).toBe(1);
  expect(eligible("surgical oncology")).toBe(1);
  expect(eligible(null)).toBe(1);
  db.close();
  expect(
    profile([
      ["Bhubaneswar", "Diabetology"],
      ["Bhubaneswar", "Cardiology"],
    ]),
  ).toMatchObject({ headline_label_excluded: 1, headline_label_variant: 0 });
});

it("enables a unit once its only variant is resolved, and blocks a remaining one", async () => {
  const load = (variant: number) =>
    createMetricsLoader(async () => [
      {
        billed: 80,
        his_adm: 20,
        headline_billed: 80,
        headline_admitted: 20,
        headline_op_rows: 100,
        headline_admission_rows: 50,
        headline_capture_rows: 10,
        headline_unknown: 0,
        headline_label_mapped: 20,
        headline_label_excluded: 5,
        headline_label_variant: variant,
      },
    ])({
      ...filter,
      from: "2026-09-01",
      to: "2026-09-30",
      unitKeys: ["bhubaneswar"],
    });
  // The label check gates K21 (X4), the only OP to IP rate with a specialty filter.
  expect((await load(0)).units[0].metrics.X4).toMatchObject({
    value: 25,
    status: "available",
  });
  const blocked = (await load(1)).units[0];
  expect(blocked.metrics.X4).toMatchObject({
    value: null,
    status: "unavailable",
  });
  expect(blocked.metrics.X4.reason).toContain("bi_doc labels");
  expect(blocked.facts.headlineAdmitted).toBeNull();
  // K20 (HIS admissions over OPD billed) needs no labels, so it stays.
  expect(blocked.metrics.G1).toMatchObject({ value: 25, status: "available" });
});

it("reports an absent feed as absent, not as a zero, and keeps the pipeline snapshot", async () => {
  const empty = {
    billed: 0,
    conversion_billed: 0,
    his_adm: 0,
    headline_billed: 0,
    headline_admitted: 0,
    headline_op_rows: 0,
    headline_admission_rows: 0,
    headline_capture_rows: 0,
    captured: 0,
    headline_unknown: 0,
    headline_label_mapped: 20,
    headline_label_excluded: 5,
    headline_label_variant: 0,
    lost: 0,
    advised: 0,
    lead_captured: 0,
    pipeline: 7,
  };
  const load = (scope: Partial<DataFilter>) =>
    createMetricsLoader(async () => [empty])({
      ...filter,
      unitKeys: ["raipur"],
      ...scope,
    });
  const { metrics, facts } = (await load({})).units[0];
  for (const id of ["G1", "C1", "U1", "D2", "C2", "U2", "X4", "C7", "U8", "D6"])
    expect(metrics[id]).toMatchObject({
      value: null,
      status: "unavailable",
      reason: FEED_ABSENT_BLOCKER,
    });
  expect(facts.hisAdm).toBeNull();
  expect(facts.lost).toBeNull();
  expect(metrics.C6.reason).not.toBe(FEED_ABSENT_BLOCKER);
  // A label that does not map gives way: the feed is what is missing in this window.
  const blocked = createMetricsLoader(async () => [
    { ...empty, headline_label_variant: 1 },
  ]);
  expect(
    (await blocked({ ...filter, unitKeys: ["bhubaneswar"] })).units[0].metrics
      .G1.reason,
  ).toBe(FEED_ABSENT_BLOCKER);
  // A selected doctor without rows is a real zero.
  expect((await load({ doctor: "Dr A" })).units[0].metrics.C2.reason).not.toBe(
    FEED_ABSENT_BLOCKER,
  );
  // One empty leg is not an absent feed: reason stays the mapping and coverage one.
  const partial = await createMetricsLoader(async () => [
    { ...empty, headline_op_rows: 5 },
  ])({ ...filter, unitKeys: ["raipur"] });
  expect(partial.units[0].metrics.G1.reason).not.toBe(FEED_ABSENT_BLOCKER);
});

it("notes a partial ER lookback and Nampally's ER booking without blocking the number", async () => {
  expect(headlineCaveats("hitech", "2026-03-01")).toEqual([]);
  expect(headlineCaveats("musheerabad", "2026-09-01")).toEqual([]);
  expect(headlineCaveats("raipur", "2026-11-01")).toEqual([]);
  expect(headlineCaveats("raipur", "2026-09-01")).toEqual([
    expect.stringContaining("2026-08-21"),
  ]);
  expect(headlineCaveats("nampally", "2026-03-01")).toEqual([
    expect.stringContaining("Emergency And Acute Care"),
  ]);
  const row = {
    billed: 80,
    his_adm: 20,
    headline_billed: 80,
    headline_admitted: 20,
    headline_op_rows: 100,
    headline_admission_rows: 50,
    headline_capture_rows: 10,
    headline_unknown: 3,
    headline_label_mapped: 20,
    headline_label_excluded: 5,
    headline_label_variant: 0,
  };
  const { metrics } = (
    await createMetricsLoader(async () => [row])({
      ...filter,
      from: "2026-09-01",
      to: "2026-09-30",
      unitKeys: ["raipur"],
    })
  ).units[0];
  expect(metrics.G1).toMatchObject({ value: 25, status: "available" });
  for (const id of ["G1", "X4"]) {
    expect(metrics[id].note).toContain("3 rows");
    expect(metrics[id].note).toContain("45-day ER lookback");
  }
});

import { readFileSync } from "node:fs";
import { k21Admitting } from "../src/octa/data/cohort.js";
it("has one non-admitting list: the owner's ten (2026-12-02), K21 and the page script alike", () => {
  expect([...SHEET_NON_ADMITTING].sort()).toEqual(
    [
      "clinical psychology",
      "physiotherapy",
      "dental",
      "psychiatry",
      "anaesthesiology",
      "dermatology",
      "dietetics",
      "interventional radiology",
      "nuclear medicine",
      "endocrinology",
      // Spellings of the same specialties.
      "dietician",
      "dietitian",
      "diabetology",
    ].sort(),
  );
  for (const label of SHEET_NON_ADMITTING)
    expect(k21Admitting(label.toUpperCase())).toBe(false);
  for (const label of [
    "Oncology/Haematology",
    "Ophthalmology",
    "Radiation Oncology",
    "Emergency And Acute Care",
    "(unmapped)",
  ])
    expect(k21Admitting(label)).toBe(true);
  const script = readFileSync(
    new URL("../../web/public/octa/octa-app.js", import.meta.url),
    "utf8",
  );
  const list = /const CONV_NON_ADMITTING = (\[[^\]]*\]);/.exec(script)![1]!;
  expect((JSON.parse(list.replace(/,\s*\]$/, "]")) as string[]).sort()).toEqual(
    [...SHEET_NON_ADMITTING].sort(),
  );
});
