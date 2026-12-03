import type { z } from "zod";
import { waHooks } from "../hooks.js";
import { KPI_LABEL, LEVEL_NOUN } from "./lifecycle-summary.js";
import {
  COUNT_ONLY,
  LEVELS,
  TriggerBody,
  type Compare,
  type Condition,
  type ConditionGroup,
  type Kpi,
  type Level,
  type Period,
  type Recipients,
  type Scope,
} from "./schema.js";

/**
 * Trigger validation for the lifecycle lane: zod issues turned into plain per-field messages, and
 * the rules zod can't express (PRD T3, T4.6, T5). Keys are dotted paths into the trigger body
 * ("conditions.items.0.operator"), so the builder can put each message next to its field.
 */
export type Fields = Record<string, string>;

/** Owner-level switches; the defaults are the conservative choice. */
export const LIFECYCLE_FLAGS = {
  /** PRD T4.6: service conversions by specialty are "to be confirmed"; off until the owner says. */
  serviceConversionsAtDepartment: false,
};

const SERVICE: readonly Kpi[] = [
  "petct",
  "ct",
  "mri",
  "lab",
  "pharmacy",
  "linac",
];

/** The levels a KPI can be checked at honestly (PRD T4.6). Revenue is not a KPI yet. */
export function allowedLevels(kpi: Kpi): Level[] {
  return LEVELS.filter(
    (l) =>
      !(
        l === "department" &&
        SERVICE.includes(kpi) &&
        !LIFECYCLE_FLAGS.serviceConversionsAtDepartment
      ),
  );
}

/* ---------- zod issues → plain messages ---------- */

type Issue = z.core.$ZodIssue;
type Key = PropertyKey;

const at = (value: unknown, path: readonly Key[]): unknown =>
  path.reduce<unknown>(
    (v, k) =>
      v && typeof v === "object"
        ? (v as Record<string, unknown>)[k as string]
        : undefined,
    value,
  );

const WORDS: Record<string, string> = {
  name: "Name",
  description: "Description",
  priority: "Priority",
  when: "When",
  conditions: "Conditions",
  persistence: "Persistence",
  minBase: "Minimum base",
  scope: "For (scope)",
  actions: "Actions",
  recipients: "Recipients",
  escalation: "Escalation",
  limits: "Limits",
  kpi: "KPI",
  compare: "compare with",
  ids: "which",
  templateId: "template",
  fields: "template fields",
  afterHours: "after hours",
  specialtyGroup: "specialty group",
};
const words = (k: string) =>
  WORDS[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

/** "Condition c1 › operator › amount", "Escalation step 2 › recipients", "Limits › cooldown hours". */
export function fieldLabel(path: readonly Key[], input: unknown): string {
  const out: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const k = path[i]!;
    const next = path[i + 1];
    if (
      k === "conditions" &&
      path[i + 1] === "items" &&
      typeof path[i + 2] === "number"
    ) {
      let end = i + 3;
      let item = at(input, path.slice(0, end)) as
        | Record<string, unknown>
        | undefined;
      if (path[end] === "items" && typeof path[end + 1] === "number") {
        end += 2;
        item = at(input, path.slice(0, end)) as
          | Record<string, unknown>
          | undefined;
        out.push(
          typeof item?.id === "string" ? `Condition ${item.id}` : "Condition",
        );
      } else if (typeof item?.id === "string") out.push(`Condition ${item.id}`);
      else if (item && "items" in item)
        out.push(`Group ${Number(path[i + 2]) + 1}`);
      else out.push(`Condition ${Number(path[i + 2]) + 1}`);
      i = end - 1;
      continue;
    }
    if (
      k === "escalation" &&
      next === "steps" &&
      typeof path[i + 2] === "number"
    ) {
      out.push(`Escalation step ${Number(path[i + 2]) + 1}`);
      i += 2;
      continue;
    }
    if (k === "actions" && typeof next === "number") {
      out.push(`Action ${next + 1}`);
      i += 1;
      continue;
    }
    if (k === "kind" || k === "op") continue;
    out.push(typeof k === "number" ? String(k + 1) : words(String(k)));
  }
  const s = out.join(" › ") || "The trigger";
  return s[0]!.toUpperCase() + s.slice(1);
}

