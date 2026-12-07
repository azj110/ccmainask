/**
 * Rules CARE writes (lane am-audit-rules; US-4.20, US-4.21).
 *
 * A rule is a condition on one measure from the catalogue (detection/measures.ts: a department's value
 * below or above a threshold, on a base no smaller than its minimum), the action it proposes, the owner
 * role and the check (the value the action must reach, verified on the same measure). Only the process
 * admins define, apply and retire rules.
 *
 * Storage, the same table as the ledger, versions append-only (ifNew), like settings:
 *   pk ACTION#CARERULE#<ruleId>  sk V#<000001>   one version: define (a full definition), apply or retire
 *   pk ACTION#CARERULES          sk <ruleId>     the index: name, state, active version (rewritten per version)
 * The rule's state is folded from its versions: an apply runs the definition it names from the next
 * detection; a retire stops new proposals and is final. Open actions a rule proposed are never touched:
 * they live in the ledger and go on as any other action.
 *
 * A simulation reads the counts of the last rules.simulate_days days and counts the proposals the rule
 * would have raised. When the counts cannot be read, or the measure is not in the data, the answer is
 * "unavailable" with the reason, never 0.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  ACTION_ROLES,
  ACTION_TYPES,
  PROCESS_ADMIN_ROLES,
  type LockedRecord,
  type Principal,
} from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";
import {
  measureById,
  type CountRow,
  type CountSource,
} from "../detection/measures.js";
import type { Finding, Rule, RuleInput } from "../detection/rules/types.js";
import { rate } from "../detection/rules/common.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import { addDays, istDay } from "../settings/calendar.js";
import { recordSafely } from "./locked-record.js";
import { AUDIT_KEYS } from "./settings-defs.js";

export const RULE_PK = (ruleId: string) => `ACTION#CARERULE#${ruleId}`;
export const RULE_INDEX_PK = "ACTION#CARERULES";
const versionSk = (v: number) => `V#${String(v).padStart(6, "0")}`;
export const careRuleName = (ruleId: string) => `care:${ruleId}`;

/** Free text an admin types: no digit run that could be a phone or a patient number. */
const LONG_DIGITS = /\d[\d -]{5,}\d/;
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !LONG_DIGITS.test(s), {
      message: "no long numbers (phones or patient numbers) in rule text",
    });

export const ruleDefinitionSchema = z
  .object({
    name: text(3, 80),
    measure: z.string().min(1).max(60),
    comparator: z.enum(["below", "above"]),
    /** Per cent. */
    threshold: z.number().min(0).max(100),
    minBase: z.number().int().min(1).max(100_000),
    /** Units the rule runs for; empty = every unit. */
    units: z
      .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
      .max(40)
      .default([]),
    action: z
      .object({
        type: z.enum(ACTION_TYPES),
        title: text(3, 160),
        expectedResult: text(3, 1000),
      })
      .strict(),
    owner: z
      .object({ roles: z.array(z.enum(ACTION_ROLES)).min(1).max(3) })
      .strict(),
    check: z.object({ target: z.number().min(0).max(100) }).strict(),
  })
  .strict();
export type RuleDefinition = z.output<typeof ruleDefinitionSchema>;
export type RuleDefinitionInput = z.input<typeof ruleDefinitionSchema>;

export type RuleVersion = {
  ruleId: string;
  version: number;
  op: "define" | "apply" | "retire";
  definition?: RuleDefinition;
  /** For apply: the define version it runs. */
  applies?: number;
  by: string;
  at: string;
  note?: string;
};

export type RuleState = "draft" | "applied" | "retired";

export type RuleView = {
  ruleId: string;
  name: string;
  state: RuleState;
  latestVersion: number;
  /** The define version detection runs; null when none is applied. */
  activeVersion: number | null;
  latest: RuleDefinition;
  active: RuleDefinition | null;
  versions: RuleVersion[];
};

export type RuleFailure = {
  ok: false;
  reason: "refused" | "conflict" | "not_found" | "unavailable";
  code: string;
  message: string;
};
const no = (
  reason: RuleFailure["reason"],
  code: string,
  message: string,
): RuleFailure => ({ ok: false, reason, code, message });

