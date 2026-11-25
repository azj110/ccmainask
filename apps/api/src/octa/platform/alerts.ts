import { capturedFeedStart } from "../data/cohort.js";
import type { DataFilter, MetricsUnit, MetricValue } from "../data/engine.js";
import { loadingLines } from "../data/freshness.js";
import { CLUSTERS, UNITS, UNIT_BY_KEY } from "../units.js";
import { normalizeConfiguration } from "./configuration.js";
import { SlmUnmapped } from "./mail-config.js";
import type { deliver as Deliver } from "./scheduler.js";
import {
  automaticEmailsSince,
  deps,
  escapeHtml,
  istDate,
  queryAll,
  skipOccurrence,
  type Item,
} from "./store.js";
import {
  authorizedRecipients,
  clusterAssignments,
  listUsers,
} from "./users.js";

/**
 * Settings alert rules fired from the scheduler. D-38: "Alerts on unusual movement in either
 * direction". PRD: "Movements are checked, not levels" and "flag only ... moves outside normal
 * variation, otherwise label it noise, and write insufficient history for trend". D-38 sets neither
 * the baseline nor the sensitivity, so those are the settings below. Owner decision: 10 usable weeks
 * of the 12 are enough, so one or two broken weeks do not silence a unit.
 *
 * A closed Monday to Sunday week is compared with the weeks before it, so every window holds each
 * day of the week once, and no window holds a day that is still loading. One rule, unit and week
 * gives one verdict. A rate read over a week with no source is never compared, and never reads as
 * a fall to zero.
 *
 * A rule runs only for a metric with an Admin-approved target for that unit, so the launch set is
 * Compliance, Advised and Advised to IP. Aggregates only: no patient data reaches these emails.
 */
const ALERTS: Record<
  string,
  {
    label: string;
    target: string;
    metric: string;
    /** A cohort rate: leads advised lately have not had their time to admit. */
    matures?: true;
  }
> = {
  compliance: {
    label: "Compliance",
    target: "COMPLIANCE_TARGET",
    metric: "U4",
  },
  ipadvised: { label: "Advised", target: "ADVISED_TARGET", metric: "U5" },
  advip: {
    label: "Advised to IP",
    target: "ADVISED_TO_IP_TARGET",
    metric: "U1",
    matures: true,
  },
};
const METRICS = Object.values(ALERTS).map((a) => a.metric);
type Rule = {
  /** Staff ID. Never a display name: a wrong match would mail the wrong person. */
  userId?: unknown;
  /** Rules saved before staff IDs: named in the failure, never matched. */
  user?: unknown;
  on?: unknown;
};
export const ALERTS_PK = "OCTA#ALERTS";

/** Admin setting: the `movement` key of `octaExceptions`, audited as `settings.update`. */
export type MovementSettings = {
  /** Earlier closed weeks the usual range is drawn from. Floor 12 (PRD). */
  lookbackWeeks: number;
  /** Usable weeks needed among those. Never above the lookback. */
  minUsableWeeks: number;
  /** How many robust standard deviations from the median count as unusual. */
  sensitivity: number;
  /** A move smaller than this many percentage points is never unusual. */
  minMovePoints: number;
  /** A week with fewer patients in the rate's base is not compared. */
  minBase: number;
  /** A week whose base is under this share of the usual base was only part loaded. */
  minBaseShare: number;
  /** Weeks after a unit's lead feed starts that stay out of its baseline: staff are still adopting it. */
  settlingWeeks: number;
  /** How many weeks an Advised to IP cohort ages before it is judged. */
  admissionMaturityWeeks: number;
};
export const MOVEMENT_DEFAULTS: MovementSettings = {
  lookbackWeeks: 12,
  minUsableWeeks: 10,
  sensitivity: 3,
  minMovePoints: 3,
  minBase: 30,
  minBaseShare: 0.5,
  settlingWeeks: 4,
  admissionMaturityWeeks: 4,
};
/** Settings' MOVEMENT_FIELDS in octa-app.js shows and refuses by these same numbers; a test holds them equal. */
export const MOVEMENT_BOUNDS: Record<keyof MovementSettings, [number, number]> =
  {
    lookbackWeeks: [12, 26],
    minUsableWeeks: [8, 26],
    sensitivity: [1, 10],
    minMovePoints: [0, 50],
    minBase: [1, 10000],
    minBaseShare: [0, 1],
    settlingWeeks: [0, 26],
    admissionMaturityWeeks: [0, 13],
  };
