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
  SendRequest,
  TemplateVersion,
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

export async function sendWhatsApp(request: SendRequest): Promise<SendOutcome> {
  if (!shapeOk(request))
    return { status: "refused", reasonCode: "invalid_request" };
  const at = deps.now().toISOString();
  let numberTail = "";
  let template: TemplateVersion | null = null;

  /** Writes the delivery record, the request key's outcome and the audit row. */
  const finish = async (
    status: Exclude<DeliveryStatus, "delivered" | "read">,
    extra: { reasonCode?: string; messageId?: string } = {},
    claimed = true,
  ): Promise<SendOutcome> => {
    const deliveryId = randomUUID();
    const outcome: SendOutcome =
      status === "sent"
        ? { status, messageId: extra.messageId!, deliveryId }
        : {
            status: status as
              | "switched_off"
              | "refused"
              | "failed"
              | "uncertain",
            reasonCode: extra.reasonCode ?? status,
            deliveryId,
          };
    const record: DeliveryRecord = {
      id: deliveryId,
      requestKey: request.requestKey,
      at,
      userId: request.userId,
      numberTail,
      templateId: request.templateId,
      templateVersion: template?.version ?? 0,
      reason: request.reason,
      status,
      ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
      ...(extra.messageId ? { messageId: extra.messageId } : {}),
      trail: [
        {
          status,
          at,
          ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
        },
      ],
    };
    const puts: Put[] = [
      auditPut(
        request.reason.kind === "test"
          ? request.reason.by
          : `trigger:${request.reason.triggerId}`,
        {
          requestKey: request.requestKey,
          deliveryId,
          userId: request.userId,
          templateId: request.templateId,
          templateVersion: template?.version ?? null,
          reasonKind: request.reason.kind,
          status,
          ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
          values: Object.keys(request.values).length,
          document: !!request.document,
        },
      ),
    ];
    // The outcome is kept before anything else can fail, so a retry never sends twice.
    if (claimed)
      puts.push({
        table: deps.tables.config,
        item: {
          pk: WA_KEYS.request(request.requestKey),
          sk: WA_CONNECTOR_KEYS.requestSk,
          state: "done",
          at,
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
  };

  // W0.2: off means nothing reaches Meta. The key is not used up: nothing was attempted.
  if (!(await whatsappSendingOn()))
    return finish("switched_off", { reasonCode: "switched_off" }, false);

  const keyPk = WA_KEYS.request(request.requestKey);
  const previous = stored(
    await deps.db.get(deps.tables.config, keyPk, WA_CONNECTOR_KEYS.requestSk),
  );
  if (previous) return previous;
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
  if (!claimed) {
    const now = stored(
      await deps.db.get(deps.tables.config, keyPk, WA_CONNECTOR_KEYS.requestSk),
    );
    return now ?? { status: "refused", reasonCode: "request_in_progress" };
  }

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

  const now = deps.now();
  const { date, hour } = istParts(now);
  const withinBudget = await deps.db.bump(
    deps.tables.config,
    WA_KEYS.budget(`${date}T${String(hour).padStart(2, "0")}`),
    WA_CONNECTOR_KEYS.budgetSk,
    1,
    sendLimits.hourlyMax,
    Math.floor(now.getTime() / 1000) + 2 * 86400,
  );
  if (!withinBudget)
    return finish("refused", { reasonCode: "hourly_budget_reached" });

  const code = (e: unknown) =>
    e instanceof WaError
      ? e.metaCode !== undefined && e.code === "meta_rejected"
        ? `meta_${e.metaCode}`
        : e.code
      : "unknown";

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
      ...(values.buttonSuffix ? { buttonSuffix: values.buttonSuffix } : {}),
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
