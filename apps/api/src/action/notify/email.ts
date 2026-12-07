/**
 * Email notices for the Action MCP (lane am-review, US-1.23). Every ledger notice goes through a `Notify`;
 * this is the email one. `combineNotify` puts later channels (WhatsApp, am-staff-wa) beside it.
 *
 * What goes at once and what waits for the daily digest is a setting per notice kind (`notify.<kind>.timing`,
 * review/settings-defs.ts); so is whether a kind is emailed at all (`notify.<kind>.email`). Best practice: a new
 * action, a reminder, a verification request, an escalation, an alarm and a setting change at once; minor
 * updates, worklist and approval notices queued per person and listed in the next digest (review/digest.ts).
 *
 * Sending copies feed-alarm.ts and platform/scheduler.ts: claim the occurrence once per IST day (ifNew), send,
 * then record the outcome. A certain failure (`MailUnavailableError` before anything was written) releases the
 * claim so a later run tries again; sent and uncertain stay claimed and are never sent twice.
 *
 * No patient detail: an email carries the action's own text, its unit, status and dates, and a link. Free text
 * passes `redact`, which removes anything shaped like a phone number or a patient ID. Logs and audit entries
 * hold kinds and counts only: never addresses, titles or patient data.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  Action,
  Channel,
  ChannelPreference,
  Notice,
  NoticeKind,
  Notify,
} from "../contracts.js";
import { istDay } from "../settings/calendar.js";
import {
  REVIEW_KEYS,
  settingValue,
  type SettingsReader,
} from "../review/settings-defs.js";
import { UNIT_BY_KEY } from "../../octa/units.js";
import { MailUnavailableError, type Mail } from "../../octa/platform/smtp.js";
import { escapeHtml, type Db, type Item } from "../../octa/platform/store.js";

export const MAIL_FROM_NAME = "Command Center actions";

/** A person as email needs them. `email` null = no address on record. */
export type Recipient = {
  userId: string;
  email: string | null;
  /** Absent on the user record means email (users.ts). */
  channel: ChannelPreference;
  disabled?: boolean;
};

export type MailDeps = {
  db: Db;
  /** The table claims and the digest queue live in (the config table in production). */
  table: string;
  sendMail: (mail: Mail) => Promise<void>;
  now?: () => Date;
  /** Read for the master switch `notify.email_enabled` before every send. */
  settings: SettingsReader;
};

export type EmailNotifyDeps = MailDeps & {
  /** Versioned settings (SettingsService): timing and on/off per notice kind. */
  settings: SettingsReader;
  recipient: (userId: string) => Promise<Recipient | null>;
  /** The action a notice is about, for its dates and what is asked; absent = summary only. */
  action?: (actionId: string) => Promise<Action | null>;
  /** The address people open (store.ts resolveAppUrl); empty = no link is known. */
  appUrl: string;
};

// ---------------------------------------------------------------------------------------------
// Text: never a patient detail
// ---------------------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Free text a person typed (a title, a note) with anything shaped like a phone number or a patient ID
 * removed: digit runs of 7 or more (spaces and dashes allowed, dates kept) and letter prefixes followed by
 * 5 or more digits (UHID-like, e.g. SYN000123).
 */
export function redact(text: string): string {
  return text
    .replace(/\b[A-Za-z]{2,6}[./-]?\d{5,}\b/g, "[id removed]")
    .replace(/\+?\d[\d -]{5,}\d/g, (m) =>
      DATE.test(m.trim()) || m.replace(/\D/g, "").length < 7
        ? m
        : "[number removed]",
    );
}

