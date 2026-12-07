/**
 * What staff WhatsApp keeps (lane am-staff-wa), on the config table beside the ledger:
 * - the reply window: each person's last inbound message time (US-2.3);
 * - the outbound index: Meta message id → what it was about, so a tap or a reply-to resolves its action;
 * - each person's recent action messages, for a free-text reply that names none (Flow 2.4);
 * - the claim per message key, so a message is never sent twice;
 * - the quiet-hours queue (US-2.17), keeping each message's key;
 * - the daily budget split between staff and other sends (US-2.18);
 * - the one open question per person (US-2.8);
 * - the staff message log (`staff_message_log`): kinds, statuses and redacted reply text only, never a number.
 */
import { randomUUID } from "node:crypto";
import type { Notice, StaffMessage, StaffSendResult } from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";
import { istDay } from "../settings/calendar.js";

export const STAFF_KEYS = {
  window: "STAFFWA#WINDOW",
  out: (messageId: string) => `STAFFWA#OUT#${messageId}`,
  recent: (userId: string) => `STAFFWA#RECENT#${userId}`,
  claim: (key: string) => `STAFFWA#CLAIM#${key}`,
  quiet: "STAFFWA#QUIET",
  budget: "STAFFWA#BUDGET",
  ask: (userId: string) => `STAFFWA#ASK#${userId}`,
  inbound: (hash: string) => `STAFFWA#IN#${hash}`,
  log: (day: string) => `STAFFWA#LOG#${day}`,
} as const;

/** What an outbound message was about; enough for a tap, a reply-to and the email fallback. */
export type OutboundRef = {
  userId: string;
  ref: StaffMessage["ref"];
  /** The notice kind the email fallback uses. */
  kind: string;
  link: string;
  summary: string;
  buttons: string[];
  at: string;
};

/** A message waiting for quiet hours to end, with how it is to be delivered. */
export type Queued = {
  message: StaffMessage;
  alsoEmail: boolean;
  fallback?: Notice;
};

/** A question the server asked and is waiting on. */
export type Ask =
  | {
      kind: "which_action";
      options: string[];
      rawText: string;
      /** A button tap waiting for its action, e.g. "accept". */
      tap?: string;
      at: string;
    }
  | {
      kind: "which_item";
      options: string[];
      code: string;
      rest: string;
      rawText: string;
      at: string;
    }
  | { kind: "reason"; actionId: string; at: string }
  | { kind: "lost_reason"; itemId: string; rawText: string; at: string }
  | { kind: "unclear"; rawText: string; at: string };

export type LogRow = {
  userId: string;
  direction: "out" | "in";
  kind: string;
  ref?: StaffMessage["ref"];
  status: string;
  reason?: string;
  /** Inbound text, redacted (US-2.8): the original reply, kept whatever it meant. */
  text?: string;
};

let logSeq = 0;

export class StaffStore {
  constructor(
    private readonly db: Db,
    private readonly table: string,
    private readonly now: () => Date,
  ) {}

  // ---------------------------------------------------------------- reply window
  async lastInbound(userId: string): Promise<string | null> {
    const i = await this.db.get(this.table, STAFF_KEYS.window, userId);
    return typeof i?.at === "string" ? i.at : null;
  }
  async markInbound(userId: string, at: string): Promise<void> {
    const prev = await this.lastInbound(userId);
    if (prev && prev >= at) return;
    await this.db.transact([
      { table: this.table, item: { pk: STAFF_KEYS.window, sk: userId, at } },
    ]);
  }

