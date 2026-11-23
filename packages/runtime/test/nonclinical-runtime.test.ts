import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { assertDynamoExpressions } from "./dynamo-expression-check.js";
import {
  NONCLINICAL_SCOPE,
  NONCLINICAL_TABLES,
  REST_NONCLINICAL_TABLES,
  assertNonclinicalPrincipal,
  createNonclinicalRuntimeDependencies,
  validateNonclinicalRuntimeEnv,
  validateProductionRuntimeEnv,
  type AwsCommand,
  type AwsCommandClient,
  type NonclinicalRuntimeCommands,
} from "../src/index.js";
import {
  NONCLINICAL_SESSION_PARAMETER_ARN,
  NONCLINICAL_SESSION_PARAMETER_NAME,
  REST_SESSION_PARAMETER_ARN,
  REST_SESSION_PARAMETER_NAME,
} from "../src/nonclinical-session-secret.js";
import type { GetParameterCommand } from "@aws-sdk/client-ssm";
import { decidePolicy } from "@aster/auth";

const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: NONCLINICAL_TABLES.auth,
  ASTER_GOVERNANCE_TABLE_NAME: NONCLINICAL_TABLES.governance,
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: NONCLINICAL_TABLES.config,
};
const admin = {
  userId: "person-1",
  displayName: "Person One",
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
};
const viewer = {
  ...admin,
  userId: "person-2",
  roleId: "nonclinical-viewer",
  permissions: ["dashboard.read"],
  scope: { ...admin.scope, admin: false },
};
class Command {
  constructor(readonly input: Record<string, unknown>) {}
}
const commands: NonclinicalRuntimeCommands = {
  dynamo: {
    GetCommand: Command,
    PutCommand: Command,
    UpdateCommand: Command,
    DeleteCommand: Command,
    QueryCommand: Command,
    TransactWriteCommand: Command,
  },
  control: {
    DescribeTableCommand: Command,
    DescribeTimeToLiveCommand: Command,
  },
};
function setup(
  options: {
    denied?: string;
    parameter?: unknown;
    rest?: boolean;
    credential?: unknown;
    conflict?: boolean;
    deniedQuery?: boolean;
    badSchema?: boolean;
    badTtl?: boolean;
    badConfigTtl?: boolean;
    tableArn?: (table: string) => string | undefined;
  } = {},
) {
  const sent: Array<{ target: string; input: Record<string, unknown> }> = [];
  const send = (
    target: string,
    resolve: (input: Record<string, unknown>) => unknown,
  ): AwsCommandClient => ({
    async send(command: AwsCommand) {
      assertDynamoExpressions(command.input);
      sent.push({ target, input: command.input });
      if (
        options.denied &&
        target === options.denied &&
        (target !== "document" || command.input.TransactItems)
      )
        throw new Error("AccessDeniedException");
      if (options.deniedQuery && command.input.KeyConditionExpression)
        throw new Error("AccessDeniedException");
      if (options.conflict && command.input.TransactItems) {
        throw Object.assign(new Error("transaction conflict"), {
          name: "TransactionCanceledException",
          CancellationReasons: [
            { Code: "ConditionalCheckFailed" },
            { Code: "None" },
          ],
        });
      }
      return resolve(command.input);
    },
  });
  const document = send("document", (input) =>
    input.Key && (input.Key as { sk?: string }).sk === "CREDENTIAL"
      ? { Item: options.credential }
      : input.Key && (input.Key as { sk?: string }).sk === "PRINCIPAL"
        ? { Item: { principal: admin } }
        : input.Items
          ? { Items: [] }
          : { Item: undefined, Items: [] },
  );
  const control = send("control", (input) =>
    input.TableName &&
    sent.filter(
      (entry) =>
        entry.target === "control" && entry.input.TableName === input.TableName,
    ).length %
      2 ===
      0
      ? {
          TimeToLiveDescription: {
            AttributeName: "ttl",
            TimeToLiveStatus:
              options.badTtl ||
              (options.badConfigTtl &&
                input.TableName === NONCLINICAL_TABLES.config)
                ? "DISABLED"
                : "ENABLED",
          },
        }
      : {
          Table: {
            TableName: input.TableName,
            TableArn: options.tableArn
              ? options.tableArn(String(input.TableName))
              : `arn:aws:dynamodb:ap-south-1:417675911859:table/${input.TableName}`,
            TableStatus: "ACTIVE",
            BillingModeSummary: {
              BillingMode: options.badSchema
                ? "PROVISIONED"
                : "PAY_PER_REQUEST",
            },
            KeySchema: [
              { AttributeName: "pk", KeyType: "HASH" },
              { AttributeName: "sk", KeyType: "RANGE" },
            ],
            AttributeDefinitions: [
              { AttributeName: "pk", AttributeType: "S" },
              { AttributeName: "sk", AttributeType: "S" },
            ],
          },
        },
  );
  const ssm = {
    async send(command: GetParameterCommand) {
      sent.push({ target: "ssm", input: { ...command.input } });
      if (options.denied === "ssm") throw new Error("AccessDeniedException");
      return (
        options.parameter ?? {
          Parameter: {
            Name: options.rest
              ? REST_SESSION_PARAMETER_NAME
              : NONCLINICAL_SESSION_PARAMETER_NAME,
            ARN: options.rest
              ? REST_SESSION_PARAMETER_ARN
              : NONCLINICAL_SESSION_PARAMETER_ARN,
            Type: "SecureString",
            Value: "ab".repeat(32),
          },
        }
      );
    },
  };
  return {
    sent,
    clients: {
      dynamoDocumentClient: document,
      dynamoControlClient: control,
      ssmClient: ssm,
    },
  };
}

