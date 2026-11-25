import { UNIT_BY_KEY } from "../units.js";
import {
  assertDepartmentsMapped,
  configuredTemplate,
  DRAFT_TEMPLATES,
  fillTemplate,
  SlmUnmapped,
  type MissingRecipient,
} from "./mail-config.js";
import { MailUnavailableError, type MailAttachment } from "./smtp.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  automaticEmailsSince,
  deps,
  emailLink,
  escapeHtml,
  istDate,
  istParts,
  skipOccurrence,
  skippedItemWrites,
  type Item,
} from "./store.js";
import {
  authorizedRecipients,
  listUsers,
  OctaUserSchema,
  type OctaUser,
  userSk,
  userUnits,
  USERS_PK,
} from "./users.js";

const DAY = 86_400_000;
export const REPORTS_PK = "OCTA#REPORTS";
export const FOLLOWUPS_PK = "OCTA#FOLLOWUPS";

export const ScheduleSchema = z
  .object({
    cadence: z.enum(["daily", "weekly", "monthly"]),
    /** 0 = Sunday (IST). Required for weekly. */
    weekday: z.number().int().min(0).max(6).optional(),
    /** Day of the month (IST), 1-28 so every month has it. Required for monthly. */
    dayOfMonth: z.number().int().min(1).max(28).optional(),
    /** IST hour at/after which the report is sent. */
    hour: z.number().int().min(0).max(23).default(8),
    recipients: z.array(z.string().email().max(254)).min(1).max(50),
  })
  .strict()
  .refine((s) => s.cadence !== "weekly" || s.weekday !== undefined, {
    message: "weekday required",
  })
  .refine((s) => s.cadence !== "monthly" || s.dayOfMonth !== undefined, {
    message: "dayOfMonth required",
  });

export type Report = {
  id: string;
  ownerUserId: string;
  name: string;
  unitKey: string;
  shared: boolean;
  definition: unknown;
  schedule?: z.infer<typeof ScheduleSchema>;
  lastSentDate?: string;
};
export type FollowUp = {
  id: string;
  requesterUserId: string;
  page?: string;
  deliveryStatus: "pending" | "sent" | "failed" | "uncertain";
  requesterEmail: string;
  to: string[];
  slmHeadEmails: string[];
  unitKey: string;
  subject: string;
  /** Departments and lead count for the nudge wording. Never rows or identifiers. */
  departments?: string[];
  count?: number;
  /** The list it was sent from (filters only) and one-way keys of its leads (actions.ts leadKey). */
  selection?: { kind: string; filters: Record<string, unknown> };
  leadKeys?: string[];
  /** Closed without a nudge because none of its leads was still open. */
  closedReason?: "leads_closed";
  createdAt: string;
  nudgedAt?: string;
  escalatedAt?: string;
  /** Came due before automatic emails were switched on, so never sent. */
  nudgeSkippedAt?: string;
  escalationSkippedAt?: string;
  closedAt?: string;
};

/** Re-queries the saved report scope; an invalid definition fails closed, with no fabricated data. */
export const reportRenderer: {
  render: (
    report: Report,
    context?: { owner: OctaUser },
  ) => Promise<{ html: string; attachments?: MailAttachment[] }>;
} = {
  // Loaded lazily: the renderer reaches platform-routes, which needs this module's schema first.
  render: async (report, context) =>
    (await import("./report-render.js")).renderReport(report, context),
};

/**
 * The go-live switch for every email nobody presses Send on: scheduled reports, nudges, the SLM Head
 * copy, alerts, target-change notices and failure notices. Admin-only, audited through the settings
 * route. Off until saved on; a missing or malformed value is off.
 */
export const automaticEmailsOn = async (): Promise<boolean> => {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#automaticEmails",
    "CURRENT",
  );
  return (item?.value as { enabled?: unknown } | undefined)?.enabled === true;
};

