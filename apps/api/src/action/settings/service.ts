/**
 * Versioned process settings (US-1.17 – US-1.19, Flow 1.5).
 *
 * Storage (same table and `Db` as the ledger), one partition per setting and level:
 *   pk ACTION#SETTING#<key>#GROUP | ACTION#SETTING#<key>#UNIT#<unit>    sk V#<000001>
 * Versions are append-only and written ifNew, so two admins applying at once cannot both win.
 * The value in force on a day is the highest version whose start date has arrived; a unit
 * override falls back to the group value, then to best practice. A rollback is itself a new
 * version that restores what the rolled-back change replaced.
 */
import { randomUUID } from "node:crypto";
import {
  PROCESS_ADMIN_ROLES,
  type Notice,
  type Notify,
  type Principal,
  type ScopeCheck,
  type SettingVersion,
  type SimulationReport,
} from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";
import { auditPk } from "../ledger/keys.js";
import { isDay, istDay } from "./calendar.js";
// --- am-audit-rules ---
import type { LockedRecord } from "../contracts.js";
import { lockedSettingEntry } from "../audit/hooks.js";
import { recordSafely } from "../audit/locked-record.js";
// --- end am-audit-rules ---
import {
  SETTING_DEFINITIONS,
  checkAllowed,
  definitionFor,
  type LedgerSettingDefinition,
} from "./definitions.js";

export const settingPk = (key: string, unitKey: string | null) =>
  `ACTION#SETTING#${key}#${unitKey === null ? "GROUP" : `UNIT#${unitKey}`}`;
export const versionSk = (v: number) => `V#${String(v).padStart(6, "0")}`;

/** A stored version: the contract's SettingVersion plus what it replaced, for one-step rollback. */
export type StoredVersion = SettingVersion & {
  kind: "apply" | "rollback";
  /** Version active at this level when this one was applied; 0 = none (inherited). */
  replaces: number;
  /** For a rollback: the version it undid. */
  rollbackOf?: number;
  /** true = no value at this level; the group value or best practice applies. */
  inherit?: boolean;
};

export type Resolved = {
  key: string;
  unitKey: string | null;
  value: number | string;
  /** Where the value came from; version is null for best practice. */
  source: "unit" | "group" | "best_practice";
  version: number | null;
};

export type SettingChange = {
  key: string;
  unitKey: string | null;
  value: number | string;
};

export type ReplayCounts = {
  proposals: number | null;
  escalations: number | null;
  reminders: number | null;
};

/**
 * The simulation hook (US-1.18). am-detection plugs in a replay of the last 30 days that counts what
 * the jobs would have produced under each value. null counts mean the replay could not tell.
 */
export type SimulationReplay = (args: {
  change: SettingChange;
  currentValue: number | string;
  from: string;
  to: string;
}) => Promise<{
  current: ReplayCounts;
  proposed: ReplayCounts;
  // --- am-admin-gaps --- what else the replay counted (worklist items, incomplete unit-days), how, and
  // "not available" with its reason for a setting it cannot replay (US-1.18)
  details?: ReplayDetail[];
  note?: string;
  unavailable?: { code: string; message: string };
  // --- end am-admin-gaps ---
}>;

// --- am-admin-gaps --- a count the replay made beside proposals, escalations and reminders
export type ReplayDetail = {
  label: string;
  current: number | null;
  proposed: number | null;
};
/** The simulation answer: the contract's report, with unknown deltas as null when the replay says why. */
export type SimulationResult = Omit<SimulationReport, "deltas"> & {
  deltas: {
    proposals: number | null;
    escalations: number | null;
    reminders: number | null;
  };
  details?: ReplayDetail[];
  note?: string;
};
// --- end am-admin-gaps ---

export type SettingsDeps = {
  db: Db;
  table: string;
  scopeCheck: ScopeCheck;
  notify: Notify;
  /** userIds of the process admins (CARE's review owner and Prodigy), told of every change. */
  processAdmins: () => Promise<string[]>;
  replay?: SimulationReplay;
  now?: () => Date;
  // --- am-audit-rules --- each stored version also goes to the locked record (US-4.19)
  lockedRecord?: LockedRecord;
  // --- end am-audit-rules ---
};

