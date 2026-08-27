import { describe, expect, it } from "vitest";
import {
  DynamoGovernanceConfigRepository,
  DynamoGovernanceJournalStore,
  DynamoGovernanceRateLimiter,
  DynamoSessionRepository,
  DynamoUserRepository,
  RedshiftDataApiSqlExecutor,
  SqsGovernanceProvider,
  createDynamoAuthUserWriteContract,
  createProductionRuntimeDependencies,
  validateProductionRuntimeEnv,
  type AwsCommand,
  type AwsCommandClient,
} from "../src/index.js";
import type {
  GovernanceAuditEvent,
  GovernanceJobRecord,
} from "@aster/governance";
import type { Principal, SessionRecord } from "@aster/contracts";

describe("production runtime env", () => {
  it("requires exact production identifiers and rejects placeholders", () => {
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        ASTER_AUTH_TABLE_NAME: "placeholder",
      }),
    ).toThrow(/placeholder/i);
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        AWS_REGION: "ap_south_1",
      }),
    ).toThrow(/AWS_REGION/i);
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        ASTER_EXPORT_QUEUE_URL:
          "https://sqs.ap-south-1.amazonaws.com/417675911859/export",
      }),
    ).toThrow(/FIFO/i);
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        ASTER_EXPORT_QUEUE_URL:
          "https://sqs.us-east-1.amazonaws.com/417675911859/export.fifo",
      }),
    ).toThrow(/account and region/i);
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        ASTER_ACTION_EMAIL_QUEUE_URL:
          "https://sqs.ap-south-1.amazonaws.com/000000000000/action.fifo",
      }),
    ).toThrow(/account and region/i);
  });

  it("fails closed unless Redshift uses secret auth for the selected mode", () => {
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        REDSHIFT_WORKGROUP_NAME: "",
      }),
    ).toThrow(/WORKGROUP/);

    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        REDSHIFT_MODE: "provisioned",
        REDSHIFT_WORKGROUP_NAME: "wg-prod",
        REDSHIFT_CLUSTER_IDENTIFIER: "prod-cluster",
      }),
    ).toThrow(/workgroup/i);

    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        REDSHIFT_MODE: "provisioned",
        REDSHIFT_WORKGROUP_NAME: "",
        REDSHIFT_CLUSTER_IDENTIFIER: "prod-cluster",
        REDSHIFT_SECRET_ARN: "",
      }),
    ).toThrow(/SECRET_ARN/);
    expect(() =>
      validateProductionRuntimeEnv({
        ...validEnv(),
        REDSHIFT_SECRET_ARN:
          "arn:aws:secretsmanager:us-east-1:417675911859:secret:rs-AbCdEf",
      }),
    ).toThrow(/account and region/i);
  });
});

