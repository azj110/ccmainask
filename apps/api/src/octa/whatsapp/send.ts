import { randomBytes, randomUUID } from "node:crypto";
import { deps, istDate, istParts, type Put } from "../platform/store.js";
import { WaError } from "./connector.js";
import { WA_CONNECTOR_KEYS } from "./health.js";
import { waHooks } from "./hooks.js";
import { WA_KEYS } from "./keys.js";
import { configureConnector } from "./meta-client.js";
import { whatsappSendingOn } from "./switch.js";
import type {
  DeliveryRecord,
  DeliveryStatus,
  SendOutcome,
  SendReason,
  SendRequest,
  TemplateVersion,
  TextSendRequest,
} from "./types.js";

/**
 * The one WhatsApp send path (PRD W1.6), installed as `waHooks.send` by connector-routes.ts.
 * Nothing reaches Meta unless: sending is switched on, the request key is new, the recipient is
 * active and opted in, the template version is approved by an admin and by Meta, every value is
 * present and safe, and the hour's budget has room. Every outcome is recorded once under the
 * request key, so a retry returns it instead of sending again; uncertain is never resent.
 * Audit and logs carry ids and reason codes only, never a value, a number or a document.
 */

const DEFAULT_HOURLY_MAX = 200;
export const sendLimits = {
  /** Messages per IST hour across the whole app. */
  hourlyMax: (() => {
    const n = Number(process.env.OCTA_WA_HOURLY_MAX);
    return Number.isSafeInteger(n) && n > 0 && n <= 10_000
      ? n
      : DEFAULT_HOURLY_MAX;
  })(),
  maxValueLength: 200,
  maxDocumentBytes: 5 * 1024 * 1024,
};

const REQUEST_KEY = /^[A-Za-z0-9:_.#-]{1,160}$/;
const ID = /^[A-Za-z0-9:_.@-]{1,128}$/;
const PDF_NAME = /^[A-Za-z0-9 ._()-]{1,96}\.pdf$/i;
// eslint-disable-next-line no-control-regex -- Meta refuses newlines, tabs and control characters in a parameter
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** LOW-3: a value Meta would refuse, or one that could reshape the message, never leaves. */
export function checkValues(
  template: TemplateVersion,
  values: Record<string, string>,
):
  | { ok: true; params: string[]; buttonSuffix?: string }
  | { ok: false; reasonCode: string } {
  const suffixField = template.buttons.find(
    (b) => b.type === "url" && b.suffixField,
  ) as { suffixField?: string } | undefined;
  const allowed = new Set([
    ...template.fields,
    ...(suffixField?.suffixField ? [suffixField.suffixField] : []),
  ]);
  for (const key of Object.keys(values))
    if (!allowed.has(key))
      return { ok: false, reasonCode: "value_unknown_field" };
  for (const key of allowed) {
    const v = values[key];
    if (typeof v !== "string" || v.trim() === "")
      return { ok: false, reasonCode: "value_missing" };
    if (v.length > sendLimits.maxValueLength)
      return { ok: false, reasonCode: "value_too_long" };
    if (CONTROL.test(v) || / {5,}/.test(v))
      return { ok: false, reasonCode: "value_bad_characters" };
  }
  return {
    ok: true,
    params: template.fields.map((k) => values[k]!),
    ...(suffixField?.suffixField
      ? { buttonSuffix: values[suffixField.suffixField] }
      : {}),
  };
}

function auditPut(actor: string, detail: Record<string, unknown>): Put {
  const now = deps.now();
  const at = now.toISOString();
  return {
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istDate(now)}`,
      sk: `${at}#${randomBytes(12).toString("hex")}`,
      at,
      actor,
      action: "whatsapp.send",
      detail,
    },
    ifNew: true,
  };
}

const stored = (item: Record<string, unknown> | undefined) =>
  item?.outcome && typeof item.outcome === "object"
    ? (item.outcome as SendOutcome)
    : null;

const shapeOk = (r: SendRequest) =>
  !!r &&
  typeof r.requestKey === "string" &&
  REQUEST_KEY.test(r.requestKey) &&
  typeof r.userId === "string" &&
  ID.test(r.userId) &&
  typeof r.templateId === "string" &&
  ID.test(r.templateId) &&
  !!r.values &&
  typeof r.values === "object" &&
  !Array.isArray(r.values) &&
  !!r.reason &&
  (r.reason.kind === "test" || r.reason.kind === "trigger");

