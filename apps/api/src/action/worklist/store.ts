/**
 * The worklist's records (lane am-worklist) on the platform config table. Keys in keys.ts. Items carry a
 * version (optimistic concurrency, as the ledger's store): a reply and a job never overwrite each other.
 * Writes that must happen once per day are guarded by a claim item written with ifNew.
 */
import type { WorklistItem } from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";
import { addDays } from "../settings/calendar.js";
import {
  CLAIM_PK,
  claimSk,
  escPk,
  escSk,
  itemSk,
  leadPk,
  listPk,
  openPk,
  parseItemId,
  silentPk,
  silentSk,
  unitPk,
  unitSk,
} from "./keys.js";

/** An item as stored: the contract's item plus what the jobs need beside it. */
export interface ItemRecord {
  item: WorklistItem;
  /** The SLM's name as the CRM holds it, for the Unit Head's views (staff, never patient). */
  slmName: string;
  /** Sent again from an earlier list because the data day was not complete (US-2.13). */
  carried: boolean;
  /** The SLM has been told once that a "done" was not confirmed (US-2.10). */
  toldNotVerified?: boolean;
  // --- am-worklist-ui --- where and when the last reply came from (WhatsApp or the website)
  replyChannel?: "whatsapp" | "website";
  repliedAt?: string;
  // --- end am-worklist-ui ---
}

// --- am-worklist-ui ---
/** How an SLM first opened a day's list: the website page, the WhatsApp "Show list", or a reply. */
export type OpenedVia = "website" | "whatsapp" | "reply" | "claude";
export interface Opened {
  slmId: string;
  day: string;
  at: string;
  via: OpenedVia;
}
/** An SLM who neither opened nor answered their last lists (Flow 2.1: silent for 2 working days). */
export interface SilentFlag {
  unitKey: string;
  slmId: string;
  slmName: string;
  /** The day the flag was raised (the job's IST day). */
  day: string;
  /** The list days that went unopened and unanswered, newest first. */
  listDays: string[];
}
// --- end am-worklist-ui ---

/** One SLM's list for one day, as the unit's views and the digest read it. */
export interface ListSummary {
  unitKey: string;
  slmId: string;
  slmName: string;
  day: string;
  count: number;
  /** Leads that qualified before the cap; null for a carried list (no new ranking). */
  qualifying: number | null;
  carried: boolean;
  notice: string | null;
  sentAt: string | null;
  sendStatus: string | null;
}

export interface LeadEpisode {
  unitKey: string;
  crmLeadId: string;
  slmId: string;
  slmName: string;
  firstListedOn: string;
  firstSentAt: string | null;
}

export interface Escalation {
  unitKey: string;
  crmLeadId: string;
  slmId: string;
  slmName: string;
  firstListedOn: string;
  escalatedOn: string;
  hours: number;
  department: string;
  resolvedOn: string | null;
}

const CHUNK = 25;

export class WorklistStore {
  constructor(
    readonly db: Db,
    readonly table: string,
  ) {}

  // ---------------------------------------------------------------- claims

