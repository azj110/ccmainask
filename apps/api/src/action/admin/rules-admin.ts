/**
 * The Rules page's view of the built-in detection rules (lane am-admin-gaps). Command Center's three rules
 * (admission gap, advice gap, compliance gap) are code; what an admin may change about them are settings:
 * the switch (detection.rule.<name>) and the thresholds they read (window, minimum base, top per rule, and
 * each rule's target). This read lays those settings out per rule, with the value in force, best practice,
 * every version (who, when, from which day, why) and whether the caller may change it. Changes and rollbacks
 * go through the settings preview/confirm (POST /preview/setting, /preview/rollback, then /confirm), so they
 * are versioned, audited and told to the other process admin exactly like any setting.
 * CARE's own rules (audit/care-rules.ts) have their own routes; this file only reads.
 */
import type { Principal } from "../contracts.js";
import { definitionFor } from "../settings/definitions.js";
import { RULES } from "../detection/rules/index.js";
import { LEADER_ROLES, isProcessAdmin } from "../tools/access.js";
import type { ToolsDeps } from "../tools/deps.js";
import { mayChangeSetting } from "../tools/writes.js";
import { replayable } from "./settings-replay.js";

/** What each rule reads beyond the shared numbers, and what it looks at, in plain words. */
const RULE_FACTS: Record<string, { what: string; keys: string[] }> = {
  "admission-gap": {
    what: "Insights Admission tab: a specialty's surgical advised-to-IP % below target.",
    keys: ["detection.target.advised_to_ip_pct"],
  },
  "advice-gap": {
    what: "Insights Advice tab: a specialty's advise % below the organisation's average.",
    keys: [],
  },
  "compliance-gap": {
    what: "Insights Compliance tab: a specialty's compliance % below target.",
    keys: ["detection.target.compliance_pct"],
  },
};
const SHARED = [
  "detection.window_days",
  "detection.min_base",
  "detection.top_per_rule",
];

async function settingRow(d: ToolsDeps, p: Principal, key: string) {
  const def = definitionFor(key)!;
  const cur = await d.settings.get(key, null);
  const history = [...(await d.settings.history(key, null))]
    .sort((a, b) => b.version - a.version)
    .map((v) => ({
      version: v.version,
      value: v.value,
      kind: v.kind,
      changedBy: v.changedBy,
      changedAt: v.changedAt,
      startsOn: v.startsOn,
      ...(v.note ? { note: v.note } : {}),
      ...(v.rollbackOf ? { rollbackOf: v.rollbackOf } : {}),
    }));
  const may = mayChangeSetting(p, def.level, null);
  return {
    key,
    description: def.description,
    allowed: def.allowed,
    bestPractice: def.bestPractice,
    value: cur?.value ?? def.bestPractice,
    source: cur?.source ?? "best_practice",
    version: cur?.version ?? null,
    history,
    canChange: may ? { ok: false, reason: may } : { ok: true },
    simulate: replayable(key),
  };
}

/** The built-in rules with their switch and thresholds, and one list of who changed what, newest first. */
export async function builtinRules(d: ToolsDeps, p: Principal) {
  if (!LEADER_ROLES.includes(p.role) && !isProcessAdmin(p))
    return {
      ok: false as const,
      reason: "refused" as const,
      code: "role_not_allowed",
      message: "The detection rules are for leaders and the process admins.",
    };
  const rules = [];
  const changes: {
    key: string;
    version: number;
    value: number | string;
    changedBy: string;
    changedAt: string;
    note?: string;
  }[] = [];
  const seen = new Set<string>();
  const row = async (key: string) => {
    const r = await settingRow(d, p, key);
    if (!seen.has(key)) {
      seen.add(key);
      for (const v of r.history)
        changes.push({
          key,
          version: v.version,
          value: v.value,
          changedBy: v.changedBy,
          changedAt: v.changedAt,
          ...(v.note ? { note: v.note } : {}),
        });
    }
    return r;
  };
  for (const r of RULES) {
    const facts = RULE_FACTS[r.name] ?? { what: r.name, keys: [] };
    const sw = await row(r.setting);
    rules.push({
      name: r.name,
      what: facts.what,
      on: sw.value === "on",
      switch: sw,
      thresholds: await Promise.all(facts.keys.map(row)),
    });
  }
  const shared = [];
  for (const k of SHARED) shared.push(await row(k));
  changes.sort((a, b) => b.changedAt.localeCompare(a.changedAt));
  return {
    ok: true as const,
    isProcessAdmin: isProcessAdmin(p),
    rules,
    shared,
    changes: changes.slice(0, 50),
  };
}