const DATE_KEYS = new Set(["from", "to", "activeFrom", "activeTo"]);

/** The plain words after the label: " can't be empty" or ": pick one of …". */
function plain(issue: Issue, path: readonly Key[], input: unknown): string {
  const last = String(path.at(-1) ?? "");
  switch (issue.code) {
    case "too_small": {
      const n = Number(issue.minimum);
      if (issue.origin === "string")
        return n <= 1 ? " can't be empty" : ` needs at least ${n} characters`;
      if (issue.origin === "array")
        return last === "actions" && n === 1
          ? ": choose at least one (WhatsApp, email or a report)"
          : ` needs at least ${n}`;
      return ` must be at least ${n}`;
    }
    case "too_big": {
      const n = Number(issue.maximum);
      if (issue.origin === "string") return ` can be at most ${n} characters`;
      if (issue.origin === "array") return ` can have at most ${n}`;
      return ` must be at most ${n}`;
    }
    case "invalid_type":
      if (at(input, path) === undefined) return " is required";
      if (issue.expected === "int") return " must be a whole number";
      if (issue.expected === "number") return " must be a number";
      return ` must be ${/^[aeiou]/.test(issue.expected) ? "an" : "a"} ${issue.expected}`;
    case "invalid_value":
      return `: pick one of ${issue.values.map(String).join(", ")}`;
    case "invalid_union": {
      const options = (issue as { options?: unknown[] }).options;
      return options?.length
        ? `: pick one of ${options.map(String).join(", ")}`
        : " isn't one of the allowed choices";
    }
    case "invalid_format":
      if (DATE_KEYS.has(last)) return ": use a date like 2026-12-01";
      if (last === "time") return ": use a time like 09:00";
      if (last === "at")
        return ": use a date and time like 2026-12-01T09:00:00+05:30";
      if (issue.format === "regex")
        return ": use lowercase letters, digits, dots, dashes or underscores";
      return " is not in the right format";
    default:
      return " is not valid";
  }
}

/** Flattens unions: picks the branch that fits the value best, so the message is about that branch. */
function flatten(
  issues: readonly Issue[],
  base: readonly Key[],
  out: { path: Key[]; issue: Issue }[],
) {
  for (const issue of issues) {
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors.length) {
      const score = (branch: readonly Issue[]) =>
        branch.length +
        (branch.some(
          (b) =>
            b.path.length === 0 &&
            (b.code === "unrecognized_keys" || b.code === "invalid_type"),
        )
          ? 1000
          : 0);
      const best = [...issue.errors].sort((a, b) => score(a) - score(b))[0]!;
      flatten(best, path, out);
    } else out.push({ path, issue });
  }
}

/** Plain, per-field messages from a zod error over `input`. */
export function zodFields(error: z.ZodError, input: unknown): Fields {
  const flat: { path: Key[]; issue: Issue }[] = [];
  flatten(error.issues, [], flat);
  const fields: Fields = {};
  const put = (key: string, message: string) => {
    if (!(key in fields)) fields[key] = message;
  };
  for (const { path, issue } of flat) {
    if (issue.code === "unrecognized_keys") {
      for (const k of issue.keys)
        put(
          [...path, k].join("."),
          path.length
            ? `${fieldLabel(path, input)}: ${k} is not a field here.`
            : `${k} is not part of a trigger.`,
        );
      continue;
    }
    put(
      path.map(String).join("."),
      `${fieldLabel(path, input)}${plain(issue, path, input)}.`,
    );
  }
  return fields;
}

/* ---------- rules zod can't express ---------- */

const isRate = (c: Condition) =>
  c.form === "pct" && !COUNT_ONLY.includes(c.kpi);

