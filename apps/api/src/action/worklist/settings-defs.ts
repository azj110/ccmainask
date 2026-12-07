/**
 * Settings of the SLM worklist (lane am-worklist, PRD Phase 2 §Settings). Every number, time, list and switch
 * the worklist uses is a versioned setting with a best-practice default (owner decision 2026-12-07); spread
 * into settings/definitions.ts in the `am-worklist` block. Defaults are the PRD's placeholders where it names
 * one (09:30, 20 a day, review above 100, 48 hours) and are listed in the lane's decisions otherwise.
 *
 * The words staff type for each reply code are a list of words: the contracts' `allowed` has no kind for
 * that, so this file adds `words` (requested as a contract change; checked in definitions.ts).
 */
import { WORKLIST_REPLY_CODES, type WorklistReplyCode } from "../contracts.js";
import type { LedgerSettingDefinition } from "../settings/definitions.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

/** Half-hour slots (IST) a worklist time may take. */
export const HALF_HOURS: readonly string[] = Array.from(
  { length: 15 },
  (_, i) =>
    `${String(7 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
);

export const WORKLIST_KEYS = {
  enabled: "worklist.enabled",
  sendTime: "worklist.send_time",
  dataWaitUntil: "worklist.data_wait_until",
  workingDaysOnly: "worklist.working_days_only",
  cap: "worklist.daily_cap",
  maxLeadAgeDays: "worklist.max_lead_age_days",
  weightValue: "worklist.weight.value",
  weightLikelihood: "worklist.weight.likelihood",
  weightWaiting: "worklist.weight.waiting",
  weightOverdue: "worklist.weight.overdue",
  waitingFullDays: "worklist.waiting_full_days",
  backlogThreshold: "worklist.backlog_threshold",
  backlogDueDays: "worklist.backlog_due_days",
  escalationHours: "worklist.escalation_hours",
  replyWords: (code: WorklistReplyCode) => `worklist.reply_words.${code}`,
  // --- am-worklist-ui --- Flow 2.1 edge cases: the not-opened reminder and the silent-SLM flag
  reminder: "worklist.reminder",
  reminderTime: "worklist.reminder_time",
  silentFlag: "worklist.silent_flag",
  silentDays: "worklist.silent_days",
  // --- end am-worklist-ui ---
} as const;

/** A setting whose value is a comma-separated list of words (reply words). */
export type WordsAllowed = { kind: "words"; max: number };

/** Best-practice reply words: the code's name, a short form and a number, so a one-key reply works. */
export const DEFAULT_REPLY_WORDS: Record<WorklistReplyCode, string> = {
  done: "done,d,1",
  not_reachable: "not reachable,nr,2",
  lost: "lost,l,3",
  call_back: "call back,callback,cb,4",
};

export const WORKLIST_SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] =
  [
    {
      key: WORKLIST_KEYS.enabled,
      level: "unit",
      description:
        "Whether the unit's SLMs get a daily worklist. Off by default: switched on per pilot unit (PRD: no worklists outside the pilot).",
      allowed: SWITCH,
      bestPractice: "off",
    },
    {
      key: WORKLIST_KEYS.sendTime,
      level: "group",
      description:
        "Time (IST) each SLM's worklist is sent. The hourly job (IST half hour) sends on its first wake at or after it. 10:30: after the 09:45 refresh and the 10:00 feed check (the PRD's 09:30 is before the data).",
      allowed: { kind: "enum", values: HALF_HOURS },
      // am-worklist-ui (owner decision pending): 10:30, not the PRD's 09:30, so the list is built on checked data.
      bestPractice: "10:30",
    },
    {
      key: WORKLIST_KEYS.dataWaitUntil,
      level: "group",
      description:
        "Time (IST) until which the worklist waits for yesterday's data to be checked. After it, a unit whose data is still not complete gets yesterday's unfinished list again with a notice.",
      allowed: { kind: "enum", values: HALF_HOURS },
      bestPractice: "12:00",
    },
    {
      key: WORKLIST_KEYS.workingDaysOnly,
      level: "group",
      description:
        "Send worklists on working days only (Sunday and calendar.holidays are off).",
      allowed: SWITCH,
      bestPractice: "on",
    },
    {
      key: WORKLIST_KEYS.cap,
      level: "unit",
      description: "Most leads on one SLM's daily worklist.",
      allowed: { kind: "int", min: 1, max: 100 },
      bestPractice: 20,
    },
    {
      key: WORKLIST_KEYS.maxLeadAgeDays,
      level: "group",
      description:
        "Oldest advised lead (days since the consult) a worklist may hold: Command Center's lead life (LEAD_LIFE_DAYS, 90).",
      allowed: { kind: "int", min: 7, max: 365 },
      bestPractice: 90,
    },
    {
      key: WORKLIST_KEYS.weightValue,
      level: "unit",
      description:
        "Ranking weight of the lead's estimate value (placeholder until prioritisation is decided).",
      allowed: { kind: "int", min: 0, max: 100 },
      bestPractice: 35,
    },
    {
      key: WORKLIST_KEYS.weightLikelihood,
      level: "unit",
      description:
        "Ranking weight of the lead's likelihood of converting (OCTA lead probability).",
      allowed: { kind: "int", min: 0, max: 100 },
      bestPractice: 35,
    },
    {
      key: WORKLIST_KEYS.weightWaiting,
      level: "unit",
      description:
        "Ranking weight of how long the lead has waited since its last contact (or its consult, if never contacted).",
      allowed: { kind: "int", min: 0, max: 100 },
      bestPractice: 20,
    },
    {
      key: WORKLIST_KEYS.weightOverdue,
      level: "unit",
      description: "Ranking weight of a follow-up date that has passed.",
      allowed: { kind: "int", min: 0, max: 100 },
      bestPractice: 10,
    },
    {
      key: WORKLIST_KEYS.waitingFullDays,
      level: "group",
      description:
        "Days of waiting at which the waiting part of the ranking is full.",
      allowed: { kind: "int", min: 1, max: 90 },
      bestPractice: 14,
    },
    {
      key: WORKLIST_KEYS.backlogThreshold,
      level: "unit",
      description:
        "Qualifying leads above which an SLM's backlog raises one review action for the Unit Head.",
      allowed: { kind: "int", min: 10, max: 1000 },
      bestPractice: 100,
    },
    {
      key: WORKLIST_KEYS.backlogDueDays,
      level: "group",
      description: "Days from a backlog review action to its due date.",
      allowed: { kind: "int", min: 1, max: 30 },
      bestPractice: 7,
    },
    {
      key: WORKLIST_KEYS.escalationHours,
      level: "group",
      description:
        "Hours after a lead first went out on a worklist that, still untouched in the CRM, it goes to the Unit Head.",
      allowed: { kind: "int", min: 24, max: 168 },
      bestPractice: 48,
    },
    // --- am-worklist-ui ---
    {
      key: WORKLIST_KEYS.reminder,
      level: "unit",
      description:
        "Remind an SLM once, at the reminder time, when today's list was sent but not opened or answered (Flow 2.1).",
      allowed: SWITCH,
      bestPractice: "on",
    },
    {
      key: WORKLIST_KEYS.reminderTime,
      level: "group",
      description: "Time (IST) of the one not-opened reminder.",
      allowed: { kind: "enum", values: HALF_HOURS },
      bestPractice: "14:00",
    },
    {
      key: WORKLIST_KEYS.silentFlag,
      level: "unit",
      description:
        "Flag to the Unit Head (digest and unit worklist) an SLM who neither opened nor answered their last lists (Flow 2.1).",
      allowed: SWITCH,
      bestPractice: "on",
    },
    {
      key: WORKLIST_KEYS.silentDays,
      level: "group",
      description:
        "Sent lists in a row (working days) with no opening and no reply before an SLM is flagged silent.",
      allowed: { kind: "int", min: 1, max: 10 },
      bestPractice: 2,
    },
    // --- end am-worklist-ui ---
    ...WORKLIST_REPLY_CODES.map(
      (code): LedgerSettingDefinition => ({
        key: WORKLIST_KEYS.replyWords(code),
        level: "group",
        description: `Words (comma separated) an SLM may reply with to mean "${code.replace("_", " ")}".`,
        allowed: { kind: "words", max: 10 },
        bestPractice: DEFAULT_REPLY_WORDS[code],
      }),
    ),
  ];

/** null = allowed; otherwise why a reply-words value is refused. Words are unique across codes by convention. */
export function checkWords(
  key: string,
  max: number,
  value: number | string,
): string | null {
  if (typeof value !== "string") return `${key} must be words, comma separated`;
  const list = value
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  if (!list.length) return `${key} needs at least one word`;
  if (list.length > max) return `${key} takes at most ${max} words`;
  return list.every((w) => w.length <= 30 && /^[\p{L}\p{N} ]+$/u.test(w))
    ? null
    : `${key} must be words or numbers (letters, digits and spaces), comma separated`;
}
