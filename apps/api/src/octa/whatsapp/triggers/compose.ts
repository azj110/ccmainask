import { CLUSTERS, UNIT_BY_KEY } from "../../units.js";
import { linkBase } from "../catalogue.js";
import type { TemplateVersion } from "../types.js";
import {
  COUNT_ONLY,
  FIELD_SOURCES,
  type Condition,
  type ConditionGroup,
  type ConditionResult,
  type Kpi,
  type RunResult,
  type ScopeRef,
  type ScopeVerdict,
  type TriggerVersion,
} from "./schema.js";

/**
 * Template values and summary lines for a fired scope (PRD T5.1). Totals and rates only: every
 * value comes from a ScopeRef label or a number the engine read, never from a patient row. Each
 * value is one line of at most 200 characters, formatted like the screens (41.2%, "−7.0 pts").
 */

export const MAX_VALUE = 200;
/** How many scopes a one_list message names before "+N more". */
export const LIST_CAP = 10;

export const KPI_LABELS: Record<Kpi, string> = {
  compliance: "Compliance",
  advice: "Admission advice",
  advip: "Advised → IP",
  opip: "OP → IP",
  opp: "OPP",
  petct: "PET-CT conversion",
  ct: "CT conversion",
  mri: "MRI conversion",
  lab: "Lab conversion",
  pharmacy: "Pharmacy conversion",
  linac: "LINAC conversion",
  opd_billed: "OPD billed",
  captured: "Captured",
  advised: "Advised",
  admitted: "Admitted",
  pipeline: "Open pipeline",
  stale: "Stale leads",
  lost: "Lost",
};

// Control characters and the two Unicode line separators (U+2028, U+2029), built by code point.
const CONTROL = new RegExp(
  `[\u0000-\u001f\u007f-\u009f${String.fromCharCode(0x2028, 0x2029)}]+`,
  "g",
);
const MINUS = "−";
const UNKNOWN = "not available";

/** One line, no control characters, no long runs of spaces, at most `max` characters. */
export function oneLine(text: string, max = MAX_VALUE): string {
  const flat = text.replace(CONTROL, " ").replace(/ {2,}/g, " ").trim();
  return flat.length <= max ? flat : flat.slice(0, max - 1).trimEnd() + "…";
}

const grouped = (n: number) =>
  Math.round(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });

/** Rates as "41.2%", counts as "1,234"; null is never shown as 0. */
export function formatValue(value: number | null, isCount: boolean): string {
  if (value === null || !Number.isFinite(value)) return UNKNOWN;
  return isCount ? grouped(value) : `${value.toFixed(1)}%`;
}

/** Rates as "−7.0 pts" / "+2.5 pts", counts as "−12" / "+3". */
export function formatChange(change: number | null, isCount: boolean): string {
  if (change === null || !Number.isFinite(change)) return UNKNOWN;
  const sign = change < 0 ? MINUS : change > 0 ? "+" : "";
  const abs = Math.abs(change);
  return isCount ? `${sign}${grouped(abs)}` : `${sign}${abs.toFixed(1)} pts`;
}

