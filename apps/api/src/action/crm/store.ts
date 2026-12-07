/**
 * Where the CRM adapter keeps its state (lane am-crm-adapter): the platform config table, like the ledger.
 * - a change: its request, route, attempts and outcome (`CRM#CHANGE#<id>`), listed per unit;
 * - a retry-key claim (`CRM#RETRY#<sha>`): written once, so the same key never makes a change twice (US-4.4);
 * - a ticket for Prodigy CRM support (`CRM#TICKET#<id>`), listed per unit;
 * - the server's own confirmed writes per lead (`CRM#KNOWN#<unit>`), laid over the day-old lead data;
 * - a pipeline transfer run (`CRM#RUN#<id>`), with the active runs listed for the bulk runner.
 * Ids, SLM names and dates only: never a patient name, phone or UHID.
 */
import { createHash } from "node:crypto";
import type {
  CrmChangeStatus,
  CrmChangeType,
  CrmRequester,
  CrmRoute,
} from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const REC = "REC";

export type AttemptOutcome =
  | "ok"
  | "failed"
  | "timeout"
  | "not_configured"
  | "not_found";

export interface ChangeRecord {
  changeId: string;
  retryKey: string;
  type: CrmChangeType;
  unitKey: string;
  crmLeadId: string | null;
  fields: Record<string, string>;
  current: Record<string, string | null>;
  proposed: Record<string, string>;
  requester: CrmRequester;
  /** Set for the leads of a pipeline transfer. */
  runId?: string;
  requestedAt: string;
  status: CrmChangeStatus | "in_progress";
  route: CrmRoute | null;
  attempts: {
    route: CrmRoute;
    outcome: AttemptOutcome;
    at: string;
    /** The robot's own reason when it stops (the unfamiliar screen and screenshot reference). */
    detail?: string;
  }[];
  ticketId?: string;
  reason?: string;
  finishedAt?: string;
}

export interface Ticket {
  ticketId: string;
  changeId: string;
  unitKey: string;
  type: CrmChangeType;
  crmLeadId: string | null;
  /** Why it needs a person: a read-back mismatch, both routes failed, or the manual route. */
  why: "mismatch" | "routes_failed" | "manual";
  proposed: Record<string, string>;
  at: string;
  /** What the support email did: sent, held (email off), no_recipients, failed, ... */
  mail: string;
}

export interface KnownWrite {
  unitKey: string;
  crmLeadId: string;
  slm?: string;
  followUpOn?: string;
  at: string;
}

export type LeadMove = {
  crmLeadId: string;
  doctor: string | null;
  department: string;
  state: "pending" | "moved" | "failed";
  attempts: number;
  changeId?: string;
};

export interface TransferRun {
  runId: string;
  unitKey: string;
  fromSlm: string;
  toSlm: string;
  fromSlmName: string;
  toSlmName: string;
  confirmedBy: string;
  confirmedAt: string;
  status: "running" | "paused" | "done";
  leads: LeadMove[];
  /** Why it paused, when it did. */
  pausedReason?: string;
  ticketId?: string;
  batches: number;
  updatedAt: string;
  version: number;
  // --- am-admin-gaps --- a running or paused transfer stopped by a person: unmoved leads stay where they are
  cancelledBy?: string;
  cancelledAt?: string;
  // --- end am-admin-gaps ---
}

const strip = <T>(i: Item | undefined): T | null =>
  i ? (JSON.parse(JSON.stringify(i.data)) as T) : null;

export class CrmStore {
  constructor(
    readonly db: Db,
    readonly table: string,
  ) {}

  // ---------------------------------------------------------------- changes

  /** Claims a retry key for a change; false when the key was claimed before (its change id is returned). */
  async claim(
    retryKey: string,
    changeId: string,
  ): Promise<{ ok: true } | { ok: false; changeId: string }> {
    const pk = `CRM#RETRY#${sha(retryKey)}`;
    const ok = await this.db.transact([
      {
        table: this.table,
        item: { pk, sk: "CLAIM", entity: "crm_retry", changeId },
        ifNew: true,
      },
    ]);
    if (ok) return { ok: true };
    const prior = await this.db.get(this.table, pk, "CLAIM");
    return { ok: false, changeId: String(prior?.changeId ?? "") };
  }