describe("DynamoDB auth repositories", () => {
  it("uses canonical username keys and validates read schemas", async () => {
    const client = new RecordingClient([
      {
        Item: {
          username: "unit.operator",
          passwordHash: "scrypt:v1:hash",
          principal: principal(),
        },
      },
      { Item: { username: "bad" } },
    ]);
    const repository = new DynamoUserRepository({
      client,
      tableName: "auth-table",
    });

    await expect(repository.findByUsername(" Unit.Operator ")).resolves.toEqual(
      expect.objectContaining({ username: "unit.operator" }),
    );
    await expect(repository.findByUsername("bad")).resolves.toBeNull();
    expect(client.inputs[0]).toMatchObject({
      TableName: "auth-table",
      Key: { pk: "USER#USERNAME#unit.operator", sk: "CREDENTIAL" },
      ConsistentRead: true,
    });
  });

  it("looks up session principals by strongly consistent canonical userId key", async () => {
    const client = new RecordingClient([
      { Item: { principal: principal() } },
      { Item: { principal: principal({ userId: "different-user" }) } },
    ]);
    const repository = new DynamoUserRepository({
      client,
      tableName: "auth-table",
    });

    await expect(repository.findPrincipalByUserId("user-1")).resolves.toEqual(
      principal(),
    );
    await expect(
      repository.findPrincipalByUserId("user-1"),
    ).resolves.toBeNull();
    expect(client.inputs[0]).toMatchObject({
      TableName: "auth-table",
      Key: { pk: "USER#ID#user-1", sk: "PRINCIPAL" },
      ConsistentRead: true,
    });
    expect(JSON.stringify(client.inputs)).not.toContain("IndexName");
  });

  it("builds bootstrap user writes with separate credential and principal records", () => {
    const contract = createDynamoAuthUserWriteContract({
      username: " Unit.Operator ",
      passwordHash: "scrypt:v1:hash",
      principal: principal(),
    });

    expect(contract).toMatchObject({
      credential: {
        pk: "USER#USERNAME#unit.operator",
        sk: "CREDENTIAL",
        username: "unit.operator",
        passwordHash: "scrypt:v1:hash",
      },
      principal: {
        pk: "USER#ID#user-1",
        sk: "PRINCIPAL",
        principal: principal(),
      },
    });
    expect(contract.principal).not.toHaveProperty("passwordHash");
  });

  it("throws on malformed login-failure rows but treats absence as no lockout", async () => {
    const repository = new DynamoUserRepository({
      client: new RecordingClient([
        { Item: undefined },
        { Item: { username: "unit.operator", failureCount: "bad" } },
      ]),
      tableName: "auth-table",
    });

    await expect(
      repository.findLoginFailures("unit.operator"),
    ).resolves.toBeNull();
    await expect(repository.findLoginFailures("unit.operator")).rejects.toThrow(
      /login failure/i,
    );
  });

  it("records login failures through conditional atomic updates without read-then-write", async () => {
    const client = new RecordingClient([
      conditionalFailure(),
      conditionalFailure(),
      {},
    ]);
    const repository = new DynamoUserRepository({
      client,
      tableName: "auth-table",
    });

    await repository.recordLoginFailure(
      "Unit.Operator",
      new Date("2026-08-27T00:00:00.000Z"),
      {
        maxFailures: 5,
        windowSeconds: 300,
        lockoutSeconds: 900,
        persistence: "repository_required_for_production",
      },
    );

    expect(client.inputs).toHaveLength(3);
    expect(client.inputs.every((input) => "UpdateExpression" in input)).toBe(
      true,
    );
    expect(JSON.stringify(client.inputs)).toContain("failureCount + :one");
    expect(JSON.stringify(client.inputs)).not.toContain("GetCommand");
  });

  it("stores source-aware login failures under account plus trusted source keys", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoUserRepository({
      client,
      tableName: "auth-table",
    });

    await repository.recordLoginFailure(
      "Unit.Operator",
      new Date("2026-08-27T00:00:00.000Z"),
      {
        maxFailures: 5,
        windowSeconds: 300,
        lockoutSeconds: 900,
        persistence: "repository_required_for_production",
      },
      "a".repeat(64),
    );
    await repository.clearLoginFailures("Unit.Operator", "a".repeat(64));

    expect(client.inputs[0]).toMatchObject({
      Key: {
        pk: `LOGIN_FAILURE#unit.operator#SOURCE#${"a".repeat(64)}`,
        sk: "STATE",
      },
    });
    expect(client.inputs[1]).toMatchObject({
      Key: {
        pk: `LOGIN_FAILURE#unit.operator#SOURCE#${"a".repeat(64)}`,
        sk: "STATE",
      },
    });
  });

  it("locks login failures when a concurrent increment wins the threshold race", async () => {
    const client = new RecordingClient([
      conditionalFailure(),
      conditionalFailure(),
      conditionalFailure(),
      {},
    ]);
    const repository = new DynamoUserRepository({
      client,
      tableName: "auth-table",
    });

    await expect(
      repository.recordLoginFailure(
        "Unit.Operator",
        new Date("2026-08-27T00:00:00.000Z"),
        {
          maxFailures: 5,
          windowSeconds: 300,
          lockoutSeconds: 900,
          persistence: "repository_required_for_production",
        },
      ),
    ).resolves.toBeUndefined();

    expect(client.inputs).toHaveLength(4);
    expect(client.inputs[3]).toMatchObject({
      ConditionExpression:
        "firstFailedAt >= :cutoff AND failureCount >= :preLockCount",
      UpdateExpression: expect.stringContaining("lockedUntil"),
      ExpressionAttributeValues: expect.objectContaining({
        ":preLockCount": 4,
        ":lockedUntil": "2026-08-27T00:15:00.000Z",
      }),
    });
  });

  it("creates sessions and token lookups uniquely and blocks stale idle updates", async () => {
    const client = new RecordingClient([
      {},
      { Item: { sessionId: "s1" } },
      { Item: session() },
      {},
    ]);
    const repository = new DynamoSessionRepository({
      client,
      tableName: "auth-table",
      now: () => new Date("2026-08-27T00:00:00.000Z"),
    });

    await repository.create(session());
    await expect(
      repository.findByTokenHash(session().tokenHash),
    ).resolves.toEqual(session());
    await repository.updateIdleExpiry(
      "s1",
      new Date("2026-08-27T00:30:00.000Z"),
    );

    expect(client.inputs[0]).toMatchObject({
      TransactItems: [
        {
          Put: expect.objectContaining({
            ConditionExpression: "attribute_not_exists(pk)",
          }),
        },
        {
          Put: expect.objectContaining({
            ConditionExpression: "attribute_not_exists(pk)",
          }),
        },
      ],
    });
    expect(client.inputs[3]).toMatchObject({
      ConditionExpression: expect.stringContaining("idleExpiresAt > :now"),
    });
  });

  it("treats missing or already revoked session revoke as an idempotent no-op", async () => {
    const client = new RecordingClient([conditionalFailure()]);
    const repository = new DynamoSessionRepository({
      client,
      tableName: "auth-table",
    });

    await expect(
      repository.revoke("missing", new Date("2026-08-27T00:00:00.000Z")),
    ).resolves.toBeUndefined();
  });
});