/** Durable occurrence claims are separate from success markers and survive report edits.
 * ponytail: uncertain/failed occurrences require operator reconciliation, never automatic resend.
 */
export async function deliver(
  item: Item,
  occurrence: string,
  actor: string,
  prepare: () => Promise<Parameters<typeof deps.sendMail>[0]>,
  patch: Record<string, unknown>,
): Promise<"sent" | "failed" | "uncertain" | "skipped"> {
  const version = Number(item.version ?? 0);
  const attempt: Item = {
    pk: `OCTA#SCHEDULE#${item.pk}#${item.sk}`,
    sk: occurrence,
    status: "claimed",
    version: 1,
    at: deps.now().toISOString(),
  };
  const auditPut = (
    action: string,
    status: string,
    missing?: MissingRecipient[],
  ) => ({
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istParts(deps.now()).date}`,
      sk: `${deps.now().toISOString()}#${randomUUID()}`,
      at: deps.now().toISOString(),
      actor,
      action,
      detail: {
        itemPk: item.pk,
        itemSk: item.sk,
        occurrence,
        status,
        ...(missing ? { missing } : {}),
      },
    },
    ifNew: true,
  });
  const claimed = { ...item, version: version + 1 };
  if (
    !(await deps.db.transact([
      { table: deps.tables.config, item: claimed, ifVersion: version },
      { table: deps.tables.config, item: attempt, ifNew: true },
      auditPut("scheduler.attempt", "claimed"),
    ]))
  )
    return "skipped";
  let sending = false;
  try {
    const mail = await prepare();
    const current = await deps.db.get(deps.tables.config, item.pk, item.sk);
    if (current?.version !== version + 1)
      throw new Error("scheduled item changed before delivery");
    sending = true;
    await deps.sendMail(mail);
    if (
      !(await deps.db.transact([
        {
          table: deps.tables.config,
          item: { ...claimed, ...patch, version: version + 2 },
          ifVersion: version + 1,
        },
        {
          table: deps.tables.config,
          item: {
            ...attempt,
            status: "sent",
            version: 2,
            completedAt: deps.now().toISOString(),
          },
          ifVersion: 1,
        },
        auditPut("scheduler.outcome", "sent"),
      ]))
    )
      throw new Error("delivery finalization conflict");
    return "sent";
  } catch (error) {
    const status =
      sending && !(error instanceof MailUnavailableError)
        ? "uncertain"
        : "failed";
    // If persistence itself fails, the durable claimed record still prevents a duplicate send.
    if (
      !(await deps.db.transact([
        {
          table: deps.tables.config,
          item: {
            ...attempt,
            status,
            version: 2,
            completedAt: deps.now().toISOString(),
          },
          ifVersion: 1,
        },
        auditPut(
          "scheduler.outcome",
          status,
          error instanceof SlmUnmapped ? error.missing : undefined,
        ),
      ]))
    )
      throw new Error("delivery outcome requires reconciliation", {
        cause: error,
      });
    return status;
  }
}

export function reportDue(r: Report, now: Date): boolean {
  if (!r.schedule) return false;
  const t = istParts(now);
  return (
    r.lastSentDate !== t.date &&
    t.hour >= r.schedule.hour &&
    (r.schedule.cadence === "daily" ||
      (r.schedule.cadence === "weekly" && r.schedule.weekday === t.weekday) ||
      (r.schedule.cadence === "monthly" && r.schedule.dayOfMonth === t.day))
  );
}

/** This report's slot today, in IST. Only meaningful when reportDue says today is its day. */
const reportSlot = (r: Report, now: Date) =>
  Date.parse(
    `${istParts(now).date}T${String(r.schedule!.hour).padStart(2, "0")}:00:00+05:30`,
  );

