import { DatabaseSync } from "node:sqlite";
import type { AggregateSource } from "../../src/octa/data/engine.js";

export type SqlRow = (string | number | null)[];

/** Redshift casts and date arithmetic adapted to SQLite; everything else runs as emitted. */
export function adaptSql(sql: string, today?: string): string {
  const now = today ? `'${today}'` : "current_date";
  return (
    sql
      .replace(/(MIN|MAX)\(admissiondate\)::date/g, "date($1(admissiondate))")
      .replace(
        /date\(MIN\(admissiondate\)\)-45/g,
        "date(MIN(admissiondate),'-45 days')",
      )
      .replace(/w\.f-45/g, "date(w.f,'-45 days')")
      .replace(/a\.a_date-45/g, "date(a.a_date,'-45 days')")
      .replace(
        /current_date-((?:\w+\.)?cons_date)::date/g,
        (_, column) => `(julianday(${now})-julianday(date(${column})))`,
      )
      .replace(/current_date-90/g, `date(${now},'-90 days')`)
      .replace(/\bcurrent_date\b/g, now)
      .replace(/((?:\w+\.)?(?:"[^"]+"|\$\d+|\w+))::date/g, "date($1)")
      .replace(/date\(([^()]+)\)\+(\d+)/g, "date($1,'+$2 days')")
      .replace(/date\(([^()]+)\)-45/g, "date($1,'-45 days')")
      .replace(/w\.t\+1/g, "date(w.t,'+1 days')")
      .replace(/b\.dt-n\.d/g, "date(b.dt,'-'||n.d||' days')")
      .replace(/(bounds\.t|a\.dt|v\.dt|l\.d)\+(\d+)/g, "date($1,'+$2 days')")
      .replace(/::(?:varchar|float|integer)/g, "")
      // Redshift's POSIX match operator (the scheme company-name check) as SQLite's REGEXP.
      .replace(/ ~ '/g, " REGEXP '")
  );
}

/** Synthetic care schema executing the engine's emitted SQL. Cohort proof, NOT Redshift acceptance. */
export function metricFixture(today?: string) {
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
  db.function("regexp", (pattern, value) =>
    value === null
      ? 0
      : new RegExp(String(pattern)).test(String(value))
        ? 1
        : 0,
  );
  db.function("regexp_instr", (value, pattern) =>
    value === null
      ? null
      : String(value).search(new RegExp(String(pattern))) + 1,
  );
  db.function("to_char", (value, format) =>
    value === null || format === null ? null : String(value).slice(0, 10),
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
    CREATE TABLE care.opd_captured_ultimate(location,rank_in_concat,"captured by",doctor,admissiontype,cons_date,uhid,admission,"admission converted","admission lost",lead_lost_reason,admission_rev,assigned,department,petct,ctscan,mri,pharmacy,lab,admission_payor,name,challenge,estimate,estimate_payors,last_activity_date,note,followupdate,usg,opp,"opp converted",servicename);
    CREATE VIEW care.octa_list_leads AS SELECT * FROM care.opd_captured_ultimate;
    CREATE TABLE care.opvisit(unitname,date,registrationno,doctorname,comptype,companyname);
    CREATE TABLE care.octa_census_payor(r,t,refreshed_at);
    CREATE TABLE care.admission_report(facility,admissiondate,admission_from,registrationno,doctorname,speciality,companyname,ernumber GENERATED ALWAYS AS (CASE WHEN UPPER(admission_from) LIKE '%EMERGENCY%' THEN 'ER-'||registrationno END) VIRTUAL);
    CREATE TABLE care.master("facility name","invoice date","advising doctor","registration no","sub department name","department name","company name","company type");`);
  const insert = (table: string, rows: SqlRow[]) => {
    const width = db
      .prepare(`SELECT * FROM pragma_table_info('${table}','care')`)
      .all().length;
    for (const row of rows) {
      const full = [
        ...row,
        ...Array.from({ length: width - row.length }, () => null),
      ];
      db.prepare(
        `INSERT INTO care.${table} VALUES (${full.map(() => "?").join(",")})`,
      ).run(...full);
    }
  };
  const statements: { sql: string; params: unknown[] }[] = [];
  const source: AggregateSource = async (text, params) => {
    statements.push({ sql: text, params });
    // A real server refuses a statement sent a parameter it doesn't reference (08P01), or one it lacks.
    const named = new Set(
      [...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])),
    );
    const unused = params.flatMap((_, i) => (named.has(i + 1) ? [] : [i + 1]));
    const missing = [...named].filter((n) => n > params.length);
    if (unused.length || missing.length)
      throw new Error(
        `bind message supplies ${params.length} parameters: unreferenced ${unused.join()}, missing ${missing.join()}`,
      );
    const binds: (string | number | null)[] = [];
    const sql = adaptSql(text, today).replace(/\$(\d+)/g, (_, n) => {
      binds.push(params[Number(n) - 1] as string | number | null);
      return "?";
    });
    return db.prepare(sql).all(...binds);
  };
  return { db, insert, source, statements, close: () => db.close() };
}

/** A captured lead row in the fixture's column order. */
export const leadRow = (
  location: string,
  doctor: string,
  uhid: string,
  over: {
    date?: string;
    converted?: number;
    lost?: number;
    advised?: number;
    reason?: string | null;
    payor?: string | null;
  } = {},
): SqlRow => [
  location,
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
  over.payor ?? null,
];

/** What a statement asks for, from its emitted scope and windows relations: mocks answer per unit and window. */
export function statementGrid(sql: string, params: unknown[]) {
  const unitKeys = [
    ...new Set(
      [...sql.matchAll(/SELECT \$(\d+)::varchar unit_key/g)].map((m) =>
        String(params[Number(m[1]) - 1]),
      ),
    ),
  ];
  const windows = [
    ...sql.matchAll(
      /SELECT (\d+)::integer period_id,\$(\d+)::date f,\$(\d+)::date t/g,
    ),
  ].map((m) => ({
    period_id: Number(m[1]),
    from: String(params[Number(m[2]) - 1]),
    to: String(params[Number(m[3]) - 1]),
  }));
  return { unitKeys, windows };
}

/**
 * Answers the billing dates statement as if the feed covered every date, and passes the rest on, so a
 * test about a formula is not also a test about billing coverage (see octa-truth-fixes for those).
 */
export function coveredBilling(source: AggregateSource): AggregateSource {
  return async (sql, params) => {
    if (!sql.includes("first_billing")) return source(sql, params);
    const dates = {
      first_billing: "2000-01-01",
      last_billing: "2099-12-31",
      ...(sql.includes("pet_first")
        ? {
            pet_first: "2000-01-01",
            ct_first: "2000-01-01",
            mri_first: "2000-01-01",
            pharmacy_first: "2000-01-01",
            lab_first: "2000-01-01",
          }
        : {}),
    };
    return statementGrid(sql, params).unitKeys.map((unit_key) => ({
      unit_key,
      own: 1,
      ...dates,
    }));
  };
}
