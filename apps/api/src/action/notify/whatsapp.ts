/**
 * WhatsApp as a staff channel on the ledger (lane am-staff-wa, PRD phase 2: US-2.1–2.3, 2.16–2.18).
 *
 * - `messenger` is the contract's StaffMessenger: a template outside the reply window, free text inside it
 *   (US-2.2, 2.3); quiet hours queue the message for the hourly flush (US-2.17); a message WhatsApp cannot
 *   deliver goes by email (US-2.16); templates draw on today's messaging limit, where the staff share is kept
 *   from other sends (US-2.18).
 * - `notify` is the WhatsApp `Notify` for ledger notices, following each person's channel preference (US-2.1);
 *   combine it with email through `combineNotify` (notify/email.ts).
 * - `onStatus` turns Meta's late "failed" status for one of our messages into the email fallback.
 * - `guardOtherSends` wraps the platform's send path so non-staff sends stop at the staff share.
 *
 * Nothing here talks to Meta: templates go through the one send path (`waHooks.send` → sendWhatsApp, which
 * obeys `whatsappSendingOn()`), free text through an injected `sendText`. Every message has a stable key
 * (person, subject, content, IST day), claimed once, so a message is never sent twice; a queued message keeps
 * its key. Logs carry kinds, statuses and reason codes only.
 */
import { createHash } from "node:crypto";
import type {
  ChannelPreference,
  Notice,
  Notify,
  StaffMessage,
  StaffMessenger,
  StaffSendResult,
  StaffTemplate,
} from "../contracts.js";
import { istDay } from "../settings/calendar.js";
import type { SettingsReader } from "../review/settings-defs.js";
import type { Db } from "../../octa/platform/store.js";
import type {
  SendOutcome,
  SendRequest,
  TemplateVersion,
} from "../../octa/whatsapp/types.js";
import { oneLine } from "./email.js";
import { STAFF_WA_KEYS, staffNumber, staffOn } from "./staff-settings.js";
import { StaffStore, type Queued } from "./staff-store.js";
import {
  linkFor,
  noticeKindFor,
  noticeMessage,
  safeText,
  summaryOf,
} from "./staff-text.js";
// --- am-audit-rules ---
import type { LockedRecord } from "../contracts.js";
import { lockedSendEntry } from "../audit/hooks.js";
import { recordSafely } from "../audit/locked-record.js";
// --- end am-audit-rules ---

/** A person as the messenger needs them (Command Center's user record in production). */
export type StaffPerson = {
  userId: string;
  channel: ChannelPreference;
  disabled?: boolean;
};

/** A free-form message inside the reply window, with optional reply buttons. */
export type TextSend = (r: {
  userId: string;
  body: string;
  buttons?: readonly { id: string; label: string }[];
  requestKey: string;
}) => Promise<SendOutcome>;

export interface StaffWaDeps {
  db: Db;
  table: string;
  now: () => Date;
  settings: SettingsReader;
  person: (userId: string) => Promise<StaffPerson | null>;
  /** The one template send path (waHooks.send). */
  sendTemplate: (r: SendRequest) => Promise<SendOutcome>;
  /** The sendable version of a staff template; null = none approved. */
  templateFor: (t: StaffTemplate) => Promise<TemplateVersion | null>;
  sendText: TextSend;
  /** WhatsApp master switch (whatsappSendingOn); off = templates are not attempted and no budget is used. */
  sendingOn: () => Promise<boolean>;
  /** Email that ignores the channel preference: the fallback. Still obeys notify.email_enabled. */
  email: Notify;
  /** For a notice's unit and due date; absent = summary only. */
  actionFacts?: (
    actionId: string,
  ) => Promise<{ unit: string; due: string } | null>;
  // --- am-audit-rules --- every settled staff send also goes to the locked record (US-4.19)
  lockedRecord?: LockedRecord;
  // --- end am-audit-rules ---
}

/** The reason every staff template send carries (contract request: a `staff` reason kind). */
export const STAFF_SEND_REASON = {
  kind: "trigger",
  triggerId: "staff-wa",
  version: 1,
} as const;
export const STAFF_KEY_PREFIX = "staff:";

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 40);

/** The message's key: the same message to the same person on the same IST day is one message. */
export const messageKey = (m: StaffMessage, day: string) =>
  `${STAFF_KEY_PREFIX}${hash([m.toUserId, m.ref, m.template ?? null, m.params ?? [], m.text ?? null, day])}`;