/** Folds versions into the rule's state. */
export function foldRule(versions: readonly RuleVersion[]): RuleView | null {
  const sorted = [...versions].sort((a, b) => a.version - b.version);
  let latest: RuleVersion | null = null;
  let active: RuleVersion | null = null;
  let state: RuleState = "draft";
  for (const v of sorted) {
    if (v.op === "define") latest = v;
    if (v.op === "apply") {
      active = sorted.find((x) => x.version === v.applies) ?? null;
      state = "applied";
    }
    if (v.op === "retire") {
      active = null;
      state = "retired";
    }
  }
  if (!latest?.definition) return null;
  return {
    ruleId: latest.ruleId,
    name: latest.definition.name,
    state,
    latestVersion: sorted.at(-1)!.version,
    activeVersion: active?.version ?? null,
    latest: latest.definition,
    active: active?.definition ?? null,
    versions: sorted,
  };
}

// ---------------------------------------------------------------------------------------------
// Running a rule: the same shape as detection's own rules
// ---------------------------------------------------------------------------------------------

const ceil = Math.ceil;

/** The findings one applied rule makes for one unit over the counts read (pure: no reads, no clock). */
export function runCareRule(
  ruleId: string,
  version: number,
  def: RuleDefinition,
  i: RuleInput,
): Finding[] {
  if (def.units.length && !def.units.includes(i.unitKey)) return [];
  const m = measureById(def.measure);
  if (!m) return [];
  const mine = i.rows.filter((r) => r.unitKey === i.unitKey);
  const depts = [...new Set(mine.map((r) => r.department))].sort();
  const out: Finding[] = [];
  for (const dept of depts) {
    const rows = mine.filter((r) => r.department === dept);
    if (rows.some((r) => r[m.numerator] === null || r[m.denominator] === null))
      continue;
    const n = rows.reduce((s, r) => s + r[m.numerator]!, 0);
    const base = rows.reduce((s, r) => s + r[m.denominator]!, 0);
    if (base < def.minBase) continue;
    const value = rate(rows, () => true, m.numerator, m.denominator);
    if (value === null) continue;
    const hit =
      def.comparator === "below"
        ? value < def.threshold
        : value > def.threshold;
    if (!hit) continue;
    const gapN = Math.max(
      0,
      def.comparator === "below"
        ? ceil((def.check.target * base) / 100 - n)
        : ceil(n - (def.check.target * base) / 100),
    );
    const peer = rate(
      i.rows,
      (r: CountRow) => r.unitKey !== i.unitKey && r.department === dept,
      m.numerator,
      m.denominator,
    );
    out.push({
      rule: careRuleName(ruleId),
      type: def.action.type,
      measure: m.id,
      department: dept,
      current: value,
      targetValue: def.check.target,
      peer,
      base,
      gapN,
      admissions: null,
      ownerRoles: def.owner.roles,
      title: `${def.action.title}: ${dept}`.slice(0, 200),
      expectedResult: def.action.expectedResult,
      evidence: [
        { label: "CARE rule", value: `${def.name} (version ${version})` },
        {
          label: m.label,
          value: `${value}% of ${base}, ${def.comparator} ${def.threshold}%`,
        },
        {
          label: "Peers",
          value: peer === null ? "not available" : `${peer}%`,
        },
        { label: "Window", value: `${i.window.from} to ${i.window.to}` },
      ],
    });
  }
  return out
    .sort((a, b) => b.gapN - a.gapN || a.department.localeCompare(b.department))
    .slice(0, Math.max(1, i.settings.top));
}

// ---------------------------------------------------------------------------------------------
// The store and the admin operations
// ---------------------------------------------------------------------------------------------

export type CareRulesDeps = {
  db: Db;
  table: string;
  settings: SettingsReader;
  now: () => Date;
  /** Units a simulation covers when a rule names none (every Command Center unit). */
  unitKeys: readonly string[];
  /** Counts for simulation; absent = simulation unavailable. */
  source?: CountSource | null;
  lockedRecord?: LockedRecord;
  newId?: () => string;
  log?: (e: Record<string, unknown>) => void;
};