/** What one send records, whatever it carried. */
type SettleCtx = {
  requestKey: string;
  userId: string;
  templateId: string;
  templateVersion: number;
  reason: SendReason;
  at: string;
  numberTail: string;
  /** Counts and ids only for the audit row: never a value, a body or a number. */
  detail: Record<string, unknown>;
};

/** Writes the delivery record, the request key's outcome and the audit row; returns the outcome. */
async function settle(
  c: SettleCtx,
  status: Exclude<DeliveryStatus, "delivered" | "read">,
  extra: { reasonCode?: string; messageId?: string } = {},
  claimed = true,
): Promise<SendOutcome> {
  const deliveryId = randomUUID();
  const outcome: SendOutcome =
    status === "sent"
      ? { status, messageId: extra.messageId!, deliveryId }
      : {
          status: status as "switched_off" | "refused" | "failed" | "uncertain",
          reasonCode: extra.reasonCode ?? status,
          deliveryId,
        };
  const record: DeliveryRecord = {
    id: deliveryId,
    requestKey: c.requestKey,
    at: c.at,
    userId: c.userId,
    numberTail: c.numberTail,
    templateId: c.templateId,
    templateVersion: c.templateVersion,
    reason: c.reason,
    status,
    ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
    ...(extra.messageId ? { messageId: extra.messageId } : {}),
    trail: [
      {
        status,
        at: c.at,
        ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
      },
    ],
  };
  const puts: Put[] = [
    auditPut(
      c.reason.kind === "test" ? c.reason.by : `trigger:${c.reason.triggerId}`,
      {
        requestKey: c.requestKey,
        deliveryId,
        userId: c.userId,
        reasonKind: c.reason.kind,
        status,
        ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
        ...c.detail,
      },
    ),
  ];
  // The outcome is kept before anything else can fail, so a retry never sends twice.
  if (claimed)
    puts.push({
      table: deps.tables.config,
      item: {
        pk: WA_KEYS.request(c.requestKey),
        sk: WA_CONNECTOR_KEYS.requestSk,
        state: "done",
        at: c.at,
        outcome,
      },
    });
  await deps.db.transact(puts);
  try {
    await waHooks.delivery.record(record);
  } catch {
    console.warn(
      JSON.stringify({
        event: "octa_whatsapp_send",
        reason: "delivery_record_failed",
        deliveryId,
      }),
    );
  }
  return outcome;
}

/** Claims a request key once: the earlier outcome, "in progress", or claimed for this call. */
async function claimKey(
  requestKey: string,
  at: string,
): Promise<{ outcome: SendOutcome } | { claimed: true }> {
  const keyPk = WA_KEYS.request(requestKey);
  const previous = stored(
    await deps.db.get(deps.tables.config, keyPk, WA_CONNECTOR_KEYS.requestSk),
  );
  if (previous) return { outcome: previous };
  const claimed = await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: keyPk,
        sk: WA_CONNECTOR_KEYS.requestSk,
        state: "claimed",
        at,
      },
      ifNew: true,
    },
  ]);
  if (claimed) return { claimed: true };
  const now = stored(
    await deps.db.get(deps.tables.config, keyPk, WA_CONNECTOR_KEYS.requestSk),
  );
  return {
    outcome: now ?? { status: "refused", reasonCode: "request_in_progress" },
  };
}

/** One send from the IST hour's budget across the whole app. */
async function takeHourlyBudget(): Promise<boolean> {
  const now = deps.now();
  const { date, hour } = istParts(now);
  return deps.db.bump(
    deps.tables.config,
    WA_KEYS.budget(`${date}T${String(hour).padStart(2, "0")}`),
    WA_CONNECTOR_KEYS.budgetSk,
    1,
    sendLimits.hourlyMax,
    Math.floor(now.getTime() / 1000) + 2 * 86400,
  );
}

const errorCode = (e: unknown) =>
  e instanceof WaError
    ? e.metaCode !== undefined && e.code === "meta_rejected"
      ? `meta_${e.metaCode}`
      : e.code
    : "unknown";