/** IST quiet hours from..to (hours, 0-23); equal hours = no quiet hours. */
export function inQuietHours(now: Date, from: number, to: number): boolean {
  const h = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  if (from === to) return false;
  return from < to ? h >= from && h < to : h >= from || h < to;
}

type DeliverOpts = {
  /** false when the flush sends what quiet hours held. */
  quietCheck: boolean;
  /** An answer to the person's own reply. */
  reply?: boolean;
  /** Also email a person whose preference is "both" (the ledger's email channel already does for notices). */
  alsoEmail: boolean;
  /** The notice to email on fallback; otherwise one is made from the message. */
  fallback?: Notice;
};

export function staffWhatsApp(d: StaffWaDeps) {
  const store = new StaffStore(d.db, d.table, d.now);
  const day = () => istDay(d.now());

  const sanitize = (m: StaffMessage): StaffMessage => ({
    ...m,
    ...(m.params ? { params: m.params.map((p) => oneLine(p, 200)) } : {}),
    ...(m.text !== undefined ? { text: safeText(m.text, 4000) } : {}),
  });

  const fallbackNotice = (m: StaffMessage): Notice => ({
    kind: noticeKindFor(m),
    toUserId: m.toUserId,
    link: linkFor(m.ref),
    summary: summaryOf(m),
    ...(m.ref.kind === "action" && m.ref.id !== "-"
      ? { actionId: m.ref.id }
      : {}),
  });

  async function emailFallback(
    notice: Notice,
    reason: string,
  ): Promise<StaffSendResult> {
    if (!(await staffOn(d.settings, STAFF_WA_KEYS.emailFallback, day())))
      return { status: "failed", reason };
    const r = await d.email(notice);
    if (r.delivered.includes("email"))
      return { status: "fell_back_email", reason };
    const emailReason = r.failed.find((f) => f.channel === "email")?.reason;
    if (!emailReason) return { status: "fell_back_email", reason }; // queued for the email digest
    return emailReason === "email_switched_off" ||
      emailReason === "switched_off"
      ? { status: "held", reason: `${reason}+email_switched_off` }
      : { status: "failed", reason: `${reason}+email_${emailReason}` };
  }

  const remember = async (messageId: string, m: StaffMessage) =>
    store.recordOutbound(messageId, {
      userId: m.toUserId,
      ref: m.ref,
      kind: noticeKindFor(m),
      link: linkFor(m.ref),
      summary: summaryOf(m),
      buttons: (m.buttons ?? []).map((b) => b.id),
      at: d.now().toISOString(),
    });

  /** WhatsApp only: text inside the window, else the template; a certain non-delivery returns its reason. */
  async function viaWhatsApp(
    m: StaffMessage,
    key: string,
  ): Promise<StaffSendResult | { fallback: string }> {
    const last = await store.lastInbound(m.toUserId);
    const windowMs =
      (await staffNumber(d.settings, STAFF_WA_KEYS.windowHours, day())) *
      3_600_000;
    const open = !!last && d.now().getTime() - Date.parse(last) < windowMs;
    let textReason: string | null = null;
    if (open && m.text) {
      const out = await d.sendText({
        userId: m.toUserId,
        body: m.text,
        ...(m.buttons ? { buttons: m.buttons } : {}),
        requestKey: `${key}:t`,
      });
      if (out.status === "sent") {
        await remember(out.messageId, m);
        return { status: "sent" };
      }
      if (out.status === "uncertain")
        return { status: "failed", reason: "uncertain" };
      textReason = out.reasonCode;
    }
    if (!m.template)
      return { fallback: textReason ?? (open ? "no_text" : "outside_window") };
    if (!(await d.sendingOn())) return { fallback: "switched_off" };
    const template = await d.templateFor(m.template);
    if (!template) return { fallback: "template_not_sendable" };
    const params = m.params ?? [];
    if (params.length < template.fields.length)
      return { fallback: "template_values_missing" };
    const limit = await staffNumber(
      d.settings,
      STAFF_WA_KEYS.dailyLimit,
      day(),
    );
    const pct = await staffNumber(
      d.settings,
      STAFF_WA_KEYS.staffSharePct,
      day(),
    );
    if (
      !(await store.takeBudget("staff", limit, Math.ceil((limit * pct) / 100)))
    )
      return { fallback: "daily_limit" };
    // C3: the template's quick-reply buttons carry this message's button ids, in order, so a tap names
    // its action; without them Meta returns the button's text, which parseTap reads as a word.
    const quick = template.buttons.filter((b) => b.type === "quick_reply");
    const payloads = (m.buttons ?? []).slice(0, quick.length).map((b) => b.id);
    const out = await d.sendTemplate({
      userId: m.toUserId,
      templateId: template.templateId,
      values: Object.fromEntries(
        template.fields.map((f, i) => [f, params[i]!]),
      ),
      reason: STAFF_SEND_REASON,
      requestKey: key,
      ...(payloads.length ? { quickReplyPayloads: payloads } : {}),
    });
    if (out.status === "sent") {
      await remember(out.messageId, m);
      return { status: "sent" };
    }
    // It may have gone: never resent, never doubled by email.
    if (out.status === "uncertain")
      return { status: "failed", reason: "uncertain" };
    return { fallback: out.reasonCode };
  }

  async function deliver(
    raw: StaffMessage,
    key: string,
    o: DeliverOpts,
  ): Promise<StaffSendResult> {
    const m = sanitize(raw);
    const person = await d.person(m.toUserId);
    if (!person || person.disabled)
      return { status: "failed", reason: "no_recipient" };
    const notice = o.fallback ?? fallbackNotice(m);
    const waWanted =
      person.channel !== "email" &&
      (await staffOn(d.settings, STAFF_WA_KEYS.enabled, day()));

    if (
      waWanted &&
      o.quietCheck &&
      (await staffOn(d.settings, STAFF_WA_KEYS.quietHours, day())) &&
      !(
        o.reply &&
        (await staffOn(d.settings, STAFF_WA_KEYS.repliesInQuiet, day()))
      ) &&
      inQuietHours(
        d.now(),
        await staffNumber(d.settings, STAFF_WA_KEYS.quietFrom, day()),
        await staffNumber(d.settings, STAFF_WA_KEYS.quietTo, day()),
      )
    ) {
      const q: Queued = {
        message: m,
        alsoEmail: o.alsoEmail,
        ...(o.fallback ? { fallback: o.fallback } : {}),
      };
      await store.enqueue(key, q);
      await store.log({
        userId: m.toUserId,
        direction: "out",
        kind: notice.kind,
        ref: m.ref,
        status: "queued_quiet_hours",
      });
      return { status: "queued_quiet_hours" };
    }

    const claim = await store.claim(key);
    if (!claim.owned) return claim.result;

    let result: StaffSendResult;
    if (!waWanted)
      result = await emailFallback(
        notice,
        person.channel === "email" ? "channel_email" : "staff_wa_off",
      );
    else {
      const wa = await viaWhatsApp(m, key);
      result = "fallback" in wa ? await emailFallback(notice, wa.fallback) : wa;
      if (
        result.status === "sent" &&
        person.channel === "both" &&
        o.alsoEmail
      ) {
        const both = await d.email(notice);
        if (both.delivered.includes("email"))
          result = { status: "sent", reason: "also_email" };
      }
    }
    // Held by a switch: nothing left, so a later run may send it.
    if (result.status === "held") await store.release(key);
    else await store.settle(key, result);
    await store.log({
      userId: m.toUserId,
      direction: "out",
      kind: notice.kind,
      ref: m.ref,
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
    });
    // --- am-audit-rules --- US-4.19: a held message is not settled, so it is not recorded yet
    if (result.status !== "held")
      await recordSafely(d.lockedRecord)(
        lockedSendEntry(d.now().toISOString(), m, notice.kind, result),
      );
    // --- end am-audit-rules ---
    console.log(
      JSON.stringify({
        event: "staff_wa_send",
        kind: notice.kind,
        status: result.status,
        ...(result.reason ? { reason: result.reason } : {}),
      }),
    );
    return result;
  }

  const messenger: StaffMessenger = (m) =>
    deliver(m, messageKey(m, day()), { quietCheck: true, alsoEmail: true });

  /** The one-line answer to a person's own message. */
  const reply = (m: StaffMessage) =>
    deliver(m, messageKey(m, day()), {
      quietCheck: true,
      reply: true,
      alsoEmail: false,
    });

  /** The ledger's WhatsApp Notify: people who prefer email are left to the email channel. */
  const notify: Notify = async (notice) => {
    const person = await d.person(notice.toUserId);
    if (!person || person.disabled || person.channel === "email")
      return { delivered: [], failed: [] };
    const facts =
      notice.actionId && d.actionFacts
        ? await d.actionFacts(notice.actionId)
        : null;
    const m = noticeMessage(notice, facts);
    const r = await deliver(m, messageKey(m, day()), {
      quietCheck: true,
      alsoEmail: false,
      fallback: notice,
    });
    if (r.status === "sent") return { delivered: ["whatsapp"], failed: [] };
    if (r.status === "fell_back_email")
      return {
        delivered: ["email"],
        failed: [{ channel: "whatsapp", reason: r.reason ?? "fell_back" }],
      };
    return {
      delivered: [],
      failed: [
        {
          channel: "whatsapp",
          reason: r.reason ? `${r.status}:${r.reason}` : r.status,
        },
      ],
    };
  };

  /** The hourly job: once quiet hours are over, sends what they held, each under its own key. */
  async function flush(): Promise<{
    flushed: number;
    waiting: number;
    results: Partial<Record<StaffSendResult["status"], number>>;
  }> {
    const queued = await store.queued();
    const quiet =
      (await staffOn(d.settings, STAFF_WA_KEYS.quietHours, day())) &&
      inQuietHours(
        d.now(),
        await staffNumber(d.settings, STAFF_WA_KEYS.quietFrom, day()),
        await staffNumber(d.settings, STAFF_WA_KEYS.quietTo, day()),
      );
    if (quiet) return { flushed: 0, waiting: queued.length, results: {} };
    const results: Partial<Record<StaffSendResult["status"], number>> = {};
    let flushed = 0;
    for (const { key, queued: q } of queued) {
      const r = await deliver(q.message, key, {
        quietCheck: false,
        alsoEmail: q.alsoEmail,
        ...(q.fallback ? { fallback: q.fallback } : {}),
      });
      results[r.status] = (results[r.status] ?? 0) + 1;
      await store.dequeue(key);
      flushed++;
    }
    return { flushed, waiting: 0, results };
  }

  /** Meta's status webhook: a "failed" for one of our messages goes by email instead, once (US-2.16). */
  async function onStatus(e: {
    messageId: string;
    status: string;
    reasonCode?: string;
  }): Promise<void> {
    if (e.status !== "failed") return;
    const out = await store.outbound(e.messageId);
    if (!out) return;
    const key = `fail:${hash(e.messageId)}`;
    const claim = await store.claim(key);
    if (!claim.owned) return;
    const r = await emailFallback(
      {
        kind: out.kind as Notice["kind"],
        toUserId: out.userId,
        link: out.link,
        summary: out.summary,
        ...(out.ref.kind === "action" && out.ref.id !== "-"
          ? { actionId: out.ref.id }
          : {}),
      },
      e.reasonCode ?? "meta_failed",
    );
    if (r.status === "held") await store.release(key);
    else await store.settle(key, r);
    await store.log({
      userId: out.userId,
      direction: "out",
      kind: out.kind,
      ref: out.ref,
      status: r.status,
      reason: r.reason ?? "meta_failed",
    });
    // --- am-audit-rules --- US-4.19: the email that replaced a failed WhatsApp message
    if (r.status !== "held")
      await recordSafely(d.lockedRecord)(
        lockedSendEntry(
          d.now().toISOString(),
          { toUserId: out.userId, ref: out.ref },
          out.kind,
          r,
        ),
      );
    // --- end am-audit-rules ---
  }

  /**
   * Wraps the platform's send path: staff sends (their own key prefix) pass, every other send takes from
   * the part of today's limit outside the staff share, and stops when only the share is left (US-2.18).
   */
  function guardOtherSends(
    inner: (r: SendRequest) => Promise<SendOutcome>,
  ): (r: SendRequest) => Promise<SendOutcome> {
    const guarded = async (r: SendRequest): Promise<SendOutcome> => {
      if (r?.requestKey?.startsWith(STAFF_KEY_PREFIX)) return inner(r);
      if (!(await d.sendingOn())) return inner(r);
      const limit = await staffNumber(
        d.settings,
        STAFF_WA_KEYS.dailyLimit,
        day(),
      );
      const pct = await staffNumber(
        d.settings,
        STAFF_WA_KEYS.staffSharePct,
        day(),
      );
      if (
        !(await store.takeBudget(
          "other",
          limit,
          Math.ceil((limit * pct) / 100),
        ))
      )
        return { status: "refused", reasonCode: "staff_share_reserved" };
      return inner(r);
    };
    // Integrator: names the send path it wraps, so checks can follow the chain to sendWhatsApp.
    return Object.assign(guarded, { wraps: inner });
  }

  return {
    store,
    messenger,
    reply,
    notify,
    flush,
    onStatus,
    guardOtherSends,
  };
}

export type StaffWhatsApp = ReturnType<typeof staffWhatsApp>;