const WHOLE = new Set<keyof MovementSettings>([
  "lookbackWeeks",
  "minUsableWeeks",
  "minBase",
  "settlingWeeks",
  "admissionMaturityWeeks",
]);
/** A missing or out-of-bounds value keeps its default, so a bad save cannot make alerts louder. */
export function movementSettings(saved: unknown): MovementSettings {
  const given = (saved ?? {}) as Record<string, unknown>;
  const settings = { ...MOVEMENT_DEFAULTS };
  for (const key of Object.keys(
    MOVEMENT_BOUNDS,
  ) as (keyof MovementSettings)[]) {
    const value = given[key];
    const [min, max] = MOVEMENT_BOUNDS[key];
    if (
      typeof value === "number" &&
      value >= min &&
      value <= max &&
      (!WHOLE.has(key) || Number.isInteger(value))
    )
      settings[key] = value;
  }
  settings.minUsableWeeks = Math.min(
    settings.minUsableWeeks,
    settings.lookbackWeeks,
  );
  return settings;
}

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const dateText = (date: string) =>
  `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const shown = (n: number) => String(Math.round(n * 10) / 10);
const pointsText = (n: number) =>
  `${shown(n)} point${shown(n) === "1" ? "" : "s"}`;

/**
 * The Sunday ending the newest week whose days are all final. freshness.ts holds the rule: before
 * its morning cut-off, yesterday's figures still say they will become final today.
 */
export function lastClosedWeek(now: Date): string {
  const unsettled = loadingLines(now).some((l) => l.startsWith("Yesterday's"));
  const day = addDays(istDate(now), unsettled ? -2 : -1);
  return addDays(day, -new Date(day).getUTCDay());
}

export type Week = {
  week: string;
  value: unknown;
  status: string;
  reason?: string;
  /** The rate's base, in patients. */
  denominator?: number;
};
export type Verdict =
  | {
      outcome: "unusual";
      direction: "fell" | "rose";
      value: number;
      usual: number;
      low: number;
      high: number;
      line: string;
    }
  | { outcome: "noise"; value: number; usual: number; line: string }
  | {
      outcome: "not-compared";
      reason:
        | "not-available"
        | "too-few-patients"
        | "insufficient-history"
        | "partly-loaded";
      line: string;
    };

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const readable = (
  w: Week,
): w is Week & { value: number; denominator: number } =>
  w.status === "available" &&
  typeof w.value === "number" &&
  Number.isFinite(w.value) &&
  typeof w.denominator === "number";

/**
 * Median and median absolute deviation, because one odd week in the baseline must not widen the
 * range. The band is never narrower than chance alone allows for this week's patient count, or
 * than the Admin's smallest move, so a small unit or a very steady metric does not cry wolf.
 */
export function assessMovement(
  who: { metric: string; unit: string },
  current: Week,
  history: Week[],
  settings: MovementSettings,
): Verdict {
  const when = `the week of ${dateText(addDays(current.week, -6))} to ${dateText(current.week)}`;
  const notCompared = (
    reason: (Verdict & { outcome: "not-compared" })["reason"],
    why: string,
  ): Verdict => ({
    outcome: "not-compared",
    reason,
    line: `${who.metric} at ${who.unit} not compared for ${when}: ${why}.`,
  });
  if (!readable(current))
    return notCompared(
      "not-available",
      current.reason ?? "the figure is not available",
    );
  if (current.denominator < settings.minBase)
    return notCompared(
      "too-few-patients",
      `${current.denominator} patients in its base, fewer than ${settings.minBase}`,
    );
  const large = history
    .filter(readable)
    .filter((w) => w.denominator >= settings.minBase);
  const usualBase = large.length ? median(large.map((w) => w.denominator)) : 0;
  const whole = large.filter(
    (w) => w.denominator >= usualBase * settings.minBaseShare,
  );
  if (whole.length < settings.minUsableWeeks)
    return notCompared(
      "insufficient-history",
      `insufficient history for trend, ${whole.length} of the last ${settings.lookbackWeeks} complete weeks usable, ${settings.minUsableWeeks} needed`,
    );
  if (current.denominator < usualBase * settings.minBaseShare)
    return notCompared(
      "partly-loaded",
      `${current.denominator} patients in its base against a usual ${shown(usualBase)}, so the week looks part loaded`,
    );
  const values = whole.map((w) => w.value);
  const usual = median(values);
  const spread = 1.4826 * median(values.map((v) => Math.abs(v - usual)));
  const p = Math.min(1, Math.max(0, usual / 100));
  const chance = 100 * Math.sqrt((p * (1 - p)) / current.denominator);
  const band = Math.max(
    settings.sensitivity * Math.max(spread, chance),
    settings.minMovePoints,
  );
  const low = usual - band;
  const high = usual + band;
  const range = `${settings.lookbackWeeks}-week range`;
  const facts = `${shown(current.value)}% at ${who.unit} for ${when}, against a usual ${shown(usual)}% (range ${shown(low)}% to ${shown(high)}%)`;
  if (current.value >= low && current.value <= high)
    return {
      outcome: "noise",
      value: current.value,
      usual,
      line: `${who.metric} is within its usual ${range}: ${facts}.`,
    };
  const direction = current.value < usual ? "fell" : "rose";
  return {
    outcome: "unusual",
    direction,
    value: current.value,
    usual,
    low,
    high,
    line: `${who.metric} ${direction} ${pointsText(Math.abs(current.value - usual))} against its usual ${range}: ${facts}.`,
  };
}

const setting = async (key: string) =>
  deps.db.get(deps.tables.config, `OCTA#SETTING#${key}`, "CURRENT");

