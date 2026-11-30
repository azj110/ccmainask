/**
 * Storage keys for WhatsApp on the existing config table (pk/sk, as platform/store.ts).
 * Versioned records keep `CURRENT` plus `V#<10-digit version>`, as Settings does.
 */
export const WA_KEYS = {
  /** Master switch: { enabled }. */
  switch: "OCTA#WA#SWITCH",
  /** Connection settings (no secrets). */
  connection: "OCTA#WA#CONNECTION",
  /** One partition per template: sk CURRENT, V#…, and its approval trail. */
  template: (templateId: string) => `OCTA#WA#TEMPLATE#${templateId}`,
  /** Index of every template id. */
  templates: "OCTA#WA#TEMPLATES",
  /** One partition per user: sk CURRENT plus H#<at> history. */
  consent: (userId: string) => `OCTA#WA#CONSENT#${userId}`,
  /** Delivery records by IST day. */
  delivery: (istDay: string) => `OCTA#WA#DELIVERY#${istDay}`,
  /** Meta message id → delivery record, for status webhooks. */
  message: (messageId: string) => `OCTA#WA#MESSAGE#${messageId}`,
  /** Request key → outcome, so a retried send never goes twice. */
  request: (requestKey: string) => `OCTA#WA#REQUEST#${requestKey}`,
  /** Hourly sending budget counter. */
  budget: (hour: string) => `OCTA#WA#BUDGET#${hour}`,
  /** Webhook bookkeeping: last arrival, inbound counts by day. */
  webhook: "OCTA#WA#WEBHOOK",
} as const;

export const versionSk = (version: number) =>
  `V#${String(version).padStart(10, "0")}`;
