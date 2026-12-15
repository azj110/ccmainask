import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { withoutDialysis } from "../src/octa/data/no-dialysis.js";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { coveredBilling, metricFixture } from "./fixtures/metric-sqlite.js";

// Owner rule, 2026-12-05: the base of all admissions always leaves out dialysis-source admissions,
// even one that carries an ER number.

it("narrows every way a statement names the admission table", () => {
  const base =
    "(SELECT * FROM care.admission_report ndx WHERE COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS')";
  expect(withoutDialysis("SELECT 1 FROM care.admission_report a JOIN x")).toBe(
    `SELECT 1 FROM ${base} a JOIN x`,
  );
  expect(withoutDialysis("FROM care.admission_report WHERE 1=1")).toBe(
    `FROM ${base} ndx WHERE 1=1`,
  );
  expect(withoutDialysis("FROM care.admission_report GROUP BY 1")).toBe(
    `FROM ${base} ndx GROUP BY 1`,
  );
  expect(withoutDialysis("(SELECT * FROM care.admission_report)")).toBe(
    `(SELECT * FROM ${base} ndx)`,
  );
  expect(withoutDialysis("SELECT * FROM care.admission_report")).toBe(
    `SELECT * FROM ${base} ndx`,
  );
  // Once is enough: a narrowed statement passes unchanged.
  const once = withoutDialysis("FROM care.admission_report x JOIN y");
  expect(withoutDialysis(once)).toBe(once);
  // A qualified column and any other table are left alone.
  expect(withoutDialysis("care.admission_report.facility, care.opvisit")).toBe(
    "care.admission_report.facility, care.opvisit",
  );
});

it("leaves out a dialysis admission whatever it carries, an ER number included", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`ATTACH DATABASE ':memory:' AS care;
    CREATE TABLE care.admission_report(facility,admission_from,ernumber,registrationno);
    INSERT INTO care.admission_report VALUES
      ('H','DIALYSIS','ER-1',1),('H',' dialysis ',NULL,2),('H','EMERGENCY','ER-3',3),
      ('H','OPD','ER-4',4),('H',NULL,NULL,5),('H','ELECTIVE',NULL,6);`);
  const count = (sql: string) =>
    Number(
      (db.prepare(withoutDialysis(sql)).get() as { n: number | bigint }).n,
    );
  expect(count("SELECT COUNT(*) n FROM care.admission_report")).toBe(4);
  expect(
    count(
      "SELECT COUNT(*) n FROM care.admission_report WHERE ernumber IS NOT NULL",
    ),
  ).toBe(2);
  expect(
    count(
      "SELECT COUNT(*) n FROM (SELECT facility FROM care.admission_report GROUP BY registrationno)",
    ),
  ).toBe(4);
  expect(
    count(
      "SELECT COUNT(*) n FROM care.admission_report a JOIN care.admission_report b ON a.registrationno=b.registrationno",
    ),
  ).toBe(4);
  db.close();
});

it("every statement of a metrics read still runs once narrowed", async () => {
  const f = metricFixture("2026-03-31");
  f.insert("doc", [
    [
      "HITECH",
      "dr a",
      "dr a",
      "CARDIOLOGY",
      "CARDIOLOGY",
      "CARDIOLOGY",
      "CARDIOLOGY",
    ],
  ]);
  f.insert("admission_report", [
    [
      "CARE Hospital Hi-Tech City",
      "2026-03-10",
      "DIALYSIS",
      1,
      "Dr A",
      "CARDIOLOGY",
    ],
    [
      "CARE Hospital Hi-Tech City",
      "2026-03-10",
      "EMERGENCY",
      2,
      "Dr A",
      "CARDIOLOGY",
    ],
    [
      "CARE Hospital Hi-Tech City",
      "2026-03-11",
      "OPD",
      3,
      "Dr A",
      "CARDIOLOGY",
    ],
  ]);
  const filter: DataFilter = {
    from: "2026-03-01",
    to: "2026-03-31",
    unitKeys: ["hitech"],
    payor: "All",
    casemix: "All",
    base: "advised",
  };
  const sent: string[] = [];
  const result = await createMetricsLoader(
    coveredBilling(async (sql, params) => {
      sent.push(withoutDialysis(sql));
      return f.source(withoutDialysis(sql), params);
    }),
  )(filter, true);
  expect(result.units).toHaveLength(1);
  expect(sent.some((s) => s.includes("ndx"))).toBe(true);
  f.close();
});