export async function sendWhatsApp(request: SendRequest): Promise<SendOutcome> {
  if (!shapeOk(request))
    return { status: "refused", reasonCode: "invalid_request" };
  const at = deps.now().toISOString();
  let numberTail = "";
  let template: TemplateVersion | null = null;

  /** Writes the delivery record, the request key's outcome and the audit row. */
  const finish = (
    status: Exclude<DeliveryStatus, "delivered" | "read">,
    extra: { reasonCode?: string; messageId?: string } = {},
    claimed = true,
  ): Promise<SendOutcome> =>
    settle(
      {
        requestKey: request.requestKey,
        userId: request.userId,
        templateId: request.templateId,
        templateVersion: template?.version ?? 0,
        reason: request.reason,
        at,
        numberTail,
        detail: {
          templateId: request.templateId,
          templateVersion: template?.version ?? null,
          values: Object.keys(request.values).length,
          document: !!request.document,
        },
      },
      status,
      extra,
      claimed,
    );

  // W0.2: off means nothing reaches Meta. The key is not used up: nothing was attempted.
  if (!(await whatsappSendingOn()))
    return finish("switched_off", { reasonCode: "switched_off" }, false);

  const claim = await claimKey(request.requestKey, at);
  if ("outcome" in claim) return claim.outcome;

  const recipient = await waHooks.recipients.check(request.userId);
  if (!recipient.ok)
    return finish("refused", { reasonCode: recipient.reasonCode });
  numberTail = recipient.numberTail;

  template = await waHooks.templates.sendable(request.templateId);
  if (!template || template.templateId !== request.templateId)
    return finish("refused", { reasonCode: "template_not_sendable" });

  const values = checkValues(template, request.values);
  if (!values.ok) return finish("refused", { reasonCode: values.reasonCode });

  // Image headers are not sendable yet (a send carries a PDF only): refuse plainly, don't let Meta fail it.
  if (template.header.type === "image")
    return finish("refused", { reasonCode: "image_header_unsupported" });

  const wantsDocument = template.header.type === "document";
  const doc = request.document;
  if (wantsDocument !== !!doc)
    return finish("refused", {
      reasonCode: doc ? "document_unexpected" : "document_missing",
    });
  if (
    doc &&
    (!PDF_NAME.test(doc.filename) ||
      !(doc.bytes instanceof Uint8Array) ||
      doc.bytes.length < 5 ||
      doc.bytes.length > sendLimits.maxDocumentBytes ||
      Buffer.from(doc.bytes.subarray(0, 5)).toString("latin1") !== "%PDF-")
  )
    return finish("refused", { reasonCode: "document_invalid" });

  const { connector, missing } = await configureConnector();
  if (missing) return finish("refused", { reasonCode: missing });

  // C3: a payload per quick-reply button, by its index among all the template's buttons.
  const quickIndexes = template.buttons
    .map((b, i) => (b.type === "quick_reply" ? i : -1))
    .filter((i) => i >= 0);
  const payloads = request.quickReplyPayloads ?? [];
  if (
    !Array.isArray(payloads) ||
    payloads.length > quickIndexes.length ||
    payloads.some(
      (p) => typeof p !== "string" || !p || p.length > 256 || CONTROL.test(p),
    )
  )
    return finish("refused", { reasonCode: "quick_reply_payload_invalid" });

  if (!(await takeHourlyBudget()))
    return finish("refused", { reasonCode: "hourly_budget_reached" });

  const code = errorCode;

  let headerMediaId: string | undefined;
  if (doc)
    try {
      headerMediaId = (
        await connector.uploadMedia({
          filename: doc.filename,
          mimeType: "application/pdf",
          bytes: doc.bytes,
        })
      ).mediaId;
    } catch (e) {
      // No message went out, whatever happened to the upload.
      return finish("failed", { reasonCode: `upload_${code(e)}` });
    }

  try {
    const { messageId } = await connector.sendTemplate({
      to: recipient.phoneE164,
      template: { name: template.metaName, language: template.language },
      params: values.params,
      ...(headerMediaId
        ? { headerMediaId, headerFilename: doc!.filename }
        : {}),
      ...(values.buttonSuffix
        ? {
            buttonSuffix: values.buttonSuffix,
            buttonSuffixIndex: Math.max(
              0,
              template.buttons.findIndex(
                (b) => b.type === "url" && !!b.suffixField,
              ),
            ),
          }
        : {}),
      ...(payloads.length
        ? {
            quickReplies: payloads.map((payload, i) => ({
              index: quickIndexes[i]!,
              payload,
            })),
          }
        : {}),
      requestKey: request.requestKey,
    });
    return finish("sent", { messageId });
  } catch (e) {
    const reasonCode = code(e);
    // Unknown errors may have gone out: uncertain, never resent automatically.
    if (reasonCode === "uncertain" || reasonCode === "unknown")
      return finish("uncertain", { reasonCode });
    return finish("failed", { reasonCode });
  }
}

/** Meta's limits for a session message: text body, interactive body, reply buttons. */
export const textLimits = {
  maxBody: 4096,
  maxInteractiveBody: 1024,
  maxButtons: 3,
  maxButtonId: 256,
  maxButtonTitle: 20,
};
/** Meta: "Re-engagement message" — more than 24 hours since the person last wrote. */
export const META_WINDOW_CLOSED = 131047;

