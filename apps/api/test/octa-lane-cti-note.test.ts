import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { FILTER_NOTES, PAYOR_RULES } from "../src/octa/data/filter-notes.js";
import { CTI_PAYOR_TYPES } from "../src/octa/data/cohort.js";

// Owner, 2026-12-07: the CTI / Non-CTI note says what each side holds, then the bill-vs-admission case,
// the unknown payor and the HIS admissions list, and nothing more. The page shows it collapsed.
it("CTI and Non-CTI carry the same note: what is CTI, what is Non-CTI, then the three cases", () => {
  expect(FILTER_NOTES.CTI).toBe(PAYOR_RULES.join("\n"));
  expect(FILTER_NOTES["Non-CTI"]).toBe(FILTER_NOTES.CTI);
  expect(PAYOR_RULES).toHaveLength(6);
  expect(PAYOR_RULES[0]).toMatch(/^CTI = /);
  expect(PAYOR_RULES[1]).toMatch(/^Non-CTI = /);
  expect(PAYOR_RULES[2]).toMatch(/^• Each count goes by its own payor: /);
  // Owner, 2026-12-07: admitted from advised by the lead's admission payor, blank → OPD bill payor.
  expect(PAYOR_RULES[2]).toMatch(
    /admitted from advised by the admission payor recorded on the lead, or the OPD bill's payor when that is blank/,
  );
  expect(PAYOR_RULES[3]).toMatch(/^• So a patient billed CTI in OPD /);
  expect(PAYOR_RULES[4]).toMatch(/^• Unknown payor: .*counts as Non-CTI/);
  expect(PAYOR_RULES[5]).toMatch(
    /^• The list of HIS admissions with no converted lead/,
  );
  for (const t of CTI_PAYOR_TYPES)
    expect(PAYOR_RULES[0]!.toLowerCase()).toContain(t);
  for (const line of PAYOR_RULES) expect(line.length).toBeLessThan(320);
});

it("CONGO and Admitting notes stay one line", () => {
  for (const key of ["CONGO", "Admitting", "Non-admitting"])
    expect(FILTER_NOTES[key]).not.toContain("\n");
});

it("the front end shows the payor note collapsed under one line and names no scheme", () => {
  const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
  const start = app.indexOf("function syncFilterExplain");
  const body = app.slice(start, app.indexOf("function syncDecNote", start));
  expect(body).toContain('<details class="payor-how"');
  expect(body).toContain("See how CTI &amp; Non-CTI is classified");
  expect(body).not.toMatch(/payor-how"\s*\+\s*" open/);
  for (const scheme of [
    "Aarogyasri",
    "PMJAY",
    "Ayushman",
    "CGHS",
    "ECHS",
    "ESIC",
  ])
    expect(body).not.toContain(scheme);
});

it("admitted from advised is classed by the lead's admission payor, then its OPD bill payor, never by HIS", async () => {
  const { ADMITTED_PAYOR, BILL_PAYOR } = await import(
    "../src/octa/data/cohort.js"
  );
  expect(
    ADMITTED_PAYOR.startsWith(
      "COALESCE(NULLIF(TRIM(CASE WHEN LOWER(TRIM(c.admission_payor))",
    ),
  ).toBe(true);
  expect(ADMITTED_PAYOR.endsWith(`,${BILL_PAYOR})`)).toBe(true);
  expect(ADMITTED_PAYOR).toContain("'Scheme'");
  expect(ADMITTED_PAYOR).not.toContain("admission_report");
});