/** One line, redacted, at most `max` characters: safe for a subject. */
export const oneLine = (text: string, max = 140): string => {
  const t = redact(text).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const SAFE_PATH = /^\/octa\/[A-Za-z0-9/_.~%-]*$/;
/** The full address of a workspace path, or null when no app URL is known or the path is not ours. */
export function appLink(appUrl: string, path: string): string | null {
  if (!appUrl || !SAFE_PATH.test(path)) return null;
  try {
    const u = new URL(appUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return `${u.origin}${u.pathname.replace(/\/$/, "")}${path}`;
  } catch {
    return null;
  }
}

/** An HTML link, or plain words saying where to look when no address is configured. */
export const linkHtml = (
  appUrl: string,
  path: string,
  label: string,
): string => {
  const url = appLink(appUrl, path);
  return url
    ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`
    : `${escapeHtml(label)} in Command Center at your usual address`;
};

export const unitLabel = (key: string) => UNIT_BY_KEY.get(key)?.label ?? key;

export const FOOTER =
  '<p style="color:#666">Patient details are never sent by email. Open Command Center to see more.</p>';

// ---------------------------------------------------------------------------------------------
// Send once: claim, send, record the outcome
// ---------------------------------------------------------------------------------------------

export type SendOutcome =
  /** The master switch is off: nothing claimed, nothing sent; it goes out once the switch is on. */
  | "held"
  | "sent"
  | "failed"
  | "uncertain"
  | "already_sent"
  | "already_uncertain"
  | "in_progress";

/**
 * Claim `key` (ifNew), send, then record the outcome with an audit entry. A failure that is certain
 * (the transport refused before writing) releases the claim; sent and uncertain are kept.
 */
export async function sendOnce(
  d: MailDeps,
  key: { pk: string; sk: string },
  mail: Mail,
  audit: { actor: string; action: string; detail: Record<string, unknown> },
): Promise<SendOutcome> {
  const now = (d.now ?? (() => new Date()))();
  // Integrator 2026-12-07: one master switch, off by default, checked before any claim.
  if (
    (await settingValue(d.settings, REVIEW_KEYS.emailMaster, istDay(now))) !==
    "on"
  ) {
    console.log(
      JSON.stringify({ event: "action_mail_held", action: audit.action }),
    );
    return "held";
  }
  const claim: Item = {
    ...key,
    status: "claimed",
    version: 1,
    at: now.toISOString(),
  };
  if (!(await d.db.transact([{ table: d.table, item: claim, ifNew: true }]))) {
    const prior = await d.db.get(d.table, key.pk, key.sk);
    return prior?.status === "sent"
      ? "already_sent"
      : prior?.status === "uncertain"
        ? "already_uncertain"
        : "in_progress";
  }
  let outcome: "sent" | "failed" | "uncertain";
  try {
    await d.sendMail(mail);
    outcome = "sent";
  } catch (error) {
    outcome = error instanceof MailUnavailableError ? "failed" : "uncertain";
  }
  const at = (d.now ?? (() => new Date()))().toISOString();
  await d.db.transact([
    outcome === "failed"
      ? { table: d.table, item: claim, ifVersion: 1, remove: true }
      : {
          table: d.table,
          item: { ...claim, status: outcome, version: 2, completedAt: at },
          ifVersion: 1,
        },
    {
      table: d.table,
      item: {
        pk: `OCTA#AUDIT#${istDay(now)}`,
        sk: `${at}#${randomUUID()}`,
        at,
        actor: audit.actor,
        action: audit.action,
        // Kinds and counts only: never addresses, titles or patient data.
        detail: { ...audit.detail, status: outcome },
      },
      ifNew: true,
    },
  ]);
  return outcome;
}

// ---------------------------------------------------------------------------------------------
// The notice email
// ---------------------------------------------------------------------------------------------

const STATUS_LABEL: Record<Action["status"], string> = {
  proposed: "Waiting for acceptance",
  accepted: "Accepted",
  in_progress: "In progress",
  done_claimed: "Claimed done",
  awaiting_data: "Awaiting data",
  landed: "Landed",
  slipped: "Slipped",
  closed: "Closed",
  escalated: "Escalated",
  rejected: "Rejected",
  // --- am-actions-ux ---
  cancelled: "Cancelled",
  deleted: "Withdrawn",
  // --- end am-actions-ux ---
};
export const statusLabel = (s: Action["status"]) => STATUS_LABEL[s] ?? s;

const ASK: Partial<Record<NoticeKind, string>> = {
  action_new: "Please accept, edit or reject it.",
  verify_request:
    "Please confirm it is done, or reject the claim with a reason.",
  escalation: "It has been escalated to you. Please decide the next step.",
  action_reminder: "Please open it and bring it up to date.",
  setting_changed:
    "Please review the change in Settings; you can roll it back there.", // am-admin-gaps (US-1.17)
  alarm: "Please look into it.",
};

/** The email for one notice. Pure: no lookups, so every template can be checked for patient detail. */
export function noticeMail(
  notice: Notice,
  to: string,
  appUrl: string,
  action: Action | null,
): Mail {
  const rows: [string, string][] = action
    ? [
        ["Action", redact(action.title)],
        ["Unit", unitLabel(action.unitKey)],
        ["Status", statusLabel(action.status)],
        ["Due", action.dueDate],
        ["Check", action.checkDate ?? "None set"],
        ["What is asked", redact(action.expectedResult)],
      ]
    : [];
  const table = rows.length
    ? `<table cellpadding="4">${rows
        .map(
          ([k, v]) =>
            `<tr><th align="left">${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`,
        )
        .join("")}</table>`
    : "";
  const ask = ASK[notice.kind];
  return {
    to: [to],
    subject: oneLine(notice.summary),
    html:
      `<p>${escapeHtml(oneLine(notice.summary, 400))}</p>${table}` +
      (ask ? `<p>${escapeHtml(ask)}</p>` : "") +
      `<p>${linkHtml(appUrl, notice.link, action ? "Open the action" : "Open it")}</p>${FOOTER}`,
    fromName: MAIL_FROM_NAME,
  };
}

const hash = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 16);

