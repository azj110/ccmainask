import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { leadLostReason, lostLead } from "../src/octa/data/cohort.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

const filter: DataFilter = {
  from: "2026-01-01",
  to: "2026-11-02",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};

it("honours source Lost and expirations, and ages an open lead out to Lost at day 91 (D-53)", async () => {
  const f = metricFixture("2026-11-02");
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "RAW A"],
    ["HITECH", "OP D", "D", "dental", "Dr D", "Raw D", "RAW D"],
  ]);
  f.insert("opd_captured_ultimate", [
    leadRow("hitech", "A", "1", { lost: 1, reason: "Expiration of 60 days" }),
    leadRow("hitech", "A", "2", { lost: 1, reason: "Expiration of 90 days" }),
    leadRow("hitech", "A", "3", { lost: 1, reason: "LAMA" }),
    leadRow("hitech", "A", "4", { reason: "Expiration of 60 days" }),
    leadRow("hitech", "A", "5"),
    leadRow("hitech", "A", "6", {
      converted: 1,
      lost: 1,
      reason: "Expiration of 60 days",
    }),
    leadRow("hitech", "A", "7", {
      advised: 0,
      lost: 1,
      reason: "Expiration of 60 days",
    }),
    leadRow("hitech", "A", "8", { lost: 1, reason: "Duplicate lead" }),
  ]);
  const summary = (await createMetricsLoader(f.source)(filter)).units[0];
  f.close();
  // Leads 4 and 5 are still open in the source, consulted 2026-03-10: past day 91 on 2026-11-02,
  // so Lost, reason Aged out. The converted lead 6 stays Won; 7 was never advised; 8 is a bad entry.
  expect(summary.facts.lost).toBe(5);
  expect(summary.facts.agedOut).toBe(4);
  expect(summary.metrics.G9.value).toEqual([
    { reason: "Aged out", count: 4 },
    { reason: "LAMA", count: 1 },
  ]);
  let drill = "";
  await createDrillLoader(async (sql) => {
    drill = sql;
    return [];
  })(filter, "lost", 1, 100, true);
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
    // The drill uses the same source status rule and retains raw loss reason for authorized detail.
    expect(drill).toContain(` AND ${lostLead("c.")}`);
    // Day 91 is calendar age 90: open90 ages out, the open lead consulted 60 days ago does not.
    expect(
      ids(
        lostLead()
          .replaceAll("cons_date::date", "date(cons_date)")
          .replaceAll("current_date-90", "date('2026-11-02','-90 days')"),
      ),
    ).toEqual(["expired60", "expired90", "hospital", "open90", "open91"]);
    expect(drill).toContain(`${leadLostReason("c.")} AS reason`);
    expect(drill).toContain(
      "THEN 'Aged out' ELSE 'Hospital lost' END AS bucket",
    );
  } finally {
    db.close();
  }
});

it("keeps owner-confirmed operational pipeline under 90 days in summary and drill", async () => {
  let core = "",
    drill = "";
  await createMetricsLoader(async (sql) => {
    if (sql.includes("scan AS")) core = sql;
    return [];
  })(filter);
  await createDrillLoader(async (sql) => {
    drill = sql;
    return [];
  })(filter, "pipeline", 1, 100, false);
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
    const raw = drill
      .replaceAll("c.cons_date", "cons_date")
      .match(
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
    expect(core).toContain("cons_date::date > current_date-90");
    // Owner decision 2026-11-02: older-open is separate (octa-data-older-open.test.ts).
    // No assertions here establish database CURRENT_DATE equals the route's IST date.
    expect(core).not.toMatch(/call_date|last_activity/);
    expect(core).toContain(
      "current_date-cons_date::date>=14 THEN 1 ELSE 0 END) stale",
    );
  } finally {
    db.close();
  }
});
