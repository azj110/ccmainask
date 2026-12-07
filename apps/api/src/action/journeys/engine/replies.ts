/**
 * Sorting a patient's free-text reply (lane am-journey-engine, US-3.14, 3.15). Rules on the settings' word
 * lists, never a model call:
 *  - emergency words first (US-3.15): the hospital's number at once and an urgent hand-off;
 *  - then clinical words: the reply goes to a person with the holding line, never answered automatically;
 *  - then the four intents in a fixed order (stop, already treated, cost question, wants a call);
 *  - anything else is "other", which also goes to a person with the holding line.
 * Opt-out words are handled before this by the opt-out register (optout.ts).
 */
import type { SettingsReader } from "../../review/settings-defs.js";
import { journeyWords } from "../settings-defs.js";
import type { Intent } from "./model.js";
import { ENGINE_KEYS } from "./settings-defs.js";
import { phraseIn } from "./validate.js";

export type Sorted =
  | { kind: "emergency"; phrase: string }
  | {
      kind: "intent";
      intent: Intent;
      clinical: boolean;
      phrase: string | null;
    };

export async function sortReply(
  settings: SettingsReader,
  text: string,
  day: string,
): Promise<Sorted> {
  const w = (k: string) => journeyWords(settings, k, day);
  const emergency = phraseIn(text, await w(ENGINE_KEYS.emergencyWords));
  if (emergency) return { kind: "emergency", phrase: emergency };
  const clinical = phraseIn(text, await w(ENGINE_KEYS.clinicalReplyWords));
  if (clinical)
    return {
      kind: "intent",
      intent: "other",
      clinical: true,
      phrase: clinical,
    };
  for (const [intent, key] of [
    ["stop", ENGINE_KEYS.intentStop],
    ["already_treated", ENGINE_KEYS.intentTreated],
    ["cost_question", ENGINE_KEYS.intentCost],
    ["wants_call", ENGINE_KEYS.intentCall],
  ] as const) {
    const p = phraseIn(text, await w(key));
    if (p) return { kind: "intent", intent, clinical: false, phrase: p };
  }
  return { kind: "intent", intent: "other", clinical: false, phrase: null };
}

/** Phone-like digit runs masked, spaces folded, length capped: how a patient's words are kept. */
const PHONE = /\+?\d[\d -]{6,}\d/g;
export const cleanReply = (s: string) =>
  s.replace(PHONE, "[number]").replace(/\s+/g, " ").trim().slice(0, 500);
