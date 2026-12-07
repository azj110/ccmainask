/**
 * Settings reads and the simulation (US-1.17 – US-1.19, Flow 1.5), lane am-ledger-tools. Applying and
 * rolling back are writes: they go through writes.ts (preview, then confirm).
 */
import type { Principal, SettingVersion } from "../contracts.js";
import { definitionFor } from "../settings/definitions.js";
import type { StoredVersion } from "../settings/service.js";
import type { ToolsDeps } from "./deps.js";
import { me } from "./reads.js";
import { mayChangeSetting } from "./writes.js";
// --- am-admin-gaps --- an empty owner address says alarms are only logged; which settings can be simulated
import { ownerAddressWarning } from "../admin/owner-addresses.js";
import { notReplayableReason, replayable } from "../admin/settings-replay.js";
// --- end am-admin-gaps ---

type Shown = StoredVersion & { inherited?: boolean };

const desc = (list: StoredVersion[]) =>
  [...list].sort((a, b) => b.version - a.version);

/** The settings page: every definition, the value in force, its history, and whether you may change it. */
export async function settingsView(
  d: ToolsDeps,
  p: Principal,
  unitKey: string | null,
) {
  const unit = unitKey && p.unitKeys.includes(unitKey) ? unitKey : null;
  const items = [];
  for (const def of d.settings.definitions()) {
    const scopeKey = def.level === "unit" ? unit : null;
    const own = desc(await d.settings.history(def.key, scopeKey));
    const group = scopeKey ? desc(await d.settings.history(def.key, null)) : [];
    const resolved = await d.settings.get(def.key, scopeKey);
    const live = [...own, ...group].find(
      (v) => v.version === resolved?.version && !v.inherit,
    );
    const current: (SettingVersion & { inherited: boolean }) | null =
      live && resolved?.source !== "best_practice"
        ? { ...live, inherited: resolved?.source === "group" && !!scopeKey }
        : null;
    const may = mayChangeSetting(p, def.level, scopeKey);
    items.push({
      definition: def,
      unitKey: scopeKey,
      current,
      history: [
        ...own,
        ...group.map((v): Shown => ({ ...v, inherited: true })),
      ],
      canChange: may ? { ok: false, reason: may } : { ok: true },
      // --- am-admin-gaps ---
      warning: ownerAddressWarning(def.key, resolved?.value),
      simulation: replayable(def.key)
        ? { available: true }
        : { available: false, reason: notReplayableReason(def.key) },
      // --- end am-admin-gaps ---
    });
  }
  return {
    me: await me(d, p),
    unitKey: unit,
    units: p.unitKeys.map((key) => ({ key, label: d.unitLabel(key) })),
    items,
  };
}

/** Current, best practice and the difference for every setting (compare_to_best_practice). */
export async function compareSettings(
  d: ToolsDeps,
  p: Principal,
  unitKey: string | null,
) {
  const unit = unitKey && p.unitKeys.includes(unitKey) ? unitKey : null;
  return d.settings.compareToBestPractice(unit);
}

/** One setting's history at one level (get_process). */
export async function settingHistory(
  d: ToolsDeps,
  p: Principal,
  key: string,
  unitKey: string | null,
) {
  const def = definitionFor(key);
  if (!def)
    return {
      ok: false as const,
      reason: "refused",
      message: "Unknown setting.",
    };
  const scopeKey =
    def.level === "unit" && unitKey && p.unitKeys.includes(unitKey)
      ? unitKey
      : null;
  return {
    ok: true as const,
    definition: def,
    current: await d.settings.get(key, scopeKey),
    history: desc(await d.settings.history(key, scopeKey)),
  };
}

/** US-1.18: the 30-day replay through the settings service; refused outside the person's rights. */
export async function simulate(
  d: ToolsDeps,
  p: Principal,
  key: string,
  unitKey: string | null,
  raw: unknown,
) {
  const def = definitionFor(key);
  if (!def)
    return {
      ok: false as const,
      reason: "refused",
      code: "unknown_setting",
      message: "Unknown setting.",
    };
  const scopeKey = def.level === "unit" ? unitKey : null;
  const value =
    def.allowed.kind === "int" || def.allowed.kind === "hours"
      ? Number(raw)
      : String(raw ?? "");
  const r = await d.settings.simulate(p, { key, unitKey: scopeKey, value });
  return r.ok ? { ok: true as const, report: r.report } : r;
}
