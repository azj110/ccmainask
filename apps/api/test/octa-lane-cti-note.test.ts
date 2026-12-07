import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { FILTER_NOTES, PAYOR_RULES } from "../src/octa/data/filter-notes.js";
import { CTI_PAYOR_TYPES } from "../src/octa/data/cohort.js";

// Owner, 2026-12-07: CTI or Non-CTI says how each figure picks the payor, including a patient whose
// OPD bill and admission differ, so everyone reads the split the same way.
it("CTI and Non-CTI carry the payor rules, one line each, after the definition", () => {
  for (const group of ["CTI", "Non-CTI"]) {
    const lines = FILTER_NOTES[group]!.split("\n");
    expect(lines[0]).toMatch(new RegExp(`^${group} = `));
    expect(lines.slice(1)).toEqual(PAYOR_RULES);
  }
  for (const t of CTI_PAYOR_TYPES)
    expect(FILTER_NOTES.CTI!.split("\n")[0]!.toLowerCase()).toContain(t);
});

it("states the rule for every figure, the bill-vs-admission case and the unknown payor", () => {
  const rules = PAYOR_RULES.join(" ");
  for (const figure of [
    "OPD billed",
    "compliance",
    "Captured",
    "advised",
    "admitted from advised",
    "revenue",
    "pipeline",
    "lost",
    "HIS admissions",
    "OP to IP",
  ])
    expect(rules).toContain(figure);
  expect(rules).toContain(
    "billed CTI in OPD but admitted under a government scheme is a CTI lead",
  );
  expect(rules).toContain("a Non-CTI HIS admission");
  expect(rules).toMatch(/Unknown payor: .*counts as Non-CTI/);
  // A short note: a few lines, none of them a wall of text.
  expect(PAYOR_RULES.length).toBeLessThanOrEqual(8);
  for (const line of PAYOR_RULES) expect(line.length).toBeLessThan(260);
});

it("CONGO and Admitting notes stay one line", () => {
  for (const key of ["CONGO", "Admitting", "Non-admitting"])
    expect(FILTER_NOTES[key]).not.toContain("\n");
});

it("the front end shows each line of a note as its own row and names no scheme", () => {
  const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
  const start = app.indexOf("function syncFilterExplain");
  const body = app.slice(start, app.indexOf("function syncDecNote", start));
  expect(body).toContain('.flatMap((t) => String(t).split("\\n"))');
  for (const scheme of ["Aarogyasri", "PMJAY", "Ayushman", "CGHS", "ECHS", "ESIC"])
    expect(body).not.toContain(scheme);
});