  /** true when this step is newly claimed; false when it was claimed before (a re-run does nothing). */
  async claim(
    step: string,
    day: string,
    scope: string,
    at: string,
    detail: Record<string, unknown> = {},
  ): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: CLAIM_PK,
          sk: claimSk(step, day, scope),
          entity: "worklist_claim",
          at,
          ...detail,
        },
        ifNew: true,
      },
    ]);
  }

  async claimed(step: string, day: string, scope: string): Promise<boolean> {
    return Boolean(
      await this.db.get(this.table, CLAIM_PK, claimSk(step, day, scope)),
    );
  }

  // ---------------------------------------------------------------- lists and items

  private itemItem(r: ItemRecord): Item {
    return {
      pk: listPk(r.item.slmId),
      sk: itemSk(r.item.day, r.item.rank),
      entity: "worklist_item",
      version: r.item.version,
      item: r.item,
      slmName: r.slmName,
      carried: r.carried,
      ...(r.toldNotVerified ? { toldNotVerified: true } : {}),
      ...(r.replyChannel ? { replyChannel: r.replyChannel } : {}),
      ...(r.repliedAt ? { repliedAt: r.repliedAt } : {}),
    };
  }

  private static record(i: Item): ItemRecord {
    return {
      item: i.item as WorklistItem,
      slmName: String(i.slmName ?? ""),
      carried: i.carried === true,
      ...(i.toldNotVerified === true ? { toldNotVerified: true } : {}),
      ...(i.replyChannel === "whatsapp" || i.replyChannel === "website"
        ? { replyChannel: i.replyChannel }
        : {}),
      ...(typeof i.repliedAt === "string" ? { repliedAt: i.repliedAt } : {}),
    };
  }

  /** Writes a new list: items and the unit summary, each only if new (a re-run leaves the first write). */
  async putList(summary: ListSummary, items: ItemRecord[]): Promise<void> {
    for (let i = 0; i < items.length; i += CHUNK)
      await this.db.transact(
        items.slice(i, i + CHUNK).map((r) => ({
          table: this.table,
          item: this.itemItem(r),
          ifNew: true,
        })),
      );
    await this.db.transact([
      {
        table: this.table,
        item: this.summaryItem(summary),
        ifNew: true,
      },
    ]);
  }

  private summaryItem(s: ListSummary): Item {
    return {
      pk: unitPk(s.unitKey),
      sk: unitSk(s.day, s.slmId),
      entity: "worklist_list",
      summary: s,
    };
  }

  async updateSummary(s: ListSummary): Promise<void> {
    await this.db.transact([{ table: this.table, item: this.summaryItem(s) }]);
  }

  async items(slmId: string, day: string): Promise<ItemRecord[]> {
    const out: ItemRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, listPk(slmId), {
        prefix: `${day}#`,
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items.map(WorklistStore.record));
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  /** The most recent day before `day` with a list for this SLM, looking back `days` days. */
  async previousListDay(
    slmId: string,
    day: string,
    days: number,
  ): Promise<string | null> {
    for (let i = 1; i <= days; i += 1) {
      const d = addDays(day, -i);
      const page = await this.db.query(this.table, listPk(slmId), {
        prefix: `${d}#`,
        limit: 1,
      });
      if (page.items.length) return d;
    }
    return null;
  }

  async item(id: string): Promise<ItemRecord | null> {
    const k = parseItemId(id);
    if (!k) return null;
    const i = await this.db.get(
      this.table,
      listPk(k.slmId),
      itemSk(k.day, k.rank),
    );
    return i ? WorklistStore.record(i) : null;
  }

  /** Saves a changed item if nobody changed it since it was read; the version goes up by one. */
  async saveItem(
    before: ItemRecord,
    after: ItemRecord,
  ): Promise<ItemRecord | null> {
    const next: ItemRecord = {
      ...after,
      item: { ...after.item, version: before.item.version + 1 },
    };
    const ok = await this.db.transact([
      {
        table: this.table,
        item: this.itemItem(next),
        ifVersion: before.item.version,
      },
    ]);
    return ok ? next : null;
  }

  async summaries(unitKey: string, day: string): Promise<ListSummary[]> {
    const page = await this.db.query(this.table, unitPk(unitKey), {
      prefix: `${day}#`,
    });
    return page.items.map((i) => i.summary as ListSummary);
  }

  async summary(
    unitKey: string,
    day: string,
    slmId: string,
  ): Promise<ListSummary | null> {
    const i = await this.db.get(
      this.table,
      unitPk(unitKey),
      unitSk(day, slmId),
    );
    return i ? (i.summary as ListSummary) : null;
  }

  // ---------------------------------------------------------------- lead episodes (first listed)

  async episode(
    unitKey: string,
    crmLeadId: string,
  ): Promise<LeadEpisode | null> {
    const i = await this.db.get(this.table, leadPk(unitKey), crmLeadId);
    return i ? (i.episode as LeadEpisode) : null;
  }

  async episodes(unitKey: string): Promise<LeadEpisode[]> {
    const out: LeadEpisode[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, leadPk(unitKey), {
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items.map((i) => i.episode as LeadEpisode));
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  /** Starts an episode the first time a lead is listed; an existing one is kept (ifNew). */
  async startEpisode(e: LeadEpisode): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: leadPk(e.unitKey),
          sk: e.crmLeadId,
          entity: "worklist_lead",
          episode: e,
        },
        ifNew: true,
      },
    ]);
  }

  async putEpisode(e: LeadEpisode): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: leadPk(e.unitKey),
          sk: e.crmLeadId,
          entity: "worklist_lead",
          episode: e,
        },
      },
    ]);
  }

  async endEpisode(unitKey: string, crmLeadId: string): Promise<void> {
    await this.db.delete(this.table, leadPk(unitKey), crmLeadId);
  }

  // ---------------------------------------------------------------- escalations (US-2.11)

  /** Records an escalation once per lead and episode; false when it was already recorded. */
  async escalate(e: Escalation): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: escPk(e.unitKey),
          sk: escSk(e.crmLeadId, e.firstListedOn),
          entity: "worklist_escalation",
          escalation: e,
        },
        ifNew: true,
      },
    ]);
  }

  async escalations(unitKey: string): Promise<Escalation[]> {
    const out: Escalation[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, escPk(unitKey), {
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items.map((i) => i.escalation as Escalation));
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  async resolveEscalation(e: Escalation, day: string): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: escPk(e.unitKey),
          sk: escSk(e.crmLeadId, e.firstListedOn),
          entity: "worklist_escalation",
          escalation: { ...e, resolvedOn: day },
        },
      },
    ]);
  }

  // --- am-worklist-ui ---------------------------------------------------- opened lists and silent SLMs

  /** Records the first time an SLM opened a day's list; later opens keep the first (ifNew). */
  async markOpened(o: Opened): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: openPk(o.slmId),
          sk: o.day,
          entity: "worklist_opened",
          opened: o,
        },
        ifNew: true,
      },
    ]);
  }

  async opened(slmId: string, day: string): Promise<Opened | null> {
    const i = await this.db.get(this.table, openPk(slmId), day);
    return i ? (i.opened as Opened) : null;
  }

  /** Records a silent flag once per SLM and day; false when it was already recorded. */
  async flagSilent(f: SilentFlag): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: silentPk(f.unitKey),
          sk: silentSk(f.day, f.slmId),
          entity: "worklist_silent",
          flag: f,
        },
        ifNew: true,
      },
    ]);
  }

  async silentFlags(unitKey: string, day: string): Promise<SilentFlag[]> {
    const page = await this.db.query(this.table, silentPk(unitKey), {
      prefix: `${day}#`,
    });
    return page.items.map((i) => i.flag as SilentFlag);
  }
  // --- end am-worklist-ui ---
}
