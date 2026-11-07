import type { DataFilter, MetricsUnit } from "../data/engine.js";
import { CLUSTERS, UNITS, UNIT_BY_KEY } from "../units.js";
import { normalizeConfiguration } from "./configuration.js";
import { SlmUnmapped } from "./mail-config.js";
import type { deliver as Deliver } from "./scheduler.js";
import {
  automaticEmailsSince,
  deps,
  escapeHtml,
  istDate,
  skipOccurrence,
  type Item,
} from "./store.js";
import {
  authorizedRecipients,
  clusterAssignments,
  listUsers,
} from "./users.js";

/**
 * Settings alert rules fired from the scheduler (PRD Settings: "alerts fire on
 * unusual movement in either direction", D-38; "not configured: no alerts fire").
 * The rule is the one the Settings Test button shows: the admin's direction and
 * threshold against month to date.
 *
 * A rule fires only for a metric with an Admin-approved target for that unit, so the
 * launch set is Compliance, Advised and Advised to IP. Rules on any other metric stay
 * silent. Aggregates only: no patient data reaches these emails.
 */
const ALERTS: Record<
  string,
  { label: string; target: string; metric: string }
> = {
  compliance: {
    label: "Compliance %",
    target: "COMPLIANCE_TARGET",
    metric: "U4",
  },
  ipadvised: { label: "Advised %", target: "ADVISED_TARGET", metric: "U5" },
  advip: {
    label: "Advised to IP %",
    target: "ADVISED_TO_IP_TARGET",
    metric: "U1",
  },
};
type Rule = {
  dir?: unknown;
  thr?: unknown;
  /** Staff ID. Never a display name: a wrong match would mail the wrong person. */
  userId?: unknown;
  /** Rules saved before staff IDs: named in the failure, never matched. */
  user?: unknown;
  on?: unknown;
};
export const ALERTS_PK = "OCTA#ALERTS";

export const alertFires = (
  rule: { dir?: unknown; thr?: unknown },
  value: unknown,
): boolean | null =>
  typeof value !== "number" ||
  !Number.isFinite(value) ||
  typeof rule.thr !== "number" ||
  !Number.isFinite(rule.thr)
    ? null
    : rule.dir === "above"
      ? value > rule.thr
      : value < rule.thr;

const setting = async (key: string) =>
  deps.db.get(deps.tables.config, `OCTA#SETTING#${key}`, "CURRENT");

export async function runAlerts(
  now: Date,
  hasTime: () => boolean,
  deliver: typeof Deliver,
  load?: (filter: DataFilter) => Promise<{ units: MetricsUnit[] }>,
) {
  const result = { sent: 0, failures: 0, deferred: 0, skipped: 0 };
  const rules = Object.entries(
    ((await setting("octaExceptions"))?.value ?? {}) as Record<string, Rule>,
  ).filter(
    ([key, rule]) =>
      Object.hasOwn(ALERTS, key) &&
      rule?.on === true &&
      typeof rule.thr === "number",
  );
  if (!rules.length) return result;
  const targets = await setting("targets");
  if (!targets) return result;
  const clusters = await clusterAssignments();
  const approved = (unitKey: string, name: string) => {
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
  const today = istDate(now);
  // An alert is one per IST day, and today's began before a switch-on made today: it starts tomorrow.
  const since = await automaticEmailsSince();
  const switchedOnToday = since !== null && istDate(new Date(since)) === today;
  const dayStart = Date.parse(`${today}T00:00:00+05:30`);
  const staff = await listUsers();
  const read =
    load ??
    ((await import("../data/engine.js")).loadMetrics.bind(null) as NonNullable<
      typeof load
    >);
  for (const unit of UNITS) {
    // COPC conversion belongs to Banjara.
    if (unit.conversionInto) continue;
    const due = rules.filter(([key]) =>
      approved(unit.key, ALERTS[key]!.target),
    );
    if (!due.length) continue;
    if (!hasTime()) {
      result.deferred++;
      continue;
    }
    const child = UNITS.find((u) => u.conversionInto === unit.key);
    let metrics: MetricsUnit["metrics"];
    try {
      const loaded = await read({
        from: today.slice(0, 8) + "01",
        to: today,
        unitKeys: child ? [unit.key, child.key] : [unit.key],
        payor: "All",
        casemix: "All",
        base: "advised",
      });
      metrics = loaded.units.find((u) => u.key === unit.key)!.metrics;
    } catch {
      result.failures++;
      continue;
    }
    for (const [key, rule] of due) {
      const definition = ALERTS[key]!;
      const value = metrics[definition.metric]?.value;
      // A missing input never fires.
      if (alertFires(rule, value) !== true) continue;
      if (!hasTime()) {
        result.deferred++;
        continue;
      }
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
      if (switchedOnToday) {
        if (
          await skipOccurrence(
            "scheduler",
            item,
            `alert#${today}`,
            dayStart,
            since!,
          )
        )
          result.skipped++;
        continue;
      }
      // One per unit, metric and IST day; a failed attempt is not resent.
      const outcome = await deliver(
        item,
        `alert#${today}`,
        "scheduler",
        async () => {
          const id = typeof rule.userId === "string" ? rule.userId : "";
          const recipient = staff.find(
            (u) => id && u.userId === id && !u.disabled && u.role !== "doctor",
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
          const label = UNIT_BY_KEY.get(unit.key)!.label;
          const line = `${definition.label} at ${label} is ${(value as number).toFixed(1)}%, ${rule.dir === "above" ? "above" : "below"} the alert threshold of ${rule.thr}%, month to date as on ${today}.`;
          return {
            to: [email],
            fromName: "Command Center",
            subject: `OCTA alert: ${definition.label} at ${label}`,
            html: `<p>${escapeHtml(line)}</p>`,
          };
        },
        { lastFiredDate: today },
      );
      if (outcome === "sent") result.sent++;
      if (outcome === "failed" || outcome === "uncertain") result.failures++;
    }
  }
  return result;
}