describe("DynamoDB governance repositories", () => {
  it("reserves governance jobs with a transaction and immutable audit event", async () => {
    const client = new RecordingClient([{ Item: undefined }, {}]);
    const store = new DynamoGovernanceJournalStore({
      client,
      tableName: "gov-table",
    });

    await expect(
      store.reserveJobWithIntent(exportJob(), auditEvent("export.intent")),
    ).resolves.toMatchObject({ status: "reserved" });

    const transact = client.inputs[1].TransactItems as unknown[];
    expect(transact).toHaveLength(3);
    expect(JSON.stringify(transact)).toContain("governance_audit");
    expect(JSON.stringify(transact)).toContain("attribute_not_exists(pk)");
  });

  it("persists outcomes only for the expected pending job identity and appends audit atomically", async () => {
    const client = new RecordingClient([{}]);
    const store = new DynamoGovernanceJournalStore({
      client,
      tableName: "gov-table",
    });

    await store.persistAcceptedWithAudit(
      exportJob(),
      auditEvent("export.accepted"),
    );

    const transact = client.inputs[0].TransactItems as Array<{
      Update?: Record<string, unknown>;
      Put?: Record<string, unknown>;
    }>;
    expect(transact).toHaveLength(2);
    expect(transact[0]?.Update).toMatchObject({
      ConditionExpression: expect.stringContaining("idempotencyKeyHash"),
      ExpressionAttributeValues: expect.objectContaining({
        ":kind": "export",
        ":actorUserId": "user-1",
        ":requestHash": "request",
        ":idempotencyKeyHash": "idem",
        ":pending": "pending",
      }),
    });
    expect(transact[1]?.Put).toMatchObject({
      ConditionExpression: "attribute_not_exists(pk)",
    });
  });

  it("returns idempotent existing jobs and conflicts on request-hash mismatch", async () => {
    const existing = exportJob();
    const client = new RecordingClient([
      { Item: { kind: "export", jobId: existing.jobId } },
      { Item: existing },
      { Item: { kind: "export", jobId: existing.jobId } },
      { Item: { ...existing, requestHash: "different" } },
    ]);
    const store = new DynamoGovernanceJournalStore({
      client,
      tableName: "gov-table",
    });

    await expect(
      store.reserveJobWithIntent(existing, auditEvent("export.intent")),
    ).resolves.toMatchObject({ status: "existing", job: existing });
    await expect(
      store.reserveJobWithIntent(existing, auditEvent("export.intent")),
    ).resolves.toMatchObject({ status: "conflict" });
  });

  it("reads approved config only by exact id scope and effective window", async () => {
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Item: {
            reportId: "download-conversion-report",
            allowedFormats: ["xlsx"],
            containsPhi: false,
            enabled: true,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            effectiveUntil: null,
            providerTemplateId: "template",
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
        {
          Item: {
            reportId: "other-report",
            allowedFormats: ["xlsx"],
            containsPhi: false,
            enabled: true,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            effectiveUntil: null,
            providerTemplateId: "template",
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
        {
          Item: {
            actionId: "email-owner",
            containsPatientDetail: false,
            enabled: true,
            effectiveFrom: "2026-08-27T00:00:00.000Z",
            effectiveUntil: "2026-08-27T00:05:00.000Z",
            providerTemplateId: "template",
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
        {
          Item: {
            actionId: "email-owner",
            containsPatientDetail: false,
            enabled: true,
            effectiveFrom: "2026-08-27T00:00:00.000Z",
            effectiveUntil: "2026-08-27T00:05:00.000Z",
            providerTemplateId: "template",
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
        {
          Item: {
            actionId: "email-owner",
            containsPatientDetail: false,
            enabled: true,
            effectiveFrom: "2026-08-27T00:00:00Z",
            effectiveUntil: null,
            providerTemplateId: "template",
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
      ]),
      tableName: "config-table",
    });

    await expect(
      repository.findExportConfig({
        reportId: "download-conversion-report",
        scope: scope(),
        requestedAt: "2026-08-27T00:00:00.000Z",
      }),
    ).resolves.toMatchObject({ reportId: "download-conversion-report" });
    await expect(
      repository.findExportConfig({
        reportId: "download-conversion-report",
        scope: scope(),
        requestedAt: "2026-08-27T00:00:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(
      repository.findActionEmailConfig({
        actionId: "email-owner",
        scope: scope(),
        requestedAt: "2026-08-27T00:00:00.000Z",
      }),
    ).resolves.toMatchObject({ actionId: "email-owner" });
    await expect(
      repository.findActionEmailConfig({
        actionId: "email-owner",
        scope: scope(),
        requestedAt: "2026-08-27T00:05:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(
      repository.findActionEmailConfig({
        actionId: "email-owner",
        scope: scope(),
        requestedAt: "2026-08-27T00:00:00.000Z",
      }),
    ).resolves.toBeNull();
  });

  it.each([
    ["white space", "template one"],
    ["free text", "patient name"],
    ["PHI-looking", "patient@example.com"],
    ["too long", "a".repeat(129)],
  ])("rejects unsafe export config provider ids: %s", async (_case, id) => {
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Item: {
            reportId: "download-conversion-report",
            allowedFormats: ["xlsx"],
            containsPhi: false,
            enabled: true,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            effectiveUntil: null,
            providerTemplateId: id,
            recipientGroupId: "finance",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
          },
        },
      ]),
      tableName: "config-table",
    });

    await expect(
      repository.findExportConfig({
        reportId: "download-conversion-report",
        scope: scope(),
        requestedAt: "2026-08-27T00:00:00.000Z",
      }),
    ).rejects.toThrow();
  });

  it.each([
    ["white space", "finance ops"],
    ["free text", "send to patient"],
    ["PHI-looking", "555-1212@example.com"],
    ["too long", "a".repeat(129)],
  ])(
    "rejects unsafe action email config recipient ids: %s",
    async (_case, id) => {
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([
          {
            Item: {
              actionId: "email-owner",
              containsPatientDetail: false,
              enabled: true,
              effectiveFrom: "2026-08-27T00:00:00.000Z",
              effectiveUntil: null,
              providerTemplateId: "template",
              recipientGroupId: id,
              scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            },
          },
        ]),
        tableName: "config-table",
      });

      await expect(
        repository.findActionEmailConfig({
          actionId: "email-owner",
          scope: scope(),
          requestedAt: "2026-08-27T00:00:00.000Z",
        }),
      ).rejects.toThrow();
    },
  );
});

describe("DynamoDB governance rate limiter", () => {
  it("uses one conditional atomic update per actor route fixed window", async () => {
    const client = new RecordingClient([{}]);
    const limiter = new DynamoGovernanceRateLimiter({
      client,
      tableName: "gov-table",
      maxRequests: 10,
      windowSeconds: 60,
      now: () => new Date("2026-08-27T00:00:30.000Z"),
    });

    await expect(
      limiter.consume({ principal: principal(), route: "export.create" }),
    ).resolves.toBe(true);

    expect(client.inputs).toHaveLength(1);
    expect(client.inputs[0]).toMatchObject({
      TableName: "gov-table",
      Key: {
        pk: "GOV#RATE#user-1#export.create",
        sk: "WINDOW#1787788800000",
      },
      ConditionExpression: expect.stringContaining("#count < :maxRequests"),
      UpdateExpression: expect.stringContaining("ADD #count :one"),
      ExpressionAttributeValues: expect.objectContaining({
        ":actorUserId": "user-1",
        ":route": "export.create",
        ":maxRequests": 10,
      }),
    });
  });

  it("fails closed on conditional, client, and malformed request errors", async () => {
    const conditional = new DynamoGovernanceRateLimiter({
      client: new RecordingClient([conditionalFailure()]),
      tableName: "gov-table",
      maxRequests: 1,
      windowSeconds: 60,
    });
    const brokenClient = new DynamoGovernanceRateLimiter({
      client: new RecordingClient([new Error("throughput detail")]),
      tableName: "gov-table",
      maxRequests: 1,
      windowSeconds: 60,
    });

    await expect(
      conditional.consume({ principal: principal(), route: "export.create" }),
    ).resolves.toBe(false);
    await expect(
      brokenClient.consume({
        principal: principal(),
        route: "action_email.create",
      }),
    ).resolves.toBe(false);
    await expect(
      conditional.consume({
        principal: { userId: "" },
        route: "export.create",
      }),
    ).resolves.toBe(false);
  });
});

describe("Redshift Data API SQL executor", () => {
  it("uses named Data API parameters, polls, paginates, and converts typed fields", async () => {
    const client = new RecordingClient([
      { Id: "stmt-1" },
      { Status: "SUBMITTED" },
      { Status: "FINISHED" },
      {
        ColumnMetadata: [{ name: "metric_id" }, { name: "value" }],
        Records: [[{ stringValue: "U1" }, { longValue: 10 }]],
        NextToken: "page-2",
      },
      {
        ColumnMetadata: [{ name: "metric_id" }, { name: "value" }],
        Records: [[{ stringValue: "U2" }, { isNull: true }]],
      },
    ]);
    const executor = redshiftExecutor(client);

    await expect(
      executor.query("select * from t where a = $1 and b = $2", ["org", true]),
    ).resolves.toEqual([
      { metric_id: "U1", value: 10 },
      { metric_id: "U2", value: null },
    ]);

    expect(client.inputs[0]).toMatchObject({
      Sql: "select * from t where a = :p1 and b = :p2",
      Parameters: [
        { name: "p1", value: "org" },
        { name: "p2", value: "true" },
      ],
      WorkgroupName: "wg-prod",
    });
    expect(client.inputs[4]).toMatchObject({
      Id: "stmt-1",
      NextToken: "page-2",
    });
  });

  it("rewrites only executable placeholders and supports repeated out-of-order placeholders", async () => {
    const client = new RecordingClient([
      { Id: "stmt-1" },
      { Status: "FINISHED" },
      { ColumnMetadata: [], Records: [] },
    ]);

    await redshiftExecutor(client).query(
      "select '$1' as literal, \"$2\" as ident, $tag$ $3 $tag$ as dq, $2, $1, $2 -- $1\n/* $2 */",
      ["first", 2],
    );

    expect(client.inputs[0].Sql).toBe(
      "select '$1' as literal, \"$2\" as ident, $tag$ $3 $tag$ as dq, :p2, :p1, :p2 -- $1\n/* $2 */",
    );
  });

  it.each([
    ["select $0", ["x"]],
    ["select $01", ["x"]],
    ["select $1$", ["x"]],
    ["select $1abc", ["x"]],
    ["select $name", []],
    ["select '$1", []],
    ['select "$1', []],
    ["select /* $1", []],
    ["select $tag$ $1", []],
    ["select $2", ["only-one"]],
    ["select $1", ["one", "extra"]],
  ])("rejects invalid SQL placeholder input %#", async (sql, params) => {
    await expect(
      redshiftExecutor(new RecordingClient([])).query(sql, params),
    ).rejects.toThrow(/SQL|parameter/i);
  });

  it("requires finite numeric SQL parameters", async () => {
    await expect(
      redshiftExecutor(new RecordingClient([])).query("select $1", [Infinity]),
    ).rejects.toThrow(/finite/);
  });

  it("stringifies finite primitive SQL parameters and rejects null binds", async () => {
    const client = new RecordingClient([
      { Id: "stmt-1" },
      { Status: "FINISHED" },
      { ColumnMetadata: [], Records: [] },
    ]);

    await expect(
      redshiftExecutor(client).query("select $1, $2, $3", [10, 1.25, false]),
    ).resolves.toEqual([]);

    expect(client.inputs[0].Parameters).toEqual([
      { name: "p1", value: "10" },
      { name: "p2", value: "1.25" },
      { name: "p3", value: "false" },
    ]);
    await expect(
      redshiftExecutor(new RecordingClient([])).query("select $1", [null]),
    ).rejects.toThrow(/null SQL parameters/i);
  });

  it("fails terminal statements and attempts cleanup on timeout", async () => {
    await expect(
      redshiftExecutor(
        new RecordingClient([{ Id: "stmt-1" }, { Status: "FAILED" }]),
      ).query("select 1", []),
    ).rejects.toThrow(/terminal/);

    const timeoutClient = new RecordingClient([
      { Id: "stmt-2" },
      { Status: "STARTED" },
      {},
    ]);
    await expect(
      redshiftExecutor(timeoutClient, { pollTimeoutMs: -1 }).query(
        "select 1",
        [],
      ),
    ).rejects.toThrow(/timed out/);
    expect(timeoutClient.inputs.at(-1)).toEqual({ Id: "stmt-2" });
  });

  it("passes external abort signals through Redshift execute, poll, result, and sleep", async () => {
    const controller = new AbortController();
    const sleeps: Array<{ ms: number; signal?: AbortSignal }> = [];
    const client = new RecordingClient([
      { Id: "stmt-4" },
      { Status: "STARTED" },
    ]);
    const executor = new RedshiftDataApiSqlExecutor({
      client,
      config: {
        region: "ap-south-1",
        database: "astercc",
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
        serverlessWorkgroupName: "wg-prod",
        pollTimeoutMs: 1_000,
        initialBackoffMs: 25,
        maxBackoffMs: 25,
      },
      sleep: async (ms, signal) => {
        sleeps.push({ ms, signal });
        controller.abort();
        throw new Error("aborted sleep");
      },
    });

    await expect(
      executor.query("select 1", [], { abortSignal: controller.signal }),
    ).rejects.toThrow(/aborted sleep/);

    expect(
      client.options.slice(0, 2).map((option) => option?.abortSignal),
    ).toEqual([controller.signal, controller.signal]);
    expect(client.options[2]?.abortSignal).not.toBe(controller.signal);
    expect(sleeps).toEqual([{ ms: 25, signal: controller.signal }]);
    expect(client.inputs).toHaveLength(3);
    expect(client.inputs[2]).toEqual({ Id: "stmt-4" });
  });

  it("uses the external abort signal when collecting Redshift results", async () => {
    const controller = new AbortController();
    const client = new RecordingClient([
      { Id: "stmt-5" },
      { Status: "FINISHED" },
      { ColumnMetadata: [], Records: [] },
    ]);

    await redshiftExecutor(client).query("select 1", [], {
      abortSignal: controller.signal,
    });

    expect(client.options.map((option) => option?.abortSignal)).toEqual([
      controller.signal,
      controller.signal,
      controller.signal,
    ]);
  });

  it("cancels exactly once with an independent bounded signal when caller aborts after Redshift returns an id", async () => {
    const controller = new AbortController();
    const original = new Error("caller aborted after statement id");
    const client = new AbortAfterIdRedshiftClient(original);
    const executor = new RedshiftDataApiSqlExecutor({
      client,
      commands: namedRedshiftCommands(),
      config: {
        region: "ap-south-1",
        database: "astercc",
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
        serverlessWorkgroupName: "wg-prod",
        pollTimeoutMs: 1_000,
        initialBackoffMs: 25,
        maxBackoffMs: 25,
      },
      cancelTimeoutMs: 1,
      sleep: async () => {
        controller.abort(original);
        throw original;
      },
    });

    await expect(
      executor.query("select $1", ["value"], {
        abortSignal: controller.signal,
      }),
    ).rejects.toBe(original);

    expect(client.calls.map((call) => call.name)).toEqual([
      "execute",
      "describe",
      "cancel",
    ]);
    expect(client.cancelSignals).toHaveLength(1);
    expect(client.cancelSignals[0]?.signal).not.toBe(controller.signal);
    expect(client.cancelSignals[0]?.abortedAtSend).toBe(false);
    expect(client.inputs[0]?.Parameters).toEqual([
      { name: "p1", value: "value" },
    ]);
  });

  it("fails immediately on unknown Redshift statement statuses", async () => {
    const client = new RecordingClient([
      { Id: "stmt-3" },
      { Status: "QUEUED" },
      {},
    ]);

    await expect(
      redshiftExecutor(client).query("select 1", []),
    ).rejects.toThrow(/unknown status/i);
    expect(client.inputs.at(-1)).toEqual({ Id: "stmt-3" });
  });
});

describe("SQS governance provider", () => {
  it("enqueues acceptance-only FIFO messages without PHI payload fields", async () => {
    const client = new RecordingClient([{}, {}]);
    const provider = new SqsGovernanceProvider({
      client,
      exportQueueUrl:
        "https://sqs.ap-south-1.amazonaws.com/417675911859/export.fifo",
      actionEmailQueueUrl:
        "https://sqs.ap-south-1.amazonaws.com/417675911859/action.fifo",
    });

    await provider.enqueueExport({
      jobId: "export:abc",
      actorUserId: "user-1",
      scope: scope(),
      reportId: "download-conversion-report",
      format: "xlsx",
      period: period(),
      filters: filters(),
      requestedAt: "2026-08-27T00:00:00.000Z",
      providerTemplateId: "template",
      recipientGroupId: "finance",
    });

    const message = client.inputs[0];
    expect(message).toMatchObject({
      MessageDeduplicationId: "export:abc",
      QueueUrl: expect.stringContaining("export.fifo"),
    });
    const body = JSON.parse(String(message.MessageBody));
    expect(body).toMatchObject({ schemaVersion: 1, kind: "export" });
    expect(JSON.stringify(body)).not.toMatch(
      /patient|uhid|email|recipientEmail/i,
    );
  });

  it("rejects unsafe governance provider config ids before SQS enqueue", async () => {
    const client = new RecordingClient([]);
    const provider = new SqsGovernanceProvider({
      client,
      exportQueueUrl:
        "https://sqs.ap-south-1.amazonaws.com/417675911859/export.fifo",
      actionEmailQueueUrl:
        "https://sqs.ap-south-1.amazonaws.com/417675911859/action.fifo",
    });

    await expect(
      provider.enqueueExport({
        jobId: "export:abc",
        actorUserId: "user-1",
        scope: scope(),
        reportId: "download-conversion-report",
        format: "xlsx",
        period: period(),
        filters: filters(),
        requestedAt: "2026-08-27T00:00:00.000Z",
        providerTemplateId: "patient name template",
        recipientGroupId: "finance",
      }),
    ).rejects.toThrow();
    await expect(
      provider.enqueueActionEmail({
        jobId: "action:abc",
        actorUserId: "user-1",
        scope: scope(),
        actionId: "email-owner",
        period: period(),
        filters: filters(),
        requestedAt: "2026-08-27T00:00:00.000Z",
        providerTemplateId: "template",
        recipientGroupId: "a".repeat(129),
      }),
    ).rejects.toThrow();
    expect(client.inputs).toHaveLength(0);
  });
});

describe("production dependency factory", () => {
  it("constructs all app dependencies from injected AWS clients only after env validation", async () => {
    const dynamo = new RecordingClient([{ Table: { TableStatus: "ACTIVE" } }]);
    const sqs = new RecordingClient([{}]);
    const redshift = new RecordingClient([
      { Id: "stmt" },
      { Status: "FINISHED" },
      { ColumnMetadata: [{ name: "ready" }], Records: [[{ longValue: 1 }]] },
    ]);

    const deps = await createProductionRuntimeDependencies({
      env: validEnv(),
      sessionSecret: "0123456789abcdef0123456789abcdef",
      clients: {
        dynamoDocumentClient: dynamo,
        dynamoControlClient: dynamo,
        redshiftDataClient: redshift,
        sqsClient: sqs,
      },
    });

    expect(deps.auth.users).toBeInstanceOf(DynamoUserRepository);
    expect(deps.governanceRateLimiter).toBeInstanceOf(
      DynamoGovernanceRateLimiter,
    );
    expect(deps.readinessChecks).toHaveLength(3);
  });
});

class RecordingClient implements AwsCommandClient {
  readonly inputs: Record<string, unknown>[] = [];
  readonly options: Array<{ abortSignal?: AbortSignal } | undefined> = [];
  constructor(private readonly responses: unknown[]) {}
  async send(
    command: AwsCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown> {
    this.inputs.push(command.input);
    this.options.push(options);
    const response = this.responses.shift();
    if (response instanceof Error) {
      throw response;
    }
    return response ?? {};
  }
}

type RedshiftCommandName = "execute" | "describe" | "result" | "cancel";

class NamedCommand implements AwsCommand {
  constructor(
    readonly name: RedshiftCommandName,
    public readonly input: Record<string, unknown>,
  ) {}
}

class AbortAfterIdRedshiftClient implements AwsCommandClient {
  readonly calls: Array<{
    name: RedshiftCommandName;
    options?: { abortSignal?: AbortSignal };
  }> = [];
  readonly inputs: Record<string, unknown>[] = [];
  readonly cancelSignals: Array<{
    signal: AbortSignal;
    abortedAtSend: boolean;
  }> = [];

  constructor(private readonly originalError: Error) {}

  async send(
    command: AwsCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown> {
    const name = (command as NamedCommand).name;
    this.calls.push({ name, options });
    this.inputs.push(command.input);

    if (name === "execute") {
      return { Id: "stmt-abort" };
    }
    if (name === "describe") {
      return { Status: "STARTED" };
    }
    if (name === "cancel") {
      const signal = options?.abortSignal;
      if (!signal) {
        return new Promise(() => {});
      }
      this.cancelSignals.push({
        signal,
        abortedAtSend: signal.aborted,
      });
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new Error("cancel timed out with provider details")),
          { once: true },
        );
      });
    }
    throw this.originalError;
  }
}

