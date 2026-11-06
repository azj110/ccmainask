import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createDrillLoader } from "../src/octa/data/drill.js";

const filter: DataFilter = {
  from: "2026-01-01",
  to: "2026-11-02",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};

it("honours source Lost/60-day expiration without recomputing loss from age", async () => {
  const queries: string[] = [];
  await createMetricsLoader(async (sql) => {
    queries.push(sql);
    return [];
  })(filter);
  let drill = "";
  await createDrillLoader(async (sql) => {
    drill = sql;
    return [];
  })(filter, "lost", 1, 100, true);
  const core = queries[0];
  const lost = core.match(
    /\(SELECT COUNT\(\*\) FROM c WHERE (.*?)\) lost,/s,
  )![1];
  const aged = core.match(
    /\(SELECT COUNT\(\*\) FROM c WHERE ([^\n]*?)\) aged_out,/,
  )![1];
  const reasons = queries
    .find((sql) => sql.includes("END reason, COUNT(*) n"))!
    .split(") SELECT CASE")[1];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE c (id TEXT, admission INTEGER, "admission converted" INTEGER,
      "admission lost" INTEGER, lead_lost_reason TEXT, cons_date TEXT)`);
    const insert = db.prepare("INSERT INTO c VALUES (?, ?, ?, ?, ?, ?)");
    for (const row of [
      ["expired60", 1, 0, 1, "Expiration of 60 days", "2026-09-03"],
      ["expired90", 1, 0, 1, "Expiration of 90 days", "2026-08-04"],
      ["hospital", 1, 0, 1, "LAMA", "2026-10-30"],
      [
        "openWithExpirationText",
        1,
        0,
        0,
        "Expiration of 60 days",
        "2026-09-03",
      ],
      ["open90", 1, 0, 0, null, "2026-08-04"],
      ["open91", 1, 0, 0, null, "2026-08-03"],
      ["converted", 1, 1, 1, "Expiration of 60 days", "2026-09-03"],
      ["notAdvised", 0, 0, 1, "Expiration of 60 days", "2026-09-03"],
      ["badEntry", 1, 0, 1, "Duplicate lead", "2026-10-30"],
    ])
      insert.run(...row);
    // The specialty page filter is covered in octa-formulas.test.ts; every row here passes it.
    db.exec("ALTER TABLE c ADD COLUMN lead_page INTEGER DEFAULT 1");
    const ids = (predicate: string) =>
      db
        .prepare(`SELECT id FROM c WHERE ${predicate} ORDER BY id`)
        .all()
        .map((r) => r.id);
    expect(ids(lost)).toEqual(["expired60", "expired90", "hospital"]);
    expect(ids(aged)).toEqual(["expired60", "expired90"]);
    expect(db.prepare(`SELECT CASE${reasons}`).all()).toEqual([
      { reason: "Aged out", n: 2 },
      { reason: "LAMA", n: 1 },
    ]);
    // The drill uses the same source status rule and retains raw loss reason for authorized detail.
    const drillPopulation = drill.match(
      /AND c.admission=1 AND c\."admission converted"=0 AND (.*?)\n\s*ORDER BY/s,
    )![1];
    expect(
      ids(`admission=1 AND "admission converted"=0 AND ${drillPopulation}`),
    ).toEqual(ids(lost));
    expect(drill).toContain("c.lead_lost_reason AS reason");
    expect(drill).toContain(
      "THEN 'Aged out' ELSE 'Hospital lost' END AS bucket",
    );
    expect(lost).not.toMatch(/cons_date|current_date/);
  } finally {
    db.close();
  }
});

it("keeps owner-confirmed operational pipeline under 90 days in summary and drill", async () => {
  let core = "",
    drill = "";
  await createMetricsLoader(async (sql) => {
    if (sql.includes(" p AS")) core = sql;
    return [];
  })(filter);
  await createDrillLoader(async (sql) => {
    drill = sql;
    return [];
  })(filter, "pipeline", 1, 100, false);
  const snapshot = core.split("p AS (")[1].split("price_doc AS")[0];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE dates (id TEXT, cons_date TEXT)");
    const insert = db.prepare("INSERT INTO dates VALUES (?, ?)");
    for (const row of [
      ["open89", "2026-08-05 23:59:59"],
      ["open90", "2026-08-04 23:59:59"],
      ["open91", "2026-08-03 00:00:00"],
      ["today", "2026-11-02 23:59:59"],
      ["future", "2026-11-03 00:00:00"],
    ])
      insert.run(...row);
    for (const sql of [
      snapshot,
      drill.replaceAll("c.cons_date", "cons_date"),
    ]) {
      const raw = sql.match(
        /cons_date::date > current_date-90 AND cons_date::date <= current_date/,
      )![0];
      const predicate = raw
        .replaceAll("cons_date::date", "date(cons_date)")
        .replaceAll("current_date-90", "date('2026-11-02', '-90 days')")
        .replaceAll("current_date", "date('2026-11-02')");
      expect(
        db
          .prepare(`SELECT id FROM dates WHERE ${predicate} ORDER BY id`)
          .all()
          .map((r) => r.id),
      ).toEqual(["open89", "today"]);
    }
    // Owner decision 2026-11-02: older-open is separate (octa-data-older-open.test.ts).
    // No assertions here establish database CURRENT_DATE equals the route's IST date.
    expect(snapshot).not.toMatch(/\$[12]::date|call_date|last_activity/);
    expect(core).toContain("current_date-cons_date::date>=14) stale");
  } finally {
    db.close();
  }
});
