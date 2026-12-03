import { deps, istDate } from "../platform/store.js";
import { waHooks } from "./hooks.js";
import { WA_KEYS } from "./keys.js";
import { readConnection } from "./meta-client.js";
import { secretsPresent } from "./secrets.js";
import type { PhoneHealth } from "./types.js";

/** Storage keys this lane adds, all under OCTA#WA# on the config table. */
export const WA_CONNECTOR_KEYS = {
  /** Last Test connection: sk CURRENT { okAt, health, failedAt, reason }. */
  test: "OCTA#WA#CONNECTION#TEST",
  /** Under WA_KEYS.webhook: last signed arrival. */
  webhookLastSk: "LAST",
  /** Under WA_KEYS.webhook: inbound count for an IST day and message type. */
  inboundSk: (istDay: string, type: string) => `IN#${istDay}#${type}`,
  /** Under WA_KEYS.webhook: the last phone number quality / tier event from Meta. */
  phoneEventSk: "PHONE",
  /** Under WA_KEYS.request(key). */
  requestSk: "CURRENT",
  /** Under WA_KEYS.budget(hour). */
  budgetSk: "COUNT",
} as const;

export type TestRecord = {
  okAt?: string;
  health?: PhoneHealth;
  failedAt?: string;
  reason?: string;
};

export async function readTestRecord(): Promise<TestRecord> {
  const item = await deps.db.get(
    deps.tables.config,
    WA_CONNECTOR_KEYS.test,
    "CURRENT",
  );
  return {
    ...(typeof item?.okAt === "string" ? { okAt: item.okAt } : {}),
    ...(item?.health && typeof item.health === "object"
      ? { health: item.health as PhoneHealth }
      : {}),
    ...(typeof item?.failedAt === "string" ? { failedAt: item.failedAt } : {}),
    ...(typeof item?.reason === "string" ? { reason: item.reason } : {}),
  };
}

/** A value, or null with a reason: never 0 for something we could not read. */
type Known<T> =
  | { value: T; reason?: undefined }
  | { value: null; reason: string };
async function known<T>(read: () => Promise<T>): Promise<Known<T>> {
  try {
    return { value: await read() };
  } catch {
    return { value: null, reason: "unavailable" };
  }
}

/** W1.5: everything the Connection tab's health panel shows. Totals only; no number, no text. */
export async function healthSnapshot() {
  const today = istDate(deps.now());
  const [secrets, connection, test, deliveries, templates, webhook, phone] =
    await Promise.all([
      known(secretsPresent),
      known(async () => (await readConnection()) !== null),
      known(readTestRecord),
      known(() => waHooks.delivery.countsForDay(today)),
      known(() => waHooks.templates.countsByStatus()),
      known(async () => {
        const { items } = await deps.db.query(
          deps.tables.config,
          WA_KEYS.webhook,
        );
        const last = items.find(
          (i) => i.sk === WA_CONNECTOR_KEYS.webhookLastSk,
        );
        const prefix = WA_CONNECTOR_KEYS.inboundSk(today, "");
        const inbound: Record<string, number> = {};
        for (const i of items)
          if (i.sk.startsWith(prefix))
            inbound[i.sk.slice(prefix.length)] = Number(i.count ?? 0);
        return {
          lastAt: typeof last?.at === "string" ? last.at : null,
          inboundToday: inbound,
        };
      }),
      known(async () => {
        const item = await deps.db.get(
          deps.tables.config,
          WA_KEYS.webhook,
          WA_CONNECTOR_KEYS.phoneEventSk,
        );
        return item
          ? {
              event: String(item.event ?? ""),
              limit: String(item.limit ?? ""),
              at: String(item.at ?? ""),
            }
          : null;
      }),
    ]);
  const health = test.value?.health;
  return {
    day: today,
    connectionSaved: connection.value,
    secrets: secrets.value ?? {
      accessToken: null,
      appSecret: null,
      verifyToken: null,
    },
    lastTest: test.value
      ? {
          okAt: test.value.okAt ?? null,
          failedAt: test.value.failedAt ?? null,
          reason: test.value.reason ?? null,
        }
      : null,
    phone: health
      ? {
          displayName: health.displayName,
          verifiedNameStatus: health.verifiedNameStatus,
          quality: health.quality,
          messagingLimit: health.messagingLimit,
          checkedAt: test.value?.okAt ?? null,
        }
      : null,
    phoneEvent: phone.value,
    deliveriesToday: deliveries.value,
    templatesByStatus: templates.value,
    lastWebhookAt: webhook.value?.lastAt ?? null,
    inboundToday: webhook.value?.inboundToday ?? null,
    unavailable: Object.entries({
      secrets,
      connection,
      test,
      deliveries,
      templates,
      webhook,
      phone,
    })
      .filter(([, k]) => k.value === null && k.reason)
      .map(([name]) => name),
  };
}
