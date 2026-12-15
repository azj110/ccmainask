/**
 * Staff replies on WhatsApp (lane am-staff-wa: US-2.7, 2.8, 2.14, 2.15, 2.20; Flows 2.2 and 2.4).
 *
 * Meta's webhook hands every inbound message from a known staff number here (webhook.ts `staffHooks`). It is
 * handled once per Meta message id and opens the person's reply window. Then, in this order:
 * 1. a button tap (Accept, Discuss, Confirm, Reject) acts on its action;
 * 2. an answer to the one question the server asked (which action, the reason, why a lead was lost);
 * 3. a reply to one of our messages goes to what that message was about;
 * 4. a lead number and a code updates that worklist item through am-worklist's `WorklistReplySink`;
 * 5. free text goes to the person's one recent action, or the server asks which of two;
 * 6. anything else is asked about once, and the text is kept in the staff message log either way.
 *
 * Action changes run through the website's own handlers (previewTransition then confirm) with channel
 * "whatsapp" and an idempotency key from the Meta message id, so the thread shows the author and the channel
 * (US-2.20) and a retried webhook never writes twice. Text people type is redacted before it is stored.
 */
import { createHash } from "node:crypto";
import type {
  OpenWorklistItems,
  Principal,
  WorklistItem,
  WorklistReplyCode,
  WorklistReplySink,
} from "../contracts.js";
import { WORKLIST_REPLY_CODES } from "../contracts.js";
import { addDays, isDay, istDay } from "../settings/calendar.js";
import type { SettingsReader } from "../review/settings-defs.js";
import type { ToolsDeps } from "../tools/deps.js";
import { nameOf } from "../tools/reads.js";
import {
  confirm,
  previewTransition,
  type TransitionOp,
  type WriteOut,
} from "../tools/writes.js";
import { isOpen } from "../ledger/keys.js";
import { STAFF_WA_KEYS, staffNumber, staffSetting } from "./staff-settings.js";
import type { Ask } from "./staff-store.js";
import { BUTTONS, safeText, TEXT, type ButtonOp } from "./staff-text.js";
import type { StaffWhatsApp } from "./whatsapp.js";
// --- am-wa-push --- the list after a tap on the daily template (or "list"), and typed button words
import { listText, replyHint, SHOW_LIST } from "../worklist/messages.js";
// --- end am-wa-push ---

/** One inbound message as the webhook passes it: no number beyond the sender's, which is resolved and dropped. */
export type StaffInbound = {
  /** E.164 sender. */
  from: string;
  messageId: string;
  at: string;
  type: string;
  text?: string;
  /** A tap: the interactive button id, or a template button's payload or text. */
  button?: string;
  /** The message this one replies to (Meta's context.id). */
  contextId?: string;
};

export interface StaffReplyDeps {
  wa: StaffWhatsApp;
  settings: SettingsReader;
  now: () => Date;
  /** The staff member with this number; null = not staff (left to the webhook's own counting). */
  userByPhone: (e164: string) => Promise<string | null>;
  principal: (userId: string) => Promise<Principal | null>;
  tools: () => Promise<ToolsDeps>;
  /** am-worklist (injected; the integrator wires the real ones). */
  openItems: OpenWorklistItems;
  worklistSink: WorklistReplySink;
  // --- am-worklist-ui --- the SLM asked for their list on WhatsApp: the list counts as opened today
  listOpened?: (userId: string) => Promise<void>;
  // --- end am-worklist-ui ---
}

const hash = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 32);

const DONE_WORD = /^\s*(done|completed|finished)\b[\s:,.-]*/i;

// ---------------------------------------------------------------- parsing (pure)

/** The reply words per code from settings (comma separated), lower case, longest first. */
export async function replyWords(
  settings: SettingsReader,
  day: string,
): Promise<[WorklistReplyCode, string][]> {
  const out: [WorklistReplyCode, string][] = [];
  for (const code of WORKLIST_REPLY_CODES)
    for (const w of String(
      await staffSetting(settings, STAFF_WA_KEYS.replyWords(code), day),
    ).split(","))
      if (w.trim())
        out.push([code, w.trim().toLowerCase().replace(/\s+/g, " ")]);
  return out.sort((a, b) => b[1].length - a[1].length);
}