export type SettingsFailure = {
  ok: false;
  reason: "refused" | "out_of_scope" | "conflict" | "unavailable";
  code: string;
  message: string;
};
const no = (
  reason: SettingsFailure["reason"],
  code: string,
  message: string,
): SettingsFailure => ({ ok: false, reason, code, message });

const strip = (i: Item): StoredVersion => {
  const rest: Record<string, unknown> = { ...i };
  delete rest.pk;
  delete rest.sk;
  delete rest.entity;
  return rest as unknown as StoredVersion;
};

export class SettingsService {
  private readonly now: () => Date;
  constructor(private readonly d: SettingsDeps) {
    this.now = d.now ?? (() => new Date());
  }

  definitions(): readonly LedgerSettingDefinition[] {
    return SETTING_DEFINITIONS;
  }

  async history(key: string, unitKey: string | null): Promise<StoredVersion[]> {
    const out: StoredVersion[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.d.db.query(
        this.d.table,
        settingPk(key, unitKey),
        {
          prefix: "V#",
          ...(cursor ? { cursor } : {}),
        },
      );
      out.push(...page.items.map(strip));
      cursor = page.cursor;
    } while (cursor);
    return out.sort((a, b) => a.version - b.version);
  }

  /** The version in force at one level on a day (inherit counts as "none"). */
  private activeAt(versions: StoredVersion[], day: string) {
    const v = versions.filter((x) => x.startsOn <= day).at(-1);
    return v && !v.inherit ? v : null;
  }

  /** The value in force for a unit (or the group, unitKey null) on a day; defaults to today. */
  async get(
    key: string,
    unitKey: string | null,
    day = istDay(this.now()),
  ): Promise<Resolved | null> {
    const def = definitionFor(key);
    if (!def) return null;
    if (unitKey !== null && def.level === "unit") {
      const u = this.activeAt(await this.history(key, unitKey), day);
      if (u)
        return {
          key,
          unitKey,
          value: u.value,
          source: "unit",
          version: u.version,
        };
    }
    const g = this.activeAt(await this.history(key, null), day);
    if (g)
      return {
        key,
        unitKey,
        value: g.value,
        source: "group",
        version: g.version,
      };
    return {
      key,
      unitKey,
      value: def.bestPractice,
      source: "best_practice",
      version: null,
    };
  }

  /** Current, best practice and the difference, for every setting (compare_to_best_practice). */
  async compareToBestPractice(unitKey: string | null) {
    const out = [];
    for (const def of SETTING_DEFINITIONS) {
      const cur = await this.get(
        def.key,
        def.level === "unit" ? unitKey : null,
      );
      out.push({
        key: def.key,
        level: def.level,
        description: def.description,
        current: cur!.value,
        source: cur!.source,
        bestPractice: def.bestPractice,
        atBestPractice: cur!.value === def.bestPractice,
      });
    }
    return out;
  }

  /** Flow 1.5: process admins change anything; a Unit Head only unit-level settings for their unit. */
  private permitted(
    p: Principal,
    change: SettingChange,
  ): { def: LedgerSettingDefinition } | SettingsFailure {
    const def = definitionFor(change.key);
    if (!def)
      return no("refused", "unknown_setting", `No setting ${change.key}.`);
    if (change.unitKey !== null && def.level !== "unit")
      return no(
        "refused",
        "group_only",
        `${change.key} is a group setting; it has no unit value.`,
      );
    if (change.unitKey !== null) {
      const s = this.d.scopeCheck(p, [change.unitKey]);
      if (!s.ok || !s.unitKeys.includes(change.unitKey))
        return no(
          "out_of_scope",
          "unit_out_of_scope",
          `Unit ${change.unitKey} is outside your scope.`,
        );
    }
    const admin = PROCESS_ADMIN_ROLES.includes(p.role);
    const unitHead = p.role === "unit-head" && change.unitKey !== null;
    if (!admin && !unitHead)
      return no(
        "refused",
        "not_allowed",
        "Only the process admins change settings; a Unit Head changes unit-level settings for their unit.",
      );
    return { def };
  }