function namedRedshiftCommands() {
  return {
    ExecuteStatementCommand: class extends NamedCommand {
      constructor(input: Record<string, unknown>) {
        super("execute", input);
      }
    },
    DescribeStatementCommand: class extends NamedCommand {
      constructor(input: Record<string, unknown>) {
        super("describe", input);
      }
    },
    GetStatementResultCommand: class extends NamedCommand {
      constructor(input: Record<string, unknown>) {
        super("result", input);
      }
    },
    CancelStatementCommand: class extends NamedCommand {
      constructor(input: Record<string, unknown>) {
        super("cancel", input);
      }
    },
  };
}

function validEnv(): NodeJS.ProcessEnv {
  return {
    AWS_REGION: "ap-south-1",
    AWS_ACCOUNT_ID: "417675911859",
    ASTER_AUTH_TABLE_NAME: "aster-prod-auth",
    ASTER_GOVERNANCE_TABLE_NAME: "aster-prod-governance",
    ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-prod-governance-config",
    ASTER_EXPORT_QUEUE_URL:
      "https://sqs.ap-south-1.amazonaws.com/417675911859/export.fifo",
    ASTER_ACTION_EMAIL_QUEUE_URL:
      "https://sqs.ap-south-1.amazonaws.com/417675911859/action-email.fifo",
    ASTER_ROLE_IDS: "unit_operator",
    ASTER_GOVERNANCE_RATE_LIMIT_MAX: "30",
    ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS: "60",
    REDSHIFT_MODE: "serverless",
    REDSHIFT_DATABASE: "astercc",
    REDSHIFT_WORKGROUP_NAME: "wg-prod",
    REDSHIFT_SECRET_ARN:
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
    REDSHIFT_POLL_TIMEOUT_MS: "15000",
  };
}

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    userId: "user-1",
    displayName: "Operator",
    roleId: "unit_operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [scope()],
      patientDetail: false,
      phiExport: false,
      reportIds: ["download-conversion-report"],
      exportIds: ["download-conversion-report"],
      actionIds: ["email-owner"],
      admin: false,
    },
    ...overrides,
  };
}

