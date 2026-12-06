/**
 * The escalation job (lane am-detection; US-1.9, US-1.16). Daily, acting on working days only
 * (Sunday and the calendar.holidays setting are off).
 *
 * - US-1.9: a proposal with no answer after proposal.answer_working_days reminds its owner (the Unit
 *   Head); after proposal.manager_working_days their manager is told.
 * - US-1.16: an accepted or in-progress action past its due date with no claim reminds the owner
 *   overdue.owner_days after the due date, tells the raiser after overdue.raiser_days and the raiser's
 *   manager after overdue.raiser_manager_days. A rung reached on a day the job did not run fires on the
 *   next run (it looks back jobs.catchup_days more).
 *
 * Each (action, rung) is claimed once; the reminder is written to the action's thread as a
 * `reminder_sent` event, then the notice is sent. A re-run sends nothing twice.
 */
import type { Action, ActionEvent, NoticeKind } from "../contracts.js";
import { SettingsSnapshot } from "../detection/settings-reader.js";
import {
  addDays,
  isWorkingDay,
  parseHolidays,
  workingDaysBetween,
} from "../settings/calendar.js";
import { istDay } from "../settings/calendar.js";
import { days, jobActor, log, type JobDeps } from "./common.js";

const JOB = "escalate" as const;
export const REMIND_PK = (actionId: string) => `ACTIONJOB#REMIND#${actionId}`;

export type Rung =
  | "proposal-reminder"
  | "proposal-manager"
  | "overdue-owner"
  | "overdue-raiser"
  | "overdue-raiser-manager";

export type EscalateReport = {
  day: string;
  workingDay: boolean;
  sent: { actionId: string; rung: Rung; to: string }[];
  /** Rungs that had nobody to go to, e.g. a raiser that is a job. */
  noRecipient: { actionId: string; rung: Rung }[];
};

const daysBetween = (from: string, to: string) =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );

const isSystem = (id: string | null | undefined) =>
  !id || id.startsWith("system:");

/** Claim the rung, write it to the thread, then notify. "already" when an earlier run sent it. */
async function remind(
  d: JobDeps,
  a: Action,
  rung: Rung,
  to: string,
  kind: NoticeKind,
  what: string,
): Promise<"sent" | "already" | "conflict"> {
  const at = d.now().toISOString();
  const claim = {
    pk: REMIND_PK(a.actionId),
    sk: rung,
    entity: "reminder",
    at,
    to,
  };
  if (!(await d.db.transact([{ table: d.table, item: claim, ifNew: true }])))
    return "already";
  const fresh = await d.ledger.store.get(a.actionId);
  const after = fresh && {
    ...fresh,
    version: fresh.version + 1,
    updatedAt: at,
  };
  const event: ActionEvent | null = after && {
    actionId: a.actionId,
    seq: after.version,
    kind: "reminder_sent",
    actor: jobActor(JOB),
    channel: "system",
    at,
    text: what,
    mentions: [to],
  };
  if (
    !fresh ||
    !after ||
    !event ||
    !(await d.ledger.store.commit([{ before: fresh, after, events: [event] }]))
  ) {
    // Not recorded: release the claim so the next run tries again.
    await d.db.transact([{ table: d.table, item: claim, remove: true }]);
    return "conflict";
  }
  try {
    await d.notify({
      kind,
      toUserId: to,
      link: `/octa/actions/${encodeURIComponent(a.actionId)}`,
      summary: `${what}: ${a.title}`,
      actionId: a.actionId,
    });
  } catch {
    // The reminder is recorded; a failed notice is the channel's to retry.
  }
  return "sent";
}

export async function runEscalate(d: JobDeps): Promise<EscalateReport> {
  const { today } = days(d);
  const g = new SettingsSnapshot(d.settings, null, today);
  const holidays = parseHolidays(await g.text("calendar.holidays"));
  const report: EscalateReport = {
    day: today,
    workingDay: isWorkingDay(today, holidays),
    sent: [],
    noRecipient: [],
  };
  if (!report.workingDay) {
    log(d, {
      event: "action_job_skip",
      job: JOB,
      day: today,
      reason: "not a working day",
    });
    return report;
  }
  const fire = async (
    a: Action,
    rung: Rung,
    to: string | null,
    kind: NoticeKind,
    what: string,
  ) => {
    if (isSystem(to)) {
      report.noRecipient.push({ actionId: a.actionId, rung });
      return;
    }
    const r = await remind(d, a, rung, to!, kind, what);
    if (r === "sent") report.sent.push({ actionId: a.actionId, rung, to: to! });
    if (r === "conflict")
      log(d, { event: "action_remind_retry", actionId: a.actionId, rung });
  };

  // US-1.9: unanswered proposals.
  for (const unitKey of d.unitKeys) {
    const s = new SettingsSnapshot(d.settings, unitKey, today);
    const answer = await s.num("proposal.answer_working_days");
    const manager = await s.num("proposal.manager_working_days");
    const open = await d.ledger.store.unitOpen(unitKey);
    for (const a of open.filter((x) => x.status === "proposed")) {
      const waited = workingDaysBetween(
        istDay(new Date(a.createdAt)),
        today,
        holidays,
      );
      if (waited >= answer)
        await fire(
          a,
          "proposal-reminder",
          a.ownerId,
          "action_reminder",
          `Proposal waiting ${waited} working day(s) for your answer`,
        );
      if (waited >= manager)
        await fire(
          a,
          "proposal-manager",
          await d.ledger.escalationTarget(a.ownerId),
          "escalation",
          `Proposal not answered in ${waited} working days`,
        );
    }
  }

  // US-1.16: overdue actions with no claim.
  const owner = await g.num("overdue.owner_days");
  const raiser = await g.num("overdue.raiser_days");
  const raiserManager = await g.num("overdue.raiser_manager_days");
  const back =
    Math.max(owner, raiser, raiserManager) + (await g.num("jobs.catchup_days"));
  const seen = new Set<string>();
  for (let day = addDays(today, -back); day <= today; day = addDays(day, 1)) {
    for (const a of await d.ledger.store.dueOn(day)) {
      if (
        seen.has(a.actionId) ||
        !["accepted", "in_progress"].includes(a.status)
      )
        continue;
      if (!d.unitKeys.includes(a.unitKey) || a.dueDate !== day) continue;
      seen.add(a.actionId);
      const late = daysBetween(a.dueDate, today);
      if (late >= owner)
        await fire(
          a,
          "overdue-owner",
          a.ownerId,
          "action_reminder",
          late
            ? `Overdue ${late} day(s), not claimed done`
            : "Due today, not claimed done",
        );
      if (late >= raiser)
        await fire(
          a,
          "overdue-raiser",
          a.raisedBy,
          "action_reminder",
          `Overdue ${late} day(s): an action you raised is not claimed done`,
        );
      if (late >= raiserManager)
        await fire(
          a,
          "overdue-raiser-manager",
          isSystem(a.raisedBy)
            ? null
            : await d.ledger.escalationTarget(a.raisedBy),
          "escalation",
          `Overdue ${late} day(s): an action raised by ${a.raisedBy} is not claimed done`,
        );
    }
  }
  log(d, {
    event: "action_escalate",
    day: today,
    sent: report.sent.length,
    noRecipient: report.noRecipient.length,
  });
  return report;
}
