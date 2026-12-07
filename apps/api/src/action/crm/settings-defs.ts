/**
 * Settings of the CRM adapter (lane am-crm-adapter, PRD Phase 4 §Settings). Every route, number, hour and
 * address is a versioned setting with a best-practice default; spread into settings/definitions.ts.
 * Routes default to `manual`, so nothing reaches OCTA until the owner picks a route per change type.
 */
import {
  CRM_CHANGE_TYPES,
  type CrmChangeType,
  type SettingDefinition,
} from "../contracts.js";
// --- am-rpa ---
import { ROBOT_SETTING_DEFINITIONS } from "./rpa/settings-defs.js";
// --- end am-rpa ---

export const CRM_KEYS = {
  route: (t: CrmChangeType) => `crm.route.${t}`,
  robotFallback: (t: CrmChangeType) => `crm.robot_fallback.${t}`,
  supportEmails: "crm.support_emails",
  apiTimeoutSeconds: "crm.api_timeout_seconds",
  leadLookbackDays: "crm.lead_lookback_days",
  knownWriteDays: "crm.known_write_days",
  noteMaxChars: "crm.note_max_chars",
  followUpMaxDays: "crm.follow_up_max_days",
  batchSize: "crm.transfer.batch_size",
  fromHour: "crm.transfer.from_hour",
  toHour: "crm.transfer.to_hour",
  maxLeads: "crm.transfer.max_leads",
} as const;

const LABEL: Record<CrmChangeType, string> = {
  reassign_lead: "reassigning a lead",
  set_follow_up: "setting a follow-up date",
  add_note: "adding a note or call outcome",
  create_call_task: "creating a call task",
  transfer_pipeline: "transferring a pipeline",
};

export const CRM_SETTING_DEFINITIONS: SettingDefinition[] = [
  ...CRM_CHANGE_TYPES.map(
    (t): SettingDefinition => ({
      key: CRM_KEYS.route(t),
      level: "group",
      description: `How ${LABEL[t]} is made: api (OCTA's API), robot (the browser robot), manual (a ticket to Prodigy CRM support) or off (refused).`,
      allowed: { kind: "enum", values: ["api", "robot", "manual", "off"] },
      bestPractice: "manual",
    }),
  ),
  ...CRM_CHANGE_TYPES.map(
    (t): SettingDefinition => ({
      key: CRM_KEYS.robotFallback(t),
      level: "group",
      description: `Whether ${LABEL[t]} falls back to the robot when the API fails (on) or raises a ticket at once (off).`,
      allowed: { kind: "enum", values: ["on", "off"] },
      bestPractice: "off",
    }),
  ),
  {
    key: CRM_KEYS.supportEmails,
    level: "group",
    description:
      "Prodigy CRM support addresses that get a ticket when a change cannot be made or read back. Empty: the ticket is stored, not emailed.",
    allowed: { kind: "emails", max: 10 },
    bestPractice: "",
  },
  {
    key: CRM_KEYS.apiTimeoutSeconds,
    level: "group",
    description:
      "Seconds a CRM write may take before it counts as timed out; the record is then read back before anything else is tried.",
    allowed: { kind: "int", min: 5, max: 120 },
    bestPractice: 30,
  },
  {
    key: CRM_KEYS.leadLookbackDays,
    level: "group",
    description:
      "Days of consults searched for a lead named in a change (Command Center's lead data).",
    allowed: { kind: "int", min: 30, max: 400 },
    bestPractice: 120,
  },
  {
    key: CRM_KEYS.knownWriteDays,
    level: "group",
    description:
      "Days the server's own confirmed changes override the day-old lead data, until the warehouse shows them.",
    allowed: { kind: "int", min: 1, max: 14 },
    bestPractice: 3,
  },
  {
    key: CRM_KEYS.noteMaxChars,
    level: "group",
    description: "Longest note or call outcome Claude may add to a lead.",
    allowed: { kind: "int", min: 50, max: 1000 },
    bestPractice: 300,
  },
  {
    key: CRM_KEYS.followUpMaxDays,
    level: "group",
    description:
      "Furthest ahead, in days, a follow-up date or call task may be set.",
    allowed: { kind: "int", min: 7, max: 180 },
    bestPractice: 60,
  },
  {
    key: CRM_KEYS.batchSize,
    level: "group",
    description: "Leads a pipeline transfer moves in one batch.",
    allowed: { kind: "int", min: 1, max: 200 },
    bestPractice: 25,
  },
  {
    key: CRM_KEYS.fromHour,
    level: "group",
    description:
      "Hour (IST, 0-23) pipeline transfers may start moving leads; outside the hours a run waits.",
    allowed: { kind: "int", min: 0, max: 23 },
    bestPractice: 8,
  },
  {
    key: CRM_KEYS.toHour,
    level: "group",
    description:
      "Hour (IST, 1-24) pipeline transfers stop moving leads for the day.",
    allowed: { kind: "int", min: 1, max: 24 },
    bestPractice: 20,
  },
  {
    key: CRM_KEYS.maxLeads,
    level: "group",
    description: "Most open leads one pipeline transfer may move.",
    allowed: { kind: "int", min: 10, max: 5000 },
    bestPractice: 1000,
  },
  // --- am-rpa --- the OCTA robot: master switch, smoke test, timeouts, data lead, screen checks
  ...ROBOT_SETTING_DEFINITIONS,
  // --- end am-rpa ---
];