  // ---------------------------------------------------------------- outbound index
  async recordOutbound(messageId: string, o: OutboundRef): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.out(messageId), sk: "REF", ...o },
      },
      ...(o.ref.kind === "action"
        ? [
            {
              table: this.table,
              item: {
                pk: STAFF_KEYS.recent(o.userId),
                sk: o.ref.id,
                actionId: o.ref.id,
                at: o.at,
              },
            },
          ]
        : []),
    ]);
  }
  async outbound(messageId: string): Promise<OutboundRef | null> {
    const i = await this.db.get(this.table, STAFF_KEYS.out(messageId), "REF");
    return i ? (i as unknown as OutboundRef) : null;
  }
  /** Actions this person was messaged about since `since` (ISO), newest first. */
  async recentActions(userId: string, since: string): Promise<string[]> {
    const page = await this.db.query(this.table, STAFF_KEYS.recent(userId));
    return page.items
      .filter((i) => String(i.at) >= since)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .map((i) => String(i.actionId));
  }

  // ---------------------------------------------------------------- claim once per message key
  /** true = this caller owns the key now; false = it was claimed before (its result, if any, is returned). */
  async claim(
    key: string,
  ): Promise<{ owned: true } | { owned: false; result: StaffSendResult }> {
    const at = this.now().toISOString();
    const ok = await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.claim(key), sk: "C", state: "claimed", at },
        ifNew: true,
      },
    ]);
    if (ok) return { owned: true };
    const prior = await this.db.get(this.table, STAFF_KEYS.claim(key), "C");
    const result = prior?.result as StaffSendResult | undefined;
    return {
      owned: false,
      result: result ?? { status: "held", reason: "in_progress" },
    };
  }
  async settle(key: string, result: StaffSendResult): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: STAFF_KEYS.claim(key),
          sk: "C",
          state: "done",
          at: this.now().toISOString(),
          result,
        },
      },
    ]);
  }
  /** A certain non-send (nothing left the building) frees the key, so a later run may try again. */
  async release(key: string): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.claim(key), sk: "C" },
        remove: true,
      },
    ]);
  }

  // ---------------------------------------------------------------- quiet-hours queue
  async enqueue(key: string, q: Queued): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: STAFF_KEYS.quiet,
          sk: key,
          queued: q as unknown as Record<string, unknown>,
          at: this.now().toISOString(),
        },
        ifNew: true,
      },
    ]);
  }
  async queued(): Promise<{ key: string; queued: Queued }[]> {
    const out: { key: string; queued: Queued }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, STAFF_KEYS.quiet, {
        ...(cursor ? { cursor } : {}),
        limit: 200,
      });
      for (const i of page.items)
        out.push({ key: i.sk, queued: i.queued as Queued });
      cursor = page.cursor;
    } while (cursor);
    return out;
  }
  async dequeue(key: string): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.quiet, sk: key },
        remove: true,
      },
    ]);
  }

  // ---------------------------------------------------------------- daily budget (US-2.18)
  /**
   * Takes one business-started conversation from today's limit. Staff may use the whole limit except what
   * other sends already used; other sends never touch the staff share.
   */
  async takeBudget(
    who: "staff" | "other",
    limit: number,
    staffShare: number,
  ): Promise<boolean> {
    const day = istDay(this.now());
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await this.db.get(this.table, STAFF_KEYS.budget, day);
      const staff = Number(cur?.staff ?? 0);
      const other = Number(cur?.other ?? 0);
      const version = Number(cur?.version ?? 0);
      const ok =
        who === "staff"
          ? staff + other + 1 <= limit
          : other + 1 + Math.max(staffShare, staff) <= limit;
      if (!ok) return false;
      const item: Item = {
        pk: STAFF_KEYS.budget,
        sk: day,
        staff: staff + (who === "staff" ? 1 : 0),
        other: other + (who === "other" ? 1 : 0),
        version: version + 1,
      };
      if (
        await this.db.transact([
          {
            table: this.table,
            item,
            ...(version ? { ifVersion: version } : { ifNew: true }),
          },
        ])
      )
        return true;
    }
    return false;
  }
  async budgetUsed(day: string): Promise<{ staff: number; other: number }> {
    const cur = await this.db.get(this.table, STAFF_KEYS.budget, day);
    return { staff: Number(cur?.staff ?? 0), other: Number(cur?.other ?? 0) };
  }

  // ---------------------------------------------------------------- one open question per person
  async ask(userId: string): Promise<Ask | null> {
    const i = await this.db.get(this.table, STAFF_KEYS.ask(userId), "CURRENT");
    return i ? (i.ask as Ask) : null;
  }
  async setAsk(userId: string, ask: Ask): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: STAFF_KEYS.ask(userId),
          sk: "CURRENT",
          ask: ask as unknown as Record<string, unknown>,
        },
      },
    ]);
  }
  async clearAsk(userId: string): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.ask(userId), sk: "CURRENT" },
        remove: true,
      },
    ]);
  }

  // ---------------------------------------------------------------- inbound once per Meta message id
  async claimInbound(hash: string): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: STAFF_KEYS.inbound(hash),
          sk: "C",
          at: this.now().toISOString(),
        },
        ifNew: true,
      },
    ]);
  }
  async releaseInbound(hash: string): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: { pk: STAFF_KEYS.inbound(hash), sk: "C" },
        remove: true,
      },
    ]);
  }

  // ---------------------------------------------------------------- staff message log
  async log(row: LogRow): Promise<void> {
    const now = this.now();
    const at = now.toISOString();
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: STAFF_KEYS.log(istDay(now)),
          // A process counter keeps rows written in the same millisecond in order.
          sk: `${at}#s${(++logSeq).toString(36).padStart(8, "0")}#${randomUUID()}`,
          at,
          ...row,
        },
        ifNew: true,
      },
    ]);
  }
  async logFor(day: string): Promise<(LogRow & { at: string })[]> {
    const page = await this.db.query(this.table, STAFF_KEYS.log(day));
    return page.items as unknown as (LogRow & { at: string })[];
  }
}
