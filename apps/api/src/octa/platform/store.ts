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
import { MailUnavailableError, type Mail } from "./smtp.js";

export type Item = Record<string, unknown> & { pk: string; sk: string };
export type Put = {
  table: string;
  item: Item;
  ifNew?: boolean;
  ifVersion?: number;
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
  p.ifNew || p.ifVersion === 0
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
        if (puts.length === 1) {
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
              TransactItems: puts.map((p) => ({
                Put: { TableName: p.table, Item: p.item, ...condition(p) },
              })),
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
  sendMail: async () => {
    throw new MailUnavailableError();
  },
  now: () => new Date(),
  appUrl: process.env.ALLOWED_ORIGIN ?? "",
};

export const istDate = (d: Date) =>
  new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const istParts = (d: Date) => {
  const t = new Date(d.getTime() + 330 * 60_000);
  return {
    date: t.toISOString().slice(0, 10),
    hour: t.getUTCHours(),
    weekday: t.getUTCDay(),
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