/** Roughly how many scopes a trigger checks: Infinity for "all". */
function scopeCount(s: Scope): number {
  const n = (x: "all" | string[]) => (x === "all" ? Infinity : x.length);
  switch (s.level) {
    case "group":
      return 1;
    case "cluster":
      return n(s.ids);
    case "unit":
      return s.ids === "all" ? n(s.units) : s.ids.length;
    default:
      return n(s.ids) * n(s.units);
  }
}
const several = (s: Scope) => s.mode === "each" && scopeCount(s) >= 2;

const DAY_MS = 86_400_000;
const realDay = (d: string) => {
  const t = Date.parse(d + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d
    ? t
    : null;
};
/** A from–to pair: real days, forwards, at most `maxDays` long. */
function checkRange(from: string, to: string, maxDays: number | null) {
  const a = realDay(from);
  const b = realDay(to);
  if (a === null || b === null) return "Pick a real date.";
  if (b < a) return "The end date must be on or after the start date.";
  if (maxDays !== null && (b - a) / DAY_MS + 1 > maxDays)
    return `A custom period can span at most ${maxDays} days.`;
  return null;
}

function* conditionsOf(g: ConditionGroup): Generator<[Condition, string]> {
  for (const [i, item] of g.items.entries()) {
    if ("items" in item)
      for (const [j, c] of item.items.entries())
        yield [c, `conditions.items.${i}.items.${j}`];
    else yield [item, `conditions.items.${i}`];
  }
}

const reaches = (r: Recipients) =>
  r.users.length + r.roles.length + r.groups.length > 0;
const NOBODY = "Choose at least one person, role or group to receive it.";

function checkCondition(
  c: Condition,
  p: string,
  s: Scope,
  put: (k: string, m: string) => void,
) {
  const kpi = KPI_LABEL[c.kpi];
  if (!allowedLevels(c.kpi).includes(s.level))
    put(
      `${p}.kpi`,
      `${kpi} can't be checked for a ${LEVEL_NOUN[s.level][0]} yet: the app has no honest figure for it at that level.`,
    );
  if (COUNT_ONLY.includes(c.kpi) && c.form === "pct")
    put(`${p}.form`, `${kpi} is a count: choose count.`);

  const o = c.operator;
  if (o.op === "between" && !(o.low < o.high))
    put(`${p}.operator`, "The low value must be below the high value.");
  if (o.op === "rose_by" || o.op === "fell_by" || o.op === "changed_by") {
    if (o.unit === "points" && !isRate(c))
      put(
        `${p}.operator`,
        `Points are for rates; for ${kpi} as a count use percent or count.`,
      );
    if (o.unit === "count" && isRate(c))
      put(
        `${p}.operator`,
        `For a rate use points or percent, or choose the count form of ${kpi}.`,
      );
  }
  if ((o.op === "top_n" || o.op === "bottom_n") && !several(s))
    put(
      `${p}.operator`,
      `Top / bottom ${o.n} needs several ${LEVEL_NOUN[s.level][1]} checked each on their own to rank: pick several or all.`,
    );
  const needsCompare =
    o.op === "crossed" || o.op === "entered_band" || o.op === "left_band";
  if (needsCompare && c.compare.kind === "none")
    put(
      `${p}.compare`,
      "This needs something to compare with: a target, a band, another period or an average.",
    );
  else if (
    (o.op === "entered_band" || o.op === "left_band") &&
    c.compare.kind !== "band"
  )
    put(
      `${p}.compare`,
      "Entering or leaving a band compares with the status band: choose band.",
    );
  if (c.compare.kind === "band" && !isRate(c))
    put(
      `${p}.compare`,
      `Status bands are for rates; ${kpi} as a count has no band.`,
    );

  const period: Period = c.period;
  if (period.kind === "custom") {
    const m = checkRange(period.from, period.to, 400);
    if (m) put(`${p}.period`, m);
  }
  const compare: Compare = c.compare;
  if (compare.kind === "custom_period") {
    const m = checkRange(compare.from, compare.to, 400);
    if (m) put(`${p}.compare`, m);
  }
}

/**
 * Every rule zod can't express. `now` decides whether "once" is still in the future. Reads the
 * template store (through waHooks) to check WhatsApp templates are sendable and fully mapped.
 */
export async function checkRules(t: TriggerBody, now: Date): Promise<Fields> {
  const fields: Fields = {};
  const put = (k: string, m: string) => {
    if (!(k in fields)) fields[k] = m;
  };

  // PRD T6.3: only High may send in quiet hours; Normal is held and Low goes to the digest.
  if (t.limits.quietHours === "ignore" && t.priority !== "high")
    put(
      "limits.quietHours",
      "Only a High priority trigger can send during quiet hours.",
    );

  for (const [c, p] of conditionsOf(t.conditions))
    checkCondition(c, p, t.scope, put);

  if (t.when.kind === "once" && !(Date.parse(t.when.at) > now.getTime()))
    put("when.at", "Pick a time in the future.");
  if (t.persistence.kind === "n_of_m" && t.persistence.n > t.persistence.m)
    put("persistence", "N can't be more than M.");
  if (t.limits.activeFrom && !realDay(t.limits.activeFrom))
    put("limits.activeFrom", "Pick a real date.");
  if (t.limits.activeTo && !realDay(t.limits.activeTo))
    put("limits.activeTo", "Pick a real date.");
  if (t.limits.activeFrom && t.limits.activeTo) {
    const m = checkRange(t.limits.activeFrom, t.limits.activeTo, null);
    if (m) put("limits.activeTo", m);
  }

  const s = t.scope;
  if (s.message === "one_list" && s.mode !== "each")
    put(
      "scope.message",
      "One message listing all matches needs each scope checked on its own (each), not combined.",
    );
  if (s.mode === "combined" && scopeCount(s) < 2)
    put(
      "scope.ids",
      `Combined adds up two or more ${LEVEL_NOUN[s.level][1]}: pick at least two, or all.`,
    );

  for (const [i, a] of t.actions.entries()) {
    if (a.kind !== "whatsapp") continue;
    const tv = await waHooks.templates.sendable(a.templateId);
    if (!tv) {
      put(
        `actions.${i}.templateId`,
        "This template is not approved by an admin and Meta (or it was retired): pick an approved one.",
      );
      continue;
    }
    const needed = new Set([
      ...tv.fields,
      ...tv.buttons.flatMap((b) =>
        b.type === "url" && b.suffixField ? [b.suffixField] : [],
      ),
    ]);
    const mapped = Object.keys(a.fields);
    const missing = [...needed].filter((f) => !mapped.includes(f));
    const extra = mapped.filter((f) => !needed.has(f));
    if (missing.length)
      put(
        `actions.${i}.fields`,
        `Choose a value for every field of the template: ${missing.join(", ")}.`,
      );
    else if (extra.length)
      put(
        `actions.${i}.fields`,
        `${extra.join(", ")} ${extra.length === 1 ? "is" : "are"} not in the template: remove ${extra.length === 1 ? "it" : "them"}.`,
      );
    else if (
      s.message !== "one_list" &&
      Object.values(a.fields).some(
        (v) => v === "match_list" || v === "match_count",
      )
    )
      put(
        `actions.${i}.fields`,
        "A list or count of matches only fits one message listing all matches.",
      );
  }

  if (!reaches(t.recipients)) put("recipients", NOBODY);
  let before = 0;
  for (const [i, step] of t.escalation.steps.entries()) {
    if (!reaches(step.recipients))
      put(`escalation.steps.${i}.recipients`, NOBODY);
    if (step.afterHours <= before)
      put(
        `escalation.steps.${i}.afterHours`,
        "Each step must come later than the one before.",
      );
    before = Math.max(before, step.afterHours);
  }
  return fields;
}

/** zod first, then the rules; `body` is the parsed trigger when zod accepted it. */
export async function validateTrigger(
  input: unknown,
  now: Date,
): Promise<{ ok: boolean; fields: Fields; body: TriggerBody | null }> {
  const parsed = TriggerBody.safeParse(input);
  if (!parsed.success)
    return { ok: false, fields: zodFields(parsed.error, input), body: null };
  const fields = await checkRules(parsed.data, now);
  return { ok: Object.keys(fields).length === 0, fields, body: parsed.data };
}
