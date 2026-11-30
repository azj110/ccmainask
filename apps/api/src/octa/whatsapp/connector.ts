import type {
  MetaQuality,
  MetaTemplateStatus,
  PhoneHealth,
  TemplateCategory,
} from "./types.js";

/**
 * The only way WhatsApp code reaches Meta. wa-connector supplies the real Graph API client;
 * tests and proofs use fake-meta.ts. Until a connector is configured every call refuses with
 * `not_configured`, so nothing can reach Meta by accident.
 */
export type MetaComponent =
  | {
      type: "header";
      format: "text" | "document" | "image";
      text?: string;
      examples?: string[];
    }
  | { type: "body"; text: string; examples: string[] }
  | { type: "footer"; text: string }
  | {
      type: "buttons";
      buttons: (
        | { type: "url"; text: string; url: string; example?: string }
        | { type: "phone"; text: string; phone: string }
      )[];
    };

export type MetaConnector = {
  /** Sends an approved template. `to` is E.164 (+91…). Resolves with Meta's message id. */
  sendTemplate(input: {
    to: string;
    template: { name: string; language: string };
    /** Body parameters in order ({{1}}, {{2}}, …). */
    params: string[];
    /** Media id from uploadMedia for a document or image header. */
    headerMediaId?: string;
    headerFilename?: string;
    /** Suffix for a URL button with a variable. */
    buttonSuffix?: string;
    requestKey: string;
  }): Promise<{ messageId: string }>;
  uploadMedia(input: {
    filename: string;
    mimeType: "application/pdf" | "image/png" | "image/jpeg";
    bytes: Uint8Array;
  }): Promise<{ mediaId: string }>;
  createTemplate(input: {
    name: string;
    language: string;
    category: TemplateCategory;
    components: MetaComponent[];
  }): Promise<{ id: string; status: MetaTemplateStatus }>;
  getTemplateStatus(id: string): Promise<{
    status: MetaTemplateStatus;
    reason?: string;
    quality?: MetaQuality;
  }>;
  getPhoneHealth(): Promise<PhoneHealth>;
};

/** Reason codes a connector throws with. Never carries a token or a message body. */
export type WaErrorCode =
  | "not_configured"
  | "token_missing"
  | "token_rejected"
  | "wrong_id"
  | "meta_unreachable"
  | "meta_rejected"
  | "rate_limited"
  | "uncertain";
export class WaError extends Error {
  constructor(
    readonly code: WaErrorCode,
    /** Meta's numeric error code when it gave one. */
    readonly metaCode?: number,
  ) {
    super(code);
    this.name = "WaError";
  }
}

const refuse = async (): Promise<never> => {
  throw new WaError("not_configured");
};
export const notConfigured: MetaConnector = {
  sendTemplate: refuse,
  uploadMedia: refuse,
  createTemplate: refuse,
  getTemplateStatus: refuse,
  getPhoneHealth: refuse,
};

/** Process-wide injection point, like `deps` in platform/store.ts. Tests restore what they change. */
export const wa: { connector: MetaConnector } = { connector: notConfigured };
