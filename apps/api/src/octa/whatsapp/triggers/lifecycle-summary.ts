import { CLUSTERS, UNIT_BY_KEY } from "../../units.js";
import {
  COUNT_ONLY,
  DEFAULTS,
  type Action,
  type Compare,
  type Condition,
  type ConditionGroup,
  type Kpi,
  type Level,
  type Operator,
  type Period,
  type Recipients,
  type Scope,
  type TriggerBody,
  type When,
} from "./schema.js";

/**
 * Plain-English sentences for a trigger (POST /triggers/validate, the builder's read-back and the
 * list's WHEN column). Pure: no reads. Template names come in from the caller.
 */

export const KPI_LABEL: Record<Kpi, string> = {
  compliance: "Compliance %",
  advice: "Admission advice %",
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

/** Singular and plural nouns for a level, as people at CARE say them. */
export const LEVEL_NOUN: Record<Level, [string, string]> = {
  group: ["group", "group"],
  cluster: ["cluster", "clusters"],
  unit: ["hospital", "hospitals"],
  department: ["specialty", "specialties"],
  doctor: ["doctor", "doctors"],
};

const ROLE_LABEL: Record<Recipients["roles"][number], string> = {
  unit_head: "the unit head",
  cluster_head: "the cluster head",
  ops_head: "the ops head",
  slm_head: "the SLM head",
  cxo: "the CXO",
  dept_slm: "the department's SLM / HCO",
};

const DAY_NAME = [
  "",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** "a", "a and b", "a, b and c". */
export const andList = (items: string[], word = "and") =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;

const isRate = (kpi: Kpi, form: Condition["form"]) =>
  form === "pct" && !COUNT_ONLY.includes(kpi);

/** IST "YYYY-MM-DD" and "HH:MM" for an instant. */
export function istParts(iso: string): { day: string; time: string } {
  const s = new Date(Date.parse(iso) + 330 * 60_000).toISOString();
  return { day: s.slice(0, 10), time: s.slice(11, 16) };
}

export function whenSummary(when: When): string {
  switch (when.kind) {
    case "data_refreshed":
      return "After each data refresh";
    case "once": {
      const { day, time } = istParts(when.at);
      return `Once on ${day} at ${time} IST`;
    }
    case "daily":
      return `Every day at ${when.time} IST`;
    case "weekly": {
      const days = [...new Set(when.days)].sort();
      return days.length === 7
        ? `Every day at ${when.time} IST`
        : `Every ${andList(days.map((d) => DAY_NAME[d]!))} at ${when.time} IST`;
    }
    case "monthly":
      return `${
        when.day === "last_day"
          ? "On the last day"
          : when.day === "first_working_day"
            ? "On the first working day"
            : `On day ${when.day}`
      } of each month at ${when.time} IST`;
    case "every_hours":
      return when.hours === 1 ? "Every hour" : `Every ${when.hours} hours`;
    case "system":
      return {
        data_late: "When data is late",
        message_failed: "When a WhatsApp message fails",
        template_problem: "When Meta rejects, pauses or disables a template",
      }[when.event];
  }
}

const RUNNING = new Set(["week_to_date", "month_to_date", "quarter_to_date"]);

function periodText(p: Period): string {
  switch (p.kind) {
    case "yesterday":
      return "yesterday";
    case "week_to_date":
      return "this week so far";
    case "last_week":
      return "last week";
    case "month_to_date":
      return "this month so far";
    case "last_month":
      return "last month";
    case "quarter_to_date":
      return "this quarter so far";
    case "last_quarter":
      return "last quarter";
    case "rolling":
      return `the last ${p.days} days`;
    case "custom":
      return `from ${p.from} to ${p.to}`;
  }
}

/** What the figure is compared with, as a noun phrase; "" when nothing. */
function compareText(c: Compare, p: Period): string {
  switch (c.kind) {
    case "none":
      return "";
    case "target":
      return "target";
    case "band":
      return "its status band";
    case "group_average":
      return "the group average";
    case "cluster_average":
      return "its cluster average";
    case "custom_period":
      return `${c.from} to ${c.to}`;
    case "period": {
      const fair = c.likeForLike && RUNNING.has(p.kind);
      if (c.which === "same_last_year")
        return fair ? "the same days last year" : "the same period last year";
      switch (p.kind) {
        case "week_to_date":
        case "month_to_date":
        case "quarter_to_date": {
          const what = p.kind.slice(0, -"_to_date".length);
          return fair ? `the same days last ${what}` : `last ${what}`;
        }
        case "yesterday":
          return "the day before";
        case "last_week":
          return "the week before";
        case "last_month":
          return "the month before";
        case "last_quarter":
          return "the quarter before";
        case "rolling":
          return `the ${p.days} days before`;
        case "custom":
          return "the same number of days just before";
      }
    }
  }
}

function operatorText(c: Condition): string {
  const o: Operator = c.operator;
  const rate = isRate(c.kpi, c.form);
  const num = (n: number) => (rate ? `${n}%` : String(n));
  const cmp = compareText(c.compare, c.period);
  const vs = cmp ? ` vs ${cmp}` : "";
  switch (o.op) {
    case "above":
    case "below": {
      const word = o.op;
      if (!cmp)
        return `is ${word} ${o.value === undefined ? "?" : num(o.value)}`;
      if (o.value === undefined) return `is ${word} ${cmp}`;
      return `is more than ${num(o.value)} ${word} ${cmp}`;
    }
    case "between":
      return `is between ${num(o.low)} and ${num(o.high)}`;
    case "rose_by":
    case "fell_by":
    case "changed_by": {
      const verb = { rose_by: "rose", fell_by: "fell", changed_by: "changed" }[
        o.op
      ];
      const amount =
        o.unit === "points"
          ? `${o.amount} point${o.amount === 1 ? "" : "s"}`
          : o.unit === "percent"
            ? `${o.amount}%`
            : String(o.amount);
      const either = o.op === "changed_by" ? " (up or down)" : "";
      return `${verb} by ${amount} or more${either}${vs}`;
    }
    case "crossed":
      return `crossed${
        o.direction === "up" ? " above" : o.direction === "down" ? " below" : ""
      } ${cmp || "?"}`;
    case "entered_band":
    case "left_band":
      return `${o.op === "entered_band" ? "entered" : "left"} the ${
        { on: "On track", watch: "Watch", off: "Off track" }[o.band]
      } band`;
    case "top_n":
    case "bottom_n":
      return `is in the ${o.op === "top_n" ? "top" : "bottom"} ${o.n}`;
    case "no_data":
      return "has no data";
  }
}

function conditionText(c: Condition): string {
  const extras: string[] = [];
  if (c.form === "count" && !COUNT_ONLY.includes(c.kpi)) extras.push("count");
  if (c.filters.specialtyGroup !== "All")
    extras.push(`${c.filters.specialtyGroup} specialties`);
  if (c.filters.payor !== "All") extras.push(c.filters.payor);
  if (c.filters.basis === "advised") extras.push("advised basis");
  const kpi =
    KPI_LABEL[c.kpi] + (extras.length ? ` (${extras.join(", ")})` : "");
  return `${kpi} ${periodText(c.period)} ${operatorText(c)}`;
}

function conditionsText(g: ConditionGroup): string {
  const parts = g.items.map((item) => {
    if (!("items" in item)) return conditionText(item);
    const inner = item.items.map(conditionText).join(`, ${item.join} `);
    return g.items.length > 1 && item.items.length > 1 ? `(${inner})` : inner;
  });
  return parts.join(`, ${g.join} `);
}

const titleCase = (s: string) =>
  s
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");

/** A readable name for a scope id at a level (ids may be bare or "department:hitech:cardiology"). */
export function scopeName(level: Level, id: string): string {
  if (level === "unit") return UNIT_BY_KEY.get(id)?.label ?? id;
  if (level === "cluster")
    return CLUSTERS.find((c) => c.key === id)?.label ?? id;
  const last = id.split(":").at(-1) ?? id;
  return level === "department" ? titleCase(last) : last;
}
const unitName = (u: string) => UNIT_BY_KEY.get(u)?.label ?? u;

export function scopeText(s: Scope): string {
  const [one, many] = LEVEL_NOUN[s.level];
  if (s.level === "group") return "for the group";
  const narrowed =
    s.units !== "all" && s.level !== "unit" && s.level !== "cluster";
  const join = s.mode === "combined" ? " + " : null;
  const units =
    narrowed && s.units !== "all"
      ? ` at ${
          join
            ? (s.units as string[]).map(unitName).join(join)
            : andList((s.units as string[]).map(unitName))
        }`
      : "";
  if (s.mode === "combined") {
    const names =
      s.ids === "all"
        ? `all ${many}`
        : s.ids.map((i) => scopeName(s.level, i)).join(" + ");
    return `for ${names}${units} combined`;
  }
  if (s.ids === "all") return `for each ${one}${units}`;
  const names = s.ids.map((i) => scopeName(s.level, i));
  return names.length === 1
    ? `for ${names[0]}${units}`
    : `for each of ${andList(names)}${units}`;
}

function actionText(a: Action, templates: Record<string, string>): string {
  switch (a.kind) {
    case "whatsapp":
      return `WhatsApp template ${templates[a.templateId] ?? a.templateId}`;
    case "email":
      return a.fallbackOnly
        ? "an email only if WhatsApp is refused or fails"
        : "an email";
    case "report":
      return a.via === "email"
        ? `report ${a.reportId} by email (Excel)`
        : `report ${a.reportId} as a WhatsApp PDF`;
  }
}

function recipientsText(r: Recipients): string {
  return andList([
    ...r.roles.map((x) => ROLE_LABEL[x]),
    ...r.users.map((u) => `user ${u}`),
    ...r.groups.map((g) => `WhatsApp group ${g}`),
  ]);
}

/**
 * The trigger in three sentences: WHEN + FOR + IF; THEN (who, escalation); LIMITS.
 * `templates` maps a template id to its name, when the caller knows it.
 */
export function summariseTrigger(
  t: TriggerBody,
  opts: { templates?: Record<string, string> } = {},
): string[] {
  const out: string[] = [];
  const conds = conditionsText(t.conditions);
  const persistence =
    t.persistence.kind === "runs"
      ? `, on ${t.persistence.n} runs in a row`
      : t.persistence.kind === "n_of_m"
        ? `, on ${t.persistence.n} of the last ${t.persistence.m} runs`
        : "";
  out.push(
    `${whenSummary(t.when)}, ${scopeText(t.scope)}${
      conds ? `: ${conds}${persistence}` : ""
    }.`,
  );

  const actions = t.actions.map((a) => actionText(a, opts.templates ?? {}));
  const what =
    actions.length === 1
      ? actions[0]!
      : `${actions.slice(0, -1).join(", ")}, and ${actions.at(-1)},`;
  const who = recipientsText(t.recipients) || "nobody yet";
  const list =
    t.scope.message === "one_list"
      ? ", as one message listing every match"
      : "";
  const steps = t.escalation.steps.map(
    (s, i) =>
      `${i === 0 ? "; escalates to" : ", then to"} ${
        recipientsText(s.recipients) || "nobody yet"
      } after ${s.afterHours} hour${s.afterHours === 1 ? "" : "s"}`,
  );
  out.push(`Sends ${what} to ${who}${list}${steps.join("")}.`);

  const [one] = LEVEL_NOUN[t.scope.level];
  const base = t.minBase ?? DEFAULTS.minBase[t.scope.level];
  const l = t.limits;
  const again =
    l.rearm.kind === "after_clear"
      ? "and only after it has cleared"
      : `and repeats every ${l.rearm.days} day${l.rearm.days === 1 ? "" : "s"} while it stays true`;
  const limits = [
    `${t.priority[0]!.toUpperCase()}${t.priority.slice(1)} priority.`,
    `Skips a ${one} whose base is under ${base}.`,
    l.cooldownHours > 0
      ? `Won't fire again for the same ${one} within ${l.cooldownHours} hours, ${again}.`
      : `Can fire again for the same ${one} on the next run, ${again}.`,
    l.quietHours === "follow"
      ? "Follows quiet hours."
      : "Sends even in quiet hours.",
  ];
  if (l.activeFrom && l.activeTo)
    limits.push(`Active from ${l.activeFrom} to ${l.activeTo}.`);
  else if (l.activeFrom) limits.push(`Active from ${l.activeFrom}.`);
  else if (l.activeTo) limits.push(`Active until ${l.activeTo}.`);
  out.push(limits.join(" "));
  return out;
}