export type ParsedWorklistReply = {
  lead: string | null;
  code: WorklistReplyCode;
  rest: string;
};

/** "1234 done", "L-1001 nr", "#3 cb 15/12", "lost price too high" (no lead). Null when no code is found. */
export function parseWorklistReply(
  text: string,
  words: readonly [WorklistReplyCode, string][],
): ParsedWorklistReply | null {
  const t = text.trim().replace(/\s+/g, " ");
  const lower = t.toLowerCase();
  const codeAt = (
    s: string,
  ): { code: WorklistReplyCode; len: number } | null => {
    for (const [code, w] of words)
      if (
        s === w ||
        s.startsWith(`${w} `) ||
        s.startsWith(`${w}:`) ||
        s.startsWith(`${w},`)
      )
        return { code, len: w.length };
    return null;
  };
  const first = /^#?([A-Za-z0-9][A-Za-z0-9-]{0,40})\s+/.exec(t);
  if (first && /\d/.test(first[1]!)) {
    const after = lower.slice(first[0].length);
    const c = codeAt(after);
    if (c)
      return {
        lead: first[1]!,
        code: c.code,
        rest: t.slice(first[0].length + c.len).replace(/^[\s:,.-]+/, ""),
      };
  }
  const c = codeAt(lower);
  if (c)
    return {
      lead: null,
      code: c.code,
      rest: t.slice(c.len).replace(/^[\s:,.-]+/, ""),
    };
  return null;
}