type Load = (filter: DataFilter) => Promise<{
  units: MetricsUnit[];
  failed?: string[];
  leadSource?: { stale: boolean };
}>;
type Figures = Record<string, Record<string, Week>>;

/**
 * The smallest read: one closed week, every unit in one scan, without the billing or headline
 * statements these rates do not use. It has the loader's own 12 s budget. A failed statement or a
 * lead copy that missed its refresh throws, so a gap in the read never passes for a low figure.
 */
async function readWeek(week: string, read: Load): Promise<Figures> {
  const loaded = await read({
    from: addDays(week, -6),
    to: week,
    unitKeys: UNITS.map((u) => u.key),
    payor: "All",
    casemix: "All",
    base: "advised",
  });
  if (loaded.failed?.length || loaded.leadSource?.stale)
    throw new Error("alert week read incomplete");
  const figure = (m: MetricValue | undefined): Week => ({
    week,
    value: m?.value ?? null,
    status: m?.status ?? "unavailable",
    ...(m?.reason ? { reason: m.reason } : {}),
    ...(typeof m?.denominator === "number"
      ? { denominator: m.denominator }
      : {}),
  });
  return Object.fromEntries(
    loaded.units.map((u) => [
      u.key,
      Object.fromEntries(METRICS.map((id) => [id, figure(u.metrics[id])])),
    ]),
  );
}

/**
 * Each week is kept once read, so a run out of time resumes, and a normal week costs one read. These
 * rows hold aggregate figures only, never a verdict. A failed read stops the pass: the next one tries again.
 */
async function weekFigures(
  needed: string[],
  closed: string,
  hasGap: (week: string, figures: Figures) => boolean,
  hasTime: () => boolean,
  read: Load,
): Promise<{ weeks: Map<string, Figures>; failed: boolean }> {
  const weeks = new Map<string, Figures>();
  let reading = true;
  let failed = false;
  for (const week of [...needed].sort((a, b) => (a < b ? 1 : -1))) {
    const stored = await deps.db.get(
      deps.tables.config,
      ALERTS_PK,
      `WEEK#${week}`,
    );
    const figures = stored?.figures as Figures | undefined;
    // A gap may have been backfilled since, so it is read again, once for each newly closed week.
    if (figures && !(stored!.readFor !== closed && hasGap(week, figures))) {
      weeks.set(week, figures);
      continue;
    }
    if (!reading || !hasTime()) {
      reading = false;
      continue;
    }
    let fresh: Figures;
    try {
      fresh = await readWeek(week, read);
    } catch {
      failed = true;
      reading = false;
      continue;
    }
    weeks.set(week, fresh);
    await deps.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: ALERTS_PK,
          sk: `WEEK#${week}`,
          readFor: closed,
          at: deps.now().toISOString(),
          figures: fresh,
        },
      },
    ]);
  }
  return { weeks, failed };
}

