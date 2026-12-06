/**
 * Rule admission-gap: Command Center's Insights Admission tab (octa/data/insights.ts admissionInsight),
 * run per unit on each data day. Surgical advised leads (Surgery + Day care) in procedural specialties
 * whose advised-to-IP is under the target (setting detection.target.advised_to_ip_pct, CC benchmark 80%),
 * ranked by unit impact, top N. Becomes a performance action for the Unit Head.
 */
import { admissionInsight } from "../../../octa/data/insights.js";
import {
  bigEnough,
  doctorEvidence,
  insightRows,
  pct,
  rate,
  windowText,
} from "./common.js";
import type { Finding, Rule } from "./types.js";

export const ADMISSION_GAP = "admission-gap";
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export const admissionGap: Rule = (i) => {
  const list = bigEnough(
    insightRows(i.rows, i.unitKey, "surgicalAdvised", "surgicalConverted"),
    i.settings.minBase,
  );
  return admissionInsight(list, i.settings.targets.advisedToIp)
    .slice(0, i.settings.top)
    .flatMap((row): Finding[] => {
      const current = r1(row.val);
      if (current === null) return [];
      const peer = rate(
        i.rows,
        (r) => r.unitKey !== i.unitKey && r.department === row.dept,
        "surgicalConverted",
        "surgicalAdvised",
      );
      return [
        {
          rule: ADMISSION_GAP,
          type: "performance",
          measure: "surgical_advised_to_ip_pct",
          department: row.dept,
          current,
          targetValue: row.bench,
          peer,
          base: row.base,
          gapN: row.gapN,
          admissions: row.gapN,
          ownerRoles: ["unit-head"],
          title: `Lift ${row.dept} surgical advised-to-IP from ${current}% towards ${row.bench}%`,
          expectedResult: `${row.dept} surgical advised-to-IP at or above ${row.bench}% for leads advised from now to the check date`,
          evidence: [
            { label: "Window", value: windowText(i) },
            { label: "Surgical advised-to-IP", value: pct(current) },
            { label: "Target", value: pct(row.bench) },
            { label: "Same specialty, other units", value: pct(peer) },
            { label: "Surgical advised leads", value: String(row.base) },
            { label: "Admissions short of target", value: String(row.gapN) },
            ...doctorEvidence(row.docs, "advised"),
          ],
        },
      ];
    });
};
