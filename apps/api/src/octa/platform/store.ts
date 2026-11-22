import { randomUUID } from "node:crypto";
import { requestWait, requestSignal } from "@aster/runtime";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { defaultSendMail, type Mail } from "./smtp.js";

export type Item = Record<string, unknown> & { pk: string; sk: string };
export type Put = {
  table: string;
  item: Item;
  ifNew?: boolean;
  ifVersion?: number;
  /** The item must already exist (attribute_exists). */
  ifExists?: boolean;
  /** Delete the item at item.pk/item.sk instead of writing it; the conditions still apply. */
  remove?: boolean;
};
/** Semantic Dynamo surface the platform lane needs; tests swap in an in-memory version. */
export type Db = {
  get(table: string, pk: string, sk: string): Promise<Item | undefined>;
  query(
    table: string,
    pk: string,
    opts?: { prefix?: string; limit?: number; desc?: boolean; cursor?: string },
  ): Promise<{ items: Item[]; cursor?: string }>;
  /** false = condition failed (ifNew: must not exist; ifVersion: current version must equal, 0 = must not exist). */
  transact(puts: Put[]): Promise<boolean>;
  delete(table: string, pk: string, sk: string): Promise<void>;
  /** Atomic counter; false once count would exceed max. */
  bump(
    table: string,
    pk: string,
    sk: string,
    n: number,
    max: number,
    ttl: number,
  ): Promise<boolean>;
};

const condition = (p: Put) =>
  p.ifExists && p.ifVersion === undefined
    ? { ConditionExpression: "attribute_exists(pk)" }
    : p.ifNew || p.ifVersion === 0
      ? { ConditionExpression: "attribute_not_exists(pk)" }
      : p.ifVersion !== undefined
        ? {
            ConditionExpression: "version = :v",
            ExpressionAttributeValues: { ":v": p.ifVersion },
          }
        : {};
const conditionFailed = (e: unknown) =>
  e instanceof Error &&
  (e.name === "ConditionalCheckFailedException" ||
    (e.name === "TransactionCanceledException" &&
      (
        e as Error & { CancellationReasons?: { Code?: string }[] }
      ).CancellationReasons?.some((r) => r.Code === "ConditionalCheckFailed")));

export function dynamoDb(
  client = DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: "ap-south-1" }),
  ),
): Db {
  const send: typeof client.send = ((
    command: Parameters<typeof client.send>[0],
  ) =>
    requestWait(() =>
      client.send(command, { abortSignal: requestSignal() }),
    )) as typeof client.send;
  return {
    async get(table, pk, sk) {
      const r = await send(
        new GetCommand({
          TableName: table,
          Key: { pk, sk },
          ConsistentRead: true,
        }),
      );
      return r.Item as Item | undefined;
    },
    async query(table, pk, opts = {}) {
      const r = await send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: opts.prefix
            ? "pk = :pk AND begins_with(sk, :p)"
            : "pk = :pk",
          ExpressionAttributeValues: {
            ":pk": pk,
            ...(opts.prefix ? { ":p": opts.prefix } : {}),
          },
          ScanIndexForward: !opts.desc,
          ConsistentRead: true,
          ...(opts.limit ? { Limit: opts.limit } : {}),
          ...(opts.cursor
            ? { ExclusiveStartKey: { pk, sk: opts.cursor } }
            : {}),
        }),
      );
      const last = r.LastEvaluatedKey as Item | undefined;
      return {
        items: (r.Items ?? []) as Item[],
        ...(last ? { cursor: last.sk } : {}),
      };
    },
    async transact(puts) {
      try {
        if (puts.length === 1 && puts[0]!.remove) {
          await send(
            new DeleteCommand({
              TableName: puts[0]!.table,
              Key: { pk: puts[0]!.item.pk, sk: puts[0]!.item.sk },
              ...condition(puts[0]!),
            }),
          );
        } else if (puts.length === 1) {
          await send(
            new PutCommand({
              TableName: puts[0]!.table,
              Item: puts[0]!.item,
              ...condition(puts[0]!),
            }),
          );
        } else {
          await send(
            new TransactWriteCommand({
              TransactItems: puts.map((p) =>
                p.remove
                  ? {
                      Delete: {
                        TableName: p.table,
                        Key: { pk: p.item.pk, sk: p.item.sk },
                        ...condition(p),
                      },
                    }
                  : {
                      Put: {
                        TableName: p.table,
                        Item: p.item,
                        ...condition(p),
                      },
                    },
              ),
            }),
          );
        }
        return true;
      } catch (e) {
        if (conditionFailed(e)) return false;
        throw e;
      }
    },
    async delete(table, pk, sk) {
      await send(new DeleteCommand({ TableName: table, Key: { pk, sk } }));
    },
    async bump(table, pk, sk, n, max, ttl) {
      if (!Number.isSafeInteger(n) || n < 1 || n > max) return false;
      try {
        await send(
          new UpdateCommand({
            TableName: table,
            Key: { pk, sk },
            UpdateExpression: "SET #ttl = :ttl ADD #c :n",
            ConditionExpression: "attribute_not_exists(pk) OR #c <= :room",
            ExpressionAttributeNames: { "#c": "count", "#ttl": "ttl" },
            ExpressionAttributeValues: {
              ":ttl": ttl,
              ":n": n,
              ":room": max - n,
            },
          }),
        );
        return true;
      } catch (e) {
        if (conditionFailed(e)) return false;
        throw e;
      }
    },
  };
}

