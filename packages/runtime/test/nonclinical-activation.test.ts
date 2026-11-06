import { describe, expect, it, vi } from "vitest";
import { hashPassword } from "@aster/auth";
import {
  createFirstActivation,
  issueFirstActivation,
} from "../src/nonclinical-activation.js";
import { plainDynamoCommands, type AwsCommandClient } from "../src/index.js";
import { REST_NONCLINICAL_TABLES } from "../src/nonclinical-runtime.js";
import { assertDynamoExpressions } from "./dynamo-expression-check.js";

const start = Date.UTC(2026, 9, 17);
vi.mock("@aster/auth", async (importActual) => {
  const actual = await importActual<typeof import("@aster/auth")>();
  return { ...actual, hashPassword: vi.fn(actual.hashPassword) };
});
function setup() {
  const items = new Map<string, Record<string, unknown>>();
  const reads: string[] = [];
  const issuance: Array<Record<string, Record<string, unknown>>>[] = [];
  const id = (item: Record<string, unknown>) => `${item.pk}|${item.sk}`;
  const client: AwsCommandClient = {
    async send(command) {
      const input = command.input;
      assertDynamoExpressions(input);
      if (
        input.TransactItems &&
        (input.TransactItems as Array<Record<string, unknown>>)[0]?.Put
      ) {
        const actions = input.TransactItems as Array<
          Record<string, Record<string, unknown>>
        >;
        const put = actions[0]!.Put;
        issuance.push(actions);
        const item = put.Item as Record<string, unknown>;
        const existing = items.get(id(item));
        const values = put.ExpressionAttributeValues as Record<string, number>;
        if (
          actions
            .slice(1)
            .some((action) =>
              items.has(
                id(action.ConditionCheck.Key as Record<string, unknown>),
              ),
            ) ||
          (existing &&
            (existing.consumedAt !== undefined ||
              existing.tokenHash === undefined ||
              typeof existing.expiresAt !== "number" ||
              existing.expiresAt > values[":epoch"]!))
        )
          throw Object.assign(new Error("exists"), {
            name: "ConditionalCheckFailedException",
          });
        items.set(id(item), item);
      } else if (input.Key && input.ConsistentRead) {
        reads.push(id(input.Key as Record<string, unknown>));
        return { Item: items.get(id(input.Key as Record<string, unknown>)) };
      } else if (input.TransactItems) {
        const actions = input.TransactItems as Array<
          Record<string, Record<string, unknown>>
        >;
        const activation = actions[0].Update;
        const record = items.get(id(activation.Key as Record<string, unknown>));
        const values = activation.ExpressionAttributeValues as Record<
          string,
          unknown
        >;
        const puts = actions
          .slice(1)
          .map((action) => action.Put.Item as Record<string, unknown>);
        if (
          !record ||
          record.tokenHash !== values[":hash"] ||
          Number(record.expiresAt) <= Number(values[":epoch"]) ||
          record.consumedAt ||
          puts.some((item) => items.has(id(item)))
        ) {
          throw Object.assign(new Error("conditional transaction"), {
            name: "TransactionCanceledException",
            CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
          });
        }
        record.consumedAt = values[":now"];
        delete record.tokenHash;
        for (const item of puts) items.set(id(item), item);
      }
      return {};
    },
  };
  return { items, reads, issuance, client };
}

