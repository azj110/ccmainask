import { expect, it } from "vitest";
import { FILTER_NOTES } from "../src/octa/data/filter-notes.js";
import { CTI_PAYOR_TYPES } from "../src/octa/data/cohort.js";
import {
  OVERVIEW_LINES,
  SHEET_NON_ADMITTING,
} from "../src/octa/data/overview.js";

// Owner, 2026-12-05: a Payor or Specialty choice says what it counts, from the rules the queries use.
it("names every CTI payor type, CONGO line and non-admitting specialty", () => {
  for (const t of CTI_PAYOR_TYPES)
    expect(FILTER_NOTES.CTI.toLowerCase()).toContain(t);
  for (const l of OVERVIEW_LINES.filter((x) => x.group === "congo"))
    expect(FILTER_NOTES.CONGO).toContain(l.label);
  for (const s of SHEET_NON_ADMITTING.filter(
    (x) => !["dietician", "dietitian", "diabetology"].includes(x),
  ))
    expect(FILTER_NOTES["Non-admitting"].toLowerCase()).toContain(s);
  expect(Object.keys(FILTER_NOTES).sort()).toEqual([
    "Admitting",
    "CONGO",
    "CTI",
    "Non-CTI",
    "Non-admitting",
  ]);
});
