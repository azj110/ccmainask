import { deps, istDate, type Item } from "../platform/store.js";
import { WA_KEYS } from "./keys.js";
import type { DeliveryRecord, DeliveryStatus, SendReason } from "./types.js";

/**
 * The delivery log (PRD W3.6). One partition per IST day, sk `<at>#<id>` so a day reads in time
 * order; `OCTA#WA#MESSAGE#<messageId>` points a status webhook at its record. A record holds the
 * template id and version, the user id, the last four digits and the status trail: never message
 * text, never values. Records are copied field by field, so nothing else can slip in.
 */

export const DELIVERY_STATUSES = [
  "switched_off",
  "refused",
  "failed",
  "uncertain",
  "sent",
  "delivered",
  "read",
] as const satisfies readonly DeliveryStatus[];

const code = (v: unknown): string | undefined =>
  typeof v === "string" && /^[a-z0-9_.:-]{1,64}$/i.test(v) ? v : undefined;
const isStatus = (v: unknown): v is DeliveryStatus =>
  (DELIVERY_STATUSES as readonly unknown[]).includes(v);

const cleanReason = (r: SendReason): SendReason =>
  r.kind === "test"
    ? { kind: "test", by: String(r.by) }
    : {
        kind: "trigger",
        triggerId: String(r.triggerId),
        version: Number(r.version),
      };

const cleanTrail = (trail: unknown): DeliveryRecord["trail"] =>
  (Array.isArray(trail) ? trail : [])
    .filter((t) => isStatus((t as { status?: unknown })?.status))
    .map(
      (t: { status: DeliveryStatus; at?: unknown; reasonCode?: unknown }) => {
        const reasonCode = code(t.reasonCode);
        return {
          status: t.status,
          at: String(t.at ?? ""),
          ...(reasonCode ? { reasonCode } : {}),
        };
      },
    );

/** Only the record's own fields, each in its own shape. */
export function cleanRecord(r: DeliveryRecord): DeliveryRecord {
  const reasonCode = code(r.reasonCode);
  const messageId = typeof r.messageId === "string" ? r.messageId : undefined;
  return {
    id: String(r.id),
    requestKey: String(r.requestKey),
    at: new Date(r.at).toISOString(),
    userId: String(r.userId),
    numberTail: /^\d{4}$/.test(String(r.numberTail))
      ? String(r.numberTail)
      : "",
    templateId: String(r.templateId),
    templateVersion: Number(r.templateVersion),
    reason: cleanReason(r.reason),
    status: isStatus(r.status) ? r.status : "uncertain",
    ...(reasonCode ? { reasonCode } : {}),
    ...(messageId ? { messageId } : {}),
    trail: cleanTrail(r.trail),
  };
}

const recordSk = (r: DeliveryRecord) => `${r.at}#${r.id}`;
const fromItem = (item: Item): DeliveryRecord => {
  const { pk, sk, version, ...rest } = item;
  void pk;
  void sk;
  void version;
  return cleanRecord(rest as unknown as DeliveryRecord);
};

/** waHooks.delivery.record */
export async function recordDelivery(record: DeliveryRecord): Promise<void> {
  const r = cleanRecord(record);
  const pk = WA_KEYS.delivery(istDate(new Date(r.at)));
  const sk = recordSk(r);
  const ok = await deps.db.transact([
    {
      table: deps.tables.config,
      item: { pk, sk, ...r, version: 1 },
      ifNew: true,
    },
    ...(r.messageId
      ? [
          {
            table: deps.tables.config,
            item: {
              pk: WA_KEYS.message(r.messageId),
              sk: "CURRENT",
              deliveryPk: pk,
              deliverySk: sk,
            },
            ifNew: true,
          },
        ]
      : []),
  ]);
  if (!ok) throw new Error("delivery record exists");
}

