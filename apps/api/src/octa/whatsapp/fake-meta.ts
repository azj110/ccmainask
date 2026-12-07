import { createHmac, randomBytes } from "node:crypto";
import { deps } from "../platform/store.js";
import { WaError, type MetaConnector, type WaErrorCode } from "./connector.js";
import type { MetaQuality, MetaTemplateStatus, PhoneHealth } from "./types.js";

/**
 * A stand-in for Meta's WhatsApp Cloud API, for tests and proofs only. It records every call,
 * fails on demand, lets a test approve or reject templates, and builds webhook bodies signed
 * exactly as Meta signs them (HMAC-SHA256 of the raw body with the app secret).
 */
type Op = keyof MetaConnector;
export type FakeMeta = ReturnType<typeof fakeMeta>;

export function fakeMeta(
  options: { appSecret?: string; health?: Partial<PhoneHealth> } = {},
) {
  const appSecret = options.appSecret ?? "fake-app-secret";
  const calls: { op: Op; input: unknown }[] = [];
  const failures = new Map<Op, WaErrorCode[]>();
  const templates = new Map<
    string,
    {
      id: string;
      name: string;
      status: MetaTemplateStatus;
      reason?: string;
      quality: MetaQuality;
    }
  >();
  const sent: { messageId: string; input: unknown }[] = [];
  let next = 0;
  const id = (prefix: string) =>
    `${prefix}${(++next).toString().padStart(6, "0")}${randomBytes(3).toString("hex")}`;

  const record = (op: Op, input: unknown) => {
    calls.push({ op, input: structuredClone(input) });
    const queued = failures.get(op);
    const code = queued?.shift();
    if (code)
      throw new WaError(code, code === "meta_rejected" ? 100 : undefined);
  };
  const byName = (name: string) => {
    const t = [...templates.values()].find((x) => x.name === name);
    if (!t) throw new Error(`fake Meta has no template ${name}`);
    return t;
  };

  const connector: MetaConnector = {
    async sendTemplate(input) {
      record("sendTemplate", input);
      const messageId = id("wamid.");
      sent.push({ messageId, input: structuredClone(input) });
      return { messageId };
    },
    async sendText(input) {
      record("sendText", input);
      const messageId = id("wamid.");
      sent.push({ messageId, input: structuredClone(input) });
      return { messageId };
    },
    async uploadMedia(input) {
      record("uploadMedia", { ...input, bytes: input.bytes.length });
      return { mediaId: id("media.") };
    },
    async createTemplate(input) {
      record("createTemplate", input);
      const t = {
        id: id("tpl."),
        name: input.name,
        status: "PENDING" as MetaTemplateStatus,
        quality: "UNKNOWN" as MetaQuality,
      };
      templates.set(t.id, t);
      return { id: t.id, status: t.status };
    },
    async getTemplateStatus(templateId) {
      record("getTemplateStatus", templateId);
      const t = templates.get(templateId);
      if (!t) throw new WaError("wrong_id");
      return {
        status: t.status,
        ...(t.reason ? { reason: t.reason } : {}),
        quality: t.quality,
      };
    },
    async getPhoneHealth() {
      record("getPhoneHealth", null);
      return {
        displayName: "Prodigy Health CarePro",
        verifiedNameStatus: "APPROVED",
        quality: "GREEN",
        messagingLimit: "TIER_250",
        ...options.health,
      };
    },
  };

  const sign = (payload: unknown) => {
    const body = JSON.stringify(payload);
    return {
      body,
      signature:
        "sha256=" + createHmac("sha256", appSecret).update(body).digest("hex"),
    };
  };
  const envelope = (field: string, value: Record<string, unknown>) => ({
    object: "whatsapp_business_account",
    entry: [{ id: "fake-waba", changes: [{ field, value }] }],
  });
  const digits = (e164: string) => e164.replace(/^\+/, "");

  return {
    connector,
    calls,
    sent,
    appSecret,
    /** The next calls of `op` fail with these codes, in order. */
    failNext(op: Op, ...codes: WaErrorCode[]) {
      failures.set(op, [...(failures.get(op) ?? []), ...codes]);
    },
    approve(name: string, quality: MetaQuality = "GREEN") {
      const t = byName(name);
      t.status = "APPROVED";
      t.quality = quality;
      delete t.reason;
    },
    reject(name: string, reason: string) {
      const t = byName(name);
      t.status = "REJECTED";
      t.reason = reason;
    },
    setStatus(name: string, status: MetaTemplateStatus) {
      byName(name).status = status;
    },
    /** A signed delivery-status webhook for a message. */
    statusWebhook(
      messageId: string,
      status: "sent" | "delivered" | "read" | "failed",
      errorCode?: number,
    ) {
      return sign(
        envelope("messages", {
          messaging_product: "whatsapp",
          statuses: [
            {
              id: messageId,
              status,
              timestamp: "1764480000",
              ...(errorCode ? { errors: [{ code: errorCode }] } : {}),
            },
          ],
        }),
      );
    },
    /** A signed template status webhook, as Meta sends on approval, rejection or pause. */
    templateWebhook(name: string, event: MetaTemplateStatus, reason?: string) {
      const t = [...templates.values()].find((x) => x.name === name);
      return sign(
        envelope("message_template_status_update", {
          event,
          message_template_id: t?.id ?? "unknown",
          message_template_name: name,
          message_template_language: "en",
          reason: reason ?? "NONE",
        }),
      );
    },
    /** A signed tap on an interactive reply button (button_reply.id), as Meta sends it. */
    inboundButtonReply(
      from: string,
      buttonId: string,
      title: string,
      contextId?: string,
      sentAt: Date = deps.now(),
    ) {
      return sign(
        envelope("messages", {
          messaging_product: "whatsapp",
          messages: [
            {
              from: digits(from),
              id: id("wamid.in."),
              timestamp: String(Math.floor(sentAt.getTime() / 1000)),
              type: "interactive",
              interactive: {
                type: "button_reply",
                button_reply: { id: buttonId, title },
              },
              ...(contextId ? { context: { id: contextId } } : {}),
            },
          ],
        }),
      );
    },
    /** A signed tap on a template quick-reply button (button.payload and text), as Meta sends it. */
    inboundTemplateButton(
      from: string,
      payload: string,
      text: string,
      sentAt: Date = deps.now(),
    ) {
      return sign(
        envelope("messages", {
          messaging_product: "whatsapp",
          messages: [
            {
              from: digits(from),
              id: id("wamid.in."),
              timestamp: String(Math.floor(sentAt.getTime() / 1000)),
              type: "button",
              button: { payload, text },
            },
          ],
        }),
      );
    },
    /** A signed inbound text from a number (E.164). */
    inboundText(from: string, text: string, sentAt: Date = deps.now()) {
      return sign(
        envelope("messages", {
          messaging_product: "whatsapp",
          messages: [
            {
              from: digits(from),
              id: id("wamid.in."),
              timestamp: String(Math.floor(sentAt.getTime() / 1000)),
              type: "text",
              text: { body: text },
            },
          ],
        }),
      );
    },
  };
}