describe("first tester activation", () => {
  it("issues and consumes REST activation only in the isolated auth table", async () => {
    const { client, issuance } = setup();
    const token = await issueFirstActivation(
      client,
      plainDynamoCommands,
      start,
      REST_NONCLINICAL_TABLES.auth,
    );
    expect(
      issuance[0]!.every(
        (action) =>
          (action.Put ?? action.ConditionCheck).TableName ===
          REST_NONCLINICAL_TABLES.auth,
      ),
    ).toBe(true);
    const commands: Array<Record<string, unknown>> = [];
    const recorder: AwsCommandClient = {
      async send(command) {
        commands.push(command.input);
        return client.send(command);
      },
    };
    expect(
      await createFirstActivation(
        recorder,
        plainDynamoCommands,
        () => start,
        REST_NONCLINICAL_TABLES.auth,
      )(token, "long-private-passphrase"),
    ).toBe(true);
    expect(commands[0].TableName).toBe(REST_NONCLINICAL_TABLES.auth);
    expect(JSON.stringify(commands)).not.toContain(
      '"aster-stage1-nonclinical-auth"',
    );
  });
  it("stores only a digest; consumes once atomically with scoped user records", async () => {
    const { items, issuance, client } = setup();
    const token = await issueFirstActivation(
      client,
      plainDynamoCommands,
      start,
    );
    const record = items.get("ACTIVATION#shubham|FIRST_PASSWORD")!;
    expect(JSON.stringify(record)).not.toContain(token);
    expect(issuance[0]![0]!.Put.ConditionExpression).toBe(
      "attribute_not_exists(pk) OR (expiresAt <= :epoch AND attribute_exists(tokenHash) AND attribute_not_exists(consumedAt))",
    );
    expect(
      issuance[0]!.slice(1).map((action) => action.ConditionCheck.Key),
    ).toEqual([
      { pk: "USER#USERNAME#shubham", sk: "CREDENTIAL" },
      { pk: "USER#ID#shubham", sk: "PRINCIPAL" },
    ]);
    expect(
      await createFirstActivation(
        client,
        plainDynamoCommands,
        () => start,
      )(token, "long-private-passphrase"),
    ).toBe(true);
    expect(
      await createFirstActivation(
        client,
        plainDynamoCommands,
        () => start,
      )(token, "another-private-passphrase"),
    ).toBe(false);
    expect(items.size).toBe(3);
    expect(items.get("USER#USERNAME#shubham|CREDENTIAL")?.passwordHash).toMatch(
      /^scrypt:v1:/,
    );
    expect(
      (
        items.get("USER#ID#shubham|PRINCIPAL")?.principal as {
          permissions: string[];
        }
      ).permissions,
    ).toEqual(["dashboard.read", "admin.write"]);
  });
  it("rejects wrong and expired tokens without creating users", async () => {
    const { items, reads, client } = setup();
    const token = await issueFirstActivation(
      client,
      plainDynamoCommands,
      start,
    );
    vi.mocked(hashPassword).mockClear();
    const activate = createFirstActivation(
      client,
      plainDynamoCommands,
      () => start,
    );
    expect(await activate("x".repeat(43), "long-private-passphrase")).toBe(
      false,
    );
    expect(
      await createFirstActivation(
        client,
        plainDynamoCommands,
        () => start + 901000,
      )(token, "long-private-passphrase"),
    ).toBe(false);
    expect(items.size).toBe(1);
    expect(hashPassword).not.toHaveBeenCalled();
    expect(reads).toEqual([
      "ACTIVATION#shubham|FIRST_PASSWORD",
      "ACTIVATION#shubham|FIRST_PASSWORD",
    ]);
  });
  it("reissues only an expired unconsumed link; races and existing users fail closed", async () => {
    const { items, client } = setup();
    const first = await issueFirstActivation(
      client,
      plainDynamoCommands,
      start,
    );
    await expect(
      issueFirstActivation(client, plainDynamoCommands, start),
    ).rejects.toThrow();
    const results = await Promise.allSettled([
      issueFirstActivation(client, plainDynamoCommands, start + 901000),
      issueFirstActivation(client, plainDynamoCommands, start + 901000),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const replacement = results.find((result) => result.status === "fulfilled");
    if (!replacement || replacement.status !== "fulfilled")
      throw new Error("missing replacement");
    expect(replacement.value).not.toBe(first);
    const activate = createFirstActivation(
      client,
      plainDynamoCommands,
      () => start + 901000,
    );
    expect(await activate(first, "long-private-passphrase")).toBe(false);
    expect(await activate(replacement.value, "long-private-passphrase")).toBe(
      true,
    );
    await expect(
      issueFirstActivation(client, plainDynamoCommands, start + 902000),
    ).rejects.toThrow();
    expect(items.size).toBe(3);
    items.get("ACTIVATION#shubham|FIRST_PASSWORD")!.tokenHash = "old-digest";
    await expect(
      issueFirstActivation(client, plainDynamoCommands, start + 100000000),
    ).rejects.toThrow();
    const userPresent = setup();
    const token = await issueFirstActivation(
      userPresent.client,
      plainDynamoCommands,
      start,
    );
    userPresent.items.set("USER#USERNAME#shubham|CREDENTIAL", {
      pk: "USER#USERNAME#shubham",
      sk: "CREDENTIAL",
    });
    expect(
      await createFirstActivation(
        userPresent.client,
        plainDynamoCommands,
        () => start,
      )(token, "long-private-passphrase"),
    ).toBe(false);
    await expect(
      issueFirstActivation(
        userPresent.client,
        plainDynamoCommands,
        start + 901000,
      ),
    ).rejects.toThrow();
  });
});
