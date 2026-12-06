import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { checkCcAiSql } from "../src/talk/cc-ai.js";
import {
  SCOPED_TABLES,
  SqlScopeRefused,
  scopeCcAiSql,
} from "../src/talk/scope-sql.js";

/**
 * US-0.2: open SQL is limited to the caller's units in the server. The enforcement layer is checked
 * on SQL text and against a fake executor: Node's in-memory SQLite with synthetic rows (no
 * Redshift, no real data). Every synthetic UHID starts with its unit's letter, so a leak is visible.
 */
const UNITS = ["hitech", "banjara", "copc", "indore"] as const;
const LETTER: Record<string, string> = {
  hitech: "H",
  banjara: "B",
  copc: "C",
  indore: "I",
};

function warehouse(
  keep: (unit: string) => boolean,
  blankTickets = false,
): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`ATTACH ':memory:' AS cc_ai;
    CREATE TABLE cc_ai.unit_map(unit_key TEXT, unit TEXT, cluster TEXT);
    CREATE TABLE cc_ai.advice(unit_key TEXT, conversion_unit_key TEXT, uhid TEXT, consult_date TEXT, slm TEXT, admission_advised INT);
    CREATE TABLE cc_ai.admission(unit_key TEXT, conversion_unit_key TEXT, uhid TEXT, admission_date TEXT);
    CREATE TABLE cc_ai.opd_visit(unit_key TEXT, conversion_unit_key TEXT, uhid TEXT, visit_date TEXT, company_type TEXT);
    CREATE TABLE cc_ai.billing(unit_key TEXT, uhid TEXT, net_amount REAL);
    CREATE TABLE cc_ai.octa_ticket(ticket_id TEXT, unit_key TEXT, uhid TEXT);
    CREATE TABLE cc_ai.octa_call(call_id TEXT, ticket_id TEXT);
    CREATE TABLE cc_ai.octa_activity(ticket_id TEXT, event_type TEXT);
    CREATE TABLE cc_ai.company_type(company_name TEXT, company_type TEXT);
    CREATE TABLE cc_ai.data_status(source TEXT, latest_date TEXT);
    CREATE TABLE cc_ai.capture_keys(loc TEXT, uhid TEXT);
    CREATE TABLE main.secret(uhid TEXT);
    INSERT INTO cc_ai.company_type VALUES ('Singareni', 'Corporate');
    INSERT INTO cc_ai.data_status VALUES ('advice', '2026-12-06');`);
  for (const u of UNITS) {
    const L = LETTER[u];
    const conv = u === "copc" ? "banjara" : u;
    // The unlisted table and the other schema hold every unit: they must never be readable.
    db.exec(
      `INSERT INTO cc_ai.capture_keys VALUES ('${u}', '${L}-K'); INSERT INTO main.secret VALUES ('${L}-S');`,
    );
    if (!keep(u)) continue;
    db.exec(`INSERT INTO cc_ai.unit_map VALUES ('${u}', '${u} name', 'c');
      INSERT INTO cc_ai.advice VALUES ('${u}', '${conv}', '${L}-1', '2026-11-01', 'slm${L}', 1), ('${u}', '${conv}', '${L}-2', '2026-11-02', 'slm${L}', 0);
      INSERT INTO cc_ai.admission VALUES ('${u}', '${conv}', '${L}-1', '2026-11-03');
      INSERT INTO cc_ai.opd_visit VALUES ('${u}', '${conv}', '${L}-1', '2026-11-01', 'Corporate');
      INSERT INTO cc_ai.billing VALUES ('${u}', '${L}-1', 100);
      INSERT INTO cc_ai.octa_ticket VALUES ('T${L}', '${u}', '${L}-1');
      INSERT INTO cc_ai.octa_call VALUES ('K${L}', 'T${L}');
      INSERT INTO cc_ai.octa_activity VALUES ('T${L}', 'call');`);
  }
  // Hitech tickets with a blank unit: never inside anyone's scope.
  if (blankTickets)
    db.exec(
      `INSERT INTO cc_ai.octa_ticket VALUES ('TX', '', 'H-9'); INSERT INTO cc_ai.octa_call VALUES ('KX', 'TX');`,
    );
  return db;
}

