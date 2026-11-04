import { createHash, randomBytes } from "node:crypto";
import { hashPassword } from "@aster/auth";
import {
  createDynamoAuthUserWriteContract,
  type AwsCommandClient,
  type DynamoCommandConstructors,
} from "./index.js";
import {
  assertNonclinicalPrincipal,
  NONCLINICAL_SCOPE,
  NONCLINICAL_TABLES,
} from "./nonclinical-runtime.js";

const key = { pk: "ACTIVATION#shubham", sk: "FIRST_PASSWORD" };
const username = "shubham";
const firstPrincipal = () =>
  assertNonclinicalPrincipal({
    userId: username,
    displayName: "Shubham",
    roleId: "nonclinical-admin",
    permissions: ["dashboard.read", "admin.write"],
    scope: {
      authorizedUnits: [NONCLINICAL_SCOPE],
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
      admin: true,
    },
  });
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** Operator-only: call after separate approval, then deliver the returned token out of band. */
export async function issueFirstActivation(
  client: AwsCommandClient,
  commands: DynamoCommandConstructors,
  now = Date.now(),
  tableName: string = NONCLINICAL_TABLES.auth,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = Math.floor(now / 1000) + 900;
  await client.send(
    new commands.TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: tableName,
            Item: {
              ...key,
              tokenHash: digest(token),
              expiresAt,
              ttl: expiresAt + 86400,
            },
            ConditionExpression:
              "attribute_not_exists(pk) OR (expiresAt <= :epoch AND attribute_exists(tokenHash) AND attribute_not_exists(consumedAt))",
            ExpressionAttributeValues: { ":epoch": Math.floor(now / 1000) },
          },
        },
        ...[
          "USER#USERNAME#shubham|CREDENTIAL",
          "USER#ID#shubham|PRINCIPAL",
        ].map((value) => {
          const [pk, sk] = value.split("|");
          return {
            ConditionCheck: {
              TableName: tableName,
              Key: { pk, sk },
              ConditionExpression: "attribute_not_exists(pk)",
            },
          };
        }),
      ],
    }),
  );
  return token;
}

/** Conditional transaction prevents replay, expiry, partial users and cross-scope accounts. */
export function createFirstActivation(
  client: AwsCommandClient,
  commands: DynamoCommandConstructors,
  now = () => Date.now(),
  tableName: string = NONCLINICAL_TABLES.auth,
) {
  return async (token: string, password: string): Promise<boolean> => {
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      password.length < 12 ||
      password.length > 1024
    )
      return false;
    const tokenHash = digest(token);
    const response = (await client.send(
      new commands.GetCommand({
        TableName: tableName,
        Key: key,
        ConsistentRead: true,
      }),
    )) as {
      Item?: { tokenHash?: unknown; expiresAt?: unknown; consumedAt?: unknown };
    };
    if (
      !response.Item ||
      response.Item.tokenHash !== tokenHash ||
      typeof response.Item.expiresAt !== "number" ||
      response.Item.expiresAt <= Math.floor(now() / 1000) ||
      response.Item.consumedAt !== undefined
    )
      return false;
    const passwordHash = await hashPassword(password);
    const records = createDynamoAuthUserWriteContract({
      username,
      passwordHash,
      principal: firstPrincipal(),
    });
    try {
      await client.send(
        new commands.TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: tableName,
                Key: key,
                UpdateExpression: "SET consumedAt = :now REMOVE tokenHash",
                ConditionExpression:
                  "tokenHash = :hash AND expiresAt > :epoch AND attribute_not_exists(consumedAt)",
                ExpressionAttributeValues: {
                  ":hash": tokenHash,
                  ":epoch": Math.floor(now() / 1000),
                  ":now": new Date(now()).toISOString(),
                },
              },
            },
            ...[records.credential, records.principal].map((item) => ({
              Put: {
                TableName: tableName,
                Item: item,
                ConditionExpression: "attribute_not_exists(pk)",
              },
            })),
          ],
        }),
      );
      return true;
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === "TransactionCanceledException" &&
        (
          error as Error & { CancellationReasons?: Array<{ Code?: string }> }
        ).CancellationReasons?.some(
          (reason) => reason.Code === "ConditionalCheckFailed",
        )
      )
        return false;
      throw error;
    }
  };
}
