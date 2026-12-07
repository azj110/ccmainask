/**
 * Settings for lane am-wa-push: who must opt in before WhatsApp reaches them, whether Claude may message
 * patients directly, and the UAT test-patient list. Owner decisions 2026-12-07: no opt-in blocker by default
 * (opting out still always wins); direct patient messages from Claude are off until an admin turns them on.
 * Registered in settings/definitions.ts (marked block `am-wa-push`).
 */
import type { SettingDefinition } from "../contracts.js";
import type { SettingsReader } from "../review/settings-defs.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

export const WA_PUSH_KEYS = {
  requireOptIn: "whatsapp.require_opt_in",
  mcpPatientSend: "whatsapp.mcp_patient_send",
  testPatients: "whatsapp.test_patients",
} as const;

/** A comma-separated list of `patientId=userId` pairs (the UAT test-patient map). Empty is allowed. */
export type PairsAllowed = { kind: "pairs"; max: number };

const PART = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

/** `P-1=u.test, P-2=u.other` → pairs; null when any entry is malformed or a patient ID repeats. */
export function parsePairs(
  value: string,
): { patientId: string; userId: string }[] | null {
  const out: { patientId: string; userId: string }[] = [];
  const seen = new Set<string>();
  for (const raw of value.split(",")) {
    const entry = raw.trim();
    if (!entry) continue;
    const [patientId, userId, extra] = entry.split("=").map((s) => s.trim());
    if (
      extra !== undefined ||
      !patientId ||
      !userId ||
      !PART.test(patientId) ||
      !PART.test(userId) ||
      seen.has(patientId)
    )
      return null;
    seen.add(patientId);
    out.push({ patientId, userId });
  }
  return out;
}

export function checkPairs(
  key: string,
  max: number,
  value: number | string,
): string | null {
  if (typeof value !== "string")
    return `${key} must be patientId=userId pairs, comma separated`;
  const pairs = parsePairs(value);
  if (!pairs)
    return `${key} must be patientId=userId pairs, comma separated, each patient once`;
  return pairs.length > max ? `${key} takes at most ${max} pairs` : null;
}

export const WA_PUSH_SETTING_DEFINITIONS: readonly (Omit<
  SettingDefinition,
  "allowed"
> & { allowed: SettingDefinition["allowed"] | PairsAllowed })[] = [
  {
    key: WA_PUSH_KEYS.requireOptIn,
    level: "group",
    description:
      "Whether a staff member must have a recorded WhatsApp opt-in before any WhatsApp message reaches them (off: anyone active with a mobile number can be messaged). Someone who opted out or replied STOP is never messaged either way.",
    allowed: SWITCH,
    bestPractice: "off",
  },
  {
    key: WA_PUSH_KEYS.mcpPatientSend,
    level: "group",
    description:
      "Whether a process admin may send a WhatsApp message to one patient directly through Claude (send_patient_message). Opt-outs, the patient share of the limit and send-once still apply.",
    allowed: SWITCH,
    bestPractice: "off",
  },
  {
    key: WA_PUSH_KEYS.testPatients,
    level: "group",
    description:
      "UAT only: test patient IDs and the Command Center user whose phone receives their messages, as patientId=userId, comma separated. While this has entries, patient messages go through our own WhatsApp number to these users only; every other patient is refused. Empty: the normal patient channel.",
    allowed: { kind: "pairs", max: 20 },
    bestPractice: "",
  },
];

const BEST: Record<string, string> = Object.fromEntries(
  WA_PUSH_SETTING_DEFINITIONS.map((d) => [d.key, String(d.bestPractice)]),
);

/** A group setting in force today, or its best practice when unset. Unreadable throws: callers decide. */
export async function waPushSetting(
  settings: SettingsReader,
  key: string,
): Promise<string> {
  const r = await settings.get(key, null);
  if (r) return String(r.value);
  const best = BEST[key];
  if (best === undefined) throw new Error(`unknown setting ${key}`);
  return best;
}