/** "1 Dec 2026" in IST. */
export function formatDate(at: string | Date): string {
  const d = new Date(new Date(at).getTime() + 330 * 60_000);
  const month = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ][d.getUTCMonth()];
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}`;
}

/** Every condition of a trigger, flattened from one level of grouping. */
export function allConditions(group: ConditionGroup): Condition[] {
  return group.items.flatMap((item) =>
    "kpi" in item ? [item] : (item.items as Condition[]),
  );
}

const isCountFor = (trigger: TriggerVersion, r: ConditionResult) => {
  const c = allConditions(trigger.conditions).find(
    (x) => x.id === r.conditionId,
  );
  return COUNT_ONLY.includes(r.kpi) || c?.form === "count";
};

/** The condition the message talks about: the first that passed, else the first checked. */
export function primaryResult(
  verdict: ScopeVerdict,
): ConditionResult | undefined {
  return (
    verdict.conditions.find((c) => c.passed === true) ?? verdict.conditions[0]
  );
}

const unitLabel = (scope: ScopeRef) =>
  scope.unitKey
    ? (UNIT_BY_KEY.get(scope.unitKey)?.label ?? scope.unitKey)
    : scope.level === "group"
      ? "All hospitals"
      : "Several hospitals";
const clusterLabel = (scope: ScopeRef) => {
  const key =
    scope.clusterKey ??
    (scope.unitKey ? UNIT_BY_KEY.get(scope.unitKey)?.cluster : undefined);
  return key
    ? (CLUSTERS.find((c) => c.key === key)?.label ?? key)
    : scope.level === "group"
      ? "All clusters"
      : "Several clusters";
};

/** "Hitech 41.2%" for a list entry. */
export function listEntry(
  trigger: TriggerVersion,
  verdict: ScopeVerdict,
): string {
  const r = primaryResult(verdict);
  return r
    ? `${verdict.scope.label} ${formatValue(r.value, isCountFor(trigger, r))}`
    : verdict.scope.label;
}

/** "Hitech 41.2%, Banjara 39.0% +3 more", at most LIST_CAP names and 200 characters. */
export function matchList(
  trigger: TriggerVersion,
  verdicts: ScopeVerdict[],
): string {
  const entries = verdicts.map((v) => oneLine(listEntry(trigger, v), 80));
  let shown = Math.min(entries.length, LIST_CAP);
  const text = (n: number) =>
    entries.slice(0, n).join(", ") +
    (entries.length > n ? ` +${entries.length - n} more` : "");
  while (shown > 1 && text(shown).length > MAX_VALUE) shown--;
  return oneLine(text(shown));
}

/** "Advised → IP 41.2% vs 48.2% (−7.0 pts)": one line per checked condition. */
export function summaryLines(
  trigger: TriggerVersion,
  verdict: ScopeVerdict,
): string[] {
  return verdict.conditions.map((r) => {
    const count = isCountFor(trigger, r);
    const parts = [`${KPI_LABELS[r.kpi]} ${formatValue(r.value, count)}`];
    if (r.compared !== null) parts.push(`vs ${formatValue(r.compared, count)}`);
    if (r.change !== null) parts.push(`(${formatChange(r.change, count)})`);
    return oneLine(parts.join(" "));
  });
}

export type FieldSource = (typeof FIELD_SOURCES)[number];
export type ComposeInput = {
  trigger: TriggerVersion;
  run: Pick<RunResult, "at" | "periodLabel">;
  /** One scope for a per_scope message, several for one_list. */
  verdicts: ScopeVerdict[];
  firstName: string;
};

/** The value of one source for this message. Always one non-empty line. */
export function sourceValue(source: FieldSource, input: ComposeInput): string {
  const { trigger, run, verdicts } = input;
  const first = verdicts[0];
  const r = first ? primaryResult(first) : undefined;
  const count = r ? isCountFor(trigger, r) : false;
  const several = verdicts.length > 1;
  let value: string;
  switch (source) {
    case "scope_name":
      value = several
        ? `${verdicts.length} ${first?.scope.level === "doctor" ? "doctors" : "scopes"}`
        : (first?.scope.label ?? UNKNOWN);
      break;
    case "unit":
      value = first ? unitLabel(first.scope) : UNKNOWN;
      if (several && new Set(verdicts.map((v) => v.scope.unitKey)).size > 1)
        value = "Several hospitals";
      break;
    case "cluster":
      value = first ? clusterLabel(first.scope) : UNKNOWN;
      break;
    case "kpi_name":
      value = r ? KPI_LABELS[r.kpi] : trigger.name;
      break;
    case "kpi_value":
      value = several
        ? matchList(trigger, verdicts)
        : formatValue(r?.value ?? null, count);
      break;
    case "compare_value":
      value = formatValue(r?.compared ?? null, count);
      break;
    case "change":
      value = formatChange(r?.change ?? null, count);
      break;
    case "period":
      value = run.periodLabel || formatDate(run.at);
      break;
    case "date":
      value = formatDate(run.at);
      break;
    case "cc_link":
      value = linkBase() || "the Command Center";
      break;
    case "first_name":
      value = input.firstName || "there";
      break;
    case "match_list":
      value = matchList(trigger, verdicts);
      break;
    case "match_count":
      value = String(verdicts.length);
      break;
  }
  return oneLine(value) || UNKNOWN;
}

/** Which source fills a template field: the trigger's mapping, else a same-named source. */
export function sourceFor(
  mapping: Record<string, FieldSource>,
  field: string,
): FieldSource | undefined {
  if (mapping[field]) return mapping[field];
  if ((FIELD_SOURCES as readonly string[]).includes(field))
    return field as FieldSource;
  if (field === "target") return "compare_value";
  return undefined;
}

/** Values for every field the template needs, or the first field nothing fills. */
export function templateValues(
  template: Pick<TemplateVersion, "fields" | "buttons">,
  mapping: Record<string, FieldSource>,
  input: ComposeInput,
): { ok: true; values: Record<string, string> } | { ok: false; field: string } {
  const suffix = template.buttons.find(
    (b): b is Extract<typeof b, { type: "url" }> =>
      b.type === "url" && !!b.suffixField,
  )?.suffixField;
  const values: Record<string, string> = {};
  for (const field of [...template.fields, ...(suffix ? [suffix] : [])]) {
    const source = sourceFor(mapping, field);
    if (!source) return { ok: false, field };
    values[field] = sourceValue(source, input);
  }
  return { ok: true, values };
}

/** Plain email body lines (escaped by the caller). */
export function emailLines(input: ComposeInput): string[] {
  const { trigger, run, verdicts } = input;
  const lines = [
    `Hello ${input.firstName || "there"},`,
    `${trigger.name}: ${verdicts.length === 1 ? verdicts[0]!.scope.label : `${verdicts.length} matches`} (${run.periodLabel || formatDate(run.at)}).`,
  ];
  for (const v of verdicts.slice(0, 50)) {
    const summary = summaryLines(trigger, v).join("; ");
    lines.push(oneLine(`${v.scope.label}: ${summary}`, 400));
  }
  if (verdicts.length > 50) lines.push(`+${verdicts.length - 50} more`);
  lines.push(`Open the Command Center: ${linkBase() || "your usual address"}`);
  return lines;
}