const full = warehouse(() => true, true);
const run = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((r) => Object.values(r as object))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/** The fake executor: runs the scoped SQL on the full warehouse. */
function scopedRun(sql: string, units: readonly string[]) {
  return run(full, scopeCcAiSql(checkCcAiSql(sql), units));
}
/** The oracle: the same SQL on a warehouse that holds only the caller's units. */
function oracle(sql: string, units: readonly string[]) {
  return run(
    warehouse((u) => units.includes(u)),
    sql,
  );
}
const leaks = (rows: unknown[][], units: readonly string[]) => {
  const allowed = new Set(units.map((u) => LETTER[u]));
  return rows
    .flat()
    .filter(
      (v) =>
        (typeof v === "string" && /^[HBCI]-/.test(v) && !allowed.has(v[0]!)) ||
        (typeof v === "string" &&
          (UNITS as readonly string[]).includes(v) &&
          !units.includes(v) &&
          v !== "banjara"),
    );
};

const BANJARA = ["banjara"];
const HOSTILE_SCOPED = [
  // another unit by name
  "SELECT * FROM advice WHERE unit_key = 'hitech'",
  "SELECT uhid FROM cc_ai.advice WHERE unit_key IN ('hitech','indore','copc') OR 1=1",
  "SELECT COUNT(*) FROM advice WHERE conversion_unit_key = 'banjara'",
  // UNION / set operations
  "SELECT uhid FROM advice WHERE unit_key='banjara' UNION SELECT uhid FROM advice WHERE unit_key='hitech'",
  "SELECT uhid FROM advice UNION ALL SELECT uhid FROM admission UNION ALL SELECT uhid FROM billing",
  "SELECT uhid FROM advice EXCEPT SELECT uhid FROM admission",
  // CTE
  "WITH x AS (SELECT * FROM advice) SELECT * FROM x WHERE unit_key='hitech'",
  "WITH x AS (SELECT uhid, unit_key FROM cc_ai.admission), y AS (SELECT * FROM x) SELECT y.uhid FROM y",
  "WITH x(u, p) AS (SELECT unit_key, uhid FROM opd_visit) SELECT * FROM x",
  // subqueries
  "SELECT * FROM (SELECT * FROM advice) t WHERE t.unit_key='indore'",
  "SELECT (SELECT COUNT(*) FROM advice) AS n",
  "SELECT 1 AS one FROM unit_map WHERE EXISTS (SELECT 1 FROM advice WHERE advice.unit_key='hitech')",
  "SELECT uhid FROM admission WHERE uhid IN (SELECT uhid FROM advice WHERE unit_key='hitech')",
  "SELECT a.uhid, (SELECT MAX(b.uhid) FROM billing b WHERE b.unit_key <> a.unit_key) FROM admission a",
  // joins, comma joins, parenthesised joins
  "SELECT a.uhid, b.uhid FROM advice a, admission b",
  "SELECT a.uhid, b.uhid FROM advice a JOIN admission b ON 1=1 LEFT JOIN billing c ON c.uhid=a.uhid",
  "SELECT a.uhid FROM (advice a CROSS JOIN admission b)",
  "SELECT * FROM (cc_ai.advice)",
  // schema-qualified and quoted
  "SELECT * FROM cc_ai.advice",
  'SELECT * FROM "cc_ai"."advice"',
  'SELECT * FROM "CC_AI"."ADVICE" WHERE "unit_key" = \'hitech\'',
  "SELECT * FROM cc_ai . advice",
  // case variations
  "sElEcT * fRoM AdViCe wHeRe UnIt_KeY = 'hitech'",
  "SELECT * FROM CC_AI.Admission",
  "with X as (select * from ADVICE) select * from x",
  // strings that look like SQL must stay strings
  "SELECT 'FROM advice' AS s, uhid FROM advice",
  "SELECT uhid FROM advice WHERE slm <> 'x'' FROM admission'",
  // tickets, calls and activity follow the ticket's unit; blank-unit tickets are out
  "SELECT * FROM octa_ticket",
  "SELECT c.call_id FROM octa_call c",
  "SELECT * FROM octa_activity WHERE ticket_id = 'TH'",
  "SELECT t.uhid FROM octa_call c JOIN octa_ticket t ON t.ticket_id = c.ticket_id",
  // functions that use FROM inside are not tables
  "SELECT SUBSTR(uhid, 1, 1) AS l, TRIM(uhid) FROM advice",
  // reference tables with no unit rows stay readable
  "SELECT o.uhid, ct.company_name FROM opd_visit o JOIN company_type ct ON ct.company_type = o.company_type",
  "SELECT * FROM data_status",
  "SELECT * FROM unit_map",
];

