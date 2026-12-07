/**
 * Process settings and the best-practice starting set (US-1.17, Flow 1.5).
 *
 * `SettingDefinition.allowed` in the contracts has no kind for a list of days, which the holiday
 * calendar needs. Until the integrator adds one (requested in .factory/decisions.md), the ledger
 * uses this local superset; every other definition is a plain contract `SettingDefinition`.
 */
import type { SettingDefinition } from "../contracts.js";
import { isDay } from "./calendar.js";
import { UNIT_GROUPS } from "../../octa/units.js";
// --- am-review ---
import { REVIEW_SETTING_DEFINITIONS } from "../review/settings-defs.js";
// --- end am-review ---
// --- am-detection --- feed gate thresholds as settings (brief item 4)
import { FEED_GATE_SETTING_DEFINITIONS } from "../feed-gate.js";
// --- end am-detection ---
// --- am-ledger-tools --- the front doors' settings (tokens, workspace switch, lists, quiet hours)
import { TOOL_SETTING_DEFINITIONS } from "../tools/settings-defs.js";
// --- end am-ledger-tools ---
// --- am-worklist --- the worklist's settings; reply words are a list of words (contract request: kind "words")
import {
  WORKLIST_SETTING_DEFINITIONS,
  checkWords,
  type WordsAllowed,
} from "../worklist/settings-defs.js";
// --- end am-worklist ---
// --- am-staff-wa --- staff WhatsApp: window, quiet hours switch, staff share of the limit, fallback
import { STAFF_WA_SETTING_DEFINITIONS } from "../notify/staff-settings.js";
// --- end am-staff-wa ---
// --- am-optout-audience --- opt-out words, audience exclusions, the patient share of the limit
import { JOURNEY_SETTING_DEFINITIONS } from "../journeys/settings-defs.js";
// --- end am-optout-audience ---
// --- am-audit-rules --- locked record retention, automatic CRM writes, CARE rules and their catalogue
import { AUDIT_SETTING_DEFINITIONS } from "../audit/settings-defs.js";
// --- end am-audit-rules ---
// --- am-crm-adapter --- CRM routes per change type (default manual), transfer batches and hours, support addresses
import { CRM_SETTING_DEFINITIONS } from "../crm/settings-defs.js";
// --- am-admin-gaps ---
import { ADMIN_SETTING_DEFINITIONS } from "../admin/settings-defs.js";
// --- end am-admin-gaps ---
// --- end am-crm-adapter ---
// --- am-wa-push --- opt-in requirement (default off), Claude's direct patient sends, UAT test patients
import {
  WA_PUSH_SETTING_DEFINITIONS,
  checkPairs,
  type PairsAllowed,
} from "../notify/wa-push-settings.js";
// --- end am-wa-push ---
// --- am-actions-ux --- restore window after a delete, evidence file size and count
import { ACTIONS_UX_SETTING_DEFINITIONS } from "../tools/actions-ux-defs.js";
// --- end am-actions-ux ---
// --- in-app Ask switch (owner decision 2026-12-07: off) ---
import { ASK_SETTING_DEFINITIONS } from "../../talk/in-app-ask.js";
// --- end in-app Ask ---

export type LedgerSettingDefinition = Omit<SettingDefinition, "allowed"> & {
  allowed:
    | SettingDefinition["allowed"]
    | { kind: "days" }
    // --- am-worklist ---
    | WordsAllowed
    // --- end am-worklist ---
    // --- am-wa-push ---
    | PairsAllowed;
  // --- end am-wa-push ---
};

/**
 * Combined units (Banjara Hills = Banjara IP + COPC, Vizag = Health City + Ramnagar): whether a user who
 * holds one member also reads the others. Owner 2026-12-07: Banjara users see COPC; everything is a
 * setting. Vizag keeps today's rule (separate) until the owner says otherwise.
 */
export const COMBINED_ACCESS_DEFAULTS: Record<string, "together" | "separate"> =
  { "banjara-hills": "together" };
export const combinedAccessKey = (groupKey: string) =>
  `scope.combined_access.${groupKey}`;

