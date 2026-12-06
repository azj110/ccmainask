/**
 * Rule compliance-gap: Command Center's Insights Compliance tab (octa/data/insights.ts complianceInsight).
 * Admitting specialties whose compliance (captured over OPD billed) is under the target (setting
 * detection.target.compliance_pct, CC benchmark 95%), ranked by unit impact, top N. Worth: captures short
 * x advise % x advised-to-IP (the Insights capacity-gap chain, without ARPD). A process action owned by
 * the Medical Director, else the Unit Head (playbook E8).
 */
import { complianceInsight } from "../../../octa/data/insights.js";
import {
  bigEnough,
  doctorEvidence,
  insightRows,
  pct,
  rate,
  windowText,
} from "./common.js";
import type { Finding, Rule } from "./types.js";

export const COMPLIANCE_GAP = "compliance-gap";
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export const complianceGap: Rule = (i) => {
  const list = bigEnough(
    insightRows(i.rows, i.unitKey, "opdBilled", "captured"),
    i.settings.minBase,
  );
  return complianceInsight(list, i.settings.targets.compliance, {})
    .slice(0, i.settings.top)
    .flatMap((row): Finding[] => {
      const current = r1(row.val);
      if (current === null) return [];
      const same = (r: { department: string }) => r.department === row.dept;
      const mine = (r: { unitKey: string; department: string }) =>
        r.unitKey === i.unitKey && same(r);
      const peer = rate(
        i.rows,
        (r) => r.unitKey !== i.unitKey && same(r),
        "captured",
        "opdBilled",
      );
      const adv = rate(i.rows, mine, "advised", "captured");
      const conv = rate(i.rows, mine, "converted", "advised");
      return [
        {
          rule: COMPLIANCE_GAP,
          type: "process",
          measure: "compliance_pct",
          department: row.dept,
          current,
          targetValue: row.bench,
          peer,
          base: row.base,
          gapN: row.gapN,
          admissions:
            adv === null || conv === null
              ? null
              : Math.round((row.gapN * adv * conv) / 1000) / 10,
          ownerRoles: ["medical-director", "unit-head"],
          title: `Fix prescription capture in ${row.dept}: ${current}% towards ${row.bench}%`,
          expectedResult: `${row.dept} compliance at or above ${row.bench}% by the check date`,
          evidence: [
            { label: "Window", value: windowText(i) },
            { label: "Compliance", value: pct(current) },
            { label: "Target", value: pct(row.bench) },
            { label: "Same specialty, other units", value: pct(peer) },
            { label: "OPD billed", value: String(row.base) },
            { label: "Captures short of target", value: String(row.gapN) },
            ...doctorEvidence(row.docs, "billed"),
          ],
        },
      ];
    });
};
