/**
 * Action ledger storage: actions, their append-only events and index items in one DynamoDB table.
 * Every write is one transaction: the action (optimistic `version`), its new event (ifNew),
 * index item changes and an audit record. A lost race returns false and writes nothing.
 */
import { randomUUID } from "node:crypto";
import type { Action, ActionEvent, ActionType } from "../contracts.js";
import type { Db, Item, Put } from "../../octa/platform/store.js";
import { istDay } from "../settings/calendar.js";
import {
  ACTION_SK,
  EVENT_PREFIX,
  actionKey,
  actionPk,
  auditPk,
  checkPk,
  childrenPk,
  duePk,
  eventSk,
  indexDiff,
  ownerPk,
  raiserPk,
  unitOpenPrefix,
  unitPk,
  OPEN_PREFIX,
} from "./keys.js";

const strip = <T>(item: Item): T => {
  const rest: Record<string, unknown> = { ...item };
  delete rest.pk;
  delete rest.sk;
  delete rest.entity;
  return rest as T;
};

export type Change = {
  before: Action | null;
  after: Action;
  events: readonly ActionEvent[];
};

/** DynamoDB's document client refuses undefined values; stored items are plain JSON. */
const clean = <T>(v: T): Record<string, unknown> =>
  JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

export class ActionStore {
  constructor(
    private readonly db: Db,
    private readonly table: string,
  ) {}

  async get(actionId: string): Promise<Action | null> {
    const k = actionKey(actionId);
    const item = await this.db.get(this.table, k.pk, k.sk);
    return item ? strip<Action>(item) : null;
  }

  private async all(pk: string, prefix?: string): Promise<Item[]> {
    const out: Item[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, pk, {
        ...(prefix ? { prefix } : {}),
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items);
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  async thread(actionId: string): Promise<ActionEvent[]> {
    return (await this.all(actionPk(actionId), EVENT_PREFIX)).map((i) =>
      strip<ActionEvent>(i),
    );
  }

  /** The action and its thread in one partition read. */
  async withThread(
    actionId: string,
  ): Promise<{ action: Action; thread: ActionEvent[] } | null> {
    const items = await this.all(actionPk(actionId));
    const a = items.find((i) => i.sk === ACTION_SK);
    if (!a) return null;
    return {
      action: strip<Action>(a),
      thread: items
        .filter((i) => i.sk.startsWith(EVENT_PREFIX))
        .map((i) => strip<ActionEvent>(i)),
    };
  }

  private async load(ids: string[]): Promise<Action[]> {
    const out: Action[] = [];
    for (const id of ids) {
      const a = await this.get(id);
      if (a) out.push(a);
    }
    return out;
  }

  private ids = (items: Item[]) => items.map((i) => String(i.actionId));

  async raisedBy(userId: string): Promise<Action[]> {
    return this.load(this.ids(await this.all(raiserPk(userId))));
  }
  async children(parentId: string): Promise<Action[]> {
    return this.load(this.ids(await this.all(childrenPk(parentId))));
  }
  async ownerOpen(userId: string): Promise<Action[]> {
    return this.load(this.ids(await this.all(ownerPk(userId), OPEN_PREFIX)));
  }
  async unitOpen(unitKey: string, type?: ActionType): Promise<Action[]> {
    return this.load(
      this.ids(await this.all(unitPk(unitKey), unitOpenPrefix(type))),
    );
  }
  /** Open actions of a type in a unit, without loading them (the cap, US-1.7). */
  async unitOpenCount(unitKey: string, type: ActionType): Promise<number> {
    return (await this.all(unitPk(unitKey), unitOpenPrefix(type))).length;
  }
  async dueForCheck(day: string): Promise<Action[]> {
    return this.load(this.ids(await this.all(checkPk(day))));
  }
  async dueOn(day: string): Promise<Action[]> {
    return this.load(this.ids(await this.all(duePk(day))));
  }

  /**
   * Write each change (an action from `before`, or new when before is null, with its events) with
   * index changes and an audit record per event, in one transaction. Each event's seq is a version
   * the action passes through. false = someone else changed an action first (or a new one already
   * exists); nothing is written.
   */
  async commit(changes: readonly Change[]): Promise<boolean> {
    const puts: Put[] = [];
    for (const { before, after, events } of changes) {
      const k = actionKey(after.actionId);
      puts.push({
        table: this.table,
        item: { ...clean(after), ...k, entity: "action" },
        ...(before ? { ifVersion: before.version } : { ifNew: true }),
      });
      for (const e of events) {
        puts.push({
          table: this.table,
          item: { ...clean(e), pk: k.pk, sk: eventSk(e.seq), entity: "event" },
          ifNew: true,
        });
        puts.push({
          table: this.table,
          item: {
            pk: auditPk(istDay(new Date(e.at))),
            sk: `${e.at}#${randomUUID()}`,
            entity: "audit",
            at: e.at,
            actor: e.actor,
            channel: e.channel,
            action: `action.${e.kind}`,
            detail: { actionId: after.actionId, seq: e.seq, to: after.status },
          },
          ifNew: true,
        });
      }
      const diff = indexDiff(before, after);
      for (const r of diff.remove)
        puts.push({ table: this.table, item: { ...r }, remove: true });
      for (const n of diff.add)
        puts.push({
          table: this.table,
          item: { ...n, actionId: after.actionId, entity: "index" },
        });
    }
    return this.db.transact(puts);
  }
}
