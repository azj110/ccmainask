/**
 * Settings of the locked record, the automatic CRM writes and CARE's own rules (lane am-audit-rules).
 * Every number, switch and list is a versioned setting with a best-practice default (owner decision
 * 2026-12-07); spread into settings/definitions.ts in the `am-audit-rules` block.
 */
import { MEASURES } from "../detection/measures.js";
import type { LedgerSettingDefinition } from "../settings/definitions.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

/**
 * The shortest retention the Object Lock bucket allows (its default retention, compliance mode). A
 * shorter setting would ask for less than the bucket keeps, so the setting's minimum is this.
 */
export const LOCKED_RECORD_MIN_DAYS = 365;

export const AUDIT_KEYS = {
  retentionDays: "audit.retention_days",
  writeAttempts: "audit.write_attempts",
  journeyCallTask: "audit.auto_write.journey_call_task",
  slmFollowUp: "audit.auto_write.slm_follow_up",
  simulateDays: "rules.simulate_days",
  maxActive: "rules.max_active",
  minBase: "rules.min_base_floor",
  measure: (id: string) => `rules.measure.${id}`,
} as const;

export const AUDIT_SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] = [
  {
    key: AUDIT_KEYS.retentionDays,
    level: "group",
    description:
      "Days each locked-record entry is kept and cannot be edited or deleted (proposed 7 years; PRD open item: the owner sets the period).",
    allowed: { kind: "int", min: LOCKED_RECORD_MIN_DAYS, max: 3650 },
    bestPractice: 2555,
  },
  {
    key: AUDIT_KEYS.writeAttempts,
    level: "group",
    description:
      "Times a locked-record entry is tried before the failure is logged as an alarm.",
    allowed: { kind: "int", min: 1, max: 5 },
    bestPractice: 3,
  },
  {
    key: AUDIT_KEYS.journeyCallTask,
    level: "group",
    description:
      "Whether an approved journey's hand-off may create a call task in the CRM by itself (US-4.13).",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: AUDIT_KEYS.slmFollowUp,
    level: "group",
    description:
      "Whether an SLM's own call-back reply may set the lead's follow-up date in the CRM by itself (US-4.14).",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: AUDIT_KEYS.simulateDays,
    level: "group",
    description: "Days back a CARE rule is simulated on before it is applied.",
    allowed: { kind: "int", min: 7, max: 90 },
    bestPractice: 30,
  },
  {
    key: AUDIT_KEYS.maxActive,
    level: "group",
    description: "Most CARE rules applied at one time.",
    allowed: { kind: "int", min: 1, max: 50 },
    bestPractice: 10,
  },
  {
    key: AUDIT_KEYS.minBase,
    level: "group",
    description:
      "Smallest base a CARE rule may judge a department on (small bases are never singled out).",
    allowed: { kind: "int", min: 1, max: 1000 },
    bestPractice: 20,
  },
  ...MEASURES.map(
    (m): LedgerSettingDefinition => ({
      key: AUDIT_KEYS.measure(m.id),
      level: "group",
      description: `Whether a CARE rule may use the measure ${m.label}.`,
      allowed: SWITCH,
      bestPractice: "on",
    }),
  ),
];
