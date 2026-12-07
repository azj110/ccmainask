/**
 * Settings for WhatsApp as a staff channel (lane am-staff-wa, US-2.1–2.3, 2.16–2.18). Owner decision
 * 2026-12-07: every number, time and switch is a versioned setting with a best-practice default.
 * Registered in settings/definitions.ts (marked block `am-staff-wa`).
 *
 * Quiet hours themselves are am-ledger-tools' `notify.quiet_from_hour` / `notify.quiet_to_hour` (one pair of
 * hours for every channel); this file only adds whether staff WhatsApp follows them.
 * The worklist reply words are am-worklist's `worklist.reply_words.*`; they are read by key with the defaults
 * below until that lane's definitions are merged.
 */
import type { SettingDefinition, WorklistReplyCode } from "../contracts.js";
import { TOOL_KEYS } from "../tools/settings-defs.js";
import type { SettingsReader } from "../review/settings-defs.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

export const STAFF_WA_KEYS = {
  enabled: "staff_wa.enabled",
  windowHours: "staff_wa.window_hours",
  quietHours: "staff_wa.quiet_hours",
  repliesInQuiet: "staff_wa.replies_in_quiet_hours",
  dailyLimit: "staff_wa.daily_limit",
  staffSharePct: "staff_wa.staff_share_pct",
  emailFallback: "staff_wa.email_fallback",
  askExpiryHours: "staff_wa.ask_expiry_hours",
  recentActionDays: "staff_wa.recent_action_days",
  quietFrom: TOOL_KEYS.quietFrom,
  quietTo: TOOL_KEYS.quietTo,
  replyWords: (code: WorklistReplyCode) => `worklist.reply_words.${code}`,
} as const;

export const STAFF_WA_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: STAFF_WA_KEYS.enabled,
    level: "group",
    description:
      "Whether staff messages go by WhatsApp at all (off: everyone gets email). Real sending also needs the WhatsApp master switch.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: STAFF_WA_KEYS.windowHours,
    level: "group",
    description:
      "Hours after a person's last WhatsApp message in which free text may be sent to them (Meta allows 24; less leaves a margin). Outside it only an approved template goes.",
    allowed: { kind: "int", min: 1, max: 24 },
    bestPractice: 23,
  },
  {
    key: STAFF_WA_KEYS.quietHours,
    level: "group",
    description:
      "Whether staff WhatsApp messages due in quiet hours wait until quiet hours end (hours: notify.quiet_from_hour to notify.quiet_to_hour).",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: STAFF_WA_KEYS.repliesInQuiet,
    level: "group",
    description:
      "Whether the one-line answer to a person's own WhatsApp reply goes at once even in quiet hours (they are writing, so they are awake).",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: STAFF_WA_KEYS.dailyLimit,
    level: "group",
    description:
      "The business's daily WhatsApp messaging limit (business-started conversations per day; Meta's first tier is 250).",
    allowed: { kind: "int", min: 50, max: 100000 },
    bestPractice: 250,
  },
  {
    key: STAFF_WA_KEYS.staffSharePct,
    level: "group",
    description:
      "Percent of the daily messaging limit kept for staff messages; other sends never use it.",
    allowed: { kind: "int", min: 0, max: 90 },
    bestPractice: 30,
  },
  {
    key: STAFF_WA_KEYS.emailFallback,
    level: "group",
    description:
      "Whether a staff message WhatsApp cannot deliver (no number, no consent, switched off, failed) goes by email instead. Email still obeys notify.email_enabled.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: STAFF_WA_KEYS.askExpiryHours,
    level: "group",
    description:
      "Hours a question the server asked on WhatsApp (which action, which lead, the reason) waits for its answer.",
    allowed: { kind: "int", min: 1, max: 72 },
    bestPractice: 24,
  },
  {
    key: STAFF_WA_KEYS.recentActionDays,
    level: "group",
    description:
      "Days back a free-text WhatsApp reply can belong to an action the person was messaged about; with two or more, the server asks which.",
    allowed: { kind: "int", min: 1, max: 30 },
    bestPractice: 7,
  },
];

/** Defaults for am-worklist's reply words until its definitions land (comma separated, any case). */
export const REPLY_WORD_DEFAULTS: Record<WorklistReplyCode, string> = {
  done: "done,d,called",
  not_reachable: "nr,not reachable,no answer,unreachable",
  lost: "lost",
  call_back: "cb,call back,callback,later",
};

const BEST: Record<string, number | string> = Object.fromEntries([
  ...STAFF_WA_SETTING_DEFINITIONS.map((d) => [d.key, d.bestPractice]),
  [TOOL_KEYS.quietFrom, 21],
  [TOOL_KEYS.quietTo, 8],
  ...Object.entries(REPLY_WORD_DEFAULTS).map(([code, words]) => [
    STAFF_WA_KEYS.replyWords(code as WorklistReplyCode),
    words,
  ]),
]);

/** A group setting in force on `day`, or its best practice when unset or unreadable (logged). */
export async function staffSetting(
  settings: SettingsReader,
  key: string,
  day?: string,
): Promise<number | string> {
  try {
    const r = await settings.get(key, null, day);
    if (r) return r.value;
  } catch {
    console.log(JSON.stringify({ event: "staff_wa_setting_unreadable", key }));
  }
  const best = BEST[key];
  if (best === undefined) throw new Error(`unknown setting ${key}`);
  return best;
}

export const staffNumber = async (
  s: SettingsReader,
  key: string,
  day?: string,
) => Number(await staffSetting(s, key, day));
export const staffOn = async (s: SettingsReader, key: string, day?: string) =>
  (await staffSetting(s, key, day)) === "on";