/** sent < delivered < read; a later webhook never moves a message backwards. */
const RANK: Partial<Record<DeliveryStatus, number>> = {
  sent: 1,
  delivered: 2,
  read: 3,
};

/** waHooks.delivery.onStatus. Unknown message ids are ignored. */
export async function onDeliveryStatus(event: {
  messageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  at: string;
  reasonCode?: string;
}): Promise<void> {
  if (!isStatus(event.status)) return;
  const index = await deps.db.get(
    deps.tables.config,
    WA_KEYS.message(String(event.messageId)),
    "CURRENT",
  );
  if (typeof index?.deliveryPk !== "string") return;
  const reasonCode = code(event.reasonCode);
  const entry = {
    status: event.status,
    at: String(event.at),
    ...(reasonCode ? { reasonCode } : {}),
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const item = await deps.db.get(
      deps.tables.config,
      index.deliveryPk,
      String(index.deliverySk),
    );
    if (!item) return;
    const current = fromItem(item);
    // A retried webhook adds nothing.
    if (
      current.trail.some((t) => t.status === entry.status && t.at === entry.at)
    )
      return;
    let status = current.status;
    let finalReason = current.reasonCode;
    if (event.status === "failed") {
      // A message already delivered or read stays so; the failure still shows in the trail.
      if (!["delivered", "read"].includes(status)) {
        status = "failed";
        finalReason = reasonCode ?? "meta_failed";
      }
    } else if (
      status !== "failed" &&
      (RANK[event.status] ?? 0) > (RANK[status] ?? 0)
    ) {
      status = event.status;
    }
    const version = Number(item.version ?? 1);
    const next: DeliveryRecord = {
      ...current,
      status,
      trail: [...current.trail, entry],
    };
    if (finalReason) next.reasonCode = finalReason;
    const ok = await deps.db.transact([
      {
        table: deps.tables.config,
        item: { pk: item.pk, sk: item.sk, ...next, version: version + 1 },
        ifVersion: version,
      },
    ]);
    if (ok) return;
  }
}

async function dayRecords(istDay: string): Promise<DeliveryRecord[]> {
  const out: DeliveryRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(
      deps.tables.config,
      WA_KEYS.delivery(istDay),
      { ...(cursor ? { cursor } : {}) },
    );
    out.push(...page.items.map(fromItem));
    cursor = page.cursor;
  } while (cursor);
  return out;
}

/** waHooks.delivery.countsForDay */
export async function countsForDay(
  istDay: string,
): Promise<Partial<Record<DeliveryStatus, number>>> {
  const counts: Partial<Record<DeliveryStatus, number>> = {};
  for (const r of await dayRecords(istDay))
    counts[r.status] = (counts[r.status] ?? 0) + 1;
  return counts;
}

export const MAX_LOG_DAYS = 31;
export const MAX_LOG_ROWS = 1000;

/** Each IST day from..to inclusive ("YYYY-MM-DD"). */
export const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (
    let t = Date.parse(from + "T00:00:00Z");
    t <= Date.parse(to + "T00:00:00Z");
    t += 86_400_000
  )
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

/** Newest first, at most MAX_LOG_ROWS. The caller has checked the range. */
export async function queryDelivery(filter: {
  from: string;
  to: string;
  status?: DeliveryStatus;
  templateId?: string;
  userId?: string;
}): Promise<{ records: DeliveryRecord[]; truncated: boolean }> {
  const records: DeliveryRecord[] = [];
  for (const day of daysBetween(filter.from, filter.to).reverse()) {
    const rows = (await dayRecords(day)).reverse();
    for (const r of rows) {
      if (filter.status && r.status !== filter.status) continue;
      if (filter.templateId && r.templateId !== filter.templateId) continue;
      if (filter.userId && r.userId !== filter.userId) continue;
      records.push(r);
      if (records.length > MAX_LOG_ROWS)
        return { records: records.slice(0, MAX_LOG_ROWS), truncated: true };
    }
  }
  return { records, truncated: false };
}