  async putChange(c: ChangeRecord): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: `CRM#CHANGE#${c.changeId}`,
          sk: REC,
          entity: "crm_change",
          data: JSON.parse(JSON.stringify(c)),
        },
      },
      {
        table: this.table,
        item: {
          pk: `CRM#UNIT#${c.unitKey}`,
          sk: `${c.requestedAt}#${c.changeId}`,
          entity: "crm_change_index",
          changeId: c.changeId,
        },
      },
    ]);
  }

  async change(changeId: string): Promise<ChangeRecord | null> {
    return strip(await this.db.get(this.table, `CRM#CHANGE#${changeId}`, REC));
  }

  /** A unit's changes, newest first. */
  async changes(unitKey: string, limit = 100): Promise<ChangeRecord[]> {
    const page = await this.db.query(this.table, `CRM#UNIT#${unitKey}`, {
      desc: true,
      limit,
    });
    const out: ChangeRecord[] = [];
    for (const i of page.items) {
      const c = await this.change(String(i.changeId));
      if (c) out.push(c);
    }
    return out;
  }

  // ---------------------------------------------------------------- tickets

  async putTicket(t: Ticket): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: `CRM#TICKET#${t.ticketId}`,
          sk: REC,
          entity: "crm_ticket",
          data: JSON.parse(JSON.stringify(t)),
        },
        ifNew: true,
      },
      {
        table: this.table,
        item: {
          pk: `CRM#TICKETS#${t.unitKey}`,
          sk: `${t.at}#${t.ticketId}`,
          entity: "crm_ticket_index",
          ticketId: t.ticketId,
        },
      },
    ]);
  }

  async ticket(ticketId: string): Promise<Ticket | null> {
    return strip(await this.db.get(this.table, `CRM#TICKET#${ticketId}`, REC));
  }

  async tickets(unitKey: string): Promise<Ticket[]> {
    const page = await this.db.query(this.table, `CRM#TICKETS#${unitKey}`, {
      desc: true,
    });
    const out: Ticket[] = [];
    for (const i of page.items) {
      const t = await this.ticket(String(i.ticketId));
      if (t) out.push(t);
    }
    return out;
  }

  // ---------------------------------------------------------------- known writes

  async putKnown(k: KnownWrite): Promise<void> {
    const pk = `CRM#KNOWN#${k.unitKey}`;
    const prior = strip<KnownWrite>(
      await this.db.get(this.table, pk, k.crmLeadId),
    );
    const merged: KnownWrite = { ...(prior ?? {}), ...k };
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk,
          sk: k.crmLeadId,
          entity: "crm_known",
          data: JSON.parse(JSON.stringify(merged)),
        },
      },
    ]);
  }

  async known(unitKey: string): Promise<KnownWrite[]> {
    const out: KnownWrite[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, `CRM#KNOWN#${unitKey}`, {
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) {
        const k = strip<KnownWrite>(i);
        if (k) out.push(k);
      }
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  // ---------------------------------------------------------------- transfer runs

  async createRun(r: TransferRun): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: `CRM#RUN#${r.runId}`,
          sk: REC,
          entity: "crm_run",
          version: r.version,
          data: JSON.parse(JSON.stringify(r)),
        },
        ifNew: true,
      },
      {
        table: this.table,
        item: {
          pk: "CRM#RUNS#ACTIVE",
          sk: r.runId,
          entity: "crm_run_active",
        },
      },
    ]);
  }

  async run(runId: string): Promise<TransferRun | null> {
    return strip(await this.db.get(this.table, `CRM#RUN#${runId}`, REC));
  }

  /** Saves a run if nobody saved it since `prior` was read; false otherwise. */
  async saveRun(prior: TransferRun, next: TransferRun): Promise<boolean> {
    const v = { ...next, version: prior.version + 1 };
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: `CRM#RUN#${v.runId}`,
          sk: REC,
          entity: "crm_run",
          version: v.version,
          data: JSON.parse(JSON.stringify(v)),
        },
        ifVersion: prior.version,
      },
      v.status === "done"
        ? {
            table: this.table,
            item: { pk: "CRM#RUNS#ACTIVE", sk: v.runId },
            remove: true,
          }
        : {
            table: this.table,
            item: {
              pk: "CRM#RUNS#ACTIVE",
              sk: v.runId,
              entity: "crm_run_active",
            },
          },
    ]);
  }

  async activeRuns(): Promise<string[]> {
    const page = await this.db.query(this.table, "CRM#RUNS#ACTIVE");
    return page.items.map((i) => i.sk);
  }
}
