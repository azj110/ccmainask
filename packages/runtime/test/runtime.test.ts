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
import { assertDynamoExpressions } from "./dynamo-expression-check.js";

describe("DynamoDB expression validation", () => {
  it("rejects the request shapes the real service rejects", () => {
    const update = {
      UpdateExpression: "SET a = :a",
      ExpressionAttributeValues: { ":a": 1 },
    };
    expect(() => assertDynamoExpressions(update)).not.toThrow();
    for (const bad of [
      {
        ...update,
        ExpressionAttributeValues: { ":a": 1, ":zero": 0 },
      },
      { ...update, ExpressionAttributeValues: {} },
      { UpdateExpression: "SET a = :a" },
      {
        ...update,
        ExpressionAttributeNames: { "#unused": "unused" },
      },
      {
        TransactItems: [
          {
            Update: {
              ...update,
              ExpressionAttributeValues: { ":a": 1, ":b": 2 },
            },
          },
        ],
      },
    ])
      expect(() => assertDynamoExpressions(bad)).toThrow(/Expression|empty/);
  });

  // Each step fails its condition so the next is sent, covering every recordLoginFailure update.
  it("sends only used values on every login failure update path", async () => {
    const client = new RecordingClient([
      conditionalFailure(),
      conditionalFailure(),
      conditionalFailure(),
      {},
    ]);
    await new DynamoUserRepository({
      client,
      tableName: "auth-table",
    }).recordLoginFailure(
      "no-such-user",
      new Date("2026-08-27T00:00:00.000Z"),
      {
        maxFailures: 5,
        windowSeconds: 300,
        lockoutSeconds: 900,
        persistence: "repository_required_for_production",
      },
      "a".repeat(64),
    );
    expect(client.inputs).toHaveLength(4);
    expect(
      client.inputs.map((input) =>
        Object.keys(input.ExpressionAttributeValues as object).sort(),
      ),
    ).toEqual([
      [":cutoff", ":now", ":one", ":username"],
      [":cutoff", ":lockedUntil", ":one", ":preLockCount", ":username"],
      [":cutoff", ":one", ":preLockCount", ":username"],
      [":cutoff", ":lockedUntil", ":one", ":preLockCount", ":username"],
    ]);
  });
});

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

  it("reads exact-unit OPP service list strongly consistently, with absence alone unset", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const pk = `CONFIG#OPP_SERVICE_LIST#${scopeId}#opp-services`;
    const item = {
      pk,
      sk: "APPROVED",
      entityType: "opp_service_list_config",
      scopeKey: scopeId,
      serviceIds: ["opaque.alpha", "opaque:beta"],
      version: 2,
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    const client = new RecordingClient([{}, { Item: item }]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.findOppServiceListConfig({ scope: scope() }),
    ).resolves.toEqual({ source: "unset", version: 0 });
    await expect(
      repository.findOppServiceListConfig({ scope: scope() }),
    ).resolves.toEqual({
      source: "configured",
      serviceIds: item.serviceIds,
      version: 2,
      approvedByUserId: item.approvedByUserId,
      approvedAt: item.approvedAt,
    });
    expect(client.inputs).toEqual(
      [0, 1].map(() =>
        expect.objectContaining({
          TableName: "config-table",
          Key: { pk, sk: "APPROVED" },
          ConsistentRead: true,
        }),
      ),
    );
  });

  it("rejects malformed, foreign, or ambiguous OPP records rather than treating them as unset", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const item = {
      pk: `CONFIG#OPP_SERVICE_LIST#${scopeId}#opp-services`,
      sk: "APPROVED",
      entityType: "opp_service_list_config",
      scopeKey: scopeId,
      serviceIds: ["opaque.alpha"],
      version: 1,
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const response of [
      { Item: undefined },
      { Item: null },
      { Item: { ...item, pk: "foreign" } },
      { Item: { ...item, sk: "OTHER" } },
      { Item: { ...item, scopeKey: `${scopeId}-foreign` } },
      { Item: { ...item, entityType: "pet_capability_config" } },
      { Item: { ...item, version: 0 } },
      { Item: { ...item, serviceIds: ["dup", "dup"] } },
      { Item: { ...item, serviceIds: ["foreign#unit"] } },
      { Item: { ...item, serviceIds: ["opaque.alpha "] } },
      { Item: { ...item, approvedAt: "2026-02-30T00:00:00.000Z" } },
    ]) {
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([response]),
        tableName: "config-table",
      });
      await expect(
        repository.findOppServiceListConfig({ scope: scope() }),
      ).rejects.toThrow(/validation/);
    }
    await expect(
      new DynamoGovernanceConfigRepository({
        client: {
          async send() {
            return null;
          },
        },
        tableName: "config-table",
      }).findOppServiceListConfig({ scope: scope() }),
    ).rejects.toThrow(/validation/);
    const client = new RecordingClient([]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      }).findOppServiceListConfig({
        scope: { ...scope(), unitId: "OTHER#UNIT#HITECH" },
      }),
    ).rejects.toThrow();
    expect(client.inputs).toEqual([]);
  });

  it("reads absent PET capability by exact unit key, strongly consistently", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.findPetCapabilityConfig({ scope: scope() }),
    ).resolves.toEqual({
      source: "unset",
      version: 0,
    });
    expect(client.inputs).toEqual([
      expect.objectContaining({
        TableName: "config-table",
        ConsistentRead: true,
        Key: {
          pk: "CONFIG#PET_CAPABILITY#ORG#aster-india#CLUSTER#south#UNIT#HITECH#pet-capability",
          sk: "APPROVED",
        },
      }),
    ]);
  });

  it("rejects malformed PET lookup scope before touching Dynamo", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.findPetCapabilityConfig({
        scope: { ...scope(), unitId: "OTHER#UNIT#HITECH" },
      }),
    ).rejects.toThrow();
    expect(client.inputs).toEqual([]);
  });

  it("reads configured PET enabled and disabled with approval identity", async () => {
    for (const enabled of [true, false]) {
      const scopeKey = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([
          {
            Item: {
              pk: `CONFIG#PET_CAPABILITY#${scopeKey}#pet-capability`,
              sk: "APPROVED",
              entityType: "pet_capability_config",
              scopeKey,
              enabled,
              version: 1,
              approvedByUserId: "admin-1",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
          },
        ]),
        tableName: "config-table",
      });
      await expect(
        repository.findPetCapabilityConfig({ scope: scope() }),
      ).resolves.toEqual({
        source: "configured",
        enabled,
        version: 1,
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      });
    }
  });

  it("fails closed on present malformed, foreign, or ambiguous PET config", async () => {
    const scopeKey = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const item = {
      pk: `CONFIG#PET_CAPABILITY#${scopeKey}#pet-capability`,
      sk: "APPROVED",
      entityType: "pet_capability_config",
      scopeKey,
      enabled: true,
      version: 1,
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const response of [
      { Item: null },
      { Item: { ...item, enabled: "true" } },
      {
        Item: { ...item, scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#OTHER" },
      },
      { Item: { ...item, pk: "other" } },
      { Item: { ...item, sk: "OTHER" } },
      { Item: { ...item, version: 0 } },
      { Item: { ...item, approvedAt: "2026-02-30T00:00:00.000Z" } },
      { Item: { ...item, entityType: "service_window_config" } },
    ]) {
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([response]),
        tableName: "config-table",
      });
      await expect(
        repository.findPetCapabilityConfig({ scope: scope() }),
      ).rejects.toThrow(/validation/);
    }
  });

  it("atomically versions PET capability and records the Admin approver", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "gov-table",
    });
    await expect(
      repository.savePetCapabilityConfig({
        scope: scope(),
        enabled: false,
        expectedVersion: 0,
        actorUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      }),
    ).resolves.toEqual({
      status: "updated",
      value: {
        source: "configured",
        enabled: false,
        version: 1,
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
    });
    expect(client.inputs).toHaveLength(1);
    expect(client.inputs[0]).toMatchObject({
      TransactItems: [
        {
          Put: {
            TableName: "gov-table",
            Item: {
              pk: "CONFIG#PET_CAPABILITY#ORG#aster-india#CLUSTER#south#UNIT#HITECH#pet-capability",
              sk: "APPROVED",
              entityType: "pet_capability_config",
              scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              enabled: false,
              version: 1,
              approvedByUserId: "admin-1",
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
        {
          Put: {
            TableName: "gov-table",
            Item: {
              pk: "CONFIG#AUDIT#PET_CAPABILITY#ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              sk: "VERSION#0000000000000001",
              entityType: "pet_capability_audit",
              previousVersion: 0,
              version: 1,
              enabled: false,
              actorUserId: "admin-1",
              approvedByUserId: "admin-1",
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
      ],
    });
  });

  it("requires exact scoped, boolean, and safe-version PET writes before Dynamo", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "gov-table",
    });
    const valid = {
      scope: scope(),
      enabled: true,
      expectedVersion: 0,
      actorUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const bad of [
      { ...valid, enabled: "true" },
      { ...valid, scope: { ...scope(), unitId: "OTHER#UNIT#HITECH" } },
      { ...valid, expectedVersion: Number.MAX_SAFE_INTEGER },
      { ...valid, approvedAt: "2026-02-30T00:00:00.000Z" },
    ])
      await expect(
        repository.savePetCapabilityConfig(bad as typeof valid),
      ).rejects.toThrow();
    expect(client.inputs).toEqual([]);
  });

  it("conditions later PET writes on the exact unit and expected version", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "gov-table",
    });
    await repository.savePetCapabilityConfig({
      scope: scope(),
      enabled: true,
      expectedVersion: 2,
      actorUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
    expect(client.inputs[0]).toMatchObject({
      TransactItems: [
        {
          Put: {
            ConditionExpression:
              "#version = :expectedVersion AND #scopeKey = :scopeKey",
            ExpressionAttributeValues: {
              ":expectedVersion": 2,
              ":scopeKey": "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            },
            Item: { version: 3 },
          },
        },
        {
          Put: { Item: { sk: "VERSION#0000000000000003", previousVersion: 2 } },
        },
      ],
    });
  });

  it("classifies only an unambiguous PET config conditional failure as conflict", async () => {
    const input = {
      scope: scope(),
      enabled: true,
      expectedVersion: 1,
      actorUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const [reasons, conflict] of [
      [[{ Code: "ConditionalCheckFailed" }, { Code: "None" }], true],
      [[{ Code: "None" }, { Code: "ConditionalCheckFailed" }], false],
      [
        [
          { Code: "ConditionalCheckFailed" },
          { Code: "ProvisionedThroughputExceeded" },
        ],
        false,
      ],
    ] as const) {
      const error = Object.assign(new Error("private provider detail"), {
        name: "TransactionCanceledException",
        CancellationReasons: reasons,
      });
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([error]),
        tableName: "gov-table",
      });
      if (conflict)
        await expect(
          repository.savePetCapabilityConfig(input),
        ).resolves.toEqual({ status: "conflict" });
      else
        await expect(repository.savePetCapabilityConfig(input)).rejects.toThrow(
          "private provider detail",
        );
    }
  });

  it("reads bounded exact-unit PET audit history, empty and paginated", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const pk = `CONFIG#AUDIT#PET_CAPABILITY#${scopeId}`;
    const item = (version: number) => ({
      pk,
      sk: `VERSION#${String(version).padStart(16, "0")}`,
      entityType: "pet_capability_audit",
      scopeKey: scopeId,
      previousVersion: version - 1,
      version,
      enabled: false,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
    const client = new RecordingClient([
      { Items: [] },
      { Items: [item(3), item(2)], LastEvaluatedKey: { pk, sk: item(2).sk } },
      { Items: [item(1)] },
    ]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "gov-table",
    });
    await expect(
      repository.listPetCapabilityAudit({ scope: scope() }),
    ).resolves.toEqual({ entries: [], nextBeforeVersion: null });
    const first = await repository.listPetCapabilityAudit({ scope: scope() });
    expect(first.entries.map((row) => row.version)).toEqual([3, 2]);
    expect(first.nextBeforeVersion).toBe(2);
    const second = await repository.listPetCapabilityAudit({
      scope: scope(),
      beforeVersion: first.nextBeforeVersion!,
    });
    expect(second.entries.map((row) => row.version)).toEqual([1]);
    expect(second.nextBeforeVersion).toBeNull();
    expect(client.inputs[1]).toMatchObject({
      TableName: "gov-table",
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :versionPrefix)",
      ExpressionAttributeValues: { ":pk": pk, ":versionPrefix": "VERSION#" },
      Limit: 20,
      ScanIndexForward: false,
      ConsistentRead: true,
    });
    expect(client.inputs[2]).toMatchObject({
      KeyConditionExpression:
        "pk = :pk AND sk BETWEEN :versionStart AND :before",
      ExpressionAttributeValues: {
        ":pk": pk,
        ":versionStart": "VERSION#0000000000000001",
        ":before": "VERSION#0000000000000001",
      },
    });
  });

  it("rejects foreign PET audit rows, cursors and malformed approvals", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const pk = `CONFIG#AUDIT#PET_CAPABILITY#${scopeId}`;
    const row = {
      pk,
      sk: "VERSION#0000000000000001",
      entityType: "pet_capability_audit",
      scopeKey: scopeId,
      previousVersion: 0,
      version: 1,
      enabled: true,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const bad of [
      { ...row, scopeKey: `${scopeId}-foreign` },
      { ...row, pk: `${pk}-foreign` },
      { ...row, sk: "VERSION#0000000000000002" },
      { ...row, enabled: "true" },
      { ...row, previousVersion: 1 },
      { ...row, approvedByUserId: "other" },
      { ...row, approvedAt: "2026-02-30T00:00:00.000Z" },
      { ...row, entityType: "service_window_audit" },
    ]) {
      const repository = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([{ Items: [bad] }]),
        tableName: "gov-table",
      });
      await expect(
        repository.listPetCapabilityAudit({ scope: scope() }),
      ).rejects.toThrow(/validation/);
    }
    for (const response of [
      { Items: null },
      {
        Items: [
          {
            ...row,
            sk: "VERSION#0000000000000003",
            version: 3,
            previousVersion: 2,
          },
          row,
        ],
      },
    ]) {
      const badPage = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([response]),
        tableName: "gov-table",
      });
      await expect(
        badPage.listPetCapabilityAudit({ scope: scope() }),
      ).rejects.toThrow(/validation/);
    }
    const skippedCursor = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Items: [
            {
              ...row,
              sk: "VERSION#0000000000000002",
              version: 2,
              previousVersion: 1,
            },
          ],
        },
      ]),
      tableName: "gov-table",
    });
    await expect(
      skippedCursor.listPetCapabilityAudit({
        scope: scope(),
        beforeVersion: 4,
      }),
    ).rejects.toThrow(/validation/);
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Items: [row],
          LastEvaluatedKey: {
            pk: `${pk}-foreign`,
            sk: row.sk,
          },
        },
      ]),
      tableName: "gov-table",
    });
    await expect(
      repository.listPetCapabilityAudit({ scope: scope() }),
    ).rejects.toThrow(/cursor/);
  });

  it("rejects invalid PET audit request without querying", async () => {
    const client = new RecordingClient([]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "gov-table",
    });
    for (const input of [
      { scope: scope(), beforeVersion: 0 },
      { scope: { ...scope(), unitId: "OTHER#UNIT#HITECH" } },
    ])
      await expect(repository.listPetCapabilityAudit(input)).rejects.toThrow();
    expect(client.inputs).toEqual([]);
  });

  it("defaults a missing per-unit service window to seven days without scanning", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });

    await expect(
      repository.findServiceWindowConfig({ scope: scope() }),
    ).resolves.toEqual({
      days: 7,
      version: 0,
      source: "default",
    });
    expect(client.inputs).toEqual([
      expect.objectContaining({
        TableName: "config-table",
        Key: {
          pk: "CONFIG#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH#service-window",
          sk: "APPROVED",
        },
        ConsistentRead: true,
      }),
    ]);
  });

  it("reads an approved per-unit service window and its version", async () => {
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Item: {
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            days: 14,
            version: 2,
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          },
        },
      ]),
      tableName: "config-table",
    });

    await expect(
      repository.findServiceWindowConfig({ scope: scope() }),
    ).resolves.toEqual({
      days: 14,
      version: 2,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
  });

  it("rejects a service window stored for a different unit", async () => {
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Item: {
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#OTHER",
            days: 14,
            version: 1,
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          },
        },
      ]),
      tableName: "config-table",
    });
    await expect(
      repository.findServiceWindowConfig({ scope: scope() }),
    ).rejects.toThrow(/validation/);
  });

  it("rejects a stored service window with zero days", async () => {
    const repository = new DynamoGovernanceConfigRepository({
      client: new RecordingClient([
        {
          Item: {
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            days: 0,
            version: 1,
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          },
        },
      ]),
      tableName: "config-table",
    });
    await expect(
      repository.findServiceWindowConfig({ scope: scope() }),
    ).rejects.toThrow(/validation/);
  });

  it("atomically records an approved service-window change from the default", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    const approvedAt = "2026-10-14T00:00:00.000Z";
    await expect(
      repository.saveServiceWindowConfig({
        scope: scope(),
        days: 14,
        expectedVersion: 0,
        actorUserId: "admin-1",
        approvedAt,
      }),
    ).resolves.toEqual({
      status: "updated",
      value: {
        days: 14,
        version: 1,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt,
      },
    });
    expect(client.inputs).toHaveLength(1);
    expect(client.inputs[0]).toMatchObject({
      TransactItems: [
        {
          Put: {
            TableName: "config-table",
            Item: {
              pk: "CONFIG#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH#service-window",
              sk: "APPROVED",
              days: 14,
              version: 1,
              approvedByUserId: "admin-1",
              approvedAt,
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
        {
          Put: {
            TableName: "config-table",
            Item: {
              pk: "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              sk: "VERSION#0000000000000001",
              previousVersion: 0,
              version: 1,
              days: 14,
              actorUserId: "admin-1",
              approvedByUserId: "admin-1",
              approvedAt,
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
      ],
    });
  });

  it("rejects over-30 new or restored writes before any audit lookup or transaction", async () => {
    const client = new RecordingClient([]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    for (const days of [31, 45]) {
      await expect(
        repository.saveServiceWindowConfig({
          scope: scope(),
          days,
          expectedVersion: 2,
          restoredFromVersion: 1,
          actorUserId: "admin-1",
          approvedAt: "2026-10-14T00:00:00.000Z",
        }),
      ).rejects.toThrow(/provisional service window/i);
    }
    expect(client.inputs).toEqual([]);
    for (const days of [1, 30]) {
      await expect(
        repository.saveServiceWindowConfig({
          scope: scope(),
          days,
          expectedVersion: 0,
          actorUserId: "admin-1",
          approvedAt: "2026-10-14T00:00:00.000Z",
        }),
      ).resolves.toMatchObject({ status: "updated", value: { days } });
    }
    expect(client.inputs).toHaveLength(2);
  });

  it("records the verified old audit version with a restored service-window write", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const pk = `CONFIG#AUDIT#SERVICE_WINDOW#${scopeId}`;
    const client = new RecordingClient([
      {
        Items: [
          {
            pk,
            sk: "VERSION#0000000000000001",
            entityType: "service_window_audit",
            scopeKey: scopeId,
            previousVersion: 0,
            version: 1,
            days: 14,
            actorUserId: "admin-1",
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          },
        ],
      },
      {},
    ]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.saveServiceWindowConfig({
        scope: scope(),
        days: 14,
        expectedVersion: 3,
        restoredFromVersion: 1,
        actorUserId: "admin-2",
        approvedAt: "2026-10-14T02:00:00.000Z",
      }),
    ).resolves.toMatchObject({
      status: "updated",
      value: { days: 14, version: 4 },
    });
    expect(client.inputs).toHaveLength(2);
    expect(client.inputs[0]).toMatchObject({
      TableName: "config-table",
      ConsistentRead: true,
      ScanIndexForward: false,
      ExpressionAttributeValues: {
        ":pk": pk,
        ":before": "VERSION#0000000000000001",
      },
    });
    expect(client.inputs[1]).toMatchObject({
      TransactItems: [
        {
          Put: {
            Item: { days: 14, version: 4 },
            ExpressionAttributeValues: { ":expectedVersion": 3 },
          },
        },
        {
          Put: {
            Item: {
              pk,
              previousVersion: 3,
              version: 4,
              days: 14,
              restoredFromVersion: 1,
              actorUserId: "admin-2",
            },
          },
        },
      ],
    });
  });

  it("does not write a restored window without an exact earlier approved audit value", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const prior = {
      pk: `CONFIG#AUDIT#SERVICE_WINDOW#${scopeId}`,
      sk: "VERSION#0000000000000001",
      entityType: "service_window_audit",
      scopeKey: scopeId,
      previousVersion: 0,
      version: 1,
      days: 21,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    for (const response of [{ Items: [] }, { Items: [prior] }]) {
      const client = new RecordingClient([response]);
      const repository = new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      });
      await expect(
        repository.saveServiceWindowConfig({
          scope: scope(),
          days: 14,
          expectedVersion: 3,
          restoredFromVersion: 1,
          actorUserId: "admin-2",
          approvedAt: "2026-10-14T02:00:00.000Z",
        }),
      ).resolves.toEqual({ status: "conflict" });
      expect(client.inputs).toHaveLength(1);
    }
    const client = new RecordingClient([]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.saveServiceWindowConfig({
        scope: scope(),
        days: 14,
        expectedVersion: 1,
        restoredFromVersion: 1,
        actorUserId: "admin-2",
        approvedAt: "2026-10-14T02:00:00.000Z",
      }),
    ).resolves.toEqual({ status: "conflict" });
    expect(client.inputs).toHaveLength(0);
    const foreign = new RecordingClient([
      {
        Items: [
          {
            ...prior,
            days: 14,
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#OTHER",
          },
        ],
      },
    ]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: foreign,
        tableName: "config-table",
      }).saveServiceWindowConfig({
        scope: scope(),
        days: 14,
        expectedVersion: 3,
        restoredFromVersion: 1,
        actorUserId: "admin-2",
        approvedAt: "2026-10-14T02:00:00.000Z",
      }),
    ).rejects.toThrow(/validation/);
    expect(foreign.inputs).toHaveLength(1);
  });

  it("updates a service window only at the expected version", async () => {
    const client = new RecordingClient([{}]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    const result = await repository.saveServiceWindowConfig({
      scope: scope(),
      days: 10,
      expectedVersion: 2,
      actorUserId: "admin-1",
      approvedAt: "2026-10-14T00:01:00.000Z",
    });
    expect(result).toMatchObject({
      status: "updated",
      value: { days: 10, version: 3 },
    });
    expect(client.inputs[0]).toMatchObject({
      TransactItems: [
        {
          Put: {
            ConditionExpression:
              "#version = :expectedVersion AND #scopeKey = :scopeKey",
            ExpressionAttributeValues: {
              ":expectedVersion": 2,
              ":scopeKey": "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            },
            Item: { version: 3 },
          },
        },
        {
          Put: {
            Item: {
              sk: "VERSION#0000000000000003",
              previousVersion: 2,
              version: 3,
            },
          },
        },
      ],
    });
  });

  it("reports a version conflict without committing a service-window audit", async () => {
    const canceled = Object.assign(new Error("private provider detail"), {
      name: "TransactionCanceledException",
      CancellationReasons: [
        { Code: "ConditionalCheckFailed" },
        { Code: "None" },
      ],
    });
    const client = new RecordingClient([canceled]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.saveServiceWindowConfig({
        scope: scope(),
        days: 12,
        expectedVersion: 1,
        actorUserId: "admin-1",
        approvedAt: "2026-10-14T00:02:00.000Z",
      }),
    ).resolves.toEqual({ status: "conflict" });
    expect(client.inputs).toHaveLength(1);
  });

  it.each([
    [
      "mixed provider failure",
      [
        { Code: "ConditionalCheckFailed" },
        { Code: "ProvisionedThroughputExceeded" },
      ],
    ],
    [
      "audit item collision",
      [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
    ],
  ])(
    "does not label %s a stale service-window version",
    async (_label, reasons) => {
      const canceled = Object.assign(new Error("private provider detail"), {
        name: "TransactionCanceledException",
        CancellationReasons: reasons,
      });
      const client = new RecordingClient([canceled]);
      const repository = new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      });
      await expect(
        repository.saveServiceWindowConfig({
          scope: scope(),
          days: 12,
          expectedVersion: 1,
          actorUserId: "admin-1",
          approvedAt: "2026-10-14T00:02:00.000Z",
        }),
      ).rejects.toThrow("private provider detail");
    },
  );

  it("propagates a nonconditional service-window write failure", async () => {
    const failure = Object.assign(new Error("provider unavailable"), {
      name: "ProvisionedThroughputExceededException",
    });
    const client = new RecordingClient([failure]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.saveServiceWindowConfig({
        scope: scope(),
        days: 12,
        expectedVersion: 1,
        actorUserId: "admin-1",
        approvedAt: "2026-10-14T00:02:00.000Z",
      }),
    ).rejects.toThrow("provider unavailable");
    expect(client.inputs).toHaveLength(1);
  });

  it("lists the newest service-window audit events from the exact unit partition", async () => {
    const pk =
      "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const client = new RecordingClient([
      {
        Items: [
          {
            pk,
            sk: "VERSION#0000000000000002",
            entityType: "service_window_audit",
            scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
            previousVersion: 1,
            version: 2,
            days: 14,
            actorUserId: "admin-1",
            approvedByUserId: "admin-1",
            approvedAt: "2026-10-14T00:00:00.000Z",
          },
        ],
      },
    ]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repository.listServiceWindowAudit({ scope: scope() }),
    ).resolves.toEqual({
      entries: [
        {
          previousVersion: 1,
          version: 2,
          days: 14,
          actorUserId: "admin-1",
          approvedByUserId: "admin-1",
          approvedAt: "2026-10-14T00:00:00.000Z",
        },
      ],
      nextBeforeVersion: null,
    });
    expect(client.inputs).toEqual([
      expect.objectContaining({
        TableName: "config-table",
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :versionPrefix)",
        ExpressionAttributeValues: { ":pk": pk, ":versionPrefix": "VERSION#" },
        ScanIndexForward: false,
        ConsistentRead: true,
        Limit: 20,
      }),
    ]);
  });

  it("paginates service-window audit history without crossing the unit partition", async () => {
    const pk =
      "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const item = (version: number) => ({
      pk,
      sk: `VERSION#${String(version).padStart(16, "0")}`,
      entityType: "service_window_audit",
      scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
      previousVersion: version - 1,
      version,
      days: 7 + version,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
    const client = new RecordingClient([
      {
        Items: [{ ...item(3), restoredFromVersion: 1 }, item(2)],
        LastEvaluatedKey: { pk, sk: item(2).sk },
      },
      { Items: [item(1)] },
    ]);
    const repository = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    const first = await repository.listServiceWindowAudit({ scope: scope() });
    expect(first.entries.map((entry) => entry.version)).toEqual([3, 2]);
    expect(first.entries[0]?.restoredFromVersion).toBe(1);
    expect(first.nextBeforeVersion).toBe(2);
    const second = await repository.listServiceWindowAudit({
      scope: scope(),
      beforeVersion: first.nextBeforeVersion!,
    });
    expect(second.entries.map((entry) => entry.version)).toEqual([1]);
    expect(second.nextBeforeVersion).toBeNull();
    expect(client.inputs[1]).toMatchObject({
      TableName: "config-table",
      KeyConditionExpression:
        "pk = :pk AND sk BETWEEN :versionStart AND :before",
      ExpressionAttributeValues: {
        ":pk": pk,
        ":versionStart": "VERSION#0000000000000001",
        ":before": "VERSION#0000000000000001",
      },
      Limit: 20,
      ScanIndexForward: false,
      ConsistentRead: true,
    });
  });

  it("rejects missing, duplicated, oversized and out-of-range service-window audit pages", async () => {
    const scopeId = "ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const pk = `CONFIG#AUDIT#SERVICE_WINDOW#${scopeId}`;
    const item = (version: number) => ({
      pk,
      sk: `VERSION#${String(version).padStart(16, "0")}`,
      entityType: "service_window_audit",
      scopeKey: scopeId,
      previousVersion: version - 1,
      version,
      days: 7,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
    for (const response of [
      { Items: null },
      { Items: Array.from({ length: 21 }, (_, index) => item(21 - index)) },
      { Items: [item(3), item(1)] },
      { Items: [item(2), item(2)] },
    ]) {
      const repository = new DynamoGovernanceConfigRepository({
        tableName: "config-table",
        client: new RecordingClient([response]),
      });
      await expect(
        repository.listServiceWindowAudit({ scope: scope() }),
      ).rejects.toThrow(/validation/);
    }
    for (const version of [4, 2]) {
      const repository = new DynamoGovernanceConfigRepository({
        tableName: "config-table",
        client: new RecordingClient([{ Items: [item(version)] }]),
      });
      await expect(
        repository.listServiceWindowAudit({ scope: scope(), beforeVersion: 4 }),
      ).rejects.toThrow(/validation/);
    }
  });

  it("rejects a service-window audit record whose stored unit disagrees with the requested scope", async () => {
    const repository = new DynamoGovernanceConfigRepository({
      tableName: "config-table",
      client: new RecordingClient([
        {
          Items: [
            {
              pk: "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              sk: "VERSION#0000000000000001",
              entityType: "service_window_audit",
              scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#OTHER",
              previousVersion: 0,
              version: 1,
              days: 14,
              actorUserId: "admin-1",
              approvedByUserId: "admin-1",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
          ],
        },
      ]),
    });
    await expect(
      repository.listServiceWindowAudit({ scope: scope() }),
    ).rejects.toThrow(/validation/);
  });

  it("fails closed if an audit pagination cursor points to another unit", async () => {
    const pk =
      "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const sk = "VERSION#0000000000000001";
    const repository = new DynamoGovernanceConfigRepository({
      tableName: "config-table",
      client: new RecordingClient([
        {
          Items: [
            {
              pk,
              sk,
              entityType: "service_window_audit",
              scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              previousVersion: 0,
              version: 1,
              days: 14,
              actorUserId: "admin-1",
              approvedByUserId: "admin-1",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
          ],
          LastEvaluatedKey: {
            pk: "CONFIG#AUDIT#SERVICE_WINDOW#ORG#other#CLUSTER#south#UNIT#HITECH",
            sk,
          },
        },
      ]),
    });
    await expect(
      repository.listServiceWindowAudit({ scope: scope() }),
    ).rejects.toThrow(/cursor/);
  });

  it("rejects an audit row with mismatched approver identity", async () => {
    const pk =
      "CONFIG#AUDIT#SERVICE_WINDOW#ORG#aster-india#CLUSTER#south#UNIT#HITECH";
    const repository = new DynamoGovernanceConfigRepository({
      tableName: "config-table",
      client: new RecordingClient([
        {
          Items: [
            {
              pk,
              sk: "VERSION#0000000000000001",
              entityType: "service_window_audit",
              scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
              previousVersion: 0,
              version: 1,
              days: 14,
              actorUserId: "admin-1",
              approvedByUserId: "other-admin",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
          ],
        },
      ]),
    });
    await expect(
      repository.listServiceWindowAudit({ scope: scope() }),
    ).rejects.toThrow(/validation/);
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
      UpdateExpression: expect.stringMatching(/#ttl = :ttl ADD #count :one$/),
      ExpressionAttributeNames: expect.objectContaining({ "#ttl": "ttl" }),
      ExpressionAttributeValues: expect.objectContaining({
        ":actorUserId": "user-1",
        ":route": "export.create",
        ":maxRequests": 10,
      }),
    });
  });

  it("counts service-window updates in the real governance rate limiter", async () => {
    const client = new RecordingClient([{}]);
    const limiter = new DynamoGovernanceRateLimiter({
      client,
      tableName: "gov-table",
      maxRequests: 10,
      windowSeconds: 60,
      now: () => new Date("2026-08-27T00:00:30.000Z"),
    });
    await expect(
      limiter.consume({
        principal: principal(),
        route: "service_window.update",
      }),
    ).resolves.toBe(true);
    expect(client.inputs).toHaveLength(1);
    expect(client.inputs[0]).toMatchObject({
      TableName: "gov-table",
      Key: {
        pk: "GOV#RATE#user-1#service_window.update",
        sk: "WINDOW#1787788800000",
      },
      ExpressionAttributeValues: expect.objectContaining({
        ":route": "service_window.update",
      }),
    });
  });

  it("counts PET updates with the real Dynamo rate limiter", async () => {
    const client = new RecordingClient([{}]);
    const limiter = new DynamoGovernanceRateLimiter({
      client,
      tableName: "gov-table",
      maxRequests: 10,
      windowSeconds: 60,
      now: () => new Date("2026-08-27T00:00:30.000Z"),
    });
    await expect(
      limiter.consume({
        principal: principal(),
        route: "pet_capability.update",
      }),
    ).resolves.toBe(true);
    expect(client.inputs[0]).toMatchObject({
      Key: {
        pk: "GOV#RATE#user-1#pet_capability.update",
        sk: "WINDOW#1787788800000",
      },
      ExpressionAttributeValues: { ":route": "pet_capability.update" },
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
    expect(deps.serviceWindowRepository).toBeInstanceOf(
      DynamoGovernanceConfigRepository,
    );
    expect(deps.petCapabilityRepository).toBe(deps.serviceWindowRepository);
    expect(deps.oppServiceListRepository).toBe(deps.serviceWindowRepository);
    expect(deps.conversionSavedViewRepository).toBe(
      deps.serviceWindowRepository,
    );
    expect(deps.governanceRateLimiter).toBeInstanceOf(
      DynamoGovernanceRateLimiter,
    );
    expect(deps.readinessChecks).toHaveLength(3);
  });
});

describe("Conversion saved-view limiter production route", () => {
  it("counts create and update through the real Dynamo limiter", async () => {
    const client = new RecordingClient([{}, {}]);
    const limiter = new DynamoGovernanceRateLimiter({
      client,
      tableName: "governance-table",
      maxRequests: 2,
      windowSeconds: 60,
      now: () => new Date("2026-10-14T00:00:00.000Z"),
    });
    await expect(
      limiter.consume({
        principal: { userId: "user-unit" },
        route: "conversion_view.create",
      }),
    ).resolves.toBe(true);
    await expect(
      limiter.consume({
        principal: { userId: "user-unit" },
        route: "conversion_view.update",
      }),
    ).resolves.toBe(true);
    expect(client.inputs.map((input) => input.Key)).toEqual([
      {
        pk: "GOV#RATE#user-unit#conversion_view.create",
        sk: "WINDOW#1791936000000",
      },
      {
        pk: "GOV#RATE#user-unit#conversion_view.update",
        sk: "WINDOW#1791936000000",
      },
    ]);
  });
});

it("accepts share updates in the real Dynamo limiter", async () => {
  const client = new RecordingClient([{}]);
  const limiter = new DynamoGovernanceRateLimiter({
    client,
    tableName: "governance-table",
    maxRequests: 2,
    windowSeconds: 60,
    now: () => new Date("2026-10-14T00:00:00.000Z"),
  });
  await expect(
    limiter.consume({
      principal: { userId: "operator" },
      route: "conversion_view.shares.update",
    }),
  ).resolves.toBe(true);
  expect(client.inputs[0].Key).toEqual({
    pk: "GOV#RATE#operator#conversion_view.shares.update",
    sk: "WINDOW#1791936000000",
  });
});
describe("Conversion saved-view exact-unit storage", () => {
  const id = "0c50c86f-541b-4081-b8cc-b8bd79ee7b55";
  const config = {
    tab: "admission" as const,
    hiddenColumns: ["lost-pct" as const],
    sort: { key: "department" as const, direction: "asc" as const },
    datePreset: "custom-range" as const,
    from: "2026-10-01",
    to: "2026-10-14",
    filterPayor: "all" as const,
  };
  const view = {
    id,
    scope: scope(),
    ownerUserId: "unit.operator",
    name: "Admission",
    config,
    version: 1,
    updatedAt: "2026-10-14T00:00:00.000Z",
  };
  const pk = "CONFIG#CONVERSION_VIEW#ORG#aster-india#CLUSTER#south#UNIT#HITECH";
  const item = {
    ...view,
    pk,
    sk: `OWNER#unit.operator#VIEW#${id}`,
    entityType: "conversion_saved_view",
    scopeKey: "ORG#aster-india#CLUSTER#south#UNIT#HITECH",
  };

  it("persists a server-supplied identity with conditional create and exact-unit key", async () => {
    const client = new RecordingClient([{}]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(repo.createConversionSavedView(view)).resolves.toEqual(view);
    expect(client.inputs).toEqual([
      expect.objectContaining({
        TableName: "config-table",
        Item: item,
        ConditionExpression: "attribute_not_exists(pk)",
      }),
    ]);
    const emailOwner = { ...view, ownerUserId: "operator@example.com" };
    const emailClient = new RecordingClient([{}]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: emailClient,
        tableName: "config-table",
      }).createConversionSavedView(emailOwner),
    ).resolves.toEqual(emailOwner);
    expect(emailClient.inputs[0]).toMatchObject({
      Item: expect.objectContaining({
        sk: `OWNER#operator%40example.com#VIEW#${id}`,
      }),
    });
  });

  it("queries one unit partition with bounded cursor and validates every stored row", async () => {
    const cursor = "2c50c86f-541b-4081-b8cc-b8bd79ee7b55";
    const client = new RecordingClient([
      {
        Items: [
          item,
          { ...item, id: cursor, sk: `OWNER#unit.operator#VIEW#${cursor}` },
        ],
        LastEvaluatedKey: { pk, sk: `OWNER#unit.operator#VIEW#${cursor}` },
      },
    ]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repo.listConversionSavedViews({
        scope: scope(),
        ownerUserId: "unit.operator",
      }),
    ).resolves.toEqual({
      views: [view, { ...view, id: cursor }],
      nextCursor: cursor,
    });
    expect(client.inputs[0]).toMatchObject({
      TableName: "config-table",
      ConsistentRead: true,
      Limit: 20,
      ExpressionAttributeValues: expect.objectContaining({
        ":pk": pk,
        ":prefix": "OWNER#unit.operator#VIEW#",
      }),
    });
    expect(client.inputs[0]).not.toHaveProperty("ScanCommand");
    const next = new RecordingClient([{ Items: [] }]);
    await new DynamoGovernanceConfigRepository({
      client: next,
      tableName: "config-table",
    }).listConversionSavedViews({
      scope: scope(),
      ownerUserId: "unit.operator",
      cursor,
    });
    expect(next.inputs[0]).toMatchObject({
      ExclusiveStartKey: { pk, sk: `OWNER#unit.operator#VIEW#${cursor}` },
    });
  });

  it("reads only the exact canonical owner ACL, treating legacy absence as empty", async () => {
    const ownerUserId = view.ownerUserId;
    const input = { scope: scope(), ownerUserId, id };
    for (const [stored, recipients] of [
      [item, []],
      [{ ...item, sharedWithUserIds: ["recipient@/#%"] }, ["recipient@/#%"]],
    ] as const) {
      const client = new RecordingClient([{ Item: stored }]);
      const repo = new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      });
      await expect(repo.findConversionSavedViewShares(input)).resolves.toEqual({
        id,
        scope: scope(),
        ownerUserId,
        version: 1,
        updatedAt: view.updatedAt,
        sharedWithUserIds: recipients,
      });
      expect(client.inputs).toHaveLength(1);
      expect(client.inputs[0]).toMatchObject({
        Key: { pk, sk: item.sk },
        ConsistentRead: true,
      });
    }
    const missing = new RecordingClient([{}]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: missing,
        tableName: "config-table",
      }).findConversionSavedViewShares(input),
    ).resolves.toBeNull();
    expect(missing.inputs).toHaveLength(1);
  });

  it("fails closed on a foreign or malformed canonical share row", async () => {
    const input = { scope: scope(), ownerUserId: view.ownerUserId, id };
    for (const bad of [
      { ...item, ownerUserId: "other" },
      { ...item, scope: { ...scope(), clusterId: "north" } },
      { ...item, sk: `OWNER#other#VIEW#${id}` },
      { ...item, sharedWithUserIds: null },
      { ...item, sharedWithUserIds: ["duplicate", "duplicate"] },
      { ...item, sharedWithUserIds: [view.ownerUserId] },
    ]) {
      const client = new RecordingClient([{ Item: bad }]);
      await expect(
        new DynamoGovernanceConfigRepository({
          client,
          tableName: "config-table",
        }).findConversionSavedViewShares(input),
      ).rejects.toThrow();
      expect(client.inputs).toHaveLength(1);
    }
  });

  it("reads by scoped key and refuses malformed owner/scope/payload", async () => {
    for (const bad of [
      { ...item, scope: { ...scope(), clusterId: "other" } },
      { ...item, ownerUserId: "other" },
      { ...item, config: { ...config, patientId: "x" } },
    ]) {
      const client = new RecordingClient([{ Item: bad }]);
      const repo = new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      });
      await expect(
        repo.findConversionSavedView({
          scope: scope(),
          ownerUserId: "unit.operator",
          id,
        }),
      ).rejects.toThrow(/validation/);
    }
    const client = new RecordingClient([{ Item: item }]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repo.findConversionSavedView({
        scope: scope(),
        ownerUserId: "unit.operator",
        id,
      }),
    ).resolves.toEqual(view);
    expect(client.inputs[0]).toMatchObject({
      Key: { pk, sk: `OWNER#unit.operator#VIEW#${id}` },
      ConsistentRead: true,
    });
  });

  it("rejects malformed pages, foreign cursors, and foreign owner records", async () => {
    for (const response of [
      { Items: undefined },
      { Items: null },
      { Items: [{ ...item, scopeKey: "other" }] },
      { Items: [{ ...item, ownerUserId: "other" }] },
      {
        Items: [item],
        LastEvaluatedKey: { pk: "other", sk: `OWNER#unit.operator#VIEW#${id}` },
      },
      {
        Items: [item],
        LastEvaluatedKey: { pk, sk: "OWNER#unit.operator#VIEW#bad" },
      },
      {
        Items: [item],
        LastEvaluatedKey: {
          pk,
          sk: "VIEW#2c50c86f-541b-4081-b8cc-b8bd79ee7b55",
        },
      },
    ]) {
      const repo = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([response]),
        tableName: "config-table",
      });
      await expect(
        repo.listConversionSavedViews({
          scope: scope(),
          ownerUserId: "unit.operator",
        }),
      ).rejects.toThrow();
    }
  });

  it("reads a recipient pointer then a current canonical ACL, without exposing share metadata", async () => {
    const recipientUserId = "recipient@/#%";
    const ownerUserId = "owner@/#%";
    const canonical = {
      ...item,
      ownerUserId,
      sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
      sharedWithUserIds: [recipientUserId],
    };
    const pointer = {
      pk,
      sk: `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
      entityType: "conversion_saved_view_share",
      id,
      scope: scope(),
      ownerUserId,
      recipientUserId,
    };
    const client = new RecordingClient([
      { Item: pointer },
      { Item: canonical },
    ]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repo.findConversionRecipientSavedView({
        scope: scope(),
        recipientUserId,
        ownerUserId,
        id,
      }),
    ).resolves.toEqual({ ...view, ownerUserId });
    expect(client.inputs.map((input) => input.Key)).toEqual([
      { pk, sk: pointer.sk },
      { pk, sk: canonical.sk },
    ]);
    expect(client.inputs.every((input) => input.ConsistentRead === true)).toBe(
      true,
    );
  });

  it("lists recipient pointers with an exact-unit bounded cursor and skips stale grants", async () => {
    const recipientUserId = "recipient@/#%";
    const ownerUserId = "owner@/#%";
    const prefix = `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#`;
    const pointer = (viewId: string) => ({
      pk,
      sk: `${prefix}${encodeURIComponent(ownerUserId)}#${viewId}`,
      entityType: "conversion_saved_view_share",
      id: viewId,
      scope: scope(),
      ownerUserId,
      recipientUserId,
    });
    const nextId = "2c50c86f-541b-4081-b8cc-b8bd79ee7b55";
    const client = new RecordingClient([
      {
        Items: [pointer(id), pointer(nextId)],
        LastEvaluatedKey: { pk, sk: pointer(nextId).sk },
      },
      {
        Item: {
          ...item,
          ownerUserId,
          sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
          sharedWithUserIds: [recipientUserId],
        },
      },
      {
        Item: {
          ...item,
          id: nextId,
          sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${nextId}`,
          ownerUserId,
          sharedWithUserIds: [],
        },
      },
      { Items: [] },
    ]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    const first = await repo.listConversionRecipientSavedViews({
      scope: scope(),
      recipientUserId,
    });
    expect(first).toEqual({
      views: [{ ...view, ownerUserId }],
      nextCursor: Buffer.from(pointer(nextId).sk).toString("base64url"),
    });
    expect(client.inputs[0]).toMatchObject({
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
      ExpressionAttributeValues: { ":pk": pk, ":prefix": prefix },
      ConsistentRead: true,
      Limit: 20,
    });
    const second = await repo.listConversionRecipientSavedViews({
      scope: scope(),
      recipientUserId,
      cursor: first.nextCursor!,
    });
    expect(second).toEqual({ views: [], nextCursor: null });
    expect(client.inputs[3].ExclusiveStartKey).toEqual({
      pk,
      sk: pointer(nextId).sk,
    });
  });

  it("rejects malformed recipient pointers, provider pages and cursors", async () => {
    const recipientUserId = "recipient@/#%";
    const ownerUserId = "owner@/#%";
    const pointer = {
      pk,
      sk: `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
      entityType: "conversion_saved_view_share",
      id,
      scope: scope(),
      ownerUserId,
      recipientUserId,
    };
    for (const bad of [
      { ...pointer, scope: { ...scope(), clusterId: "other" } },
      { ...pointer, pk: pk.replace("south", "north") },
      { ...pointer, sk: pointer.sk.replace("%40", "@") },
      { ...pointer, ownerUserId: "other" },
      { ...pointer, id: "not-a-uuid" },
      { ...pointer, entityType: "conversion_saved_view" },
      { ...pointer, extra: "private" },
    ]) {
      const client = new RecordingClient([{ Item: bad }]);
      await expect(
        new DynamoGovernanceConfigRepository({
          client,
          tableName: "config-table",
        }).findConversionRecipientSavedView({
          scope: scope(),
          recipientUserId,
          ownerUserId,
          id,
        }),
      ).rejects.toThrow();
      expect(client.inputs).toHaveLength(1);
    }
    for (const response of [
      { Items: null },
      { Items: undefined },
      { Items: [pointer, pointer], LastEvaluatedKey: { pk, sk: "other" } },
      { Items: [pointer], LastEvaluatedKey: { pk: "other", sk: pointer.sk } },
      { Items: Array(21).fill(pointer) },
      { Items: [{ ...pointer, recipientUserId: "other" }] },
    ]) {
      await expect(
        new DynamoGovernanceConfigRepository({
          client: new RecordingClient([response]),
          tableName: "config-table",
        }).listConversionRecipientSavedViews({
          scope: scope(),
          recipientUserId,
        }),
      ).rejects.toThrow();
    }
    await expect(
      new DynamoGovernanceConfigRepository({
        client: { send: async () => null },
        tableName: "config-table",
      }).listConversionRecipientSavedViews({ scope: scope(), recipientUserId }),
    ).rejects.toThrow();
    for (const cursor of [
      "a",
      "a=",
      Buffer.from("RECIPIENT#other#VIEW#owner#" + id).toString("base64url"),
      Buffer.from(pointer.sk).toString("base64url") + "=",
      Buffer.from(pointer.sk.replace("%40", "@")).toString("base64url"),
      Buffer.from([0xff, 0xfe]).toString("base64url"),
    ]) {
      const client = new RecordingClient([]);
      await expect(
        new DynamoGovernanceConfigRepository({
          client,
          tableName: "config-table",
        }).listConversionRecipientSavedViews({
          scope: scope(),
          recipientUserId,
          cursor,
        }),
      ).rejects.toThrow();
      expect(client.inputs).toHaveLength(0);
    }
  });

  it("treats missing or revoked canonical grants as stale, but malformed canonical rows as errors", async () => {
    const recipientUserId = "recipient@/#%";
    const ownerUserId = "owner@/#%";
    const pointer = {
      pk,
      sk: `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
      entityType: "conversion_saved_view_share",
      id,
      scope: scope(),
      ownerUserId,
      recipientUserId,
    };
    const request = { scope: scope(), recipientUserId, ownerUserId, id };
    for (const canonical of [
      {},
      {
        Item: {
          ...item,
          ownerUserId,
          sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
          sharedWithUserIds: [],
        },
      },
    ]) {
      await expect(
        new DynamoGovernanceConfigRepository({
          client: new RecordingClient([{ Item: pointer }, canonical]),
          tableName: "config-table",
        }).findConversionRecipientSavedView(request),
      ).resolves.toBeNull();
    }
    for (const canonical of [
      { Item: null },
      {
        Item: {
          ...item,
          ownerUserId,
          sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
          sharedWithUserIds: null,
        },
      },
    ]) {
      await expect(
        new DynamoGovernanceConfigRepository({
          client: new RecordingClient([{ Item: pointer }, canonical]),
          tableName: "config-table",
        }).findConversionRecipientSavedView(request),
      ).rejects.toThrow();
    }
    await expect(
      new DynamoGovernanceConfigRepository({
        client: new RecordingClient([{}]),
        tableName: "config-table",
      }).findConversionRecipientSavedView(request),
    ).resolves.toBeNull();
  });

  it("never accepts a same-unit pointer or canonical view from another cluster", async () => {
    const recipientUserId = "recipient@/#%";
    const ownerUserId = "owner@/#%";
    const pointer = {
      pk,
      sk: `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
      entityType: "conversion_saved_view_share",
      id,
      scope: scope(),
      ownerUserId,
      recipientUserId,
    };
    const request = { scope: scope(), recipientUserId, ownerUserId, id };
    const foreign = { ...scope(), clusterId: "north" };
    await expect(
      new DynamoGovernanceConfigRepository({
        client: new RecordingClient([{ Item: { ...pointer, scope: foreign } }]),
        tableName: "config-table",
      }).findConversionRecipientSavedView(request),
    ).rejects.toThrow();
    const canonical = {
      ...item,
      ownerUserId,
      sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
      sharedWithUserIds: [recipientUserId],
      scope: foreign,
    };
    await expect(
      new DynamoGovernanceConfigRepository({
        client: new RecordingClient([{ Item: pointer }, { Item: canonical }]),
        tableName: "config-table",
      }).findConversionRecipientSavedView(request),
    ).rejects.toThrow();
  });

  it("atomically updates shares, adding and removing recipient pointers", async () => {
    const previous = {
      ...item,
      sharedWithUserIds: ["old@example.com", "retained"],
    };
    const client = new RecordingClient([{ Item: previous }, {}]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    const result = await repo.updateConversionSavedViewShares({
      scope: scope(),
      ownerUserId: view.ownerUserId,
      id,
      sharedWithUserIds: ["retained", "new@example.com"],
      expectedVersion: 1,
      updatedAt: "2026-10-15T00:00:00.000Z",
    });
    expect(result).toEqual({
      id,
      scope: scope(),
      ownerUserId: view.ownerUserId,
      version: 2,
      updatedAt: "2026-10-15T00:00:00.000Z",
      sharedWithUserIds: ["retained", "new@example.com"],
    });
    expect(client.inputs[0]).toMatchObject({
      Key: { pk, sk: item.sk },
      ConsistentRead: true,
    });
    expect(client.inputs[1]).toMatchObject({
      TransactItems: [
        {
          Put: {
            TableName: "config-table",
            Item: {
              ...previous,
              version: 2,
              updatedAt: "2026-10-15T00:00:00.000Z",
              sharedWithUserIds: ["retained", "new@example.com"],
            },
            ConditionExpression: expect.stringContaining(
              "#version = :expectedVersion",
            ),
          },
        },
        {
          Put: {
            TableName: "config-table",
            Item: {
              pk,
              sk: `RECIPIENT#new%40example.com#VIEW#unit.operator#${id}`,
              entityType: "conversion_saved_view_share",
              id,
              scope: scope(),
              ownerUserId: "unit.operator",
              recipientUserId: "new@example.com",
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
        {
          Delete: {
            TableName: "config-table",
            Key: {
              pk,
              sk: `RECIPIENT#old%40example.com#VIEW#unit.operator#${id}`,
            },
            ConditionExpression: "attribute_exists(pk)",
          },
        },
      ],
    });
  });

  it("encodes opaque owner and recipient IDs in separate pointer key segments", async () => {
    const ownerUserId = "owner@/#%";
    const recipientUserId = "recipient@/#%";
    const ownerView = { ...view, ownerUserId };
    const stored = {
      ...item,
      ...ownerView,
      sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
    };
    const client = new RecordingClient([{ Item: stored }, {}]);
    const result = await new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    }).updateConversionSavedViewShares({
      scope: scope(),
      ownerUserId,
      id,
      sharedWithUserIds: [recipientUserId],
      expectedVersion: 1,
      updatedAt: view.updatedAt,
    });
    expect(result).toMatchObject({
      ownerUserId,
      sharedWithUserIds: [recipientUserId],
    });
    expect(client.inputs[0].Key).toEqual({
      pk,
      sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
    });
    expect(
      (
        client.inputs[1].TransactItems as Array<{
          Put: { Item: { sk: string } };
        }>
      )[1].Put.Item.sk,
    ).toBe(
      `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
    );
  });

  it("rejects a stored self-share before any transaction", async () => {
    const client = new RecordingClient([
      { Item: { ...item, sharedWithUserIds: [view.ownerUserId] } },
    ]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client,
        tableName: "config-table",
      }).updateConversionSavedViewShares({
        scope: scope(),
        ownerUserId: view.ownerUserId,
        id,
        sharedWithUserIds: [],
        expectedVersion: 1,
        updatedAt: view.updatedAt,
      }),
    ).rejects.toThrow();
    expect(client.inputs).toHaveLength(1);
  });

  it("distinguishes canonical conflict from pointer failure and mixed failures", async () => {
    const update = {
      scope: scope(),
      ownerUserId: view.ownerUserId,
      id,
      sharedWithUserIds: ["recipient"],
      expectedVersion: 1,
      updatedAt: view.updatedAt,
    };
    for (const [reasons, conflict] of [
      [["ConditionalCheckFailed", "None"], true],
      [["None", "ConditionalCheckFailed"], false],
      [["ConditionalCheckFailed", "ConditionalCheckFailed"], false],
      [["ConditionalCheckFailed"], false],
    ] as const) {
      const error = Object.assign(new Error("transaction failed"), {
        name: "TransactionCanceledException",
        CancellationReasons: reasons.map((Code) => ({ Code })),
      });
      const repo = new DynamoGovernanceConfigRepository({
        client: new RecordingClient([{ Item: item }, error]),
        tableName: "config-table",
      });
      if (conflict)
        await expect(
          repo.updateConversionSavedViewShares(update),
        ).resolves.toEqual({ status: "conditional_failed" });
      else
        await expect(
          repo.updateConversionSavedViewShares(update),
        ).rejects.toThrow("transaction failed");
    }
  });

  it("limits a disjoint twenty-to-twenty ACL swap to 41 transaction actions", async () => {
    const previous = Array.from({ length: 20 }, (_, i) => `old-${i}`);
    const current = Array.from({ length: 20 }, (_, i) => `new-${i}`);
    const client = new RecordingClient([
      { Item: { ...item, sharedWithUserIds: previous } },
      {},
    ]);
    await new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    }).updateConversionSavedViewShares({
      scope: scope(),
      ownerUserId: view.ownerUserId,
      id,
      sharedWithUserIds: current,
      expectedVersion: 1,
      updatedAt: view.updatedAt,
    });
    expect(client.inputs[1].TransactItems as unknown[]).toHaveLength(41);
  });

  it("leaves a legacy ACL empty, returns not_found and rejects stale version", async () => {
    const request = {
      scope: scope(),
      ownerUserId: view.ownerUserId,
      id,
      sharedWithUserIds: ["recipient"],
      expectedVersion: 1,
      updatedAt: view.updatedAt,
    };
    const absent = new RecordingClient([{}]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: absent,
        tableName: "config-table",
      }).updateConversionSavedViewShares(request),
    ).resolves.toEqual({ status: "not_found" });
    expect(absent.inputs).toHaveLength(1);
    const stale = new RecordingClient([{ Item: item }]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: stale,
        tableName: "config-table",
      }).updateConversionSavedViewShares({ ...request, expectedVersion: 2 }),
    ).resolves.toEqual({ status: "conditional_failed" });
    expect(stale.inputs).toHaveLength(1);
    const legacy = new RecordingClient([{ Item: item }, {}]);
    await new DynamoGovernanceConfigRepository({
      client: legacy,
      tableName: "config-table",
    }).updateConversionSavedViewShares(request);
    expect(legacy.inputs[1].TransactItems).toHaveLength(2);
  });

  it("rejects malformed stored ACL and unbounded or duplicate request ACL without writing", async () => {
    const request = {
      scope: scope(),
      ownerUserId: view.ownerUserId,
      id,
      sharedWithUserIds: ["recipient"],
      expectedVersion: 1,
      updatedAt: view.updatedAt,
    };
    for (const malformed of [
      null,
      ["recipient", "recipient"],
      [" bad"],
      ["x".repeat(129)],
      Array(21).fill("a"),
    ]) {
      const client = new RecordingClient([
        { Item: { ...item, sharedWithUserIds: malformed } },
      ]);
      await expect(
        new DynamoGovernanceConfigRepository({
          client,
          tableName: "config-table",
        }).updateConversionSavedViewShares(request),
      ).rejects.toThrow();
      expect(client.inputs).toHaveLength(1);
    }
    for (const ids of [
      ["duplicate", "duplicate"],
      [" bad"],
      ["x".repeat(129)],
      Array(21).fill("a"),
    ]) {
      const client = new RecordingClient([]);
      await expect(
        new DynamoGovernanceConfigRepository({
          client,
          tableName: "config-table",
        }).updateConversionSavedViewShares({
          ...request,
          sharedWithUserIds: ids,
        }),
      ).rejects.toThrow();
      expect(client.inputs).toHaveLength(0);
    }
  });

  it("updates only the same owner and version, treating ambiguous failures as provider errors", async () => {
    const next = { ...view, name: "Renamed", version: 2 };
    const client = new RecordingClient([{}]);
    const repo = new DynamoGovernanceConfigRepository({
      client,
      tableName: "config-table",
    });
    await expect(
      repo.updateConversionSavedView({ view: next, expectedVersion: 1 }),
    ).resolves.toEqual(next);
    expect(client.inputs[0]).toMatchObject({
      Key: { pk, sk: `OWNER#unit.operator#VIEW#${id}` },
      ConditionExpression: expect.stringContaining(
        "#version = :expectedVersion",
      ),
      ExpressionAttributeValues: expect.objectContaining({
        ":expectedVersion": 1,
        ":owner": "unit.operator",
      }),
    });
    expect(client.inputs[0].UpdateExpression).not.toMatch(
      /sharedWithUserIds|REMOVE/,
    );
    const failed = new RecordingClient([conditionalFailure()]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: failed,
        tableName: "config-table",
      }).updateConversionSavedView({ view: next, expectedVersion: 1 }),
    ).resolves.toEqual({ status: "conditional_failed" });
    const ambiguous = Object.assign(new Error("private provider detail"), {
      name: "UnrelatedConditionalProviderException",
    });
    await expect(
      new DynamoGovernanceConfigRepository({
        client: new RecordingClient([ambiguous]),
        tableName: "config-table",
      }).updateConversionSavedView({ view: next, expectedVersion: 1 }),
    ).rejects.toThrow("private provider detail");
    const provider = new RecordingClient([
      new Error("private provider detail"),
    ]);
    await expect(
      new DynamoGovernanceConfigRepository({
        client: provider,
        tableName: "config-table",
      }).updateConversionSavedView({ view: next, expectedVersion: 1 }),
    ).rejects.toThrow();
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
    assertDynamoExpressions(command.input);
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
