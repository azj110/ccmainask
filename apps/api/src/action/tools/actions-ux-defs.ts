/**
 * Settings of the Actions workspace's edit, delete and evidence-file flows (lane am-actions-ux).
 * Spread into settings/definitions.ts; every number has a best-practice default.
 */
import type { SettingDefinition } from "../contracts.js";

export const ACTIONS_UX_KEYS = {
  restoreDays: "actions.restore_days",
  fileMaxKb: "actions.file_max_kb",
  filesPerAction: "actions.files_per_action",
} as const;

export const ACTIONS_UX_SETTING_DEFINITIONS: SettingDefinition[] = [
  {
    key: ACTIONS_UX_KEYS.restoreDays,
    level: "group",
    description:
      "Days after a delete in which a process admin can restore the action (0 = never). It stays in the ledger either way.",
    allowed: { kind: "int", min: 0, max: 365 },
    bestPractice: 30,
  },
  {
    key: ACTIONS_UX_KEYS.fileMaxKb,
    level: "group",
    description:
      "Largest evidence file (PDF, PNG or JPEG) an owner can attach to an action, in KB.",
    allowed: { kind: "int", min: 100, max: 4096 },
    bestPractice: 2048,
  },
  {
    key: ACTIONS_UX_KEYS.filesPerAction,
    level: "group",
    description: "Most evidence files one action can hold.",
    allowed: { kind: "int", min: 1, max: 50 },
    bestPractice: 10,
  },
];