/** The digest queue: one partition per person, read and cleared by the digest job. */
export const digestQueuePk = (userId: string) => `ACTION#DIGESTQ#${userId}`;
export const mailClaimPk = (day: string) => `ACTION#MAIL#${day}`;

type Result = Awaited<ReturnType<Notify>>;
const failed = (
  channel: Channel,
  reason: string,
): Result["failed"][number] => ({
  channel,
  reason,
});

/** The email channel. WhatsApp-only people get no email (WhatsApp is reported not built until am-staff-wa). */
export function createEmailNotify(deps: EmailNotifyDeps): Notify {
  const now = deps.now ?? (() => new Date());
  return async (notice) => {
    const out: Result = { delivered: [], failed: [] };
    const day = istDay(now());
    const routed = notice.kind !== "digest";
    if (
      routed &&
      (await settingValue(
        deps.settings,
        REVIEW_KEYS.email(notice.kind),
        day,
      )) !== "on"
    ) {
      out.failed.push(failed("email", "switched_off"));
      return out;
    }
    const who = await deps.recipient(notice.toUserId);
    if (!who || who.disabled) {
      out.failed.push(failed("email", "no_recipient"));
      return out;
    }
    const wantsWa = who.channel === "whatsapp" || who.channel === "both";
    const wantsEmail = who.channel !== "whatsapp";
    if (wantsWa) out.failed.push(failed("whatsapp", "not_built"));
    if (!wantsEmail) return out;
    if (!who.email) {
      out.failed.push(failed("email", "no_address"));
      return out;
    }
    const at = now();
    const timing = routed
      ? await settingValue(deps.settings, REVIEW_KEYS.timing(notice.kind), day)
      : "now";
    if (timing === "digest") {
      // Waits for the digest: kept as the notice itself (summary text and link only).
      await deps.db.transact([
        {
          table: deps.table,
          item: {
            pk: digestQueuePk(who.userId),
            sk: `${at.toISOString()}#${randomUUID()}`,
            kind: notice.kind,
            summary: notice.summary,
            link: notice.link,
            ...(notice.actionId ? { actionId: notice.actionId } : {}),
            at: at.toISOString(),
          },
          ifNew: true,
        },
      ]);
      return out;
    }
    const action =
      notice.actionId && deps.action
        ? await deps.action(notice.actionId)
        : null;
    const mail = noticeMail(notice, who.email, deps.appUrl, action);
    const outcome = await sendOnce(
      deps,
      {
        pk: mailClaimPk(istDay(at)),
        sk: `${who.userId}#${notice.kind}#${notice.actionId ?? "-"}#${hash(notice.summary)}`,
      },
      mail,
      {
        actor: "system:email-notify",
        action: "notify.email",
        detail: { kind: notice.kind },
      },
    );
    console.log(
      JSON.stringify({
        event: "action_notice_email",
        kind: notice.kind,
        outcome,
      }),
    );
    if (outcome === "sent" || outcome === "already_sent")
      out.delivered.push("email");
    else
      out.failed.push(
        failed(
          "email",
          outcome === "failed"
            ? "transport_unavailable"
            : outcome === "held"
              ? "email_switched_off"
              : outcome === "in_progress"
                ? "in_progress"
                : "delivery_uncertain",
        ),
      );
    return out;
  };
}

/** Several channels as one Notify: each is called, results are merged, and one failing never stops the rest. */
export function combineNotify(...channels: Notify[]): Notify {
  return async (notice) => {
    const out: Result = { delivered: [], failed: [] };
    for (const channel of channels) {
      try {
        const r = await channel(notice);
        for (const c of r.delivered)
          if (!out.delivered.includes(c)) out.delivered.push(c);
        out.failed.push(...r.failed);
      } catch {
        out.failed.push(failed("email", "channel_error"));
      }
    }
    // A channel that delivered is not also failed (e.g. email through two paths).
    out.failed = out.failed.filter((f) => !out.delivered.includes(f.channel));
    return out;
  };
}
