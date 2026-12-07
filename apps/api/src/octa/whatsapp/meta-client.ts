import { deps } from "../platform/store.js";
import {
  notConfigured,
  wa,
  WaError,
  type MetaComponent,
  type MetaConnector,
  type WaErrorCode,
} from "./connector.js";
import { WA_KEYS } from "./keys.js";
import { forgetWaSecrets, waSecrets } from "./secrets.js";
import type {
  MetaQuality,
  MetaTemplateStatus,
  PhoneHealth,
  WaConnection,
} from "./types.js";

/**
 * The real Meta connector over the WhatsApp Cloud API (Graph API). Bodies, tokens, numbers and
 * values are never logged or put in an error: errors carry a reason code and Meta's numeric code.
 * Tests inject `metaHttp.fetch`; nothing here runs against Meta from a test.
 */
export const GRAPH_ORIGIN = "https://graph.facebook.com";
const TIMEOUT_MS = 10_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export const metaHttp: { fetch: Fetch } = {
  fetch: (url, init) => fetch(url, init),
};

export const GRAPH_VERSION = /^v\d{1,2}\.\d{1,2}$/;
export const META_ID = /^\d{5,32}$/;

/** Saved connection settings, or null when none (or a malformed record) is saved. */
export async function readConnection(): Promise<WaConnection | null> {
  const current = await deps.db.get(
    deps.tables.config,
    WA_KEYS.connection,
    "CURRENT",
  );
  const v = current?.value as Partial<WaConnection> | undefined;
  if (
    !v ||
    typeof v.wabaId !== "string" ||
    !META_ID.test(v.wabaId) ||
    typeof v.phoneNumberId !== "string" ||
    !META_ID.test(v.phoneNumberId) ||
    typeof v.appId !== "string" ||
    !META_ID.test(v.appId) ||
    typeof v.graphVersion !== "string" ||
    !GRAPH_VERSION.test(v.graphVersion)
  )
    return null;
  return {
    wabaId: v.wabaId,
    phoneNumberId: v.phoneNumberId,
    appId: v.appId,
    graphVersion: v.graphVersion,
  };
}

const warn = (op: string, reason: string, metaCode?: number) =>
  console.warn(
    JSON.stringify({
      event: "octa_whatsapp_meta",
      op,
      reason,
      ...(metaCode !== undefined ? { metaCode } : {}),
    }),
  );

const RATE_CODES = new Set([4, 17, 32, 613, 80007, 130429, 131048, 131056]);
/** Network errors that prove the request never left: safe to call "unreachable" even for a send. */
const NEVER_SENT = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** Maps Meta's HTTP answer to a reason code without keeping any of its text. */
export function metaFailure(
  status: number,
  body: unknown,
  sending: boolean,
): WaError {
  const error = (body as { error?: Record<string, unknown> } | null)?.error;
  const code = typeof error?.code === "number" ? error.code : undefined;
  const sub =
    typeof error?.error_subcode === "number" ? error.error_subcode : undefined;
  let reason: WaErrorCode;
  if (status === 401 || code === 190) reason = "token_rejected";
  else if (status === 429 || (code !== undefined && RATE_CODES.has(code)))
    reason = "rate_limited";
  else if (status === 404 || sub === 33 || code === 803) reason = "wrong_id";
  else if (status >= 500)
    // A send that met a server error may or may not have gone out.
    reason = sending ? "uncertain" : "meta_unreachable";
  else reason = "meta_rejected";
  return new WaError(reason, code);
}

const toMetaComponent = (c: MetaComponent): Record<string, unknown> => {
  switch (c.type) {
    case "header":
      return {
        type: "HEADER",
        format: c.format.toUpperCase(),
        ...(c.format === "text" ? { text: c.text ?? "" } : {}),
        ...(c.examples?.length
          ? {
              example:
                c.format === "text"
                  ? { header_text: c.examples }
                  : { header_handle: c.examples },
            }
          : {}),
      };
    case "body":
      return {
        type: "BODY",
        text: c.text,
        ...(c.examples.length ? { example: { body_text: [c.examples] } } : {}),
      };
    case "footer":
      return { type: "FOOTER", text: c.text };
    case "buttons":
      return {
        type: "BUTTONS",
        buttons: c.buttons.map((b) =>
          b.type === "url"
            ? {
                type: "URL",
                text: b.text,
                url: b.url,
                ...(b.example ? { example: [b.example] } : {}),
              }
            : b.type === "phone"
              ? { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone }
              : { type: "QUICK_REPLY", text: b.text },
        ),
      };
  }
};

const QUALITIES = new Set<MetaQuality>(["GREEN", "YELLOW", "RED", "UNKNOWN"]);
const quality = (v: unknown): MetaQuality =>
  typeof v === "string" && QUALITIES.has(v.toUpperCase() as MetaQuality)
    ? (v.toUpperCase() as MetaQuality)
    : "UNKNOWN";
