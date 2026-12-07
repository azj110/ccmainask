/**
 * Settings for patient audiences, the opt-out register and the patient share of the messaging limit
 * (lane am-optout-audience, US-3.1, 3.2, 3.17, 3.26). Owner decision 2026-12-07: every number, time, list
 * and switch is a versioned setting with a best-practice default. Registered in settings/definitions.ts
 * (marked block `am-optout-audience`).
 *
 * The daily limit itself is am-staff-wa's `staff_wa.daily_limit` (one limit for the business account);
 * this file adds the patient share of it.
 */
import type { SettingDefinition } from "../contracts.js";
import type { SettingsReader } from "../review/settings-defs.js";
import { STAFF_WA_KEYS } from "../notify/staff-settings.js";
// --- am-journey-engine --- the engine's settings (windows, caps, quiet hours, holdout, word lists, auto-pause)
import { ENGINE_SETTING_DEFINITIONS } from "./engine/settings-defs.js";
// --- end am-journey-engine ---

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

export const JOURNEY_KEYS = {
  optOutKeywords: "journeys.opt_out_keywords",
  optInKeywords: "journeys.opt_in_keywords",
  optOutButtons: "journeys.opt_out_button_ids",
  recentContactHours: "journeys.exclude_recent_contact_hours",
  excludeLiveJourney: "journeys.exclude_live_journey",
  dndDispositions: "journeys.dnd_dispositions",
  windowDays: "journeys.audience_window_days",
  untouchedHours: "journeys.trigger_untouched_hours",
  patientSharePct: "journeys.patient_share_pct",
  queueMaxDays: "journeys.queue_max_wait_days",
  dailyLimit: STAFF_WA_KEYS.dailyLimit,
  staffSharePct: STAFF_WA_KEYS.staffSharePct,
} as const;

export const JOURNEY_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: JOURNEY_KEYS.optOutKeywords,
    level: "group",
    description:
      "Words that opt a patient out of every journey when they are the whole reply (any case, punctuation ignored).",
    allowed: { kind: "words", max: 30 },
    bestPractice: "stop,unsubscribe,opt out,optout,stop all,no more messages",
  },
  {
    key: JOURNEY_KEYS.optInKeywords,
    level: "group",
    description:
      "Words that opt a patient back in; only the patient's own message can do this, never a journey or staff.",
    allowed: { kind: "words", max: 10 },
    bestPractice: "start,unstop,subscribe",
  },
  {
    key: JOURNEY_KEYS.optOutButtons,
    level: "group",
    description:
      "Template button ids that mean opt out when a patient taps them.",
    allowed: { kind: "words", max: 10 },
    bestPractice: "opt out,stop",
  },
  {
    key: JOURNEY_KEYS.recentContactHours,
    level: "group",
    description:
      "Hours since an SLM's last call or note within which a patient is left out of an audience (PRD: 48).",
    allowed: { kind: "int", min: 0, max: 336 },
    bestPractice: 48,
  },
  {
    key: JOURNEY_KEYS.excludeLiveJourney,
    level: "group",
    description:
      "Whether a patient already in a live journey is left out of a new audience (off: they may be in two).",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: JOURNEY_KEYS.dndDispositions,
    level: "group",
    description:
      "CRM lead or call dispositions that mean do not disturb (matched as a phrase, any case). A patient with one is left out.",
    allowed: { kind: "words", max: 30 },
    bestPractice: "do not disturb,dnd,do not call,dont call,not to be called",
  },
  {
    key: JOURNEY_KEYS.windowDays,
    level: "group",
    description:
      "Days of consults, ending today, an audience reads when the definition gives no dates (Command Center's lead life is 90).",
    allowed: { kind: "int", min: 7, max: 365 },
    bestPractice: 90,
  },
  {
    key: JOURNEY_KEYS.untouchedHours,
    level: "group",
    description:
      "Hours after the consult with no call and no note before an open lead qualifies for the untouched-lead trigger.",
    allowed: { kind: "int", min: 24, max: 720 },
    bestPractice: 48,
  },
  {
    key: JOURNEY_KEYS.patientSharePct,
    level: "group",
    description:
      "Percent of the daily messaging limit (staff_wa.daily_limit) patient journeys may start conversations with; other sends never use it. Past it, messages wait for the next day in priority order.",
    allowed: { kind: "int", min: 0, max: 90 },
    bestPractice: 50,
  },
  {
    key: JOURNEY_KEYS.queueMaxDays,
    level: "group",
    description:
      "Days a patient message may wait for the patient share before it is dropped and counted as expired.",
    allowed: { kind: "int", min: 1, max: 14 },
    bestPractice: 3,
  },
  // --- am-journey-engine ---
  ...ENGINE_SETTING_DEFINITIONS,
  // --- end am-journey-engine ---
];

const BEST: Record<string, number | string> = Object.fromEntries(
  JOURNEY_SETTING_DEFINITIONS.map((d) => [d.key, d.bestPractice]),
);

/** A group setting in force on `day`, or its best practice when unset or unreadable (logged by key only). */
export async function journeySetting(
  settings: SettingsReader,
  key: string,
  day?: string,
  fallback?: number | string,
): Promise<number | string> {
  try {
    const r = await settings.get(key, null, day);
    if (r) return r.value;
  } catch {
    console.log(JSON.stringify({ event: "journey_setting_unreadable", key }));
  }
  const best = BEST[key] ?? fallback;
  if (best === undefined) throw new Error(`unknown setting ${key}`);
  return best;
}

export const journeyNumber = async (
  s: SettingsReader,
  key: string,
  day?: string,
  fallback?: number,
) => Number(await journeySetting(s, key, day, fallback));

export const journeyOn = async (s: SettingsReader, key: string, day?: string) =>
  (await journeySetting(s, key, day)) === "on";

/** A words setting as lower-case phrases. */
export const journeyWords = async (
  s: SettingsReader,
  key: string,
  day?: string,
): Promise<string[]> =>
  String(await journeySetting(s, key, day))
    .split(",")
    .map((w) => normalise(w))
    .filter(Boolean);

/** Lower case, punctuation and repeated spaces out: how replies and words are compared. */
export const normalise = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