/**
 * The address people open, for every email's link. OCTA_APP_URL is the configuration for it. Without
 * it ALLOWED_ORIGIN serves, except on the REST API, whose entry forces that to the execute-api host:
 * no stage path and not the site, so a link there can't open. An empty value means no link is known.
 */
export const resolveAppUrl = (
  env: Record<string, string | undefined>,
): string => {
  const configured = env.OCTA_APP_URL?.trim();
  if (configured) return configured;
  const origin = env.ALLOWED_ORIGIN?.trim() ?? "";
  return /.execute-api.[a-z0-9-]+.amazonaws.com/i.test(origin) ? "" : origin;
};
/** What an email's {link} says: the site, or plain words when none is configured. */
export const emailLink = (): string =>
  deps.appUrl || "your usual Command Center address";

/** Process-wide platform dependencies (octaProfile/audit have fixed signatures, so they can't take ctx). */
export const deps: {
  db: Db;
  tables: { config: string; auth: string };
  sendMail: (mail: Mail) => Promise<void>;
  now: () => Date;
  appUrl: string;
} = {
  db: dynamoDb(),
  tables: {
    config: process.env.ASTER_GOVERNANCE_CONFIG_TABLE_NAME ?? "",
    auth: process.env.ASTER_AUTH_TABLE_NAME ?? "",
  },
  sendMail: defaultSendMail,
  now: () => new Date(),
  appUrl: resolveAppUrl(process.env),
};

export const istDate = (d: Date) =>
  new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const istParts = (d: Date) => {
  const t = new Date(d.getTime() + 330 * 60_000);
  return {
    date: t.toISOString().slice(0, 10),
    hour: t.getUTCHours(),
    weekday: t.getUTCDay(),
    /** Day of the month, 1-31 (IST). */
    day: t.getUTCDate(),
  };
};
export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

/** Exhaust a partition; callers doing UI paging use db.query directly. */
/** When automatic emails last came on. Anything due earlier is skipped, not sent (owner decision). */
export async function automaticEmailsSince(): Promise<number | null> {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#automaticEmails",
    "CURRENT",
  );
  const since = Date.parse(
    String(
      (item?.value as { since?: unknown } | undefined)?.since ??
        item?.updatedAt ??
        "",
    ),
  );
  return Number.isNaN(since) ? null : since;
}
const skipAudit = (
  actor: string,
  item: { pk: string; sk: string },
  occurrence: string,
  dueAt: number,
  since: number,
): Put => {
  const now = deps.now();
  return {
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istParts(now).date}`,
      sk: `${now.toISOString()}#${randomUUID()}`,
      at: now.toISOString(),
      actor,
      action: "scheduler.skipped",
      detail: {
        itemPk: item.pk,
        itemSk: item.sk,
        occurrence,
        status: "skipped",
        reason: "due_before_switch_on",
        dueAt: new Date(dueAt).toISOString(),
        switchedOnAt: new Date(since).toISOString(),
      },
    },
    ifNew: true,
  };
};
/** Audited once per occurrence. A separate record from a send's claim, which it never blocks. */
export async function skipOccurrence(
  actor: string,
  item: { pk: string; sk: string },
  occurrence: string,
  dueAt: number,
  since: number,
): Promise<boolean> {
  return deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: `OCTA#SCHEDULE#${item.pk}#${item.sk}`,
        sk: `skipped#${occurrence}`,
        status: "skipped",
        version: 1,
        at: deps.now().toISOString(),
      },
      ifNew: true,
    },
    skipAudit(actor, item, occurrence, dueAt, since),
  ]);
}
/** The item changes with the skip, so a follow-up's skip is recorded once and never re-read. */
export const skippedItemWrites = (
  actor: string,
  item: Item,
  patch: Record<string, unknown>,
  skips: { occurrence: string; dueAt: number }[],
  since: number,
): Put[] => {
  const version = Number(item.version ?? 0);
  return [
    {
      table: deps.tables.config,
      item: { ...item, ...patch, version: version + 1 },
      ifVersion: version,
    },
    ...skips.map((s) => skipAudit(actor, item, s.occurrence, s.dueAt, since)),
  ];
};

export async function queryAll(pk: string, prefix: string): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.tables.config, pk, {
      prefix,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items;
}
