import { createHmac, timingSafeEqual } from "node:crypto";
import type express from "express";
import { deps, istDate } from "../platform/store.js";
import { WA_CONNECTOR_KEYS } from "./health.js";
import { waHooks } from "./hooks.js";
import { WA_KEYS } from "./keys.js";
import { waSecrets } from "./secrets.js";
import type { MetaQuality, MetaTemplateStatus } from "./types.js";

/**
 * Meta's webhook (PRD W1.3, W1.4). Outside the session and CSRF guard; it proves itself instead:
 * GET with the verify token, POST with X-Hub-Signature-256 over the exact raw bytes. Nothing is
 * parsed or stored before the signature checks out. Inbound message text is never stored: only
 * STOP / START act, everything else is counted by type and day. While the secrets are missing
 * both answer 501 not_configured and store nothing.
 */

/** Constant time, and the secret's length does not leak either. */
const sameSecret = (given: string, expected: string): boolean => {
  const key = "wa-verify-token";
  const a = createHmac("sha256", key).update(given, "utf8").digest();
  const b = createHmac("sha256", key).update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
};

const CHALLENGE = /^[A-Za-z0-9_.-]{1,128}$/;

const verify: express.RequestHandler = async (req, res) => {
  const expected = (await waSecrets()).verifyToken;
  if (!expected) return void res.status(501).json({ error: "not_configured" });
  const q = req.query as Record<string, unknown>;
  const token = q["hub.verify_token"];
  const challenge = q["hub.challenge"];
  const why =
    q["hub.mode"] !== "subscribe"
      ? "mode"
      : typeof token !== "string"
        ? "token_missing"
        : typeof challenge !== "string"
          ? "challenge_missing"
          : !CHALLENGE.test(challenge)
            ? "challenge_format"
            : !sameSecret(token, expected)
              ? "token_mismatch"
              : null;
  if (why) {
    // Why a verification was refused, with no token or challenge value in the log.
    console.log(
      JSON.stringify({
        event: "wa_webhook_verify_refused",
        why,
        keys: Object.keys(q).sort(),
        tokenLength: typeof token === "string" ? token.length : null,
        challengeLength:
          typeof challenge === "string" ? challenge.length : null,
      }),
    );
    return void res.status(403).json({ error: "forbidden" });
  }
  res
    .status(200)
    .set({
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    })
    .send(challenge);
};

/** True only for "sha256=<64 hex>" equal to HMAC-SHA256(raw, appSecret), compared in constant time. */
export function validSignature(
  raw: Buffer,
  header: unknown,
  appSecret: string,
): boolean {
  if (typeof header !== "string") return false;
  const m = /^sha256=([a-f0-9]{64})$/i.exec(header.trim());
  if (!m) return false;
  const given = Buffer.from(m[1].toLowerCase(), "hex");
  const expected = createHmac("sha256", appSecret).update(raw).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
const list = (v: unknown): unknown[] =>
  Array.isArray(v) ? v.slice(0, 100) : [];
const str = (v: unknown, max = 256): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
const metaId = (v: unknown): string | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) ? String(v) : str(v, 64);

type DeliveryEvent = "sent" | "delivered" | "read" | "failed";
const DELIVERY = new Set<string>(["sent", "delivered", "read", "failed"]);
const TEMPLATE_STATUSES = new Set<string>([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "PAUSED",
  "DISABLED",
  "IN_APPEAL",
  "PENDING_DELETION",
  "DELETED",
  "FLAGGED",
  "REINSTATED",
  "LIMIT_EXCEEDED",
]);
const QUALITIES = new Set<string>(["GREEN", "YELLOW", "RED", "UNKNOWN"]);

const at = (timestamp: unknown): string => {
  const s = Number(timestamp);
  return Number.isFinite(s) && s > 0 && s < 1e11
    ? new Date(s * 1000).toISOString()
    : deps.now().toISOString();
};
/** Keeps a little over a year of daily inbound counts. */
const countTtl = () => Math.floor(deps.now().getTime() / 1000) + 400 * 86400;

async function countInbound(type: string): Promise<void> {
  const safe = /^[a-z_]{1,24}$/.test(type) ? type : "other";
  await deps.db.bump(
    deps.tables.config,
    WA_KEYS.webhook,
    WA_CONNECTOR_KEYS.inboundSk(istDate(deps.now()), safe),
    1,
    Number.MAX_SAFE_INTEGER,
    countTtl(),
  );
}

// --- am-staff-wa --- staff replies and late failures reach the staff channel (action/notify/staff-replies.ts).
// Installed by action/notify/staff-runtime.ts; while unset nothing changes here. A staff reply's text is
// handed over (redacted there before it is stored); a number that is not staff is only counted, as before.
export type StaffInboundEvent = {
  from: string;
  messageId: string;
  at: string;
  type: string;
  text?: string;
  button?: string;
  contextId?: string;
};
export const staffHooks: {
  inbound: ((m: StaffInboundEvent) => Promise<boolean>) | null;
  status:
    | ((e: {
        messageId: string;
        status: string;
        reasonCode?: string;
      }) => Promise<void>)
    | null;
} = { inbound: null, status: null };
function staffEvent(
  message: Obj,
  from: string,
  type: string,
): StaffInboundEvent | null {
  const messageId = str(message.id);
  if (!messageId) return null;
  const text = type === "text" ? str(obj(message.text)?.body, 4096) : undefined;
  const reply =
    obj(obj(message.interactive)?.button_reply) ??
    obj(obj(message.interactive)?.list_reply);
  const button =
    type === "button"
      ? (str(obj(message.button)?.payload, 256) ??
        str(obj(message.button)?.text, 256))
      : type === "interactive"
        ? (str(reply?.id, 256) ?? str(reply?.title, 256))
        : undefined;
  const contextId = str(obj(message.context)?.id);
  return {
    from,
    messageId,
    at: at(message.timestamp),
    type,
    ...(text ? { text } : {}),
    ...(button ? { button } : {}),
    ...(contextId ? { contextId } : {}),
  };
}
// --- end am-staff-wa ---

