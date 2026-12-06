/** The detection rules, each behind its switch setting (detection.rule.<name>). */
import { ADMISSION_GAP, admissionGap } from "./admission-gap.js";
import { ADVICE_GAP, adviceGap } from "./advice-gap.js";
import { COMPLIANCE_GAP, complianceGap } from "./compliance-gap.js";
import type { Rule } from "./types.js";

export const RULES: readonly { name: string; setting: string; run: Rule }[] = [
  {
    name: ADMISSION_GAP,
    setting: "detection.rule.admission_gap",
    run: admissionGap,
  },
  { name: ADVICE_GAP, setting: "detection.rule.advice_gap", run: adviceGap },
  {
    name: COMPLIANCE_GAP,
    setting: "detection.rule.compliance_gap",
    run: complianceGap,
  },
];