async function activeOwner(userId: string, unitKey: string) {
  const record = await deps.db.get(
    deps.tables.config,
    USERS_PK,
    userSk(userId),
  );
  const parsed = OctaUserSchema.safeParse(record?.user);
  if (
    !parsed.success ||
    parsed.data.disabled ||
    parsed.data.role === "doctor" ||
    !(await userUnits(parsed.data)).includes(unitKey)
  )
    throw new Error("scheduled owner unauthorized");
  return parsed.data;
}

async function* allItems(pk: string, prefix: string) {
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.tables.config, pk, {
      prefix,
      ...(cursor ? { cursor } : {}),
    });
    yield* page.items;
    cursor = page.cursor;
  } while (cursor);
}

/** Spec section G: "User notified it could not be sent". Never carries report data. */
async function notifyReportFailure(
  r: Report,
  outcome: "failed" | "uncertain",
  occurrence: string,
) {
  try {
    const owner = await activeOwner(r.ownerUserId, r.unitKey);
    if (!owner.email) return;
    const uncertain = outcome === "uncertain";
    const noted = (status: string) =>
      deps.db.transact([
        {
          table: deps.tables.config,
          item: {
            pk: `OCTA#AUDIT#${istParts(deps.now()).date}`,
            sk: `${deps.now().toISOString()}#${randomUUID()}`,
            at: deps.now().toISOString(),
            actor: r.ownerUserId,
            action: "scheduler.failure_notice",
            detail: { reportId: r.id, occurrence, outcome, status },
          },
          ifNew: true,
        },
      ]);
    await noted("attempt");
    await deps.sendMail({
      to: [owner.email],
      fromName: "Command Center",
      subject: `Scheduled report ${uncertain ? "could not be confirmed" : "could not be sent"}: ${r.name}`,
      html: uncertain
        ? `<p>Your scheduled report <b>${escapeHtml(r.name)}</b> may not have reached its recipients on ${escapeHtml(occurrence)}. It will not be resent automatically.</p>`
        : `<p>Your scheduled report <b>${escapeHtml(r.name)}</b> could not be sent on ${escapeHtml(occurrence)}. It will run again at its next scheduled time.</p>`,
    });
    await noted("sent");
  } catch {
    /* The durable occurrence and audit records remain the source of truth. */
  }
}