/** A call-back day from "15/12", "15-12-2026", "2026-12-15" or "tomorrow"; never before today. */
export function parseCallbackDay(text: string, today: string): string | null {
  const s = text.trim().toLowerCase();
  if (/^(tomorrow|tmrw|tom)\b/.test(s)) return addDays(today, 1);
  if (/^today\b/.test(s)) return today;
  const iso = /^(\d{4}-\d{2}-\d{2})\b/.exec(s)?.[1];
  if (iso) return isDay(iso) && iso >= today ? iso : null;
  const m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/.exec(s);
  if (!m) return null;
  const year = m[3]
    ? m[3].length === 2
      ? `20${m[3]}`
      : m[3]
    : today.slice(0, 4);
  let day = `${year}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  if (!isDay(day)) return null;
  if (!m[3] && day < today) day = `${Number(year) + 1}${day.slice(4)}`;
  return day >= today && isDay(day) ? day : null;
}

/** A tap's op and action: "accept:A-1" (our interactive id) or a template button word. */
export function parseTap(
  button: string,
): { op: ButtonOp; actionId: string | null } | null {
  const b = button.trim();
  const m = /^(accept|discuss|confirm|reject):([A-Za-z0-9_-]{1,80})$/.exec(b);
  if (m) return { op: m[1] as ButtonOp, actionId: m[2]! };
  const word = b.toLowerCase();
  const op = (Object.keys(BUTTONS) as ButtonOp[]).find(
    (k) => k === word || BUTTONS[k].toLowerCase() === word,
  );
  return op ? { op, actionId: null } : null;
}

// --- am-wa-push ---
/** A tap on the daily template's "Show list" (payload or text), or a reply that is just "list". */
export function isListRequest(s: string | undefined): boolean {
  if (!s) return false;
  const t = s
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  return (
    t.startsWith(SHOW_LIST.idPrefix) ||
    t === SHOW_LIST.label.toLowerCase() ||
    t === "list" ||
    t === "my list"
  );
}

/** A typed reply that is exactly a button word (Accept, Discuss, Confirm, Reject; any case) acts as a tap. */
export function typedTap(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.trim().replace(/[.!]+$/, "");
  return parseTap(t) && !t.includes(":") ? t : undefined;
}
// --- end am-wa-push ---

// ---------------------------------------------------------------- handling

export async function handleStaffInbound(
  d: StaffReplyDeps,
  m: StaffInbound,
): Promise<boolean> {
  const userId = await d.userByPhone(m.from);
  if (!userId) return false;
  const store = d.wa.store;
  const h = hash(m.messageId);
  if (!(await store.claimInbound(h))) return true; // Meta retried: handled already
  try {
    await store.markInbound(userId, m.at);
    await route(d, userId, h, m);
  } catch (e) {
    await store.releaseInbound(h);
    throw e;
  }
  return true;
}

async function route(
  d: StaffReplyDeps,
  userId: string,
  h: string,
  m: StaffInbound,
): Promise<unknown> {
  const store = d.wa.store;
  const today = istDay(d.now());
  const p = await d.principal(userId);
  const say = (
    text: string,
    ref: { kind: "action" | "worklist"; id: string },
  ) => d.wa.reply({ toUserId: userId, text, ref });
  const keep = (status: string, text?: string, reason?: string) =>
    store.log({
      userId,
      direction: "in",
      kind: m.type,
      status,
      ...(text ? { text: safeText(text, 1000) } : {}),
      ...(reason ? { reason } : {}),
    });
  if (!p) return keep("no_principal");

  const tools = await d.tools();
  const ctx = m.contextId ? await store.outbound(m.contextId) : null;
  const title = async (actionId: string) =>
    (await tools.ledger.store.get(actionId))?.title ?? actionId;

  const run = async (
    op: TransitionOp,
    actionId: string,
    args: { text?: string; reason?: string; mentions?: string[] } = {},
  ): Promise<WriteOut> => {
    const pv = await previewTransition(tools, p, op, { actionId, ...args });
    if (!pv.ok) return pv;
    return confirm(
      tools,
      p,
      { token: pv.preview.token, idempotencyKey: `wa.${h}.${op}` },
      "whatsapp",
    );
  };

  const tap = async (op: ButtonOp, actionId: string) => {
    const ref = { kind: "action" as const, id: actionId };
    const t = await title(actionId);
    if (op === "accept") {
      const r = await run("accept", actionId);
      await keep(
        r.ok ? "accepted" : "refused",
        undefined,
        r.ok ? undefined : r.code,
      );
      return say(r.ok ? TEXT.accepted(t) : TEXT.refused(r.message), ref);
    }
    if (op === "discuss") {
      const a = await tools.ledger.store.get(actionId);
      const raiser = a?.raisedBy ?? null;
      const r = await run("comment", actionId, {
        text: "Wants to discuss this (tapped Discuss on WhatsApp).",
        ...(raiser && !raiser.startsWith("system:")
          ? { mentions: [raiser] }
          : {}),
      });
      await keep(
        r.ok ? "discuss" : "refused",
        undefined,
        r.ok ? undefined : r.code,
      );
      return say(
        r.ok
          ? TEXT.discuss(t, await nameOf(tools, raiser))
          : TEXT.refused(r.message),
        ref,
      );
    }
    if (op === "confirm") {
      const r = await run("confirm_done", actionId);
      await keep(
        r.ok ? "confirmed" : "refused",
        undefined,
        r.ok ? undefined : r.code,
      );
      return say(r.ok ? TEXT.confirmed(t) : TEXT.refused(r.message), ref);
    }
    const r = await run("reject_done", actionId, {
      reason: "Rejected on WhatsApp; the reason is asked for.",
    });
    await keep(
      r.ok ? "rejected" : "refused",
      undefined,
      r.ok ? undefined : r.code,
    );
    if (!r.ok) return say(TEXT.refused(r.message), ref);
    await store.setAsk(userId, {
      kind: "reason",
      actionId,
      at: d.now().toISOString(),
    });
    return say(TEXT.rejectedAskReason(t), ref);
  };

  /** Free text on one action: "done …" claims it done, anything else is a note. */
  const onAction = async (actionId: string, text: string) => {
    const ref = { kind: "action" as const, id: actionId };
    const t = await title(actionId);
    const body = safeText(text);
    if (DONE_WORD.test(body)) {
      const rest = body.replace(DONE_WORD, "").trim();
      const r = await run("claim_done", actionId, rest ? { text: rest } : {});
      if (r.ok) {
        await keep("claimed_done", text);
        return say(TEXT.claimed(t), ref);
      }
    }
    const r = await run("comment", actionId, { text: body });
    await keep(r.ok ? "noted" : "refused", text, r.ok ? undefined : r.code);
    return say(r.ok ? TEXT.noted(t) : TEXT.refused(r.message), ref);
  };

  /** Actions this person was messaged about lately that are still open and theirs to see. */
  const recentOpen = async () => {
    const days = await staffNumber(
      d.settings,
      STAFF_WA_KEYS.recentActionDays,
      today,
    );
    const since = new Date(d.now().getTime() - days * 86_400_000).toISOString();
    const out: { id: string; title: string }[] = [];
    for (const id of await store.recentActions(userId, since)) {
      const a = await tools.ledger.store.get(id);
      if (a && isOpen(a.status) && p.unitKeys.includes(a.unitKey))
        out.push({ id, title: a.title });
    }
    return out;
  };

  const worklist = async (parsed: ParsedWorklistReply, text: string) => {
    const ref = { kind: "worklist" as const, id: today };
    const items = await d.openItems(userId);
    let item: WorklistItem | undefined;
    if (parsed.lead) {
      const lead = parsed.lead.toLowerCase();
      item =
        items.find((i) => i.crmLeadId.toLowerCase() === lead) ??
        items.find((i) => String(i.rank) === lead);
      if (!item) {
        await keep("not_on_list", text);
        return say(TEXT.notOnList(parsed.lead), ref);
      }
    } else if (items.length === 1) item = items[0];
    else {
      await store.setAsk(userId, {
        kind: "which_item",
        options: items.map((i) => i.id),
        code: parsed.code,
        rest: parsed.rest,
        rawText: safeText(text, 1000),
        at: d.now().toISOString(),
      });
      await keep("asked_which_item", text);
      return say(
        TEXT.whichItem(items.map((i) => i.crmLeadId).slice(0, 20)),
        ref,
      );
    }
    if (!item) return;
    let reason: string | undefined;
    let callbackOn: string | undefined;
    if (parsed.code === "lost") {
      if (!parsed.rest.trim()) {
        await store.setAsk(userId, {
          kind: "lost_reason",
          itemId: item.id,
          rawText: safeText(text, 1000),
          at: d.now().toISOString(),
        });
        await keep("asked_reason", text);
        return say(TEXT.lostReason(item.crmLeadId), ref);
      }
      reason = safeText(parsed.rest, 500);
    }
    if (parsed.code === "call_back") {
      callbackOn = parseCallbackDay(parsed.rest, today) ?? undefined;
      if (!callbackOn) {
        await keep("asked_date", text);
        return say(TEXT.callbackDate(item.crmLeadId), ref);
      }
    }
    return sink(item, parsed.code, text, reason, callbackOn);
  };

  const sink = async (
    item: WorklistItem,
    code: WorklistReplyCode,
    text: string,
    reason?: string,
    callbackOn?: string,
  ) => {
    const ref = { kind: "worklist" as const, id: today };
    const r = await d.worklistSink({
      fromUserId: userId,
      itemId: item.id,
      code,
      ...(reason ? { reason } : {}),
      ...(callbackOn ? { callbackOn } : {}),
      rawText: safeText(text, 1000),
      at: m.at,
    });
    await keep(
      r.ok ? "worklist_updated" : "refused",
      text,
      r.ok ? undefined : r.reason,
    );
    return say(
      r.ok
        ? TEXT.itemDone(item, code, reason ?? callbackOn)
        : TEXT.refused(r.message),
      ref,
    );
  };

  // --- am-wa-push --- 0. the worklist after a tap on the daily template, or "list": free text in the window
  if (isListRequest(m.button) || (!m.button && isListRequest(m.text))) {
    const words: Record<string, string> = {};
    for (const code of WORKLIST_REPLY_CODES)
      words[code] = String(
        await staffSetting(d.settings, STAFF_WA_KEYS.replyWords(code), today),
      );
    const items = await d.openItems(userId);
    await keep("list_sent", undefined, String(items.length));
    // --- am-worklist-ui ---
    if (d.listOpened)
      await d
        .listOpened(userId)
        .catch(() =>
          console.error(JSON.stringify({ event: "worklist_opened_unsaved" })),
        );
    // --- end am-worklist-ui ---
    // Its own ref per request, so asking again later the same day sends the list again.
    return say(listText(items, replyHint(words)), {
      kind: "worklist",
      id: `${today}~${h.slice(0, 12)}`,
    });
  }
  // A reply that is exactly a button word acts as the tap.
  const tapped = m.button ?? typedTap(m.text);
  // --- end am-wa-push ---

  // 1. a tap
  if (tapped) {
    const t = parseTap(tapped);
    if (t) {
      const actionId =
        t.actionId ??
        (ctx?.ref.kind === "action" && ctx.ref.id !== "-" ? ctx.ref.id : null);
      if (actionId) return tap(t.op, actionId);
      const recent = await recentOpen();
      if (recent.length === 1) return tap(t.op, recent[0]!.id);
      if (recent.length > 1) {
        await store.setAsk(userId, {
          kind: "which_action",
          options: recent.slice(0, 5).map((r) => r.id),
          rawText: "",
          tap: t.op,
          at: d.now().toISOString(),
        });
        await keep("asked_which_action");
        return say(TEXT.whichAction(recent.slice(0, 5).map((r) => r.title)), {
          kind: "action",
          id: "-",
        });
      }
    }
    // An unknown button is read as its text.
  }
  const text = (m.text ?? m.button ?? "").trim();

  // media: kept, never read (Flow 2.2)
  if (!text) {
    if (ctx?.ref.kind === "action" && ctx.ref.id !== "-") {
      const r = await run("comment", ctx.ref.id, {
        text: `A ${m.type.replace(/[^a-z]/g, "") || "file"} was sent on WhatsApp (not read by the server).`,
      });
      return keep(r.ok ? "media_noted" : "media_kept", undefined, m.type);
    }
    return keep("media_kept", undefined, m.type);
  }

  // 2. an answer to our one question
  const expiry =
    (await staffNumber(d.settings, STAFF_WA_KEYS.askExpiryHours, today)) *
    3_600_000;
  let ask: Ask | null = await store.ask(userId);
  if (ask && d.now().getTime() - Date.parse(ask.at) > expiry) {
    await store.clearAsk(userId);
    ask = null;
  }
  if (ask && ask.kind !== "unclear") {
    await store.clearAsk(userId);
    if (ask.kind === "which_action") {
      const n = /^\s*(\d{1,2})\s*$/.exec(text)?.[1];
      const id = n ? ask.options[Number(n) - 1] : undefined;
      if (id) {
        if (ask.tap) return tap(ask.tap as ButtonOp, id);
        return onAction(id, ask.rawText);
      }
    } else if (ask.kind === "reason") {
      const r = await run("comment", ask.actionId, {
        text: `Reason for rejecting the claim: ${safeText(text)}`,
      });
      await keep(
        r.ok ? "reason_noted" : "refused",
        text,
        r.ok ? undefined : r.code,
      );
      return say(
        r.ok
          ? TEXT.reasonNoted(await title(ask.actionId))
          : TEXT.refused(r.message),
        { kind: "action", id: ask.actionId },
      );
    } else if (ask.kind === "lost_reason") {
      const item = (await d.openItems(userId)).find((i) => i.id === ask.itemId);
      if (item) return sink(item, "lost", text, safeText(text, 500));
    }
    // which_item: the person sends the lead and the code again; read as a new message.
  }

  // 3. a reply to one of our messages
  if (ctx?.ref.kind === "action" && ctx.ref.id !== "-")
    return onAction(ctx.ref.id, text);

  // 4. a lead and a code
  const parsed = parseWorklistReply(text, await replyWords(d.settings, today));
  if (parsed && (parsed.lead || ctx?.ref.kind === "worklist"))
    return worklist(parsed, text);

  // 5. free text on a recent action
  const recent = await recentOpen();
  if (parsed && !parsed.lead && recent.length === 0) {
    const items = await d.openItems(userId);
    if (items.length) return worklist(parsed, text);
  }
  if (recent.length === 1) return onAction(recent[0]!.id, text);
  if (recent.length > 1) {
    const options = recent.slice(0, 5);
    await store.setAsk(userId, {
      kind: "which_action",
      options: options.map((r) => r.id),
      rawText: safeText(text),
      at: d.now().toISOString(),
    });
    await keep("asked_which_action", text);
    return say(TEXT.whichAction(options.map((r) => r.title)), {
      kind: "action",
      id: "-",
    });
  }

  // 6. unclear: asked once, kept either way
  if (ask?.kind === "unclear") return keep("unclear_kept", text);
  await store.setAsk(userId, {
    kind: "unclear",
    rawText: safeText(text, 1000),
    at: d.now().toISOString(),
  });
  await keep("unclear_asked", text);
  return say(TEXT.unclear, { kind: "worklist", id: today });
}