function session(): SessionRecord {
  return {
    sessionId: "s1",
    userId: "user-1",
    tokenHash:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    createdAt: "2026-08-27T00:00:00.000Z",
    expiresAt: "2026-08-27T08:00:00.000Z",
    idleExpiresAt: "2026-08-27T00:30:00.000Z",
    revokedAt: null,
  };
}

function exportJob(): GovernanceJobRecord {
  return {
    kind: "export",
    jobId: "export:abc",
    idempotencyKeyHash: "idem",
    requestHash: "request",
    status: "pending",
    actorUserId: "user-1",
    scope: scope(),
    reportId: "download-conversion-report",
    format: "xlsx",
    requestedAt: "2026-08-27T00:00:00.000Z",
    containsPhi: false,
  };
}

function auditEvent(
  eventType: GovernanceAuditEvent["eventType"],
): GovernanceAuditEvent {
  return {
    eventId: `export:abc:${eventType}`,
    eventType,
    jobId: "export:abc",
    actorUserId: "user-1",
    scope: scope(),
    occurredAt: "2026-08-27T00:00:00.000Z",
  };
}

function redshiftExecutor(
  client: AwsCommandClient,
  overrides: Partial<
    ConstructorParameters<typeof RedshiftDataApiSqlExecutor>[0]["config"]
  > = {},
) {
  return new RedshiftDataApiSqlExecutor({
    client,
    config: {
      region: "ap-south-1",
      database: "astercc",
      secretArn:
        "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
      serverlessWorkgroupName: "wg-prod",
      pollTimeoutMs: 1_000,
      initialBackoffMs: 1,
      maxBackoffMs: 1,
      ...overrides,
    },
    sleep: async () => {},
  });
}

function scope() {
  return {
    orgId: "aster-india",
    clusterId: "south",
    unitId: "HITECH",
  };
}

function period() {
  return {
    preset: "MTD" as const,
    from: "2026-08-01",
    to: "2026-08-27",
    timezone: "Asia/Kolkata" as const,
  };
}

function filters() {
  return {
    payorIds: [],
    payorGroupIds: [],
    caseMix: "All" as const,
  };
}

function conditionalFailure() {
  return Object.assign(new Error("conditional"), {
    name: "ConditionalCheckFailedException",
  });
}
