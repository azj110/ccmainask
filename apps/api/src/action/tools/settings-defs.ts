/**
 * Settings of the ledger's front doors (lane am-ledger-tools). Every number, time, list and switch the
 * tools and routes use is one of these, with a best-practice default; spread into settings/definitions.ts.
 */
import type { SettingDefinition } from "../contracts.js";

export const TOOL_KEYS = {
  tokenMinutes: "actions.confirm_token_minutes",
  dueSoonDays: "actions.due_soon_days",
  listLimit: "actions.list_limit",
  workspaceEnabled: "workspace.enabled",
  savedViewsMax: "workspace.saved_views_max",
  quietFrom: "notify.quiet_from_hour",
  quietTo: "notify.quiet_to_hour",
  payorMaxDays: "payor_split.max_days",
  refreshTime: "workspace.refresh_time",
} as const;

export const TOOL_SETTING_DEFINITIONS: SettingDefinition[] = [
  {
    key: TOOL_KEYS.tokenMinutes,
    level: "group",
    description:
      "Minutes a preview's confirm token stays valid; after that the change must be previewed again.",
    allowed: { kind: "int", min: 1, max: 60 },
    bestPractice: 10,
  },
  {
    key: TOOL_KEYS.dueSoonDays,
    level: "group",
    description:
      "Days ahead an owner's action shows under Due on My day and in my_actions.",
    allowed: { kind: "int", min: 0, max: 14 },
    bestPractice: 3,
  },
  {
    key: TOOL_KEYS.listLimit,
    level: "group",
    description:
      "Most actions one list or board read returns (newest first beyond it).",
    allowed: { kind: "int", min: 50, max: 2000 },
    bestPractice: 500,
  },
  {
    key: TOOL_KEYS.workspaceEnabled,
    level: "group",
    description:
      "Whether the Actions workspace shows in Command Center (on) or stays hidden (off). Local test hosts always show it.",
    allowed: { kind: "enum", values: ["on", "off"] },
    bestPractice: "off",
  },
  {
    key: TOOL_KEYS.savedViewsMax,
    level: "group",
    description: "Most saved board views a person keeps.",
    allowed: { kind: "int", min: 5, max: 50 },
    bestPractice: 20,
  },
  {
    key: TOOL_KEYS.quietFrom,
    level: "group",
    description:
      "Hour (IST, 0-23) quiet hours start: notices to people wait until quiet hours end.",
    allowed: { kind: "int", min: 0, max: 23 },
    bestPractice: 21,
  },
  {
    key: TOOL_KEYS.quietTo,
    level: "group",
    description: "Hour (IST, 0-23) quiet hours end.",
    allowed: { kind: "int", min: 0, max: 23 },
    bestPractice: 8,
  },
  {
    key: TOOL_KEYS.payorMaxDays,
    level: "group",
    description: "Longest date range payor_split reads at once, in days.",
    allowed: { kind: "int", min: 31, max: 731 },
    bestPractice: 366,
  },
  {
    key: TOOL_KEYS.refreshTime,
    level: "group",
    description:
      "Time (IST) of the morning data refresh that My day names as the next one; detection runs after it, Monday to Saturday.",
    allowed: {
      kind: "enum",
      values: ["07:45", "08:15", "08:45", "09:15", "09:45", "10:15", "10:45"],
    },
    bestPractice: "09:45",
  },
];