  private validate(
    p: Principal,
    change: SettingChange,
  ): { def: LedgerSettingDefinition } | SettingsFailure {
    const ok = this.permitted(p, change);
    if ("ok" in ok) return ok;
    const bad = checkAllowed(ok.def, change.value);
    return bad ? no("refused", "out_of_range", bad) : ok;
  }

  /** US-1.18: replay the last 30 days under the current and proposed values; null + reason if unknown. */
  async simulate(
    p: Principal,
    change: SettingChange,
  ): Promise<{ ok: true; report: SimulationResult } | SettingsFailure> {
    const v = this.validate(p, change);
    if ("ok" in v) return v;
    if (!this.d.replay)
      return no(
        "unavailable",
        "no_replay",
        "Simulation is not available yet: the replay of past days is not connected.",
      );
    const cur = await this.get(change.key, change.unitKey);
    const to = istDay(this.now());
    const from = istDay(new Date(this.now().getTime() - 30 * 86_400_000));
    const r = await this.d.replay({
      change,
      currentValue: cur!.value,
      from,
      to,
    });
    // --- am-admin-gaps --- a setting the replay cannot judge says why (never 0)
    if (r.unavailable)
      return no("unavailable", r.unavailable.code, r.unavailable.message);
    // --- end am-admin-gaps ---
    const delta = (k: keyof ReplayCounts) => {
      const a = r.current[k];
      const b = r.proposed[k];
      return a === null || b === null ? null : b - a;
    };
    const proposals = delta("proposals");
    const escalations = delta("escalations");
    const reminders = delta("reminders");
    // am-admin-gaps: a replay that names what it counted instead (details) may leave a delta unknown.
    if (
      (proposals === null || escalations === null || reminders === null) &&
      !r.details?.length
    )
      return no(
        "unavailable",
        "replay_incomplete",
        "The replay could not count every day in the window, so no difference is reported.",
      );
    return {
      ok: true,
      report: {
        key: change.key,
        days: 30,
        deltas: { proposals, escalations, reminders },
        // --- am-admin-gaps ---
        ...(r.details?.length ? { details: r.details } : {}),
        ...(r.note ? { note: r.note } : {}),
        // --- end am-admin-gaps ---
      },
    };
  }

  private async notifyAdmins(
    actor: string,
    summary: string,
    key: string,
  ): Promise<Notice[]> {
    const admins = [...new Set(await this.d.processAdmins())].filter(
      (u) => u !== actor,
    );
    const notices: Notice[] = admins.map((toUserId) => ({
      // am-admin-gaps (US-1.17): its own kind, so routing and wording are a setting change's, not an alarm's.
      kind: "setting_changed",
      toUserId,
      link: `/octa/settings/${encodeURIComponent(key)}`,
      summary,
    }));
    for (const n of notices) {
      try {
        await this.d.notify(n);
      } catch {
        // The version is stored; a failed notice never undoes it.
      }
    }
    return notices;
  }

  private async put(v: StoredVersion, audit: string): Promise<boolean> {
    const at = v.changedAt;
    return this.d.db.transact([
      {
        table: this.d.table,
        item: {
          ...JSON.parse(JSON.stringify(v)),
          pk: settingPk(v.key, v.unitKey),
          sk: versionSk(v.version),
          entity: "setting",
        },
        ifNew: true,
      },
      {
        table: this.d.table,
        item: {
          pk: auditPk(istDay(new Date(at))),
          sk: `${at}#${randomUUID()}`,
          entity: "audit",
          at,
          actor: v.changedBy,
          action: audit,
          detail: {
            key: v.key,
            unitKey: v.unitKey,
            version: v.version,
            value: v.value,
            startsOn: v.startsOn,
            ...(v.rollbackOf ? { rollbackOf: v.rollbackOf } : {}),
          },
        },
        ifNew: true,
      },
    ]);
  }

