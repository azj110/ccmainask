/**
 * What am-staff-wa calls from the webhook (contracts, Wave 3): the reply sink, which applies a parsed SLM reply
 * to its worklist item (US-2.7 is parsed there; this side checks and records), and the SLM's open items, so a
 * reply that names no number can be matched.
 *
 * A reply is a claim, not proof: the item moves to "replied" with the code; only the CRM verifies it (US-2.9).
 * A reply about someone else's item, an unknown item or a closed one is refused with the reason. The reason
 * text is the SLM's own; it is trimmed and phone-like digit runs are masked before it is stored.
 */
import type {
  OpenWorklistItems,
  WorklistItem,
  WorklistItemStatus,
  WorklistReply,
  WorklistReplySink,
  WriteResult,
} from "../contracts.js";
import { addDays, isDay, istDay } from "../settings/calendar.js";
import type { WorklistStore } from "./store.js";

/** Items an SLM may still answer. */
const ANSWERABLE: readonly WorklistItemStatus[] = [
  "queued",
  "sent",
  "replied",
  "not_verified",
  "escalated",
];

const PHONE = /\+?\d[\d -]{8,}\d/g;
export const cleanReason = (s: string) =>
  s.replace(PHONE, "[number]").replace(/\s+/g, " ").trim().slice(0, 200);

const refuse = (
  reason: Extract<WriteResult<WorklistItem>, { ok: false }>["reason"],
  code: string,
  message: string,
): WriteResult<WorklistItem> => ({ ok: false, reason, code, message });

// --- am-audit-rules --- US-4.14: what runs after a reply is saved (the CRM follow-up date for a call-back)
export type ReplyHooks = {
  /** A saved call-back reply; a failure is logged and never undoes the reply. */
  onCallBack?: (item: WorklistItem) => Promise<unknown>;
};
// --- end am-audit-rules ---

// --- am-worklist-ui --- a reply from the website goes through the same sink, marked with its channel
/** The contract's reply plus where it came from (WhatsApp when not said). */
export type ChannelReply = WorklistReply & { channel?: "whatsapp" | "website" };
// --- end am-worklist-ui ---

export function createReplySink(
  store: WorklistStore,
  now: () => Date = () => new Date(),
  hooks: ReplyHooks = {}, // am-audit-rules
): WorklistReplySink &
  ((r: ChannelReply) => Promise<WriteResult<WorklistItem>>) {
  return async (r: ChannelReply) => {
    const rec = await store.item(r.itemId);
    if (!rec)
      return refuse(
        "not_found",
        "item_not_found",
        "That lead is not on your list.",
      );
    const it = rec.item;
    if (it.slmId !== r.fromUserId)
      return refuse(
        "out_of_scope",
        "not_your_item",
        "That lead is on another SLM's list.",
      );
    if (!ANSWERABLE.includes(it.status))
      return refuse(
        "invalid_transition",
        "item_closed",
        `That lead is already ${it.status.replace("_", " ")}; nothing was changed.`,
      );
    const reason = r.reason ? cleanReason(r.reason) : "";
    if (r.code === "lost" && reason.length < 3)
      return refuse("refused", "reason_required", "Say why the lead is lost.");
    let callbackOn: string | undefined;
    if (r.code === "call_back") {
      const today = istDay(now());
      if (
        !r.callbackOn ||
        !isDay(r.callbackOn) ||
        r.callbackOn < today ||
        r.callbackOn > addDays(today, 90)
      )
        return refuse(
          "refused",
          "callback_date_required",
          "Give the call-back date as a day from today on (YYYY-MM-DD).",
        );
      callbackOn = r.callbackOn;
    }
    const next: WorklistItem = {
      ...it,
      status: "replied",
      code: r.code,
      ...(reason ? { reason } : {}),
      ...(callbackOn ? { callbackOn } : {}),
    };
    if (!reason) delete next.reason;
    if (!callbackOn) delete next.callbackOn;
    const saved = await store.saveItem(rec, {
      ...rec,
      item: next,
      // am-worklist-ui: the channel and time of the reply, shown on the worklist pages
      replyChannel: r.channel ?? "whatsapp",
      repliedAt: now().toISOString(),
    });
    if (!saved)
      return refuse(
        "conflict",
        "changed",
        "The list changed while the reply came in; send it again.",
      );
    // --- am-audit-rules --- the lead's own SLM asked for a call back: set the CRM follow-up date
    if (saved.item.code === "call_back" && hooks.onCallBack)
      try {
        await hooks.onCallBack(saved.item);
      } catch {
        console.error(
          JSON.stringify({ event: "worklist_follow_up_failed", alarm: true }),
        );
      }
    // --- end am-audit-rules ---
    // --- am-worklist-ui --- a reply means the list was seen
    await store.markOpened({
      slmId: saved.item.slmId,
      day: saved.item.day,
      at: now().toISOString(),
      via: r.channel === "website" ? "website" : "reply",
    });
    // --- end am-worklist-ui ---
    return {
      ok: true,
      result: saved.item,
      auditId: `worklist#${saved.item.id}#v${saved.item.version}`,
    };
  };
}

/** The SLM's items still open on their latest list (today's, or the last one in the look-back). */
export function createOpenItems(
  store: WorklistStore,
  now: () => Date = () => new Date(),
  lookbackDays = 14,
): OpenWorklistItems {
  return async (slmId) => {
    const today = istDay(now());
    let recs = await store.items(slmId, today);
    if (!recs.length) {
      const prev = await store.previousListDay(slmId, today, lookbackDays);
      recs = prev ? await store.items(slmId, prev) : [];
    }
    return recs
      .map((r) => r.item)
      .filter((i) => ANSWERABLE.includes(i.status))
      .sort((a, b) => a.rank - b.rank);
  };
}
