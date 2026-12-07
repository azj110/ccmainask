/**
 * Settings of lane am-admin-gaps (owner decision 2026-12-07: every number is a versioned setting). Registered
 * in settings/definitions.ts in the `am-admin-gaps` block. Defaults are proposed and listed in the lane report.
 */
import type { LedgerSettingDefinition } from "../settings/definitions.js";

export const ADMIN_KEYS = {
  /** How many on-demand detection runs one unit may have in one IST hour. */
  runNowPerHour: "detection.run_now_per_hour",
  /** Days between the check days a detection-setting simulation replays. */
  simulateStepDays: "settings.simulate_step_days",
} as const;

export const ADMIN_SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] = [
  {
    key: ADMIN_KEYS.runNowPerHour,
    level: "group",
    description:
      "On-demand detection runs (Run detection now) one unit may have in one IST hour; a run for a day already done writes nothing either way.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 2,
  },
  {
    key: ADMIN_KEYS.simulateStepDays,
    level: "group",
    description:
      "Days between the check days a detection-setting simulation replays over the last 30 days (7: five check days, one warehouse read each).",
    allowed: { kind: "int", min: 1, max: 30 },
    bestPractice: 7,
  },
];