const weekRead: Load = async (filter) =>
  (await import("../data/engine.js")).loadMetrics(filter, false, "leads");

/** What the rule finds for one unit, from weeks already held. The scheduled run and the Test button share it. */
function judgeUnit(
  unitKey: string,
  key: string,
  week: string,
  weeks: Map<string, Figures>,
  settings: MovementSettings,
  settled: (unitKey: string, week: string) => boolean,
  history: string[],
): Verdict {
  const definition = ALERTS[key]!;
  const metric = definition.metric;
  return assessMovement(
    { metric: definition.label, unit: UNIT_BY_KEY.get(unitKey)!.label },
    weeks.get(week)![unitKey]?.[metric] ?? {
      week,
      value: null,
      status: "unavailable",
    },
    history.map((w) =>
      settled(unitKey, w)
        ? (weeks.get(w)![unitKey]?.[metric] ?? {
            week: w,
            value: null,
            status: "unavailable",
          })
        : { week: w, value: null, status: "settling" },
    ),
    settings,
  );
}

export const ALERT_RULES = Object.keys(ALERTS);
export type AlertPreview = {
  rule: string;
  week: string;
  /** Weeks this finding needs and how many are held: a read that ran out of time resumes on the next Test. */
  weeks: { held: number; needed: number };
  units: {
    unitKey: string;
    label: string;
    outcome: Verdict["outcome"];
    reason?: string;
    line: string;
  }[];
};

/**
 * The Settings Test button: what the rule finds now, unit by unit. It sends nothing and writes no
 * verdict, so it cannot use up or change the real week's alert. Scheduled reads stop while automatic
 * emails are off, so this reads weeks it does not hold while time allows, into the same aggregate rows.
 */
export async function previewAlert(
  key: string,
  now: Date,
  hasTime: () => boolean,
  load: Load = weekRead,
): Promise<AlertPreview> {
  const definition = ALERTS[key]!;
  const saved = ((await setting("octaExceptions"))?.value ?? {}) as Record<
    string,
    unknown
  >;
  const targets = await setting("targets");
  const clusters = await clusterAssignments();
  const settings = movementSettings(saved.movement);
  const closed = lastClosedWeek(now);
  const week = addDays(
    closed,
    definition.matures ? -7 * settings.admissionMaturityWeeks : 0,
  );
  const history = Array.from({ length: settings.lookbackWeeks }, (_, i) =>
    addDays(week, -7 * (i + 1)),
  );
  const span = [week, ...history];
  const settled = (unitKey: string, w: string) => {
    const start = capturedFeedStart(unitKey);
    return (
      !start || addDays(w, -6) >= addDays(start, 7 * settings.settlingWeeks)
    );
  };
  const units = UNITS.filter((unit) => !unit.conversionInto);
  const { weeks, failed } = await weekFigures(
    span,
    closed,
    (w, figures) =>
      units.some(
        (unit) =>
          settled(unit.key, w) &&
          figures[unit.key]?.[definition.metric]?.status !== "available",
      ),
    hasTime,
    load,
  );
  const held = span.filter((w) => weeks.has(w)).length;
  return {
    rule: key,
    week,
    weeks: { held, needed: span.length },
    units: units.map((unit) => {
      const base = { unitKey: unit.key, label: unit.label };
      const name = `${definition.label} at ${unit.label}`;
      if (!unitTargetApproved(targets, clusters, unit.key, definition.target))
        return {
          ...base,
          outcome: "not-compared" as const,
          reason: "no-target",
          line: `${name} is not checked: it has no approved target.`,
        };
      if (held < span.length)
        return {
          ...base,
          outcome: "not-compared" as const,
          reason: "not-read-yet",
          line: failed
            ? `${name} not compared: the source could not be read, ${held} of ${span.length} weeks are held. Test again later.`
            : `${name} not compared yet: ${held} of ${span.length} weeks are read. Test again to read more.`,
        };
      const verdict = judgeUnit(
        unit.key,
        key,
        week,
        weeks,
        settings,
        settled,
        history,
      );
      return {
        ...base,
        outcome: verdict.outcome,
        ...(verdict.outcome === "not-compared"
          ? { reason: verdict.reason }
          : {}),
        line: verdict.line,
      };
    }),
  };
}