describe("nonclinical runtime boundary", () => {
  it("preflight rejects missing ALB ingress and accepts a complete ALB contract offline", () => {
    const complete = {
      ...env,
      NODE_ENV: "production",
      APP_RELEASE_ID: "stage1-test",
      ALLOWED_ORIGIN: "https://viewer.example.test",
      ALB_ORIGIN_HOST: "origin.example.test",
      ALB_TARGET_GROUP_ARN:
        "arn:aws:elasticloadbalancing:ap-south-1:417675911859:targetgroup/nonclinical/0123456789abcdef",
    };
    const run = (config: NodeJS.ProcessEnv) =>
      spawnSync(
        process.execPath,
        ["--import", "tsx", "packages/runtime/src/preflight.ts"],
        {
          cwd: process.cwd(),
          env: { PATH: process.env.PATH, ...config },
          encoding: "utf8",
        },
      );
    expect(run({ ...complete, ALB_ORIGIN_HOST: undefined }).status).toBe(1);
    expect(run({ ...complete, ALB_TARGET_GROUP_ARN: undefined }).status).toBe(
      1,
    );
    expect(
      run({
        ...complete,
        API_GATEWAY_HOST: "abc.execute-api.ap-south-1.amazonaws.com",
      }).status,
    ).toBe(1);
    const valid = run(complete);
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain("runtime config preflight passed");
    const forwardedHost = run({
      ...complete,
      ALB_ORIGIN_HOST: "viewer.example.test",
    });
    expect(forwardedHost.status).toBe(0);
    expect(forwardedHost.stdout).toContain("runtime config preflight passed");
  });
  it("aliases the reserved TTL attribute in activation and login rate updates", async () => {
    const { clients, sent } = setup();
    const deps = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    await deps.limitActivation("source-1");
    await deps.limitLogin("a".repeat(64), new Date("2026-10-15T00:00:00Z"));
    const updates = sent.filter((call) => call.input.UpdateExpression);
    expect(updates).toHaveLength(2);
    for (const { input } of updates) {
      expect(input.UpdateExpression).toBe("SET #ttl = :ttl ADD #count :one");
      expect(input.ExpressionAttributeNames).toMatchObject({ "#ttl": "ttl" });
    }
  });
  it("pins company account, Mumbai region and Stage1 table names; rejects personal values", () => {
    expect(NONCLINICAL_TABLES).toEqual({
      auth: "aster-stage1-nonclinical-auth",
      governance: "aster-stage1-nonclinical-governance",
      config: "aster-stage1-nonclinical-config",
    });
    expect(validateNonclinicalRuntimeEnv(env)).toMatchObject({
      accountId: "417675911859",
      region: "ap-south-1",
    });
    for (const change of [
      { AWS_ACCOUNT_ID: "601277096417" },
      { AWS_REGION: "us-east-1" },
      { ASTER_AUTH_TABLE_NAME: "aster-nonclinical-auth" },
      { ASTER_GOVERNANCE_TABLE_NAME: "aster-nonclinical-governance" },
      { ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-nonclinical-config" },
    ])
      expect(() =>
        validateNonclinicalRuntimeEnv({ ...env, ...change }),
      ).toThrow();
  });
  it("pins REST tables and SSM without changing legacy transport", async () => {
    const restEnv = {
      ...env,
      REST_API_ID: "abcdefghij",
      ASTER_AUTH_TABLE_NAME: REST_NONCLINICAL_TABLES.auth,
      ASTER_GOVERNANCE_TABLE_NAME: REST_NONCLINICAL_TABLES.governance,
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: REST_NONCLINICAL_TABLES.config,
    };
    expect(validateNonclinicalRuntimeEnv(restEnv).tables).toEqual(
      REST_NONCLINICAL_TABLES,
    );
    expect(() =>
      validateNonclinicalRuntimeEnv({
        ...env,
        REST_API_ID: restEnv.REST_API_ID,
      }),
    ).toThrow();
    expect(() =>
      validateNonclinicalRuntimeEnv({ ...restEnv, REST_API_ID: undefined }),
    ).toThrow();
    expect(() =>
      validateNonclinicalRuntimeEnv({ ...restEnv, REST_API_ID: "invalid" }),
    ).toThrow();
    const { clients, sent } = setup({ rest: true });
    const runtime = await createNonclinicalRuntimeDependencies({
      env: restEnv,
      clients,
      commands,
    });
    expect(sent[0]).toMatchObject({
      target: "ssm",
      input: { Name: REST_SESSION_PARAMETER_ARN, WithDecryption: true },
    });
    await runtime.limitLogin("a".repeat(64), new Date());
    await runtime.limitActivation("source");
    await runtime.readinessChecks[0]!.check();
    expect(JSON.stringify(sent)).not.toContain(
      '"aster-stage1-nonclinical-auth"',
    );
    expect(JSON.stringify(sent)).not.toContain(
      '"aster-stage1-nonclinical-config"',
    );
    expect(JSON.stringify(sent)).not.toContain(
      '"aster-stage1-nonclinical-governance"',
    );
    const old = setup();
    await createNonclinicalRuntimeDependencies({
      env,
      clients: old.clients,
      commands,
    });
    expect(old.sent[0].input.Name).toBe(NONCLINICAL_SESSION_PARAMETER_ARN);
  });
  it("admits five attempts per source across usernames without spending another source's quota", async () => {
    const counts = new Map<string, number>();
    const { clients } = setup();
    clients.dynamoDocumentClient.send = async (command) => {
      const input = command.input;
      const key = input.Key as { pk: string; sk: string };
      const id = `${key.pk}|${key.sk}`;
      const count = counts.get(id) ?? 0;
      const max = (input.ExpressionAttributeValues as Record<string, number>)[
        ":max"
      ];
      if (count >= max) {
        throw Object.assign(new Error("limited"), {
          name: "ConditionalCheckFailedException",
        });
      }
      counts.set(id, count + 1);
      return {};
    };
    const deps = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    const secondInstance = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    const start = new Date("2026-10-15T00:00:00Z");
    const sourceA = "a".repeat(64);
    const sourceB = "b".repeat(64);
    expect(
      await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          (index % 2 ? deps : secondInstance).limitLogin(sourceA, start),
        ),
      ),
    ).toEqual([true, true, true, true, true, false]);
    expect(await deps.limitLogin(sourceB, start)).toBe(true);
    expect([...counts.keys()].sort()).toEqual([
      `LOGIN#RATE#SOURCE#${sourceA}|29867040`,
      `LOGIN#RATE#SOURCE#${sourceB}|29867040`,
    ]);
    expect(
      await secondInstance.limitLogin(
        sourceA,
        new Date(start.getTime() + 60_000),
      ),
    ).toBe(true);
  });
  it("atomically caps shared activation attempts and propagates provider errors", async () => {
    const counts = new Map<string, number>();
    const { clients } = setup();
    clients.dynamoDocumentClient.send = async ({ input }) => {
      const key = input.Key as { pk: string; sk: string };
      const id = `${key.pk}|${key.sk}`;
      const count = counts.get(id) ?? 0;
      if (count >= 5)
        throw Object.assign(new Error("limited"), {
          name: "ConditionalCheckFailedException",
        });
      counts.set(id, count + 1);
      return {};
    };
    const first = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    const second = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    expect(
      await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          (i % 2 ? first : second).limitActivation("shared-source"),
        ),
      ),
    ).toEqual([true, true, true, true, true, false]);
    expect([...counts.keys()]).toHaveLength(1);
    clients.dynamoDocumentClient.send = async () => {
      throw new Error("provider unavailable");
    };
    await expect(first.limitActivation("shared-source")).rejects.toThrow(
      "provider unavailable",
    );
    await expect(first.limitLogin("a".repeat(64), new Date())).rejects.toThrow(
      "provider unavailable",
    );
  });
  it("requires explicit opt-in, exact account/tables and refuses clinical or export contamination", () => {
    expect(() => validateProductionRuntimeEnv(env)).toThrow(
      /clinical runtime profile/i,
    );
    expect(() =>
      validateNonclinicalRuntimeEnv({
        ...env,
        ASTER_RUNTIME_PROFILE: undefined,
      }),
    ).toThrow();
    for (const change of [
      { REDSHIFT_DATABASE: "clinical" },
      { ASTER_EXPORT_QUEUE_URL: "queue" },
      { ASTER_PET_ENABLED: "true" },
      { SQS_ENDPOINT: "x" },
      { AWS_ENDPOINT_URL_DYNAMODB: "http://localhost:8000" },
      { AWS_ENDPOINT_URL_SSM: "http://localhost:4566" },
      { AWS_ENDPOINT_URL: "http://localhost:4566" },
      { ["AUTH_SESSION_" + "SECRET"]: "refused" },
      { AWS_ACCOUNT_ID: "000000000000" },
      { ASTER_GOVERNANCE_CONFIG_TABLE_NAME: NONCLINICAL_TABLES.auth },
    ])
      expect(() =>
        validateNonclinicalRuntimeEnv({ ...env, ...change }),
      ).toThrow();
    expect(validateNonclinicalRuntimeEnv(env).tables).toEqual(
      NONCLINICAL_TABLES,
    );
  });

  it("enforces exact admin/viewer scope and no elevated clinical or shared principal", () => {
    expect(assertNonclinicalPrincipal(admin)).toEqual(admin);
    expect(assertNonclinicalPrincipal(viewer)).toEqual(viewer);
    for (const bad of [
      {
        ...admin,
        scope: {
          ...admin.scope,
          authorizedUnits: [{ ...NONCLINICAL_SCOPE, unitId: "unit-2" }],
        },
      },
      { ...admin, scope: { ...admin.scope, patientDetail: true } },
      { ...admin, scope: { ...admin.scope, exportIds: ["report"] } },
      { ...viewer, permissions: ["dashboard.read", "admin.write"] },
      { ...admin, userId: "shared account" },
    ])
      expect(() => assertNonclinicalPrincipal(bad)).toThrow();
    const policy = { roleIds: ["nonclinical-admin", "nonclinical-viewer"] };
    const request = {
      action: "admin.write" as const,
      ...NONCLINICAL_SCOPE,
      patientDetail: false,
      phiExport: false,
      reportId: null,
      exportId: null,
      actionId: null,
      admin: true,
    };
    expect(
      decidePolicy(assertNonclinicalPrincipal(admin), request, policy).allowed,
    ).toBe(true);
    expect(
      decidePolicy(assertNonclinicalPrincipal(viewer), request, policy).allowed,
    ).toBe(false);
    expect(
      decidePolicy(
        assertNonclinicalPrincipal(admin),
        { ...request, unitId: "unit-2" },
        policy,
      ).allowed,
    ).toBe(false);
  });

  it("loads exact SSM secret first, then exposes only capability-specific dependencies", async () => {
    const { clients, sent } = setup();
    const deps = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      target: "ssm",
      input: { Name: NONCLINICAL_SESSION_PARAMETER_ARN, WithDecryption: true },
    });
    expect(Object.keys(deps).sort()).toEqual(
      [
        "activateFirstUser",
        "auth",
        "governanceRateLimiter",
        "limitActivation",
        "limitLogin",
        "profile",
        "readinessChecks",
        "scope",
        "serviceWindowRepository",
      ].sort(),
    );
    expect(Object.keys(deps.serviceWindowRepository).sort()).toEqual(
      [
        "findServiceWindowConfig",
        "listServiceWindowAudit",
        "saveServiceWindowConfig",
      ].sort(),
    );
    expect(deps.auth.sessionSecret).toBe("ab".repeat(32));
    // Owner decision 2026-11-23: a sign-in lasts 8 hours with no separate inactivity limit, as its cookie.
    expect(deps.auth.session).toEqual({
      absoluteTtlSeconds: 8 * 60 * 60,
      idleTtlSeconds: 8 * 60 * 60,
    });
    expect(deps.auth.cookie.maxAgeSeconds).toBe(8 * 60 * 60);
    expect(
      await deps.governanceRateLimiter.consume({
        principal: { userId: "person-1" },
        route: "export.create",
      }),
    ).toBe(false);
    expect(sent).toHaveLength(1);
    expect(
      await deps.serviceWindowRepository.findServiceWindowConfig({
        scope: NONCLINICAL_SCOPE,
      }),
    ).toMatchObject({ days: 7, version: 0 });
    expect(sent[1]).toMatchObject({
      input: { TableName: NONCLINICAL_TABLES.config, ConsistentRead: true },
    });
    expect(() =>
      deps.serviceWindowRepository.findServiceWindowConfig({
        scope: { ...NONCLINICAL_SCOPE, unitId: "unit-2" },
      }),
    ).toThrow();
  });

  it("rejects SSM denial, wrong ARN and malformed value before any Dynamo call", async () => {
    for (const options of [
      { denied: "ssm" },
      {
        parameter: {
          Parameter: {
            Name: NONCLINICAL_SESSION_PARAMETER_NAME,
            ARN: "arn:aws:ssm:ap-south-1:000000000000:parameter/aster/stage1/nonclinical/auth/session-hmac",
            Type: "SecureString",
            Value: "ab".repeat(32),
          },
        },
      },
      {
        parameter: {
          Parameter: {
            Name: NONCLINICAL_SESSION_PARAMETER_NAME,
            ARN: NONCLINICAL_SESSION_PARAMETER_ARN,
            Type: "SecureString",
            Value: "short",
          },
        },
      },
    ]) {
      const { clients, sent } = setup(options);
      await expect(
        createNonclinicalRuntimeDependencies({ env, clients, commands }),
      ).rejects.toThrow(/secret unavailable/i);
      expect(sent.every((call) => call.target === "ssm")).toBe(true);
    }
  });

  it("rejects a stored clinical principal even with a credential in the auth table", async () => {
    const { clients } = setup({
      credential: {
        username: "person.one",
        passwordHash: "scrypt:v1:mock",
        principal: { ...admin, scope: { ...admin.scope, patientDetail: true } },
      },
    });
    const deps = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    await expect(deps.auth.users.findByUsername("person.one")).rejects.toThrow(
      /principal rejected/i,
    );
  });

  it("uses three isolated tables, a conditional config/audit transaction and returns conflict unchanged", async () => {
    const { clients, sent } = setup();
    const deps = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    const request = {
      scope: NONCLINICAL_SCOPE,
      days: 9,
      expectedVersion: 0,
      actorUserId: "person-1",
      approvedAt: "2026-10-15T00:00:00.000Z",
    };
    const result =
      await deps.serviceWindowRepository.saveServiceWindowConfig(request);
    expect(result).toMatchObject({
      status: "updated",
      value: { days: 9, version: 1 },
    });
    const transaction = sent.at(-1)!.input.TransactItems as Array<{
      Put: {
        TableName: string;
        Item: { pk: string; sk: string };
        ConditionExpression: string;
      };
    }>;
    expect(transaction).toHaveLength(2);
    expect(transaction.map((item) => item.Put.TableName)).toEqual([
      NONCLINICAL_TABLES.config,
      NONCLINICAL_TABLES.config,
    ]);
    expect(transaction[0]!.Put.Item.pk).toContain(
      "ORG#nonclinical#CLUSTER#sandbox#UNIT#unit-1",
    );
    expect(transaction[1]!.Put.Item.sk).toBe("VERSION#0000000000000001");
    expect(
      transaction.every(
        (item) => item.Put.ConditionExpression === "attribute_not_exists(pk)",
      ),
    ).toBe(true);
    const conflict = setup({ conflict: true });
    const conflictDeps = await createNonclinicalRuntimeDependencies({
      env,
      clients: conflict.clients,
      commands,
    });
    expect(
      await conflictDeps.serviceWindowRepository.saveServiceWindowConfig(
        request,
      ),
    ).toEqual({ status: "conflict" });
    expect(
      conflict.sent.filter((call) => call.input.TransactItems),
    ).toHaveLength(1);
    const allowed = await deps.governanceRateLimiter.consume({
      principal: { userId: "person-1" },
      route: "service_window.update",
    });
    expect(allowed).toBe(true);
    expect(sent.at(-1)!.input.TableName).toBe(NONCLINICAL_TABLES.governance);
  });

  it("does not report ready without schema, TTL and config write permission; bounds probes", async () => {
    const good = setup();
    const runtime = await createNonclinicalRuntimeDependencies({
      env,
      clients: good.clients,
      commands,
    });
    await runtime.readinessChecks[0]!.check();
    const size = good.sent.length;
    await runtime.readinessChecks[0]!.check();
    expect(good.sent).toHaveLength(size);
    expect(
      good.sent.filter(
        (entry) => entry.target === "document" && entry.input.TransactItems,
      ),
    ).toHaveLength(2);
    expect(
      good.sent.some(
        (entry) =>
          entry.target === "document" &&
          entry.input.TableName === NONCLINICAL_TABLES.governance,
      ),
    ).toBe(true);
    const denied = setup({ denied: "document" });
    const readOnly = await createNonclinicalRuntimeDependencies({
      env,
      clients: denied.clients,
      commands,
    });
    await expect(readOnly.readinessChecks[0]!.check()).rejects.toThrow();
    expect(
      denied.sent.some(
        (entry) =>
          entry.input.TableName === NONCLINICAL_TABLES.auth &&
          entry.target === "document",
      ),
    ).toBe(true);
    for (const options of [
      { badSchema: true },
      { badTtl: true },
      { badConfigTtl: true },
      { deniedQuery: true },
    ]) {
      const fixture = setup(options);
      const deps = await createNonclinicalRuntimeDependencies({
        env,
        clients: fixture.clients,
        commands,
      });
      await expect(deps.readinessChecks[0]!.check()).rejects.toThrow();
      expect(fixture.sent.every((entry) => !entry.input.TransactItems)).toBe(
        true,
      );
    }
  });

  it("cleans every attempted canary independently after the request aborts", async () => {
    const { clients } = setup();
    const controller = new AbortController();
    const deleted: Array<{ table: unknown; key: unknown; aborted: boolean }> =
      [];
    clients.dynamoDocumentClient.send = async (command, options) => {
      const input = command.input;
      if (input.Key && !input.ConsistentRead && !input.UpdateExpression) {
        deleted.push({
          table: input.TableName,
          key: input.Key,
          aborted: !!options?.abortSignal?.aborted,
        });
        if (deleted.length === 1)
          throw Object.assign(new Error("denied"), {
            name: "AccessDeniedException",
          });
      }
      if (
        input.TableName === NONCLINICAL_TABLES.governance &&
        input.UpdateExpression
      )
        controller.abort();
      if (options?.abortSignal?.aborted)
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      return {};
    };
    const runtime = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    await expect(
      runtime.readinessChecks[0]!.check(controller.signal),
    ).rejects.toThrow(/Nonclinical runtime unavailable/);
    expect(
      deleted.map(({ table, key }) => [table, (key as { sk: string }).sk]),
    ).toEqual([
      [NONCLINICAL_TABLES.governance, "PROBE"],
      [NONCLINICAL_TABLES.config, "PROBE"],
      [NONCLINICAL_TABLES.auth, "PROBE#TOKEN"],
      [NONCLINICAL_TABLES.auth, "PROBE"],
    ]);
    expect(deleted.every(({ aborted }) => !aborted)).toBe(true);
  });

  it("sets config probe expiry without expiring persistent Settings rows", async () => {
    const { clients, sent } = setup();
    const runtime = await createNonclinicalRuntimeDependencies({
      env,
      clients,
      commands,
    });
    await runtime.readinessChecks[0]!.check();
    const configPut = sent
      .flatMap(
        ({ input }) =>
          (input.TransactItems as
            | Array<{ Put: { TableName: string; Item: { ttl?: number } } }>
            | undefined) ?? [],
      )
      .find(({ Put }) => Put.TableName === NONCLINICAL_TABLES.config)!.Put;
    expect(configPut.Item.ttl).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(configPut.Item.ttl).toBeLessThanOrEqual(
      Math.floor(Date.now() / 1000) + 300,
    );
    expect(
      sent.filter(
        ({ target, input }) =>
          target === "control" && input.TableName === NONCLINICAL_TABLES.config,
      ),
    ).toHaveLength(2);
    await runtime.serviceWindowRepository.saveServiceWindowConfig({
      scope: NONCLINICAL_SCOPE,
      days: 9,
      expectedVersion: 0,
      actorUserId: "person-1",
      approvedAt: "2026-10-15T00:00:00.000Z",
    });
    const settings = sent.at(-1)!.input.TransactItems as Array<{
      Put: { Item: { ttl?: number } };
    }>;
    expect(settings.every(({ Put }) => Put.Item.ttl === undefined)).toBe(true);
  });

  it("binds each table to the pinned account and region before any document canary", async () => {
    for (const tableArn of [
      (table: string) =>
        `arn:aws:dynamodb:ap-south-1:000000000000:table/${table}`,
      (table: string) =>
        `arn:aws:dynamodb:us-east-1:417675911859:table/${table}`,
      () => undefined,
      (table: string) =>
        table === NONCLINICAL_TABLES.config
          ? `arn:aws:dynamodb:ap-south-1:000000000000:table/${table}`
          : `arn:aws:dynamodb:ap-south-1:417675911859:table/${table}`,
    ]) {
      const fixture = setup({ tableArn });
      const runtime = await createNonclinicalRuntimeDependencies({
        env,
        clients: fixture.clients,
        commands,
      });
      await expect(runtime.readinessChecks[0]!.check()).rejects.toThrow(
        /Nonclinical runtime unavailable/,
      );
      expect(fixture.sent.every((entry) => entry.target !== "document")).toBe(
        true,
      );
    }
  });
});
