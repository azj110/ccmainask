import { describe, expect, it } from "vitest";
import {
  nextSnapshotAt,
  snapshotAt,
  updateLine,
} from "../src/octa/data/snapshot.js";
import { d1Day, upToYesterday } from "../src/octa/data/d1.js";
import { withoutDialysis } from "../src/octa/data/no-dialysis.js";

// Owner decision 2026-12-07: every KPI updates together at 6:30, 12:30, 2:30, 4:30 and 7:30 IST, half
// an hour after each OPD bill load; admissions and revenue are up to yesterday.
const at = (iso: string) => Date.parse(iso);
describe("update times", () => {
  it("the standing update is the latest at or before now, in IST", () => {
    // 13:00 IST.
    expect(snapshotAt(at("2026-12-07T07:30:00Z")).toISOString()).toBe(
      "2026-12-07T07:00:00.000Z",
    );
    // Exactly 14:30 IST counts as 14:30.
    expect(snapshotAt(at("2026-12-07T09:00:00Z")).toISOString()).toBe(
      "2026-12-07T09:00:00.000Z",
    );
    // 06:29 IST: last evening's 19:30 still stands.
    expect(snapshotAt(at("2026-12-07T00:59:00Z")).toISOString()).toBe(
      "2026-12-06T14:00:00.000Z",
    );
    // 23:00 IST, the UTC day before midnight IST.
    expect(snapshotAt(at("2026-12-07T17:30:00Z")).toISOString()).toBe(
      "2026-12-07T14:00:00.000Z",
    );
    expect(nextSnapshotAt(at("2026-12-07T17:30:00Z")).toISOString()).toBe(
      "2026-12-08T01:00:00.000Z",
    );
  });
  it("updates at 08:30 too (owner decision 2026-12-08), with admissions and revenue still D-1", () => {
    // 08:00 IST: the 06:30 update stands, next is 08:30.
    expect(snapshotAt(at("2026-12-08T02:30:00Z")).toISOString()).toBe(
      "2026-12-08T01:00:00.000Z",
    );
    expect(nextSnapshotAt(at("2026-12-08T02:30:00Z")).toISOString()).toBe(
      "2026-12-08T03:00:00.000Z",
    );
    // 09:00 IST: 08:30 stands, next is 12:30; yesterday is the same day as at 06:30.
    expect(snapshotAt(at("2026-12-08T03:30:00Z")).toISOString()).toBe(
      "2026-12-08T03:00:00.000Z",
    );
    expect(nextSnapshotAt(at("2026-12-08T03:30:00Z")).toISOString()).toBe(
      "2026-12-08T07:00:00.000Z",
    );
    expect(d1Day(at("2026-12-08T03:30:00Z"))).toBe(
      d1Day(at("2026-12-08T01:30:00Z")),
    );
  });
  it("words the line at the top of the page", () => {
    const line = updateLine(at("2026-12-07T07:30:00Z"));
    expect(line.text).toBe(
      "Data last updated 12:30 PM, 7 Dec · next update 2:30 PM, 7 Dec",
    );
    expect(line.d1).toBe("Admissions and revenue are up to yesterday (D-1).");
  });
});
describe("admissions and revenue up to yesterday", () => {
  it("yesterday is the day before the standing update's day", () => {
    expect(d1Day(at("2026-12-07T07:30:00Z"))).toBe("2026-12-07");
    // 01:00 IST on 8 Dec: the 7 Dec 19:30 update stands, so admissions to 6 Dec.
    expect(d1Day(at("2026-12-07T19:30:00Z"))).toBe("2026-12-07");
  });
  it("narrows both tables, inside the dialysis rule, and only once", () => {
    const sql = upToYesterday(
      withoutDialysis(
        "SELECT 1 FROM care.admission_report a JOIN care.master m ON 1=1 JOIN care.opvisit o ON 1=1",
      ),
      "2026-12-07",
    );
    expect(sql).toContain(
      "(SELECT * FROM care.admission_report d1a WHERE d1a.admissiondate::date<'2026-12-07') ndx",
    );
    expect(sql).toContain(
      `(SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<'2026-12-07') m`,
    );
    expect(sql).toContain("JOIN care.opvisit o");
    expect(upToYesterday(sql, "2026-12-07")).toBe(sql);
    expect(
      upToYesterday("SELECT x FROM care.master GROUP BY 1", "2026-12-07"),
    ).toBe(
      `SELECT x FROM (SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<'2026-12-07') d1m_ GROUP BY 1`,
    );
    expect(
      upToYesterday(
        "care.master_other, care.admission_report.facility",
        "2026-12-07",
      ),
    ).toBe("care.master_other, care.admission_report.facility");
    expect(() => upToYesterday("x", "7 Dec")).toThrow();
  });
});
