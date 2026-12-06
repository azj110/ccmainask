/**
 * Settings for the digest, the review pack and email notices (lane am-review). Owner decision 2026-12-07:
 * every time, recipient list and switch is a versioned setting (SettingsService), never a constant.
 * Registered in settings/definitions.ts (marked block `am-review`). Defaults come from the PRD and the
 * playbook where the owner has not decided; each is listed in the lane's decisions.
 *
 * The digest time is am-ledger's existing `digest.send_hour` (best practice 9, the PRD's "digest email at 9:00").
 */
import { NOTICE_KINDS, type NoticeKind } from "../contracts.js";
import type { LedgerSettingDefinition } from "../settings/definitions.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;
export const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

/** Notice kinds this lane routes; "digest" is the digest itself. */
export const ROUTED_KINDS = NOTICE_KINDS.filter(
  (k): k is Exclude<NoticeKind, "digest"> => k !== "digest",
);
/** PRD Flow 1.1–1.4 and the am-review brief: new actions, reminders, verify requests and escalations at once. */
const DIGEST_BY_DEFAULT: readonly NoticeKind[] = [
  "action_update",
  "worklist",
  "approval_waiting",
];

export const REVIEW_KEYS = {
  /** Master switch for every Action MCP email (integrator 2026-12-07): off until the owner starts the pilot. */
  emailMaster: "notify.email_enabled",
  digestEnabled: "digest.enabled",
  digestHour: "digest.send_hour", // am-ledger's definition
  digestDueWithinDays: "digest.due_within_days",
  packEnabled: "review.pack_enabled",
  packWeekday: "review.pack_weekday",
  packHour: "review.pack_hour",
  packToReviewOwner: "review.pack_to_review_owner",
  packToUnitHead: "review.pack_to_unit_head",
  packToClusterHead: "review.pack_to_cluster_head",
  timing: (kind: NoticeKind) => `notify.${kind}.timing`,
  email: (kind: NoticeKind) => `notify.${kind}.email`,
} as const;

export const REVIEW_SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] = [
  {
    key: REVIEW_KEYS.emailMaster,
    level: "group",
    description:
      "Master switch for every Action MCP email (notices, digest, review pack). Off: nothing is sent or claimed, so turning it on later loses nothing. Off by default until the pilot starts.",
    allowed: { kind: "enum", values: ["on", "off"] },
    bestPractice: "off",
  },
  {
    key: REVIEW_KEYS.digestEnabled,
    level: "group",
    description: "Whether the daily digest email is sent at all.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: REVIEW_KEYS.digestDueWithinDays,
    level: "group",
    description:
      "The digest lists a person's own actions due within this many days (0 = due today or overdue).",
    allowed: { kind: "int", min: 0, max: 7 },
    bestPractice: 0,
  },
  {
    key: REVIEW_KEYS.packEnabled,
    level: "group",
    description: "Whether the weekly review pack is built and emailed.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: REVIEW_KEYS.packWeekday,
    level: "group",
    description:
      "IST day the weekly review pack is built; it covers the seven days before it.",
    allowed: { kind: "enum", values: WEEKDAYS },
    bestPractice: "monday",
  },
  {
    key: REVIEW_KEYS.packHour,
    level: "group",
    description: "IST hour the weekly review pack is built and emailed.",
    allowed: { kind: "hours", min: 0, max: 23 },
    bestPractice: 18,
  },
  {
    key: REVIEW_KEYS.packToReviewOwner,
    level: "group",
    description: "Email the review pack to the corporate review owner.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: REVIEW_KEYS.packToUnitHead,
    level: "group",
    description: "Email each unit's review pack to its Unit Head.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: REVIEW_KEYS.packToClusterHead,
    level: "group",
    description: "Email each unit's review pack to its Cluster Head.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  ...ROUTED_KINDS.flatMap((kind): LedgerSettingDefinition[] => [
    {
      key: REVIEW_KEYS.timing(kind),
      level: "group",
      description: `When a "${kind}" notice is emailed: at once, or listed in the next daily digest.`,
      allowed: { kind: "enum", values: ["now", "digest"] },
      bestPractice: DIGEST_BY_DEFAULT.includes(kind) ? "digest" : "now",
    },
    {
      key: REVIEW_KEYS.email(kind),
      level: "group",
      description: `Whether "${kind}" notices are emailed at all.`,
      allowed: SWITCH,
      bestPractice: "on",
    },
  ]),
];

/** The one read the lane needs (SettingsService.get). */
export type SettingsReader = {
  get(
    key: string,
    unitKey: string | null,
    day?: string,
  ): Promise<{ value: number | string; version: number | null } | null>;
};

/** The value of a group setting, or the definition's best practice when unreadable (logged, never guessed beyond it). */
export async function settingValue(
  settings: SettingsReader,
  key: string,
  day?: string,
  /** For a definition outside this file (digest.send_hour): its best practice. */
  fallback?: number | string,
): Promise<number | string> {
  try {
    const r = await settings.get(key, null, day);
    if (r) return r.value;
  } catch {
    console.log(
      JSON.stringify({ event: "action_review_setting_unreadable", key }),
    );
  }
  const def = REVIEW_SETTING_DEFINITIONS.find((d) => d.key === key);
  if (def) return def.bestPractice;
  if (fallback !== undefined) return fallback;
  throw new Error(`unknown setting ${key}`);
}
