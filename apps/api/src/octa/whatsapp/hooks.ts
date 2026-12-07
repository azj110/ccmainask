import type {
  DeliveryRecord,
  DeliveryStatus,
  MetaQuality,
  MetaTemplateStatus,
  SendOutcome,
  SendRequest,
  TemplateOurStatus,
  TemplateVersion,
  TextSendRequest,
} from "./types.js";

/**
 * How the WhatsApp lanes call each other without importing each other's files.
 * Each lane installs its own part when its routes file loads (routes.ts imports all three):
 * - wa-templates installs `templates`
 * - wa-recipients installs `recipients` and `delivery`
 * - wa-connector installs `send` (and calls the others from the webhook and the send path)
 * The defaults refuse or do nothing, so a missing lane can never cause a send.
 */
export type RecipientCheck =
  | { ok: true; phoneE164: string; numberTail: string }
  | {
      ok: false;
      reasonCode:
        | "no_user"
        | "inactive"
        | "no_number"
        | "no_consent"
        | "opted_out";
    };

export type WaHooks = {
  templates: {
    /** The version to send: approved by an admin and by Meta, not retired. Otherwise null. */
    sendable(templateId: string): Promise<TemplateVersion | null>;
    /** Template status from Meta's webhook or a refresh. Match by metaId, else by metaName. */
    onMetaStatus(event: {
      metaId?: string;
      metaName?: string;
      status: MetaTemplateStatus;
      reason?: string;
    }): Promise<void>;
    onMetaQuality(event: {
      metaId?: string;
      metaName?: string;
      quality: MetaQuality;
    }): Promise<void>;
    /** For the health panel. */
    countsByStatus(): Promise<Partial<Record<TemplateOurStatus, number>>>;
    /** Every template with a sendable version, for pickers (test send now, triggers later). */
    listSendable(): Promise<
      Pick<
        TemplateVersion,
        "templateId" | "version" | "metaName" | "language"
      >[]
    >;
    /** The catalogue's sample value for each field key. */
    samples(): Promise<Record<string, string>>;
  };
  recipients: {
    /** Can this user receive WhatsApp now: active, valid number, opted in, not opted out. */
    check(userId: string): Promise<RecipientCheck>;
    /** An inbound STOP / START from Meta's webhook; unknown numbers are ignored. */
    onKeyword(
      phoneE164: string,
      keyword: "STOP" | "START",
      sentAt?: string,
    ): Promise<void>;
  };
  delivery: {
    /** Writes a new delivery record (and its message-id index when it has one). */
    record(record: DeliveryRecord): Promise<void>;
    /** A status webhook for a message we sent; unknown message ids are ignored. */
    onStatus(event: {
      messageId: string;
      status: Extract<DeliveryStatus, "sent" | "delivered" | "read" | "failed">;
      at: string;
      reasonCode?: string;
    }): Promise<void>;
    /** For the health panel: today's counts by status (IST day "YYYY-MM-DD"). */
    countsForDay(
      istDay: string,
    ): Promise<Partial<Record<DeliveryStatus, number>>>;
  };
  /** The one send path (W1.6). */
  send(request: SendRequest): Promise<SendOutcome>;
  /** Free text inside the reply window (C1), with the same switch, key, recipient and budget rules. */
  sendText(request: TextSendRequest): Promise<SendOutcome>;
};

export const defaultHooks = (): WaHooks => ({
  templates: {
    sendable: async () => null,
    onMetaStatus: async () => {},
    onMetaQuality: async () => {},
    countsByStatus: async () => ({}),
    listSendable: async () => [],
    samples: async () => ({}),
  },
  recipients: {
    check: async () => ({ ok: false, reasonCode: "no_consent" }),
    onKeyword: async () => {},
  },
  delivery: {
    record: async () => {},
    onStatus: async () => {},
    countsForDay: async () => ({}),
  },
  send: async () => ({ status: "refused", reasonCode: "not_configured" }),
  sendText: async () => ({ status: "refused", reasonCode: "not_configured" }),
});

/** Process-wide, like `wa` in connector.ts. */
export const waHooks: WaHooks = defaultHooks();