export async function runScheduledWork(
  now: Date = deps.now(),
  hasTime: () => boolean = () => true,
) {
  const result = {
    reports: 0,
    nudges: 0,
    escalations: 0,
    failures: 0,
    deferred: 0,
    alerts: 0,
    /** Due before the newest switch-on: audited, never sent. */
    skipped: 0,
    /** The go-live switch is off: nothing claimed, so work stays due until it is on. */
    switchedOff: false,
  };
  if (!(await automaticEmailsOn())) return { ...result, switchedOff: true };
  const since = await automaticEmailsSince();
  const beforeSwitchOn = (dueAt: number) => since !== null && dueAt < since;
  const count = (
    outcome: "sent" | "failed" | "uncertain" | "skipped",
    kind: "reports" | "nudges" | "escalations",
  ) => {
    if (outcome === "sent") result[kind]++;
    if (outcome === "failed" || outcome === "uncertain") result.failures++;
  };
  for await (const item of allItems(REPORTS_PK, "REPORT#")) {
    if (item.deletedAt) continue;
    const r = item.report as Report;
    if (!reportDue(r, now)) continue;
    // Today's slot passed before the switch-on: this report resumes at its next normal slot.
    if (beforeSwitchOn(reportSlot(r, now))) {
      if (
        await skipOccurrence(
          r.ownerUserId,
          item,
          `report#${istParts(now).date}`,
          reportSlot(r, now),
          since!,
        )
      )
        result.skipped++;
      continue;
    }
    // Unclaimed work stays due, so the next run picks it up.
    if (!hasTime()) {
      result.deferred++;
      continue;
    }
    const occurrence = istParts(now).date;
    const outcome = await deliver(
      item,
      `report#${occurrence}`,
      r.ownerUserId,
      async () => {
        const owner = await activeOwner(r.ownerUserId, r.unitKey);
        if (owner.pages && !owner.pages.includes("reports"))
          throw new Error("report page unauthorized");
        const schedule = ScheduleSchema.parse(r.schedule);
        if (!(await authorizedRecipients(r.unitKey, schedule.recipients)))
          throw new Error("scheduled recipients unauthorized");
        const body = await reportRenderer.render(r, { owner });
        return {
          to: r.schedule!.recipients,
          fromName: `${owner.displayName} via Command Center`,
          ...(owner.email ? { replyTo: owner.email } : {}),
          subject: `CarePro report: ${r.name}`,
          html: body.html,
          ...(body.attachments ? { attachments: body.attachments } : {}),
        };
      },
      { report: { ...r, lastSentDate: occurrence } },
    );
    count(outcome, "reports");
    if (outcome === "failed" || outcome === "uncertain")
      await notifyReportFailure(r, outcome, occurrence);
  }
  for await (const listed of allItems(FOLLOWUPS_PK, "FU#")) {
    let item = listed;
    let f = item.followup as FollowUp;
    if (f.closedAt || f.deliveryStatus !== "sent") continue;
    const age = now.getTime() - Date.parse(f.createdAt);
    const skips: { occurrence: string; dueAt: number }[] = [];
    const nudgeDue = Date.parse(f.createdAt) + 2 * DAY;
    const escalationDue = Date.parse(f.createdAt) + 4 * DAY;
    const patch: Partial<FollowUp> = {};
    if (
      age >= 2 * DAY &&
      !f.nudgedAt &&
      !f.escalatedAt &&
      !f.nudgeSkippedAt &&
      beforeSwitchOn(nudgeDue)
    ) {
      skips.push({ occurrence: "nudge", dueAt: nudgeDue });
      patch.nudgeSkippedAt = now.toISOString();
    }
    if (
      age >= 4 * DAY &&
      !f.escalatedAt &&
      !f.escalationSkippedAt &&
      beforeSwitchOn(escalationDue)
    ) {
      skips.push({ occurrence: "escalation", dueAt: escalationDue });
      patch.escalationSkippedAt = now.toISOString();
    }
    if (skips.length) {
      const next = { ...f, ...patch };
      const writes = skippedItemWrites(
        f.requesterUserId,
        item,
        { followup: next },
        skips,
        since!,
      );
      // A conflict leaves it for the next run, which decides the same way.
      if (!(await deps.db.transact(writes))) continue;
      result.skipped += skips.length;
      item = writes[0]!.item;
      f = next;
    }
    const escalation =
      age >= 4 * DAY && !f.escalatedAt && !f.escalationSkippedAt;
    if (
      !escalation &&
      !(
        age >= 2 * DAY &&
        !f.nudgedAt &&
        !f.escalatedAt &&
        !f.nudgeSkippedAt &&
        !f.escalationSkippedAt
      )
    )
      continue;
    if (!hasTime()) {
      result.deferred++;
      continue;
    }
    const at = now.toISOString();
    // Spec: no nudge for a follow-up whose leads have all converted or been lost since. A failed
    // read nudges as before; an old follow-up without keys cannot be checked, so it nudges too.
    if (f.selection && f.leadKeys?.length) {
      // Through platform-routes first, as the API loads them: actions.ts sits in an import cycle
      // with report-render.ts that only resolves in that order.
      await import("../platform-routes.js");
      const { stillOpen } = await import("./actions.js");
      const open = await stillOpen({
        unitKey: f.unitKey,
        selection: f.selection,
        recipient: f.to[0] ?? "",
        leadKeys: f.leadKeys,
      });
      if (open === 0) {
        await deps.db.transact([
          {
            table: deps.tables.config,
            item: {
              ...item,
              followup: { ...f, closedAt: at, closedReason: "leads_closed" },
              version: (item.version as number) + 1,
            },
            ifVersion: item.version as number,
          },
        ]);
        result.skipped++;
        continue;
      }
    }
    count(
      await deliver(
        item,
        escalation ? "escalation" : "nudge",
        f.requesterUserId,
        async () => {
          const owner = await activeOwner(f.requesterUserId, f.unitKey);
          if (
            owner.pages &&
            !owner.pages.some((page) => page === (f.page ?? "pipeline"))
          )
            throw new Error("follow-up page unauthorized");
          if (!owner.email) throw new Error("requester email unavailable");
          await assertDepartmentsMapped(f.unitKey, f.departments ?? []);
          const heads: string[] = [];
          if (escalation) {
            for (const u of await listUsers()) {
              if (
                u.role === "slm-head" &&
                !u.disabled &&
                u.email &&
                (await userUnits(u)).includes(f.unitKey)
              )
                heads.push(u.email.toLowerCase());
            }
          }
          const cc = escalation
            ? f.slmHeadEmails.length
              ? f.slmHeadEmails.map((e) => e.toLowerCase())
              : heads
            : [];
          if (escalation && (!cc.length || cc.some((e) => !heads.includes(e))))
            throw new Error("SLM head unavailable or unauthorized");
          if (
            !(await authorizedRecipients(f.unitKey, [
              owner.email,
              ...f.to,
              ...cc,
            ]))
          )
            throw new Error("follow-up recipients unauthorized");
          const template =
            (await configuredTemplate("nudge")) ?? DRAFT_TEMPLATES.nudge;
          const tokens = {
            days: escalation ? "4" : "2",
            unit: UNIT_BY_KEY.get(f.unitKey)?.label ?? f.unitKey,
            department: (f.departments ?? []).join(", "),
            date: istDate(new Date(f.createdAt)),
            sender: owner.displayName,
            count: f.count === undefined ? "the selected" : String(f.count),
            link: emailLink(),
          };
          // The stored request subject was free text, so it never goes into a nudge.
          return {
            to: [owner.email],
            fromName: `${owner.displayName} via Command Center`,
            replyTo: owner.email,
            cc,
            subject: fillTemplate(template.subject, tokens),
            html: `<p>${escapeHtml(fillTemplate(template.body, tokens)).replace(/\n/g, "<br>")}</p>`,
          };
        },
        {
          followup: {
            ...f,
            ...(escalation
              ? { escalatedAt: at, nudgedAt: f.nudgedAt ?? at }
              : { nudgedAt: at }),
          },
        },
      ),
      escalation ? "escalations" : "nudges",
    );
  }
  const { runAlerts } = await import("./alerts.js");
  const alerts = await runAlerts(now, hasTime, deliver);
  result.alerts = alerts.sent;
  result.skipped += alerts.skipped;
  result.failures += alerts.failures;
  result.deferred += alerts.deferred;
  return result;
}

export function isScheduledEvent(event: unknown): boolean {
  const e = event as {
    source?: unknown;
    "detail-type"?: unknown;
    octaScheduled?: unknown;
  } | null;
  return (
    !!e &&
    ((e.source === "aws.events" && e["detail-type"] === "Scheduled Event") ||
      e.octaScheduled === true)
  );
}

export type LambdaClock = { getRemainingTimeInMillis(): number };
// Enough for one report's source read, workbook and send before Lambda ends.
const MIN_TIME_FOR_ITEM_MS = 30000;

export async function handleScheduledEvent(
  event: unknown,
  context?: LambdaClock,
) {
  const time = (event as { time?: unknown })?.time;
  const now =
    typeof time === "string" && !Number.isNaN(Date.parse(time))
      ? new Date(time)
      : deps.now();
  const result = await runScheduledWork(
    now,
    context
      ? () => context.getRemainingTimeInMillis() > MIN_TIME_FOR_ITEM_MS
      : undefined,
  );
  console.log(
    JSON.stringify({
      event: "octa_scheduled_work",
      at: now.toISOString(),
      ...result,
    }),
  );
  return result;
}