const textShapeOk = (r: TextSendRequest) =>
  !!r &&
  typeof r.requestKey === "string" &&
  REQUEST_KEY.test(r.requestKey) &&
  typeof r.userId === "string" &&
  ID.test(r.userId) &&
  typeof r.body === "string" &&
  !!r.reason &&
  (r.reason.kind === "test" || r.reason.kind === "trigger") &&
  (r.buttons === undefined || Array.isArray(r.buttons));

/** The body and buttons Meta would accept, or the reason they would not. */
export function checkText(
  body: string,
  buttons: TextSendRequest["buttons"],
): string | null {
  const text = body.trim();
  if (!text) return "text_missing";
  const list = buttons ?? [];
  if (
    text.length >
    (list.length ? textLimits.maxInteractiveBody : textLimits.maxBody)
  )
    return "text_too_long";
  // eslint-disable-next-line no-control-regex -- newlines are fine in a body; other control characters are not
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    return "text_bad_characters";
  if (list.length > textLimits.maxButtons) return "too_many_buttons";
  const ids = new Set<string>();
  for (const b of list) {
    if (
      !b ||
      typeof b.id !== "string" ||
      typeof b.title !== "string" ||
      !b.id.trim() ||
      b.id.length > textLimits.maxButtonId ||
      CONTROL.test(b.id) ||
      !b.title.trim() ||
      b.title.length > textLimits.maxButtonTitle ||
      CONTROL.test(b.title) ||
      ids.has(b.id)
    )
      return "button_invalid";
    ids.add(b.id);
  }
  return null;
}

/**
 * C1: free text (and reply buttons) inside the recipient's reply window, installed as `waHooks.sendText`.
 * The same rules as a template where they apply: the master switch, send-once request keys, an active
 * recipient with a number who has not opted out (and has opted in while that is required), and the
 * hour's budget. A text opens no new conversation, so it uses no daily-limit share. When Meta says the
 * window is shut (131047) the send is refused with `window_closed`: nothing went out. The body is never
 * logged, audited or stored here.
 */
export async function sendTextWhatsApp(
  request: TextSendRequest,
): Promise<SendOutcome> {
  if (!textShapeOk(request))
    return { status: "refused", reasonCode: "invalid_request" };
  const at = deps.now().toISOString();
  let numberTail = "";
  const finish = (
    status: Exclude<DeliveryStatus, "delivered" | "read">,
    extra: { reasonCode?: string; messageId?: string } = {},
    claimed = true,
  ) =>
    settle(
      {
        requestKey: request.requestKey,
        userId: request.userId,
        templateId: SESSION_TEXT_ID,
        templateVersion: 0,
        reason: request.reason,
        at,
        numberTail,
        detail: {
          kind: "text",
          buttons: request.buttons?.length ?? 0,
        },
      },
      status,
      extra,
      claimed,
    );

  if (!(await whatsappSendingOn()))
    return finish("switched_off", { reasonCode: "switched_off" }, false);
  const claim = await claimKey(request.requestKey, at);
  if ("outcome" in claim) return claim.outcome;

  const recipient = await waHooks.recipients.check(request.userId);
  if (!recipient.ok)
    return finish("refused", { reasonCode: recipient.reasonCode });
  numberTail = recipient.numberTail;

  const bad = checkText(request.body, request.buttons);
  if (bad) return finish("refused", { reasonCode: bad });

  const { connector, missing } = await configureConnector();
  if (missing) return finish("refused", { reasonCode: missing });
  if (!(await takeHourlyBudget()))
    return finish("refused", { reasonCode: "hourly_budget_reached" });

  try {
    const { messageId } = await connector.sendText({
      to: recipient.phoneE164,
      body: request.body.trim(),
      ...(request.buttons?.length
        ? {
            buttons: request.buttons.map((b) => ({
              id: b.id,
              title: b.title.trim(),
            })),
          }
        : {}),
      requestKey: request.requestKey,
    });
    return finish("sent", { messageId });
  } catch (e) {
    if (e instanceof WaError && e.metaCode === META_WINDOW_CLOSED)
      return finish("refused", { reasonCode: "window_closed" });
    const reasonCode = errorCode(e);
    if (reasonCode === "uncertain" || reasonCode === "unknown")
      return finish("uncertain", { reasonCode });
    return finish("failed", { reasonCode });
  }
}

/** The delivery log's template id for a session text (it has no template). */
export const SESSION_TEXT_ID = "session_text";