const strip = (i: Item): RuleVersion => {
  const rest: Record<string, unknown> = { ...i };
  delete rest.pk;
  delete rest.sk;
  delete rest.entity;
  return rest as unknown as RuleVersion;
};

export type SimulationOut =
  | {
      ok: true;
      report: {
        from: string;
        to: string;
        days: number;
        proposals: number;
        byUnit: Record<string, number>;
        sample: { unit: string; department: string; current: number | null }[];
      };
    }
  | RuleFailure;

export class CareRules {
  private readonly now: () => Date;
  constructor(private readonly d: CareRulesDeps) {
    this.now = d.now;
  }

  private async setting(key: string): Promise<string | number> {
    const r = await this.d.settings.get(key, null);
    if (!r) throw new Error(`unknown setting ${key}`);
    return r.value;
  }

  async versions(ruleId: string): Promise<RuleVersion[]> {
    const out: RuleVersion[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.d.db.query(this.d.table, RULE_PK(ruleId), {
        prefix: "V#",
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items.map(strip));
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  async get(ruleId: string): Promise<RuleView | null> {
    return foldRule(await this.versions(ruleId));
  }

  async list(): Promise<RuleView[]> {
    const out: RuleView[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.d.db.query(this.d.table, RULE_INDEX_PK, {
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) {
        const v = await this.get(i.sk);
        if (v) out.push(v);
      }
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  /** The rules detection runs on a day: applied, on a measure the catalogue still allows. */
  async forDetection(): Promise<
    { name: string; setting: string; run: Rule }[]
  > {
    const out: { name: string; setting: string; run: Rule }[] = [];
    for (const r of await this.list()) {
      if (r.state !== "applied" || !r.active || r.activeVersion === null)
        continue;
      if ((await this.setting(AUDIT_KEYS.measure(r.active.measure))) !== "on")
        continue;
      const def = r.active;
      const version = r.activeVersion;
      out.push({
        name: careRuleName(r.ruleId),
        setting: AUDIT_KEYS.measure(def.measure),
        run: (i) => runCareRule(r.ruleId, version, def, i),
      });
    }
    return out;
  }

  /** Process admins only (PRD Phase 4 permissions). */
  permitted(p: Principal): RuleFailure | null {
    return PROCESS_ADMIN_ROLES.includes(p.role)
      ? null
      : no(
          "refused",
          "not_allowed",
          "Only the process admins write, apply and retire CARE rules.",
        );
  }

  /** Parses and checks a definition against the catalogue settings; the parsed rule or the refusal. */
  async validate(
    raw: unknown,
  ): Promise<{ ok: true; definition: RuleDefinition } | RuleFailure> {
    const parsed = ruleDefinitionSchema.safeParse(raw);
    if (!parsed.success)
      return no(
        "refused",
        "invalid_rule",
        parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "rule"}: ${i.message}`)
          .join("; "),
      );
    const def = parsed.data;
    if (!measureById(def.measure))
      return no(
        "refused",
        "not_in_catalogue",
        `${def.measure} is not a measure in the catalogue.`,
      );
    if ((await this.setting(AUDIT_KEYS.measure(def.measure))) !== "on")
      return no(
        "refused",
        "measure_not_allowed",
        `Rules may not use ${def.measure} (setting ${AUDIT_KEYS.measure(def.measure)}).`,
      );
    const floor = Number(await this.setting(AUDIT_KEYS.minBase));
    if (def.minBase < floor)
      return no(
        "refused",
        "base_too_small",
        `The minimum base must be at least ${floor}.`,
      );
    const consistent =
      def.comparator === "below"
        ? def.check.target >= def.threshold
        : def.check.target <= def.threshold;
    if (!consistent)
      return no(
        "refused",
        "check_contradicts_condition",
        "The check's target must lie on the right side of the threshold.",
      );
    return { ok: true, definition: def };
  }

  private async put(
    v: RuleVersion,
    index: { name: string; state: RuleState },
  ): Promise<boolean> {
    const ok = await this.d.db.transact([
      {
        table: this.d.table,
        item: {
          ...JSON.parse(JSON.stringify(v)),
          pk: RULE_PK(v.ruleId),
          sk: versionSk(v.version),
          entity: "care_rule_version",
        },
        ifNew: true,
      },
      {
        table: this.d.table,
        item: {
          pk: RULE_INDEX_PK,
          sk: v.ruleId,
          entity: "care_rule",
          name: index.name,
          state: index.state,
          version: v.version,
          updatedAt: v.at,
        },
      },
    ]);
    if (ok)
      await recordSafely(
        this.d.lockedRecord,
        this.d.log,
      )({
        at: v.at,
        kind: v.op === "define" ? "write" : "approval",
        actor: v.by,
        ref: `care_rule:${v.ruleId}`,
        detail: {
          op: v.op,
          version: v.version,
          ...(v.applies ? { applies: v.applies } : {}),
          ...(v.definition
            ? {
                measure: v.definition.measure,
                comparator: v.definition.comparator,
                threshold: v.definition.threshold,
              }
            : {}),
        },
      });
    return ok;
  }

  private conflict = () =>
    no(
      "conflict",
      "conflict",
      "Someone changed this rule at the same time. Read it again and retry.",
    );

  /** US-4.20: a new rule, or a new version of a rule's definition. An applied rule keeps running the version applied. */
  async define(
    p: Principal,
    a: { ruleId?: string; definition: unknown; note?: string },
  ): Promise<{ ok: true; rule: RuleView } | RuleFailure> {
    const deny = this.permitted(p);
    if (deny) return deny;
    const v = await this.validate(a.definition);
    if (!v.ok) return v;
    const ruleId =
      a.ruleId ??
      (this.d.newId ?? (() => `cr-${randomBytes(4).toString("hex")}`))();
    if (!/^[a-z0-9-]{3,40}$/.test(ruleId))
      return no(
        "refused",
        "invalid_rule",
        "A rule id is 3-40 letters, digits or dashes.",
      );
    const prior = await this.versions(ruleId);
    const cur = foldRule(prior);
    if (a.ruleId && !cur)
      return no("not_found", "not_found", `No rule ${ruleId}.`);
    if (!a.ruleId && prior.length) return this.conflict();
    if (cur?.state === "retired")
      return no(
        "refused",
        "retired",
        "A retired rule stays retired; write a new rule instead.",
      );
    const version: RuleVersion = {
      ruleId,
      version: (cur?.latestVersion ?? 0) + 1,
      op: "define",
      definition: v.definition,
      by: p.userId,
      at: this.now().toISOString(),
      ...(a.note ? { note: a.note.slice(0, 300) } : {}),
    };
    if (
      !(await this.put(version, {
        name: v.definition.name,
        state: cur?.state ?? "draft",
      }))
    )
      return this.conflict();
    return { ok: true, rule: foldRule([...prior, version])! };
  }

  /** US-4.20: from the next detection, the rule runs the definition version named (default: the latest). */
  async apply(
    p: Principal,
    a: { ruleId: string; version?: number; note?: string },
  ): Promise<{ ok: true; rule: RuleView } | RuleFailure> {
    const deny = this.permitted(p);
    if (deny) return deny;
    const prior = await this.versions(a.ruleId);
    const cur = foldRule(prior);
    if (!cur) return no("not_found", "not_found", `No rule ${a.ruleId}.`);
    if (cur.state === "retired")
      return no(
        "refused",
        "retired",
        "A retired rule cannot be applied again.",
      );
    const target = a.version
      ? prior.find((x) => x.version === a.version && x.op === "define")
      : [...prior].reverse().find((x) => x.op === "define");
    if (!target?.definition)
      return no("not_found", "not_found", "No such version of the rule.");
    // The catalogue may have changed since it was written.
    const ok = await this.validate(target.definition);
    if (!ok.ok) return ok;
    if (cur.state !== "applied") {
      const max = Number(await this.setting(AUDIT_KEYS.maxActive));
      const active = (await this.list()).filter((r) => r.state === "applied");
      if (active.length >= max)
        return no(
          "refused",
          "too_many_rules",
          `${active.length} rules are applied; the most is ${max} (setting ${AUDIT_KEYS.maxActive}).`,
        );
    }
    const version: RuleVersion = {
      ruleId: a.ruleId,
      version: cur.latestVersion + 1,
      op: "apply",
      applies: target.version,
      by: p.userId,
      at: this.now().toISOString(),
      ...(a.note ? { note: a.note.slice(0, 300) } : {}),
    };
    if (!(await this.put(version, { name: cur.name, state: "applied" })))
      return this.conflict();
    return { ok: true, rule: foldRule([...prior, version])! };
  }

  /** US-4.21: the rule stops proposing from the next detection; actions it raised stay as they are. */
  async retire(
    p: Principal,
    a: { ruleId: string; note?: string },
  ): Promise<{ ok: true; rule: RuleView } | RuleFailure> {
    const deny = this.permitted(p);
    if (deny) return deny;
    const prior = await this.versions(a.ruleId);
    const cur = foldRule(prior);
    if (!cur) return no("not_found", "not_found", `No rule ${a.ruleId}.`);
    if (cur.state === "retired")
      return no("refused", "already_retired", "The rule is already retired.");
    const version: RuleVersion = {
      ruleId: a.ruleId,
      version: cur.latestVersion + 1,
      op: "retire",
      by: p.userId,
      at: this.now().toISOString(),
      ...(a.note ? { note: a.note.slice(0, 300) } : {}),
    };
    if (!(await this.put(version, { name: cur.name, state: "retired" })))
      return this.conflict();
    return { ok: true, rule: foldRule([...prior, version])! };
  }

  /** US-4.20: the proposals the rule would have raised over the last rules.simulate_days days. */
  async simulate(p: Principal, raw: unknown): Promise<SimulationOut> {
    const deny = this.permitted(p);
    if (deny) return deny;
    const v = await this.validate(raw);
    if (!v.ok) return v;
    const def = v.definition;
    if (!this.d.source)
      return no(
        "unavailable",
        "no_counts",
        "Simulation is not available: the counts of past days are not connected.",
      );
    const days = Number(await this.setting(AUDIT_KEYS.simulateDays));
    const top = Number(
      (await this.d.settings.get("detection.top_per_rule", null))?.value ?? 3,
    );
    const to = addDays(istDay(this.now()), -1);
    const from = addDays(to, 1 - days);
    const units = def.units.length ? def.units : [...this.d.unitKeys];
    let rows: CountRow[];
    try {
      rows = await this.d.source.counts({ unitKeys: units, from, to });
    } catch {
      return no(
        "unavailable",
        "counts_unreadable",
        "Simulation is not available: the counts could not be read.",
      );
    }
    const m = measureById(def.measure)!;
    const known = rows.filter(
      (r) => r[m.numerator] !== null && r[m.denominator] !== null,
    );
    if (!known.length)
      return no(
        "unavailable",
        rows.length ? "measure_not_in_data" : "no_counts",
        rows.length
          ? `${m.label} is not in the data for these days.`
          : "There are no counts for these days.",
      );
    const byUnit: Record<string, number> = {};
    const sample: {
      unit: string;
      department: string;
      current: number | null;
    }[] = [];
    let proposals = 0;
    for (const unitKey of units) {
      const f = runCareRule("simulation", 0, def, {
        unitKey,
        day: to,
        window: { from, to },
        rows,
        settings: {
          minBase: def.minBase,
          top,
          targets: { compliance: 0, advisedToIp: 0 },
        },
      });
      byUnit[unitKey] = f.length;
      proposals += f.length;
      for (const x of f)
        if (sample.length < 20)
          sample.push({
            unit: unitKey,
            department: x.department,
            current: x.current,
          });
    }
    return { ok: true, report: { from, to, days, proposals, byUnit, sample } };
  }
}
