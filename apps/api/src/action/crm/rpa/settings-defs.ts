/**
 * Settings of the OCTA robot (lane am-rpa, PRD Phase 4 US-4.6, 4.16, 4.17). Every switch, hour, id, timeout,
 * address and screen check is a versioned setting with a best-practice default; spread into
 * crm/settings-defs.ts. The robot is off by default and has no test lead, so nothing reaches OCTA's screens
 * and the nightly smoke test reports "not configured" until the owner sets both.
 */
import type { SettingDefinition } from "../../contracts.js";

/** The OCTA screens the robot knows (the catalogue in screens.ts describes each). */
export const ROBOT_SCREENS = [
  "sign_in",
  "lead_search",
  "lead_detail",
  "reassign",
  "follow_up",
  "note",
  "call_task",
] as const;
export type RobotScreen = (typeof ROBOT_SCREENS)[number];

export const ROBOT_KEYS = {
  enabled: "crm.robot.enabled",
  smokeHour: "crm.robot.smoke_hour",
  testLeadId: "crm.robot.test_lead_id",
  actionTimeoutSeconds: "crm.robot.action_timeout_seconds",
  dataLeadEmails: "crm.robot.data_lead_emails",
  loginName: "crm.robot.login_name",
  headings: (s: RobotScreen) => `crm.robot.screen.${s}.headings`,
  labels: (s: RobotScreen) => `crm.robot.screen.${s}.labels`,
} as const;

const SCREEN_LABEL: Record<RobotScreen, string> = {
  sign_in: "sign-in",
  lead_search: "lead search",
  lead_detail: "lead detail",
  reassign: "reassign",
  follow_up: "follow-up",
  note: "note",
  call_task: "call task",
};

/**
 * Best-practice screen checks: the headings and field labels each OCTA screen must show before the robot
 * acts on it. Placeholders shaped like the fake screens until OCTA's real screen details arrive; the
 * owner replaces them per screen. The labels the robot types into are always checked as well (screens.ts).
 */
export const DEFAULT_SCREEN_CHECKS: Record<
  RobotScreen,
  { headings: string; labels: string }
> = {
  sign_in: { headings: "Sign in", labels: "User name, Password" },
  lead_search: { headings: "Lead search", labels: "Lead id" },
  lead_detail: {
    headings: "Lead details, Activity, Notes, Call tasks",
    labels: "Lead id, Assigned SLM, Follow up date",
  },
  reassign: { headings: "Reassign lead", labels: "New SLM, Reference" },
  follow_up: {
    headings: "Set follow up",
    labels: "Follow up date, Reference",
  },
  note: { headings: "Add note", labels: "Note, Call outcome, Reference" },
  call_task: {
    headings: "Create call task",
    labels: "SLM, Due date, Reference",
  },
};

export const ROBOT_SETTING_DEFINITIONS: SettingDefinition[] = [
  {
    key: ROBOT_KEYS.enabled,
    level: "group",
    description:
      "Master switch for the OCTA robot: on lets the robot make CRM changes through OCTA's screens where a route or fallback asks for it; off makes every robot attempt 'not configured'.",
    allowed: { kind: "enum", values: ["on", "off"] },
    bestPractice: "off",
  },
  {
    key: ROBOT_KEYS.smokeHour,
    level: "group",
    description:
      "Hour (IST, 0-23) the nightly robot smoke test runs one harmless note on the test lead. A failure switches the robot fallback off and alarms the data lead.",
    allowed: { kind: "hours", min: 0, max: 23 },
    bestPractice: 2,
  },
  {
    key: ROBOT_KEYS.testLeadId,
    level: "group",
    description:
      "OCTA lead id (ticket number) of the test lead the nightly smoke test writes to. 0: no test lead, so the smoke test reports 'not configured' and changes nothing.",
    allowed: { kind: "int", min: 0, max: 2_000_000_000 },
    bestPractice: 0,
  },
  {
    key: ROBOT_KEYS.actionTimeoutSeconds,
    level: "group",
    description:
      "Seconds one robot action (opening a screen, typing into a field, pressing a button) may take before the attempt counts as timed out. The whole change also stays inside crm.api_timeout_seconds.",
    allowed: { kind: "int", min: 2, max: 120 },
    bestPractice: 15,
  },
  {
    key: ROBOT_KEYS.dataLeadEmails,
    level: "group",
    description:
      "Data lead addresses alarmed when the robot smoke test fails (each must belong to a Command Center user). Empty: the failure is stored and logged only.",
    allowed: { kind: "emails", max: 5 },
    bestPractice: "",
  },
  {
    key: ROBOT_KEYS.loginName,
    level: "group",
    description:
      "Name of the robot's OCTA service login in the secret store. The robot asks the store for it by this name; the value is never kept in settings.",
    allowed: { kind: "words", max: 1 },
    bestPractice: "octa robot service login",
  },
  ...ROBOT_SCREENS.flatMap((s): SettingDefinition[] => [
    {
      key: ROBOT_KEYS.headings(s),
      level: "group",
      description: `Headings the OCTA ${SCREEN_LABEL[s]} screen must show before the robot acts on it; any missing one stops the robot with a screenshot.`,
      allowed: { kind: "words", max: 8 },
      bestPractice: DEFAULT_SCREEN_CHECKS[s].headings,
    },
    {
      key: ROBOT_KEYS.labels(s),
      level: "group",
      description: `Field labels the OCTA ${SCREEN_LABEL[s]} screen must show before the robot acts on it; any missing one stops the robot with a screenshot.`,
      allowed: { kind: "words", max: 12 },
      bestPractice: DEFAULT_SCREEN_CHECKS[s].labels,
    },
  ]),
];