  /** US-1.17: store a new version with who, when and the start date; tell the other process admin. */
  async apply(
    p: Principal,
    change: SettingChange & { startsOn: string; note?: string },
  ): Promise<
    { ok: true; version: StoredVersion; notices: Notice[] } | SettingsFailure
  > {
    const v = this.validate(p, change);
    if ("ok" in v) return v;
    const today = istDay(this.now());
    if (!isDay(change.startsOn) || change.startsOn < today)
      return no(
        "refused",
        "start_in_past",
        "The start date must be today or later (YYYY-MM-DD).",
      );
    const versions = await this.history(change.key, change.unitKey);
    const last = versions.at(-1);
    const active = this.activeAt(versions, change.startsOn);
    const version: StoredVersion = {
      key: change.key,
      unitKey: change.unitKey,
      value: change.value,
      version: (last?.version ?? 0) + 1,
      changedBy: p.userId,
      changedAt: this.now().toISOString(),
      startsOn: change.startsOn,
      ...(change.note ? { note: change.note.slice(0, 500) } : {}),
      kind: "apply",
      replaces: active?.version ?? 0,
    };
    if (!(await this.put(version, "setting.applied")))
      return no(
        "conflict",
        "conflict",
        "Someone changed this setting at the same time. Read it again and retry.",
      );
    // --- am-audit-rules ---
    await recordSafely(this.d.lockedRecord)(lockedSettingEntry(version));
    // --- end am-audit-rules ---
    const where = change.unitKey === null ? "group" : `unit ${change.unitKey}`;
    const notices = await this.notifyAdmins(
      p.userId,
      `Setting ${change.key} (${where}) set to ${change.value} from ${change.startsOn} by ${p.userId} (version ${version.version})`,
      change.key,
    );
    return { ok: true, version, notices };
  }

  /** US-1.19: one step back to what the latest change replaced, from today; logged as a version. */
  async rollback(
    p: Principal,
    target: { key: string; unitKey: string | null; note?: string },
  ): Promise<
    { ok: true; version: StoredVersion; notices: Notice[] } | SettingsFailure
  > {
    const perm = this.permitted(p, { ...target, value: 0 });
    if ("ok" in perm) return perm;
    const versions = await this.history(target.key, target.unitKey);
    const last = versions.at(-1);
    if (!last)
      return no(
        "refused",
        "nothing_to_roll_back",
        "This setting has no change to roll back.",
      );
    if (last.kind === "rollback")
      return no(
        "refused",
        "already_rolled_back",
        `The latest change is already a rollback (of version ${last.rollbackOf}). Apply a new value instead.`,
      );
    const prior = versions.find((x) => x.version === last.replaces);
    const restoresInherit = !prior || prior.inherit === true;
    const fallback = restoresInherit
      ? target.unitKey === null
        ? { value: perm.def.bestPractice }
        : await this.get(target.key, null)
      : null;
    const today = istDay(this.now());
    const version: StoredVersion = {
      key: target.key,
      unitKey: target.unitKey,
      value: restoresInherit ? fallback!.value : prior!.value,
      version: last.version + 1,
      changedBy: p.userId,
      changedAt: this.now().toISOString(),
      startsOn: today,
      ...(target.note ? { note: target.note.slice(0, 500) } : {}),
      kind: "rollback",
      replaces: last.version,
      rollbackOf: last.version,
      ...(restoresInherit ? { inherit: true } : {}),
    };
    if (!(await this.put(version, "setting.rolled_back")))
      return no(
        "conflict",
        "conflict",
        "Someone changed this setting at the same time. Read it again and retry.",
      );
    // --- am-audit-rules ---
    await recordSafely(this.d.lockedRecord)(lockedSettingEntry(version));
    // --- end am-audit-rules ---
    const where = target.unitKey === null ? "group" : `unit ${target.unitKey}`;
    const notices = await this.notifyAdmins(
      p.userId,
      `Setting ${target.key} (${where}) rolled back to ${version.value} by ${p.userId} (version ${last.version} undone)`,
      target.key,
    );
    return { ok: true, version, notices };
  }
}
