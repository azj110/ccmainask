/**
 * Rule advice-gap: Command Center's Insights Advice tab (octa/data/insights.ts adviceInsight). A
 * specialty whose advise % (advised over captured) is under the organisation's own average for that
 * specialty, across every unit read; ranked by unit impact, top N. Worth: advices short x the unit's
 * advised-to-IP for the specialty (the Insights price chain, without ARPD). A performance action.
 */
import {
  adviceInsight,
  type AdviceCount,
} from "../../../octa/data/insights.js";
import {
  bigEnough,
  doctorEvidence,
  insightRows,
  pct,
  rate,
  windowText,
} from "./common.js";
import type { Finding, Rule } from "./types.js";

export const ADVICE_GAP = "advice-gap";
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export const adviceGap: Rule = (i) => {
  const list = bigEnough(
    insightRows(i.rows, i.unitKey, "captured", "advised"),
    i.settings.minBase,
  );
  const org = new Map<string, AdviceCount>();
  for (const r of i.rows) {
    if (r.captured === null || r.advised === null) continue;
    const k = `${r.unitKey}|${r.department}`;
    const c = org.get(k) ?? {
      unit: r.unitKey,
      dept: r.department,
      captured: 0,
      advised: 0,
    };
    c.captured += r.captured;
    c.advised += r.advised;
    org.set(k, c);
  }
  return adviceInsight(list, [...org.values()], [i.unitKey], {})
    .slice(0, i.settings.top)
    .flatMap((row): Finding[] => {
      const current = r1(row.val);
      const target = r1(row.bench);
      if (current === null || target === null) return [];
      const same = (r: { department: string }) => r.department === row.dept;
      const peer = rate(
        i.rows,
        (r) => r.unitKey !== i.unitKey && same(r),
        "advised",
        "captured",
      );
      const conv = rate(
        i.rows,
        (r) => r.unitKey === i.unitKey && same(r),
        "converted",
        "advised",
      );
      return [
        {
          rule: ADVICE_GAP,
          type: "performance",
          measure: "advice_pct",
          department: row.dept,
          current,
          targetValue: target,
          peer,
          base: row.base,
          gapN: row.gapN,
          admissions:
            conv === null ? null : Math.round((row.gapN * conv) / 10) / 10,
          ownerRoles: ["unit-head"],
          title: `Lift ${row.dept} advise % from ${current}% to the organisation's ${target}%`,
          expectedResult: `${row.dept} advise % at or above ${target}% (the organisation's average for the specialty) by the check date`,
          evidence: [
            { label: "Window", value: windowText(i) },
            { label: "Advise %", value: pct(current) },
            {
              label: "Organisation average, same specialty",
              value: pct(target),
            },
            { label: "Same specialty, other units", value: pct(peer) },
            { label: "Captured prescriptions", value: String(row.base) },
            { label: "Advices short of the average", value: String(row.gapN) },
            { label: "Advised-to-IP, this specialty", value: pct(conv) },
            ...doctorEvidence(row.docs, "captured"),
          ],
        },
      ];
    });
};
