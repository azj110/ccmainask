import { expect, it } from "vitest";
import { payorIs, VISIT_PAYOR } from "../src/octa/data/cohort.js";
import { adaptSql, metricFixture } from "./fixtures/metric-sqlite.js";

// Owner decision 2026-12-01 (CARE payor mapping sheet): eleven company types are CTI, and a Corporate
// row whose company name is a government scheme is Non-CTI, wherever HIS filed it.
it("tags a Corporate visit by its company name: a government scheme is Non-CTI", () => {
  const f = metricFixture();
  try {
    f.insert("opvisit", [
      ["U", "2026-03-10", "1", "D", "Corporate Credit", "AAROGYASRI (CREDIT)"],
      [
        "U",
        "2026-03-10",
        "2",
        "D",
        "Corporate Cash",
        "SELF PAYMENT EHS (CASH)",
      ],
      [
        "U",
        "2026-03-10",
        "3",
        "D",
        "Corporate Credit",
        "SINGARENI COLLIERIES (CREDIT)",
      ],
      ["U", "2026-03-10", "4", "D", "STAFF", "STAFF"],
      [
        "U",
        "2026-03-10",
        "5",
        "D",
        "ESI/CGHS Credit",
        "EX - SERVICEMEN CONTRIBUTORY HEALTH SCHEME (ECHS)(CREDIT)",
      ],
      ["U", "2026-03-10", "6", "D", "International Cash", null],
      ["U", "2026-03-10", "7", "D", "Corporate Credit", null],
    ]);
    const read = (group: "CTI" | "Non-CTI") =>
      (
        f.db
          .prepare(
            adaptSql(
              `SELECT registrationno r FROM care.opvisit o WHERE ${payorIs(group, VISIT_PAYOR)} ORDER BY 1`,
            ),
          )
          .all() as { r: string }[]
      ).map((row) => row.r);
    expect(read("CTI")).toEqual(["3", "4", "6", "7"]);
    expect(read("Non-CTI")).toEqual(["1", "2", "5"]);
  } finally {
    f.close();
  }
});
