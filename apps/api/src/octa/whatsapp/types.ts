/**
 * Shared WhatsApp types (docs/whatsapp/PRD.md). Every lane builds on these; change them only in a
 * lane that owns this file. WhatsApp carries totals and rates only: no type here holds a patient
 * field, and none may be added.
 */

/** Connection settings an admin saves. Secrets are never here: they live in SSM. */
export type WaConnection = {
  wabaId: string;
  phoneNumberId: string;
  appId: string;
  /** Graph API version such as "v21.0". */
  graphVersion: string;
};

export type TemplateCategory = "utility" | "marketing";
/** Our own approval: maker-checker between two admins, before Meta sees it. */
export type TemplateOurStatus =
  | "draft"
  | "awaiting_admin"
  | "rejected_by_admin"
  | "with_meta"
  | "approved"
  | "rejected_by_meta"
  | "paused"
  | "disabled"
  | "retired";
/** Meta's statuses as its API and webhook spell them. */
export type MetaTemplateStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "PAUSED"
  | "DISABLED"
  | "IN_APPEAL"
  | "PENDING_DELETION"
  | "DELETED"
  | "FLAGGED"
  | "REINSTATED"
  | "LIMIT_EXCEEDED";
export type MetaQuality = "GREEN" | "YELLOW" | "RED" | "UNKNOWN";

/** A variable a template may use; the catalogue (templates lane) lists them. */
export type CatalogueField = {
  key: string;
  label: string;
  sample: string;
};

export type TemplateHeader =
  | { type: "none" }
  | { type: "text"; text: string }
  | { type: "document" }
  | { type: "image" };
export type TemplateButton =
  | { type: "url"; text: string; url: string; suffixField?: string }
  | { type: "phone"; text: string; phone: string }
  /** A quick reply: a tap comes back as its payload (set per send) or, without one, as its text. */
  | { type: "quick_reply"; text: string };

/** One version of a template as the builder holds it. Body uses `{{field.key}}` placeholders. */
export type TemplateVersion = {
  templateId: string;
  version: number;
  /** Meta's name for this version, e.g. unit_alert or unit_alert_v2. */
  metaName: string;
  language: string;
  category: TemplateCategory;
  header: TemplateHeader;
  body: string;
  footer?: string;
  buttons: TemplateButton[];
  /** Catalogue keys in the order Meta numbers them ({{1}}, {{2}}, …). */
  fields: string[];
  status: TemplateOurStatus;
  metaId?: string;
  metaStatus?: MetaTemplateStatus;
  metaReason?: string;
  quality?: MetaQuality;
  madeBy: string;
  madeAt: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionComment?: string;
};

/** Consent to WhatsApp for one user. */
export type ConsentState = "none" | "opted_in" | "opted_out";
export type ConsentMethod = "written_form" | "email" | "in_app" | "whatsapp";
export type Consent = {
  userId: string;
  state: ConsentState;
  at: string;
  by: string;
  method?: ConsentMethod;
  note?: string;
};

/** Why a message was sent. Triggers come in phase 2. */
export type SendReason =
  | { kind: "test"; by: string }
  | { kind: "trigger"; triggerId: string; version: number };

export type DeliveryStatus =
  | "switched_off"
  | "refused"
  | "failed"
  | "uncertain"
  | "sent"
  | "delivered"
  | "read";
export type DeliveryRecord = {
  id: string;
  requestKey: string;
  at: string;
  userId: string;
  /** Last four digits only. */
  numberTail: string;
  templateId: string;
  templateVersion: number;
  reason: SendReason;
  status: DeliveryStatus;
  /** Plain reason code for refused / failed / uncertain, e.g. no_consent, meta_131026. */
  reasonCode?: string;
  messageId?: string;
  trail: { status: DeliveryStatus; at: string; reasonCode?: string }[];
};

/** What a caller asks the send path for. */
export type SendRequest = {
  userId: string;
  templateId: string;
  /** Values for the template's fields, by catalogue key. */
  values: Record<string, string>;
  /** A PDF for a document header: report bytes, never patient rows. */
  document?: { filename: string; bytes: Uint8Array };
  reason: SendReason;
  /** One key per intended message: a retry with the same key never sends twice. */
  requestKey: string;
  /** Payloads for the template's quick-reply buttons, in their order (C3); missing = Meta returns the text. */
  quickReplyPayloads?: string[];
};
/**
 * Free text inside the recipient's 24-hour reply window (C1), with up to three reply buttons. The body is
 * written by our own code (staff texts are redacted): it is sent, never logged or stored by the send path.
 */
export type TextSendRequest = {
  userId: string;
  body: string;
  buttons?: { id: string; title: string }[];
  reason: SendReason;
  requestKey: string;
};

export type SendOutcome =
  | { status: "sent"; messageId: string; deliveryId: string }
  | {
      status: "switched_off" | "refused" | "failed" | "uncertain";
      reasonCode: string;
      deliveryId?: string;
    };

/** Health shown on the Connection tab. */
export type PhoneHealth = {
  displayName: string;
  verifiedNameStatus: string;
  quality: MetaQuality;
  /** Meta's messaging limit tier, e.g. TIER_250, TIER_1K. */
  messagingLimit: string;
};
