/**
 * The verification job (lane am-detection; US-1.12, US-1.13). Daily, after the feed check.
 *
 * A data-linked action that is claimed done (or already awaiting data) and whose check date has arrived
 * is measured on its own cohort: the days from when it was raised to its check date, read only when the
 * unit's data day (yesterday, IST) is actionable. The measure reaches its target: landed; it does not:
 * slipped (a second slip escalates in the ledger). A conversion measure whose window
 * (verification.window_days after the cohort's last day) has not passed is recorded once as
 * awaiting_data, with measured null and the leading indicators in the reason; it is measured on the
 * first actionable day after the window matures.
 */
import type { Action } from "../contracts.js";
import {
  measureById,
  measureValue,
  sumRows,
  type CountRow,
  type Measure,
} from "../detection/measures.js";
import { SettingsSnapshot } from "../detection/settings-reader.js";
import { addDays, istDay } from "../settings/calendar.js";
import { days, gate, jobActor, log, type JobDeps } from "./common.js";

const JOB = "verify" as const;
const VERIFIABLE = ["done_claimed", "awaiting_data"] as const;

export type VerifyOutcome = {
  actionId: string;
  outcome: "landed" | "slipped" | "awaiting_data" | "waiting" | "skipped";
  measured?: number | null;
  reason?: string;
};
export type VerifyReport = { day: string; results: VerifyOutcome[] };

/** Rows that belong to the action's target (unit, specialty or department, doctor). null = not measurable. */
function targetRows(a: Action, rows: readonly CountRow[]): CountRow[] | null {
  const mine = rows.filter((r) => r.unitKey === a.unitKey);
  const k = a.target.key.trim().toLowerCase();
  switch (a.target.kind) {
    case "unit":
      return mine;
    case "specialty":
    case "department":
      return mine.filter((r) => r.department.trim().toLowerCase() === k);
    case "doctor":
      return mine.filter((r) => r.doctor.trim().toLowerCase() === k);
    default:
      return null;
  }
}

const meets = (m: Measure, value: number, target: number) =>
  m.direction === "up" ? value >= target : value <= target;

export async function runVerify(d: JobDeps): Promise<VerifyReport> {
  const { today, dataDay } = days(d);
  const g = new SettingsSnapshot(d.settings, null, today);
  const windowDays = await g.num("verification.window_days");
  const back = windowDays + (await g.num("jobs.catchup_days"));
  const report: VerifyReport = { day: dataDay, results: [] };
  const skip = (a: Action, reason: string) => {
    report.results.push({ actionId: a.actionId, outcome: "skipped", reason });
    log(d, { event: "action_verify_skip", actionId: a.actionId, reason });
  };

  const due = new Map<string, Action>();
  for (let day = addDays(today, -back); day <= today; day = addDays(day, 1))
    for (const a of await d.ledger.store.dueForCheck(day))
      if (
        a.verification === "data" &&
        a.metric &&
        a.checkDate &&
        a.checkDate <= today &&
        (VERIFIABLE as readonly string[]).includes(a.status) &&
        d.unitKeys.includes(a.unitKey)
      )
        due.set(a.actionId, a);

  const actionable = new Map<string, boolean>();
  for (const a of [...due.values()].sort((x, y) =>
    x.actionId.localeCompare(y.actionId),
  )) {
    if (!actionable.has(a.unitKey))
      actionable.set(a.unitKey, await gate(d, JOB, a.unitKey, dataDay));
    if (!actionable.get(a.unitKey)) {
      report.results.push({
        actionId: a.actionId,
        outcome: "skipped",
        reason: "data day not actionable",
      });
      continue;
    }
    const m = measureById(a.metric!.measure);
    if (!m) {
      skip(a, "measure_unknown");
      continue;
    }
    if (a.metric!.target === null) {
      skip(a, "no_target");
      continue;
    }
    const from = istDay(new Date(a.createdAt));
    const to = a.checkDate! < dataDay ? a.checkDate! : dataDay;
    if (to < from) {
      skip(a, "cohort_empty");
      continue;
    }
    let rows: CountRow[] | null;
    try {
      rows = targetRows(
        a,
        await d.source.counts({ unitKeys: [a.unitKey], from, to }),
      );
    } catch {
      skip(a, "counts_unreadable");
      continue;
    }
    if (!rows) {
      skip(a, "target_kind_not_measurable");
      continue;
    }
    const t = sumRows(rows);
    const v = measureValue(m, t);
    const maturesOn = addDays(to, windowDays);
    const mature = !m.matures || dataDay >= maturesOn;

    if (!mature || v.value === null) {
      // US-1.13: report awaiting data once, with the leading indicators in place of the metric.
      if (a.status === "awaiting_data") {
        report.results.push({ actionId: a.actionId, outcome: "waiting" });
        continue;
      }
      const lead = m.leading ? measureById(m.leading) : undefined;
      const lv = lead ? measureValue(lead, t) : null;
      const reason = !mature
        ? [
            `${m.label} for ${from} to ${to} is final once its ${windowDays}-day window matures on ${maturesOn}.`,
            lead && lv
              ? lv.value === null
                ? `Leading indicator ${lead.label}: not available (${lv.reason}).`
                : `Leading indicator ${lead.label}: ${lv.value}% (${lv.numerator} of ${lv.denominator}).`
              : "",
            v.value === null
              ? ""
              : `${m.label} so far: ${v.value}% (not final).`,
          ]
            .filter(Boolean)
            .join(" ")
        : `${m.label} for ${from} to ${to} is not available: ${(v as { reason: string }).reason}.`;
      const r = await d.ledger.recordVerification(jobActor(JOB), a.actionId, {
        status: "awaiting_data",
        measured: null,
        reason,
      });
      report.results.push(
        r.ok
          ? {
              actionId: a.actionId,
              outcome: "awaiting_data",
              measured: null,
              reason,
            }
          : { actionId: a.actionId, outcome: "skipped", reason: r.code },
      );
      continue;
    }

    const status = meets(m, v.value, a.metric!.target) ? "landed" : "slipped";
    const reason = `${m.label} for ${from} to ${to}: ${v.value}% (${v.numerator} of ${v.denominator}) against a target of ${a.metric!.target}% from a baseline of ${a.metric!.baseline ?? "not recorded"}%.`;
    const r = await d.ledger.recordVerification(jobActor(JOB), a.actionId, {
      status,
      measured: v.value,
      reason,
    });
    report.results.push(
      r.ok
        ? { actionId: a.actionId, outcome: status, measured: v.value, reason }
        : { actionId: a.actionId, outcome: "skipped", reason: r.code },
    );
  }
  log(d, {
    event: "action_verify",
    day: dataDay,
    landed: report.results.filter((r) => r.outcome === "landed").length,
    slipped: report.results.filter((r) => r.outcome === "slipped").length,
    awaiting: report.results.filter((r) => r.outcome === "awaiting_data")
      .length,
  });
  return report;
}
