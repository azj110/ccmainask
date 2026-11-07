/* The Interaction Spec's rows, read from the tree's own copy, plus the Doctor page rows of spec D.7. */
import fs from "node:fs";
import path from "node:path";

export const DOCTOR_ROWS = [
  "DP-summary",
  "DP-pet",
  "DP-services",
  "DP-mix",
  "DP-compare",
  "DP-pipeline",
  "DP-compliance",
  "DP-export",
];

export function specRows(tree) {
  const text = fs.readFileSync(
    path.join(
      tree,
      "docs/product_truth/OCTA-Command-Center-Interaction-Spec-v1.md",
    ),
    "utf8",
  );
  const ids = [
    ...text.matchAll(
      /^\|\s*\*{0,2}((?:G|C|CC|CM|CV|AD|PL|SL|CL|OP|RP|ST)\d+)\*{0,2}\s*\|/gm,
    ),
  ].map((m) => m[1]);
  return [...new Set(ids), ...DOCTOR_ROWS];
}

/** Rows this harness cannot drive, and why. Each is a statement to the reader, not a pass. */
export const SPEC_NOT_REACHABLE = {
  CL10: "Group queue rows exist only with an approved target; this fixture sets none. The row's handler is checked when one exists.",
  CC9: "Insight lines come from the rule engine and stop at a page (audit C12); the fixture sets no approved targets, so the department-and-expanded drill is not driven.",
  CC13: "Compliance visual is dormant without an approved target; not driven.",
  CC17: "Capacity-gap chart has no bars: deptEcon is empty server side (audit C16).",
  CC23: "Focus tabs need an approved target; not driven.",
  CC24: "Focus rows need an approved target; not driven.",
  PL7: "2-day nudge needs a scheduled trigger and two days of clock; no rule exists in infra (audit E9, T12).",
  PL13: "Superseded by the 2026-11-02 decision: no age-derived Lost, so there is nothing to drive.",
  CC10: "Rule-engine output (OPEN-1); only fires on approved targets and rule inputs the fixture cannot set up honestly. The queue's presence is checked, its actions are not.",
  CC11: "Diagnostic panel is Admin-only and rule-driven (OPEN-1); not driven.",
  CC14: "Capacity-gap rows have no data: deptEcon is empty server side (audit C16), so there is no row to expand.",
  OP5: "OPP is out of launch scope (2026-11-06): the view shows a reason and has no panels.",
  OP6: "OPP is out of launch scope; the Top 5 table has no source.",
  OP3: "OPP is out of launch scope; no doughnut or department chart is drawn.",
  OP4: "OPP is out of launch scope; no trend charts are drawn.",
  OP2: "OPP is out of launch scope; the report states why instead of downloading.",
  CV9: "Lead source has no mapped source (audit V13a): the popup is asserted to say so under CV12, there are no rows to view.",
};