async function onMessages(value: Obj): Promise<void> {
  for (const s of list(value.statuses)) {
    const status = obj(s);
    const messageId = str(status?.id);
    const state = status?.status;
    if (!status || !messageId || typeof state !== "string") continue;
    if (!DELIVERY.has(state)) continue;
    const code = obj(list(status.errors)[0])?.code;
    await waHooks.delivery.onStatus({
      messageId,
      status: state as DeliveryEvent,
      at: at(status.timestamp),
      ...(state === "failed"
        ? {
            reasonCode:
              typeof code === "number" && Number.isSafeInteger(code)
                ? `meta_${code}`
                : "meta_failed",
          }
        : {}),
    });
    // --- am-staff-wa --- a late "failed" for a staff message goes by email instead.
    if (staffHooks.status)
      await staffHooks.status({
        messageId,
        status: state,
        ...(state === "failed"
          ? {
              reasonCode:
                typeof code === "number" && Number.isSafeInteger(code)
                  ? `meta_${code}`
                  : "meta_failed",
            }
          : {}),
      });
    // --- end am-staff-wa ---
  }
  for (const m of list(value.messages)) {
    const message = obj(m);
    if (!message) continue;
    const type = typeof message.type === "string" ? message.type : "other";
    const from = str(message.from, 20);
    const text = type === "text" ? obj(message.text)?.body : undefined;
    const keyword =
      typeof text === "string" && text.length <= 64
        ? text.trim().toUpperCase()
        : "";
    if (
      from &&
      /^[1-9]\d{6,14}$/.test(from) &&
      (keyword === "STOP" || keyword === "START")
    )
      await waHooks.recipients.onKeyword(
        `+${from}`,
        keyword,
        at(message.timestamp),
      );
    else {
      // --- am-staff-wa --- a reply from a staff number is handled by the staff channel.
      const event =
        from && /^[1-9]\d{6,14}$/.test(from) && staffHooks.inbound
          ? staffEvent(message, `+${from}`, type)
          : null;
      if (event && staffHooks.inbound && (await staffHooks.inbound(event)))
        continue;
      // --- end am-staff-wa ---
      await countInbound(type);
    }
  }
}

async function onTemplateStatus(value: Obj): Promise<void> {
  const status = value.event;
  if (typeof status !== "string" || !TEMPLATE_STATUSES.has(status)) return;
  const id = metaId(value.message_template_id);
  const name = str(value.message_template_name, 512);
  const reason = str(value.reason, 256);
  await waHooks.templates.onMetaStatus({
    ...(id ? { metaId: id } : {}),
    ...(name ? { metaName: name } : {}),
    status: status as MetaTemplateStatus,
    ...(reason && reason !== "NONE" ? { reason } : {}),
  });
}

async function onTemplateQuality(value: Obj): Promise<void> {
  const quality = String(value.new_quality_score ?? "").toUpperCase();
  if (!QUALITIES.has(quality)) return;
  const id = metaId(value.message_template_id);
  const name = str(value.message_template_name, 512);
  await waHooks.templates.onMetaQuality({
    ...(id ? { metaId: id } : {}),
    ...(name ? { metaName: name } : {}),
    quality: quality as MetaQuality,
  });
}

async function onPhoneQuality(value: Obj): Promise<void> {
  const event = str(value.event, 32);
  const limit = str(value.current_limit, 32);
  if (!event && !limit) return;
  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: WA_KEYS.webhook,
        sk: WA_CONNECTOR_KEYS.phoneEventSk,
        event: event ?? "",
        limit: limit ?? "",
        at: deps.now().toISOString(),
      },
    },
  ]);
}

const receive: express.RequestHandler = async (req, res) => {
  const appSecret = (await waSecrets()).appSecret;
  if (!appSecret) return void res.status(501).json({ error: "not_configured" });
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  if (
    !raw ||
    !validSignature(raw, req.headers["x-hub-signature-256"], appSecret)
  )
    return void res.status(401).json({ error: "bad_signature" });
  let payload: Obj | null;
  try {
    payload = obj(JSON.parse(raw.toString("utf8")));
  } catch {
    payload = null;
  }
  if (!payload) return void res.status(400).json({ error: "invalid_request" });

  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: WA_KEYS.webhook,
        sk: WA_CONNECTOR_KEYS.webhookLastSk,
        at: deps.now().toISOString(),
      },
    },
  ]);
  if (payload.object === "whatsapp_business_account")
    for (const e of list(payload.entry))
      for (const c of list(obj(e)?.changes)) {
        const change = obj(c);
        const value = obj(change?.value);
        if (!change || !value) continue;
        if (change.field === "messages") await onMessages(value);
        else if (change.field === "message_template_status_update")
          await onTemplateStatus(value);
        else if (change.field === "message_template_quality_update")
          await onTemplateQuality(value);
        else if (change.field === "phone_number_quality_update")
          await onPhoneQuality(value);
      }
  res.status(200).json({ ok: true });
};

export const webhook: {
  verify: express.RequestHandler;
  receive: express.RequestHandler;
} = { verify, receive };