export const SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] = [
  // --- integrator: scope policy (owner 2026-12-07) ---
  ...UNIT_GROUPS.map(
    (g): LedgerSettingDefinition => ({
      key: combinedAccessKey(g.key),
      level: "group",
      description: `${g.label}: a user who holds one of ${g.members.map((m) => m.label).join(" or ")} also reads the other ("together"), or only their own ("separate").`,
      allowed: { kind: "enum", values: ["together", "separate"] },
      bestPractice: COMBINED_ACCESS_DEFAULTS[g.key] ?? "separate",
    }),
  ),
  // --- end integrator: scope policy ---
  {
    key: "unit.open_performance_cap",
    level: "unit",
    description:
      "Most open performance actions a unit holds; new proposals beyond it wait in a ranked backlog.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 3,
  },
  {
    key: "proposal.answer_working_days",
    level: "unit",
    description:
      "Working days a Unit Head has to answer a proposal before being reminded.",
    allowed: { kind: "int", min: 1, max: 5 },
    bestPractice: 1,
  },
  {
    key: "proposal.manager_working_days",
    level: "unit",
    description:
      "Working days without an answer before the Unit Head's manager is told.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 2,
  },
  {
    key: "raiser.confirm_working_days",
    level: "group",
    description:
      "Working days the raiser has to confirm or reject a claim before being reminded; the same again goes to their manager.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 2,
  },
  {
    key: "overdue.owner_days",
    level: "group",
    description: "Days after the due date that the owner is reminded.",
    allowed: { kind: "int", min: 0, max: 30 },
    bestPractice: 0,
  },
  {
    key: "overdue.raiser_days",
    level: "group",
    description: "Days after the due date that the raiser is told.",
    allowed: { kind: "int", min: 0, max: 30 },
    bestPractice: 2,
  },
  {
    key: "overdue.raiser_manager_days",
    level: "group",
    description: "Days after the due date that the raiser's manager is told.",
    allowed: { kind: "int", min: 0, max: 60 },
    bestPractice: 5,
  },
  {
    key: "verification.leading_check_days",
    level: "group",
    description:
      "Days after a claim that leading indicators are checked for a data-linked action.",
    allowed: { kind: "int", min: 1, max: 30 },
    bestPractice: 7,
  },
  {
    key: "verification.window_days",
    level: "group",
    description:
      "Days a conversion window needs before it is mature enough to verify.",
    allowed: { kind: "int", min: 30, max: 180 },
    bestPractice: 90,
  },
  {
    key: "digest.send_hour",
    level: "group",
    description: "IST hour the daily digest email goes out.",
    allowed: { kind: "hours", min: 6, max: 12 },
    bestPractice: 9,
  },
  {
    key: "calendar.holidays",
    level: "group",
    description:
      "Holidays (YYYY-MM-DD, comma separated) that are not working days; Sunday is always off.",
    allowed: { kind: "days" },
    bestPractice: "",
  },
  // --- am-review --- digest, review pack and email notices (owner decision 2026-12-07: all configurable)
  ...REVIEW_SETTING_DEFINITIONS,
  // --- end am-review ---
  // --- am-detection --- every detection, feed-gate and job number is a setting (owner decision 2026-12-07)
  ...FEED_GATE_SETTING_DEFINITIONS,
  {
    key: "feed.min_rows",
    level: "group",
    description:
      "Fewest rows a feed needs on a unit-day; fewer is incomplete (PRD Phase 0: a feed with no rows).",
    allowed: { kind: "int", min: 1, max: 100000 },
    bestPractice: 1,
  },
  {
    key: "feed.alarm_recipients",
    level: "group",
    description:
      "Who gets the data alarm (comma separated e-mail addresses). Empty: the alarm is logged, not sent.",
    allowed: { kind: "emails", max: 20 },
    bestPractice: "",
  },
  ...(
    [
      [
        "admission_gap",
        "Insights Admission tab: surgical advised-to-IP below target",
      ],
      [
        "advice_gap",
        "Insights Advice tab: advise % below the organisation's average",
      ],
      ["compliance_gap", "Insights Compliance tab: compliance below target"],
    ] as const
  ).map(
    ([rule, what]): LedgerSettingDefinition => ({
      key: `detection.rule.${rule}`,
      level: "group",
      description: `Detection rule switch (${what}).`,
      allowed: { kind: "enum", values: ["on", "off"] },
      bestPractice: "on",
    }),
  ),
  {
    key: "detection.window_days",
    level: "group",
    description:
      "Days of data, ending on the data day, each detection rule reads (Insights' 90 days of figures).",
    allowed: { kind: "int", min: 14, max: 180 },
    bestPractice: 90,
  },
  {
    key: "detection.min_base",
    level: "group",
    description:
      "Smallest base (visits, captures or advised leads) a specialty needs before a rule may single it out (analyst rule: small base under ~30).",
    allowed: { kind: "int", min: 1, max: 1000 },
    bestPractice: 30,
  },
  {
    key: "detection.top_per_rule",
    level: "group",
    description:
      "Most specialties one rule raises per unit and day (Insights shows the top 3).",
    allowed: { kind: "int", min: 1, max: 3 },
    bestPractice: 3,
  },
  {
    key: "detection.target.compliance_pct",
    level: "group",
    description:
      "Compliance % the compliance-gap rule aims at (Command Center benchmark 95%).",
    allowed: { kind: "int", min: 50, max: 100 },
    bestPractice: 95,
  },
  {
    key: "detection.target.advised_to_ip_pct",
    level: "group",
    description:
      "Advised-to-IP % the admission-gap rule aims at (Command Center benchmark 80%).",
    allowed: { kind: "int", min: 10, max: 100 },
    bestPractice: 80,
  },
  {
    key: "detection.due_days",
    level: "group",
    description:
      "Days from a proposal to its due and check date (proposed default: outputs are tracked monthly).",
    allowed: { kind: "int", min: 7, max: 120 },
    bestPractice: 30,
  },
  {
    key: "detection.reject_quiet_days",
    level: "group",
    description:
      "Days a rejected proposal's finding is not raised again (proposed default; 0 raises it on the next run).",
    allowed: { kind: "int", min: 0, max: 180 },
    bestPractice: 30,
  },
  {
    key: "jobs.catchup_days",
    level: "group",
    description:
      "Days back the escalation and verification jobs look for a missed day (the feed gate checks 14).",
    allowed: { kind: "int", min: 1, max: 60 },
    bestPractice: 14,
  },
  // --- end am-detection ---
  // --- am-ledger-tools ---
  ...TOOL_SETTING_DEFINITIONS,
  // --- end am-ledger-tools ---
  // --- am-worklist --- every worklist number, time, list and switch (PRD Phase 2 §Settings)
  ...WORKLIST_SETTING_DEFINITIONS,
  // --- end am-worklist ---
  // --- am-staff-wa ---
  ...STAFF_WA_SETTING_DEFINITIONS,
  // --- end am-staff-wa ---
  // --- am-optout-audience ---
  ...JOURNEY_SETTING_DEFINITIONS,
  // --- end am-optout-audience ---
  // --- am-audit-rules ---
  ...AUDIT_SETTING_DEFINITIONS,
  // --- end am-audit-rules ---
  // --- am-crm-adapter ---
  ...CRM_SETTING_DEFINITIONS,
  // --- end am-crm-adapter ---
  // --- am-wa-push ---
  ...WA_PUSH_SETTING_DEFINITIONS,
  // --- end am-wa-push ---
  // --- am-actions-ux ---
  ...ACTIONS_UX_SETTING_DEFINITIONS,
  // --- end am-actions-ux ---
  // --- in-app Ask ---
  ...ASK_SETTING_DEFINITIONS,
  // --- end in-app Ask ---
  // --- am-admin-gaps --- run detection now, and the settings simulation's check days
  ...ADMIN_SETTING_DEFINITIONS,
  // --- end am-admin-gaps ---
];