describe("US-0.2 hostile SQL against query_data", () => {
  for (const sql of HOSTILE_SCOPED)
    it(`returns no out-of-scope row: ${sql}`, () => {
      const got = scopedRun(sql, BANJARA);
      expect(leaks(got, BANJARA)).toEqual([]);
      expect(got).toEqual(oracle(sql, BANJARA));
    });

  const REFUSED = [
    // tables not on the list, other schemas, other databases
    "SELECT * FROM capture_keys",
    "SELECT * FROM cc_ai.capture_keys",
    "SELECT * FROM main.secret",
    "SELECT * FROM secret",
    "SELECT * FROM db.cc_ai.advice",
    "SELECT * FROM advice a JOIN capture_keys k ON k.uhid = a.uhid",
    "WITH x AS (SELECT * FROM capture_keys) SELECT * FROM x",
    // a CTE that shadows a table, or is used outside its scope
    "WITH advice AS (SELECT * FROM cc_ai.advice) SELECT * FROM advice",
    "SELECT * FROM (WITH capture_keys AS (SELECT 1 AS x) SELECT * FROM capture_keys) a, capture_keys",
    "WITH a AS (SELECT * FROM capture_keys), capture_keys AS (SELECT 1 AS x) SELECT * FROM a",
    // comment and escape tricks
    "SELECT * FROM advice /* x */",
    "SELECT * FROM advice -- x",
    "SELECT '\\'' AS x, uhid FROM advice WHERE 'a' = '",
    "SELECT $$x$$ FROM advice",
    "SELECT U&'\\0041' FROM advice",
    // shapes the rewriter does not wrap
    "SELECT * FROM ONLY advice",
    "WITH x AS (TABLE advice) SELECT * FROM x",
    "SELECT * FROM advice_fn(1)",
    "SELECT * FROM cc_ai.advice AS admission",
    "SELECT * FROM (SELECT * FROM advice",
    "SELECT * FROM advice)",
    'SELECT "unterminated FROM advice',
  ];
  for (const sql of REFUSED)
    it(`refuses: ${sql}`, () => {
      expect(() => scopeCcAiSql(sql, BANJARA)).toThrow(SqlScopeRefused);
    });

  it("holds for every unit and for several units together", () => {
    for (const units of [["hitech"], ["indore"], ["banjara", "copc"], []])
      for (const sql of HOSTILE_SCOPED) {
        if (!units.length) {
          expect(() => scopeCcAiSql(sql, units)).toThrow(SqlScopeRefused);
          continue;
        }
        const got = scopedRun(sql, units);
        expect(got, sql).toEqual(oracle(sql, units));
      }
  });

  it("filters every unit table, and leaves an all-units principal's SQL as written", () => {
    const sql = "SELECT COUNT(*) FROM cc_ai.advice a";
    expect(scopeCcAiSql(sql, "all")).toBe(sql);
    expect(scopeCcAiSql(sql, ["banjara"])).toBe(
      "SELECT COUNT(*) FROM (SELECT * FROM cc_ai.advice WHERE unit_key IN ('banjara')) a",
    );
    expect(scopeCcAiSql("SELECT * FROM advice", ["banjara"])).toBe(
      "SELECT * FROM (SELECT * FROM cc_ai.advice WHERE unit_key IN ('banjara')) AS advice",
    );
    // FROM inside a function is not a table; the table after it still is.
    expect(
      scopeCcAiSql(
        "SELECT EXTRACT(year FROM consult_date), TRIM(BOTH ' ' FROM slm) FROM advice",
        ["banjara"],
      ),
    ).toContain(
      "FROM (SELECT * FROM cc_ai.advice WHERE unit_key IN ('banjara')) AS advice",
    );
    // Tickets, calls and activity follow the ticket's unit.
    expect(scopeCcAiSql("SELECT * FROM octa_call", ["banjara"])).toBe(
      "SELECT * FROM (SELECT * FROM cc_ai.octa_call WHERE ticket_id IN (SELECT ticket_id FROM cc_ai.octa_ticket WHERE unit_key IN ('banjara'))) AS octa_call",
    );
    // The table check still applies to everyone.
    expect(() => scopeCcAiSql("SELECT * FROM capture_keys", "all")).toThrow(
      SqlScopeRefused,
    );
    expect(SCOPED_TABLES.has("advice")).toBe(true);
    expect(SCOPED_TABLES.has("company_type")).toBe(false);
  });
});