const unitTargetApproved = (
  targets: Item | undefined,
  clusters: Record<string, string>,
  unitKey: string,
  name: string,
) => {
  if (!targets) return false;
  const clusterKey = clusters[unitKey] ?? CLUSTERS[0]!.key;
  try {
    const target = (
      normalizeConfiguration(
        { targets },
        { page: "command-center", unitKey, clusterKey },
      ).targets as Record<
        string,
        { approval?: string; value?: unknown } | undefined
      >
    )[name];
    return target?.approval === "approved" && target.value !== null;
  } catch {
    return false;
  }
};

export async function runAlerts(
  now: Date,
  hasTime: () => boolean,
  deliver: typeof Deliver,
  load?: Load,
) {
  const result = {
    sent: 0,
    failures: 0,
    deferred: 0,
    skipped: 0,
    /** Still outside the range after an alert for the same move: no second email. */
    continuing: 0,
    noise: 0,
    notCompared: 0,
  };
  const saved = ((await setting("octaExceptions"))?.value ?? {}) as Record<
    string,
    Rule
  >;
  const rules = Object.entries(saved).filter(
    ([key, rule]) => Object.hasOwn(ALERTS, key) && rule?.on === true,
  );
  if (!rules.length) return result;
  const targets = await setting("targets");
  if (!targets) return result;
  const clusters = await clusterAssignments();
  const approved = (unitKey: string, name: string) =>
    unitTargetApproved(targets, clusters, unitKey, name);
  const settings = movementSettings(saved.movement);
  const closed = lastClosedWeek(now);
  const weekOf = (key: string) =>
    addDays(
      closed,
      ALERTS[key]!.matures ? -7 * settings.admissionMaturityWeeks : 0,
    );
  const historyOf = (week: string) =>
    Array.from({ length: settings.lookbackWeeks }, (_, i) =>
      addDays(week, -7 * (i + 1)),
    );
  /** Monday first, so a week the feed started during is out with the settling weeks. */
  const settled = (unitKey: string, week: string) => {
    const start = capturedFeedStart(unitKey);
    return (
      !start || addDays(week, -6) >= addDays(start, 7 * settings.settlingWeeks)
    );
  };

  // Hourly job: a verdict once written means no more reading for that rule, unit and week.
  const judged = new Set<string>();
  for (const week of new Set(rules.map(([key]) => weekOf(key))))
    for (const item of await queryAll(ALERTS_PK, `EVAL#${week}#`))
      judged.add(item.sk);
  const evalSk = (week: string, unitKey: string, key: string) =>
    `EVAL#${week}#${unitKey}#${key}`;
  const pending = UNITS.filter((unit) => !unit.conversionInto) // COPC conversion belongs to Banjara.
    .flatMap((unit) =>
      rules
        .filter(
          ([key]) =>
            approved(unit.key, ALERTS[key]!.target) &&
            !judged.has(evalSk(weekOf(key), unit.key, key)),
        )
        .map(([key, rule]) => ({ unit, key, rule, week: weekOf(key) })),
    );
  if (!pending.length) return result;

  const read: Load = load ?? weekRead;
  const { weeks, failed } = await weekFigures(
    [...new Set(pending.flatMap((p) => [p.week, ...historyOf(p.week)]))],
    closed,
    (week, figures) =>
      pending.some(
        (p) =>
          settled(p.unit.key, week) &&
          figures[p.unit.key]?.[ALERTS[p.key]!.metric]?.status !== "available",
      ),
    hasTime,
    read,
  );
  if (failed) result.failures++;

  const today = istDate(now);
  // Every alert of this run fell due when its week closed. Due before the newest switch-on: skipped,
  // audited, never sent. Midnight stands for that morning, so the switch-on's own day counts as before.
  const dueAt = Date.parse(`${addDays(closed, 1)}T00:00:00+05:30`);
  const since = await automaticEmailsSince();
  const startsFresh = since !== null && dueAt <= since;
  const staff = await listUsers();
  for (const { unit, key, rule, week } of pending) {
    const definition = ALERTS[key]!;
    const label = UNIT_BY_KEY.get(unit.key)!.label;
    const span = [week, ...historyOf(week)];
    if (!span.every((w) => weeks.has(w)) || !hasTime()) {
      result.deferred++;
      continue;
    }
    const verdict = judgeUnit(
      unit.key,
      key,
      week,
      weeks,
      settings,
      settled,
      historyOf(week),
    );
    let outcome: string = verdict.outcome;
    if (verdict.outcome === "noise") result.noise++;
    if (verdict.outcome === "not-compared") {
      result.notCompared++;
      outcome = verdict.reason;
    }
    if (verdict.outcome === "unusual") {
      const sk = `ALERT#${unit.key}#${key}`;
      await deps.db.transact([
        {
          table: deps.tables.config,
          item: { pk: ALERTS_PK, sk, version: 1 },
          ifNew: true,
        },
      ]);
      const item = (await deps.db.get(
        deps.tables.config,
        ALERTS_PK,
        sk,
      )) as Item;
      const occurrence = `alert#${week}`;
      if (
        item.lastUnusualWeek === addDays(week, -7) &&
        item.lastDirection === verdict.direction
      ) {
        await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              ...item,
              lastUnusualWeek: week,
              version: Number(item.version ?? 0) + 1,
            },
            ifVersion: Number(item.version ?? 0),
          },
        ]);
        result.continuing++;
        outcome = "continuing";
      } else if (startsFresh) {
        if (await skipOccurrence("scheduler", item, occurrence, dueAt, since!))
          result.skipped++;
        outcome = "skipped";
      } else {
        // One per unit, metric and week; a failed attempt is not resent.
        const delivery = await deliver(
          item,
          occurrence,
          "scheduler",
          async () => {
            const id = typeof rule.userId === "string" ? rule.userId : "";
            const recipient = staff.find(
              (u) =>
                id && u.userId === id && !u.disabled && u.role !== "doctor",
            );
            const name =
              recipient?.displayName ||
              id ||
              (typeof rule.user === "string" && rule.user) ||
              `Recipient for ${definition.label}`;
            const refuse = (reason: string) =>
              new SlmUnmapped([{ name, reason }]);
            if (!recipient) throw refuse("alert_recipient_not_found");
            const email = recipient.email;
            if (!email) throw refuse("alert_recipient_no_email");
            if (!(await authorizedRecipients(unit.key, [email])))
              throw refuse("alert_recipient_unauthorized");
            return {
              to: [email],
              fromName: "Command Center",
              subject: `CarePro alert: ${definition.label} at ${label}`,
              html: `<p>${escapeHtml(verdict.line)}</p>`,
            };
          },
          {
            lastFiredDate: today,
            lastFiredWeek: week,
            lastUnusualWeek: week,
            lastDirection: verdict.direction,
          },
        );
        if (delivery === "sent") result.sent++;
        if (delivery === "failed" || delivery === "uncertain")
          result.failures++;
        outcome = delivery;
      }
    }
    const detail = {
      unitKey: unit.key,
      rule: key,
      week,
      outcome,
      line: verdict.line,
    };
    await deps.db.transact([
      {
        table: deps.tables.config,
        item: { pk: ALERTS_PK, sk: evalSk(week, unit.key, key), ...detail },
        ifNew: true,
      },
      {
        table: deps.tables.config,
        item: {
          pk: `OCTA#AUDIT#${today}`,
          sk: `${deps.now().toISOString()}#${evalSk(week, unit.key, key)}`,
          at: deps.now().toISOString(),
          actor: "scheduler",
          action: "alert.evaluated",
          detail,
        },
        ifNew: true,
      },
    ]);
  }
  return result;
}