export const definitionFor = (key: string) =>
  SETTING_DEFINITIONS.find((d) => d.key === key);

/** null = allowed; otherwise the plain-language reason it is refused. */
export function checkAllowed(
  def: LedgerSettingDefinition,
  value: number | string,
): string | null {
  const a = def.allowed;
  if (a.kind === "int" || a.kind === "hours") {
    if (typeof value !== "number" || !Number.isInteger(value))
      return `${def.key} must be a whole number`;
    if (value < a.min || value > a.max)
      return `${def.key} must be between ${a.min} and ${a.max}`;
    return null;
  }
  if (a.kind === "enum") {
    return typeof value === "string" && a.values.includes(value)
      ? null
      : `${def.key} must be one of ${a.values.join(", ")}`;
  }
  // --- am-detection --- the contract's `emails` kind (alarm recipients)
  if (a.kind === "emails") {
    if (typeof value !== "string")
      return `${def.key} must be e-mail addresses, comma separated`;
    const list = value
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (list.length > a.max)
      return `${def.key} takes at most ${a.max} addresses`;
    return list.every((x) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(x))
      ? null
      : `${def.key} must be e-mail addresses, comma separated`;
  }
  // --- end am-detection ---
  // --- am-worklist ---
  if (a.kind === "words") return checkWords(def.key, a.max, value);
  // --- end am-worklist ---
  // --- am-wa-push ---
  if (a.kind === "pairs") return checkPairs(def.key, a.max, value);
  // --- end am-wa-push ---
  if (typeof value !== "string") return `${def.key} must be a list of days`;
  const parts = value.split(",").map((s) => s.trim());
  if (value.trim() === "") return null;
  return parts.every((p) => isDay(p))
    ? null
    : `${def.key} must be days as YYYY-MM-DD, comma separated`;
}