const short = (v: unknown, max = 128): string =>
  typeof v === "string" ? v.slice(0, max) : "";

/** Built-in samples for a header example: no report, no patient data, just a placeholder. */
export const SAMPLE_PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
    "",
  ].join("\n"),
  "latin1",
);
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const SAMPLES = {
  document: { name: "sample.pdf", type: "application/pdf", bytes: SAMPLE_PDF },
  image: { name: "sample.png", type: "image/png", bytes: SAMPLE_PNG },
} as const;

/**
 * A connector over the Graph API. It reads the saved connection and the token on every call,
 * so a changed setting or a rotated token is picked up without reinstalling it.
 */
export function graphConnector(): MetaConnector {
  async function call(
    op: keyof MetaConnector,
    path: (c: WaConnection) => string,
    init: {
      method: "GET" | "POST";
      json?: unknown;
      form?: FormData;
      /** Raw bytes, as the resumable upload API takes them, with its own headers. */
      bytes?: Uint8Array;
      headers?: Record<string, string>;
      /** The resumable upload API wants "OAuth <token>" instead of a bearer token. */
      oauth?: boolean;
    },
  ): Promise<Record<string, unknown>> {
    const sending = op === "sendTemplate" || op === "sendText";
    const connection = await readConnection();
    if (!connection) throw new WaError("not_configured");
    const token = (await waSecrets()).accessToken;
    if (!token) throw new WaError("token_missing");
    let response: Response;
    try {
      response = await metaHttp.fetch(
        `${GRAPH_ORIGIN}/${connection.graphVersion}/${path(connection)}`,
        {
          method: init.method,
          headers: {
            authorization: `${init.oauth ? "OAuth" : "Bearer"} ${token}`,
            ...init.headers,
            ...(init.json !== undefined
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(init.json !== undefined
            ? { body: JSON.stringify(init.json) }
            : init.form
              ? { body: init.form }
              : init.bytes
                ? { body: Uint8Array.from(init.bytes) }
                : {}),
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch (e) {
      const cause = (e as { cause?: { code?: unknown } })?.cause?.code;
      const reason: WaErrorCode =
        sending && !(typeof cause === "string" && NEVER_SENT.has(cause))
          ? "uncertain"
          : "meta_unreachable";
      warn(op, reason);
      throw new WaError(reason);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const failure = metaFailure(response.status, body, sending);
      if (failure.code === "token_rejected") forgetWaSecrets();
      warn(op, failure.code, failure.metaCode);
      throw failure;
    }
    if (!body || typeof body !== "object") {
      const reason: WaErrorCode = sending ? "uncertain" : "meta_unreachable";
      warn(op, reason);
      throw new WaError(reason);
    }
    return body as Record<string, unknown>;
  }

  /** Meta's resumable upload API: open a session on the app, send the bytes, get a handle. */
  async function sampleHandle(format: "document" | "image"): Promise<string> {
    const sample = SAMPLES[format];
    const session = await call(
      "createTemplate",
      (c) =>
        `${c.appId}/uploads?file_name=${sample.name}&file_length=${sample.bytes.length}&file_type=${encodeURIComponent(sample.type)}`,
      { method: "POST" },
    );
    const id = typeof session.id === "string" ? session.id : "";
    if (!/^upload:[A-Za-z0-9_=:?&.+%/-]{1,1024}$/.test(id) || id.includes(".."))
      throw new WaError("meta_rejected");
    const uploaded = await call("createTemplate", () => id, {
      method: "POST",
      bytes: sample.bytes,
      headers: { file_offset: "0" },
      oauth: true,
    });
    if (typeof uploaded.h !== "string" || !uploaded.h)
      throw new WaError("meta_rejected");
    return uploaded.h;
  }

  return {
    async sendTemplate(input) {
      const components: Record<string, unknown>[] = [];
      if (input.headerMediaId)
        components.push({
          type: "header",
          parameters: [
            {
              type: "document",
              document: {
                id: input.headerMediaId,
                ...(input.headerFilename
                  ? { filename: input.headerFilename }
                  : {}),
              },
            },
          ],
        });
      if (input.params.length)
        components.push({
          type: "body",
          parameters: input.params.map((text) => ({ type: "text", text })),
        });
      if (input.buttonSuffix)
        components.push({
          type: "button",
          sub_type: "url",
          index: String(input.buttonSuffixIndex ?? 0),
          parameters: [{ type: "text", text: input.buttonSuffix }],
        });
      for (const q of input.quickReplies ?? [])
        components.push({
          type: "button",
          sub_type: "quick_reply",
          index: String(q.index),
          parameters: [{ type: "payload", payload: q.payload }],
        });
      const body = await call(
        "sendTemplate",
        (c) => `${c.phoneNumberId}/messages`,
        {
          method: "POST",
          json: {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: input.to.replace(/^\+/, ""),
            type: "template",
            template: {
              name: input.template.name,
              language: { code: input.template.language },
              ...(components.length ? { components } : {}),
            },
          },
        },
      );
      const id = (body.messages as { id?: unknown }[] | undefined)?.[0]?.id;
      // Meta answered OK but without an id: it may have sent.
      if (typeof id !== "string" || !id) throw new WaError("uncertain");
      return { messageId: id.slice(0, 256) };
    },
    async sendText(input) {
      const to = input.to.replace(/^\+/, "");
      const message = input.buttons?.length
        ? {
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: input.body },
              action: {
                buttons: input.buttons.map((b) => ({
                  type: "reply",
                  reply: { id: b.id, title: b.title },
                })),
              },
            },
          }
        : { type: "text", text: { body: input.body, preview_url: false } };
      const body = await call(
        "sendText",
        (c) => `${c.phoneNumberId}/messages`,
        {
          method: "POST",
          json: {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to,
            ...message,
          },
        },
      );
      const id = (body.messages as { id?: unknown }[] | undefined)?.[0]?.id;
      if (typeof id !== "string" || !id) throw new WaError("uncertain");
      return { messageId: id.slice(0, 256) };
    },
    async uploadMedia(input) {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", input.mimeType);
      form.append(
        "file",
        new Blob([Uint8Array.from(input.bytes)], { type: input.mimeType }),
        input.filename,
      );
      const body = await call(
        "uploadMedia",
        (c) => `${c.phoneNumberId}/media`,
        { method: "POST", form },
      );
      if (typeof body.id !== "string") throw new WaError("meta_rejected");
      return { mediaId: body.id.slice(0, 256) };
    },
    async createTemplate(input) {
      // Meta needs a sample file for a document or image header; the templates lane sends none.
      const components: MetaComponent[] = [];
      for (const c of input.components)
        components.push(
          c.type === "header" &&
            (c.format === "document" || c.format === "image") &&
            !c.examples?.length
            ? { ...c, examples: [await sampleHandle(c.format)] }
            : c,
        );
      const body = await call(
        "createTemplate",
        (c) => `${c.wabaId}/message_templates`,
        {
          method: "POST",
          json: {
            name: input.name,
            language: input.language,
            category: input.category.toUpperCase(),
            components: components.map(toMetaComponent),
          },
        },
      );
      if (typeof body.id !== "string") throw new WaError("meta_rejected");
      return {
        id: body.id.slice(0, 64),
        status: (short(body.status, 32) || "PENDING") as MetaTemplateStatus,
      };
    },
    async getTemplateStatus(id) {
      if (!META_ID.test(id)) throw new WaError("wrong_id");
      const body = await call(
        "getTemplateStatus",
        () => `${id}?fields=status,rejected_reason,quality_score`,
        { method: "GET" },
      );
      const reason = short(body.rejected_reason);
      return {
        status: short(body.status, 32) as MetaTemplateStatus,
        ...(reason && reason !== "NONE" ? { reason } : {}),
        quality: quality(
          (body.quality_score as { score?: unknown } | undefined)?.score,
        ),
      };
    },
    async getPhoneHealth(): Promise<PhoneHealth> {
      const body = await call(
        "getPhoneHealth",
        (c) =>
          `${c.phoneNumberId}?fields=verified_name,name_status,quality_rating,messaging_limit_tier`,
        { method: "GET" },
      );
      return {
        displayName: short(body.verified_name),
        verifiedNameStatus: short(body.name_status, 64),
        quality: quality(body.quality_rating),
        messagingLimit: short(body.messaging_limit_tier, 64),
      };
    },
  };
}

let live: MetaConnector | undefined;
const isLive = (c: MetaConnector) => live !== undefined && c === live;

/**
 * Installs the Graph API connector as `wa.connector` when connection settings and the access token
 * exist, and takes it out again when they don't. A connector someone else installed (the fake Meta
 * in tests and proofs) is left alone. Returns why it is not ready, if it is not.
 */
export async function configureConnector(): Promise<{
  connector: MetaConnector;
  missing?: "not_configured" | "token_missing";
}> {
  if (wa.connector !== notConfigured && !isLive(wa.connector))
    return { connector: wa.connector };
  const connection = await readConnection();
  const token = connection ? (await waSecrets()).accessToken : undefined;
  if (connection && token) {
    live ??= graphConnector();
    wa.connector = live;
    return { connector: live };
  }
  if (isLive(wa.connector)) wa.connector = notConfigured;
  return {
    connector: wa.connector,
    missing: connection ? "token_missing" : "not_configured",
  };
}
