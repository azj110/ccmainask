import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { headlineCtes, EXCLUDED_SPECIALTIES } from "../src/octa/data/cohort.js";

// Actual emitted predicates; only Redshift date/cast syntax is adapted.
it("attributes ER by UHID + mapped doctor + mapped specialty, inclusive calendar days", () => {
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
    CREATE TABLE care.opd_captured_ultimate(location,rank_in_concat,"captured by",uhid,doctor,department,cons_date);
    CREATE TABLE o(registrationno,doctorname);
    CREATE TABLE admissions(registrationno,doctorname,speciality,admission_from,admissiondate,facility);
    INSERT INTO care.doc VALUES ('HITECH','A','OP A','Cardio','CARDIO','Cardiology'),('HITECH','B','OP B','Neuro','NEURO','Neurology');
    INSERT INTO o VALUES ('op','OP A');`);
  const ids = new Map<string, number>();
  const idFor = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id)!;
  };
  const lead = db.prepare(
    "INSERT INTO care.opd_captured_ultimate VALUES ('hitech',1,'normal',?,?,?,?)",
  );
  const admit = db.prepare(
    "INSERT INTO admissions VALUES (?,'OP A','CARDIO',?,'2026-03-01','Hitech facility')",
  );
  for (const [id, doctor, specialty, date] of [
    ["day45", "A", "Cardio", "2026-01-15 00:00:00"],
    ["day46", "A", "Cardio", "2026-01-14"],
    ["today", "A", "Cardio", "2026-03-01 23:59:59"],
    ["future", "A", "Cardio", "2026-03-02"],
    ["doctor", "B", "Cardio", "2026-02-01"],
    ["specialty", "A", "Neuro", "2026-02-01"],
    ["unknown", "Missing", "Cardio", "2026-02-01"],
  ]) {
    lead.run(String(idFor(id)), doctor, specialty, date);
    admit.run(idFor(id), "eMeRgEnCy transfer");
  }
  admit.run(idFor("ordinary"), "OP");
  admit.run(idFor("dialysis"), "DIALYSIS");
  admit.run(idFor("opp"), "OPP");
  admit.run(idFor("no-capture"), "EMERGENCY");
  // Cross-unit matches and filtered imports cannot turn ER into OP-IP.
  lead.run(String(idFor("wrong-unit")), "A", "Cardio", "2026-02-01");
  db.prepare(
    "UPDATE care.opd_captured_ultimate SET location='other' WHERE uhid=?",
  ).run(String(idFor("wrong-unit")));
  admit.run(idFor("wrong-unit"), "EMERGENCY");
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
  for (const id of ["day45", "today", "ordinary"])
    expect(byId[id]).toMatchObject({
      er_only: 0,
      attribution_unknown: 0,
      eligible: 1,
    });
  for (const id of [
    "day46",
    "future",
    "doctor",
    "specialty",
    "no-capture",
    "wrong-unit",
  ])
    expect(byId[id]).toMatchObject({
      er_only: 1,
      attribution_unknown: 0,
      eligible: 0,
    });
  // No proven OP row and no conflict: the DAX flag says ER, with nothing left to be unknown about.
  expect(byId.unknown).toMatchObject({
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
  // PBI doc.op_dep replaces this specific HIS spelling before dept_ lookup.
  db.exec(
    "UPDATE care.doc SET op_dep='EMERGENCY MEDICINE' WHERE octa_dep='Cardio'; UPDATE admissions SET speciality='EMERGENCY AND ACUTE CARE'",
  );
  expect(
    db
      .prepare(sql)
      .all()
      .find((r) => r.registrationno === idFor("day45"))!.eligible,
  ).toBe(1);
  db.exec(
    "UPDATE care.doc SET op_dep='CARDIO' WHERE octa_dep='Cardio'; UPDATE admissions SET speciality='CARDIO'",
  );
  db.exec(
    "INSERT INTO care.doc VALUES ('HITECH','A','OTHER','Cardio','CARDIO','Cardiology')",
  );
  expect(
    db
      .prepare(sql)
      .all()
      .find((r) => r.registrationno === idFor("day45"))!.attribution_unknown,
  ).toBe(1);
  db.exec("DELETE FROM care.doc WHERE op_doc='OTHER'");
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
  for (const specialty of EXCLUDED_SPECIALTIES) {
    db.prepare("UPDATE care.doc SET bi_doc=? WHERE octa_doc='A'").run(
      specialty,
    );
    expect(
      db
        .prepare(sql)
        .all()
        .every((r) => r.eligible === 0),
    ).toBe(true);
  }
  expect(EXCLUDED_SPECIALTIES).toHaveLength(11);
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
  expect(unit.metrics.G1).toMatchObject({
    value: 0,
    status: "available",
    numerator: 0,
    denominator: 80,
  });
  expect(unit.metrics.C2.value).toBe(50);
  const other = await createMetricsLoader(async () => [
    {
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
  expect(unit.metrics.X4.value).toBe(0);
  expect(
    (await load({ headline_admitted: 20 })).units[0].metrics.X4.value,
  ).toBe(25);
  // Owner decision: conflicting mappings are counted and noted, not a blocker.
  const noted = (await load({ headline_unknown: 38, headline_admitted: 20 }))
    .units[0];
  expect(noted.metrics.G1).toMatchObject({ value: 25, status: "available" });
  expect(noted.metrics.X4.note).toContain("38 rows");
  expect(noted.facts.headlineConflicts).toBe(38);
  for (const override of [
    { headline_op_rows: 0 },
    { headline_admission_rows: 0 },
    { headline_capture_rows: 0 },
    { headline_unknown: null },
  ]) {
    const m = (await load(override)).units[0].metrics;
    expect(m.G1.value).toBeNull();
    expect(m.X4.value).toBeNull();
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
          `COALESCE(LOWER(TRIM(COALESCE(c.admission_payor,vp.t))),'') ${payor === "CTI" ? "IN" : "NOT IN"} (`,
        );
    }
  }
});
