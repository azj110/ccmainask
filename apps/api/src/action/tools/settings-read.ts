/** Reads one setting in force today (unit value, else group, else best practice). Never a hardcoded number. */
import { definitionFor } from "../settings/definitions.js";
import type { ToolsDeps } from "./deps.js";

export async function settingValue(
  d: Pick<ToolsDeps, "settings">,
  key: string,
  unitKey: string | null = null,
): Promise<number | string> {
  const r = await d.settings.get(key, unitKey);
  if (r) return r.value;
  const def = definitionFor(key);
  if (!def) throw new Error(`unknown setting ${key}`);
  return def.bestPractice;
}

export async function settingNumber(
  d: Pick<ToolsDeps, "settings">,
  key: string,
  unitKey: string | null = null,
): Promise<number> {
  const v = Number(await settingValue(d, key, unitKey));
  if (!Number.isFinite(v)) throw new Error(`setting ${key} is not a number`);
  return v;
}

export async function settingText(
  d: Pick<ToolsDeps, "settings">,
  key: string,
  unitKey: string | null = null,
): Promise<string> {
  return String(await settingValue(d, key, unitKey));
}
