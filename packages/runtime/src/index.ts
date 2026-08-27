import { createHash } from "node:crypto";
import type { ExecuteStatementCommandInput } from "@aws-sdk/client-redshift-data";
import { z } from "zod";
import {
  createDefaultAuthDependencies,
  type AuthDependencies,
  type LoginFailureRecord,
  type UserCredential,
  type UserRepository,
  type SessionRepository,
} from "@aster/auth";
import {
  GovernedActionEmailRequestSchema,
  GovernedExportRequestSchema,
  GovernanceIdSchema,
  PrincipalSchema,
  SessionRecordSchema,
  type GovernedScope,
  type Principal,
  type SessionRecord,
} from "@aster/contracts";
import {
  RedshiftOperationalSummaryRepository,
  type SqlExecutor,
  type SqlParameter,
} from "@aster/data";
import {
  createGovernanceService,
  type GovernanceAuditEvent,
  type GovernanceConfigRepository,
  type GovernanceJobRecord,
  type GovernanceJobReservation,
  type GovernanceJournalStore,
  type GovernanceProvider,
} from "@aster/governance";

export type AwsCommand = { readonly input: Record<string, unknown> };
export type AwsCommandClient = {
  send(
    command: AwsCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown>;
};

type CommandCtor = new (input: Record<string, unknown>) => AwsCommand;

export type DynamoCommandConstructors = {
  GetCommand: CommandCtor;
  PutCommand: CommandCtor;
  UpdateCommand: CommandCtor;
  DeleteCommand: CommandCtor;
  QueryCommand: CommandCtor;
  TransactWriteCommand: CommandCtor;
};

export type RedshiftDataCommandConstructors = {
  ExecuteStatementCommand: CommandCtor;
  DescribeStatementCommand: CommandCtor;
  GetStatementResultCommand: CommandCtor;
  CancelStatementCommand: CommandCtor;
};

export type SqsCommandConstructors = {
  SendMessageCommand: CommandCtor;
  GetQueueAttributesCommand: CommandCtor;
};

const PlainCommand = class implements AwsCommand {
  constructor(public readonly input: Record<string, unknown>) {}
};

export const plainDynamoCommands: DynamoCommandConstructors = {
  GetCommand: PlainCommand,
  PutCommand: PlainCommand,
  UpdateCommand: PlainCommand,
  DeleteCommand: PlainCommand,
  QueryCommand: PlainCommand,
  TransactWriteCommand: PlainCommand,
};

export const plainRedshiftCommands: RedshiftDataCommandConstructors = {
  ExecuteStatementCommand: PlainCommand,
  DescribeStatementCommand: PlainCommand,
  GetStatementResultCommand: PlainCommand,
  CancelStatementCommand: PlainCommand,
};

export const plainSqsCommands: SqsCommandConstructors = {
  SendMessageCommand: PlainCommand,
  GetQueueAttributesCommand: PlainCommand,
};

const REDSHIFT_CANCEL_TIMEOUT_MS = 5_000;

export type RuntimeDependencies = {
  auth: AuthDependencies;
  operationalSummaryRepository: RedshiftOperationalSummaryRepository;
  governanceService: ReturnType<typeof createGovernanceService>;
  governanceRateLimiter: GovernanceRateLimiter;
  readinessChecks: ReadinessCheck[];
};

export type GovernanceRateLimiter = {
  consume(request: {
    principal: { userId: string };
    route: "export.create" | "action_email.create";
  }): Promise<boolean>;
};

export type ReadinessCheck = {
  name: string;
  check(signal?: AbortSignal): Promise<void>;
};

export type ProductionRuntimeConfig = {
  awsRegion: string;
  awsAccountId: string;
  authTableName: string;
  governanceTableName: string;
  governanceConfigTableName: string;
  exportQueueUrl: string;
  actionEmailQueueUrl: string;
  roleIds: string[];
  governanceRateLimit: {
    maxRequests: number;
    windowSeconds: number;
  };
  redshift: RedshiftDataApiConfig;
};

export type RedshiftDataApiConfig = {
  region: string;
  database: string;
  secretArn: string;
  serverlessWorkgroupName?: string;
  clusterIdentifier?: string;
  pollTimeoutMs: number;
  initialBackoffMs: number;
  maxBackoffMs: number;
};

export const productionRuntimeEnvKeys = [
  "AWS_REGION",
  "AWS_ACCOUNT_ID",
  "ASTER_AUTH_TABLE_NAME",
  "ASTER_GOVERNANCE_TABLE_NAME",
  "ASTER_GOVERNANCE_CONFIG_TABLE_NAME",
  "ASTER_EXPORT_QUEUE_URL",
  "ASTER_ACTION_EMAIL_QUEUE_URL",
  "ASTER_ROLE_IDS",
  "ASTER_GOVERNANCE_RATE_LIMIT_MAX",
  "ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS",
  "REDSHIFT_MODE",
  "REDSHIFT_DATABASE",
  "REDSHIFT_WORKGROUP_NAME",
  "REDSHIFT_CLUSTER_IDENTIFIER",
  "REDSHIFT_SECRET_ARN",
  "REDSHIFT_POLL_TIMEOUT_MS",
] as const;

const regionPattern = /^[a-z]{2}-[a-z]+-[0-9]$/;
const accountPattern = /^[0-9]{12}$/;
const tableNamePattern = /^[A-Za-z0-9_.-]{3,255}$/;
const workgroupPattern = /^[A-Za-z0-9_.-]{3,128}$/;
const clusterPattern = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const dbNamePattern = /^[A-Za-z][A-Za-z0-9_$]{0,126}$/;
const roleIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const placeholderPattern =
  /^(changeme|change-me|example|placeholder|todo|unknown|none|null|dummy|test|latest|your-.+)$/i;

const RuntimeEnvSchema = z
  .object({
    AWS_REGION: checkedIdentifier("AWS_REGION", regionPattern),
    AWS_ACCOUNT_ID: checkedIdentifier("AWS_ACCOUNT_ID", accountPattern),
    ASTER_AUTH_TABLE_NAME: checkedIdentifier(
      "ASTER_AUTH_TABLE_NAME",
      tableNamePattern,
    ),
    ASTER_GOVERNANCE_TABLE_NAME: checkedIdentifier(
      "ASTER_GOVERNANCE_TABLE_NAME",
      tableNamePattern,
    ),
    ASTER_GOVERNANCE_CONFIG_TABLE_NAME: checkedIdentifier(
      "ASTER_GOVERNANCE_CONFIG_TABLE_NAME",
      tableNamePattern,
    ),
    ASTER_EXPORT_QUEUE_URL: checkedUrl("ASTER_EXPORT_QUEUE_URL"),
    ASTER_ACTION_EMAIL_QUEUE_URL: checkedUrl("ASTER_ACTION_EMAIL_QUEUE_URL"),
    ASTER_ROLE_IDS: z
      .string()
      .trim()
      .min(1)
      .transform((value) =>
        value
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().regex(roleIdPattern)).min(1)),
    ASTER_GOVERNANCE_RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(30),
    ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(3600)
      .default(60),
    REDSHIFT_MODE: z.enum(["serverless", "provisioned"]),
    REDSHIFT_DATABASE: checkedIdentifier("REDSHIFT_DATABASE", dbNamePattern),
    REDSHIFT_WORKGROUP_NAME: checkedOptionalIdentifier(
      "REDSHIFT_WORKGROUP_NAME",
      workgroupPattern,
    ),
    REDSHIFT_CLUSTER_IDENTIFIER: checkedOptionalIdentifier(
      "REDSHIFT_CLUSTER_IDENTIFIER",
      clusterPattern,
    ),
    REDSHIFT_SECRET_ARN: checkedOptionalArn(
      "REDSHIFT_SECRET_ARN",
      "secretsmanager",
    ),
    REDSHIFT_POLL_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(60_000)
      .default(15_000),
  })
  .strict()
  .superRefine((env, ctx) => {
    assertConfiguredQueueUrl(
      env.ASTER_EXPORT_QUEUE_URL,
      "ASTER_EXPORT_QUEUE_URL",
      env.AWS_REGION,
      env.AWS_ACCOUNT_ID,
      ctx,
    );
    assertConfiguredQueueUrl(
      env.ASTER_ACTION_EMAIL_QUEUE_URL,
      "ASTER_ACTION_EMAIL_QUEUE_URL",
      env.AWS_REGION,
      env.AWS_ACCOUNT_ID,
      ctx,
    );
    if (
      env.REDSHIFT_SECRET_ARN &&
      !arnMatchesRegionAndAccount(
        env.REDSHIFT_SECRET_ARN,
        env.AWS_REGION,
        env.AWS_ACCOUNT_ID,
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["REDSHIFT_SECRET_ARN"],
        message:
          "REDSHIFT_SECRET_ARN must be complete and in the configured account and region",
      });
    }
    if (env.REDSHIFT_MODE === "serverless") {
      if (!env.REDSHIFT_WORKGROUP_NAME) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_WORKGROUP_NAME"],
          message:
            "REDSHIFT_WORKGROUP_NAME is required for serverless Redshift",
        });
      }
      if (env.REDSHIFT_CLUSTER_IDENTIFIER) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_MODE"],
          message: "serverless Redshift must not set provisioned identifiers",
        });
      }
      if (!env.REDSHIFT_SECRET_ARN) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_SECRET_ARN"],
          message: "REDSHIFT_SECRET_ARN is required for serverless Redshift",
        });
      }
    } else {
      if (!env.REDSHIFT_CLUSTER_IDENTIFIER) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_CLUSTER_IDENTIFIER"],
          message:
            "REDSHIFT_CLUSTER_IDENTIFIER is required for provisioned Redshift",
        });
      }
      if (env.REDSHIFT_WORKGROUP_NAME) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_WORKGROUP_NAME"],
          message: "provisioned Redshift must not set serverless workgroup",
        });
      }
      if (!env.REDSHIFT_SECRET_ARN) {
        ctx.addIssue({
          code: "custom",
          path: ["REDSHIFT_SECRET_ARN"],
          message: "REDSHIFT_SECRET_ARN is required for provisioned Redshift",
        });
      }
    }
  });

export function validateProductionRuntimeEnv(
  env: NodeJS.ProcessEnv,
): ProductionRuntimeConfig {
  const selected = Object.fromEntries(
    productionRuntimeEnvKeys
      .filter((key) => env[key] !== undefined)
      .map((key) => [key, env[key]]),
  );
  const parsed = RuntimeEnvSchema.parse(selected);
  if (!parsed.REDSHIFT_SECRET_ARN) {
    throw new Error("REDSHIFT_SECRET_ARN is required");
  }
  return {
    awsRegion: parsed.AWS_REGION,
    awsAccountId: parsed.AWS_ACCOUNT_ID,
    authTableName: parsed.ASTER_AUTH_TABLE_NAME,
    governanceTableName: parsed.ASTER_GOVERNANCE_TABLE_NAME,
    governanceConfigTableName: parsed.ASTER_GOVERNANCE_CONFIG_TABLE_NAME,
    exportQueueUrl: parsed.ASTER_EXPORT_QUEUE_URL,
    actionEmailQueueUrl: parsed.ASTER_ACTION_EMAIL_QUEUE_URL,
    roleIds: parsed.ASTER_ROLE_IDS,
    governanceRateLimit: {
      maxRequests: parsed.ASTER_GOVERNANCE_RATE_LIMIT_MAX,
      windowSeconds: parsed.ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS,
    },
    redshift: {
      region: parsed.AWS_REGION,
      database: parsed.REDSHIFT_DATABASE,
      secretArn: parsed.REDSHIFT_SECRET_ARN,
      serverlessWorkgroupName: parsed.REDSHIFT_WORKGROUP_NAME,
      clusterIdentifier: parsed.REDSHIFT_CLUSTER_IDENTIFIER,
      pollTimeoutMs: parsed.REDSHIFT_POLL_TIMEOUT_MS,
      initialBackoffMs: 100,
      maxBackoffMs: 1_000,
    },
  };
}

export async function assertProductionRuntimePreflight(
  env: NodeJS.ProcessEnv,
): Promise<void> {
  validateProductionRuntimeEnv(env);
  await assertAwsSdkModulesAvailable();
}

export async function createProductionRuntimeDependencies(input: {
  env: NodeJS.ProcessEnv;
  sessionSecret: string;
  clients?: {
    dynamoDocumentClient?: AwsCommandClient;
    dynamoControlClient?: AwsCommandClient;
    redshiftDataClient?: AwsCommandClient;
    sqsClient?: AwsCommandClient;
  };
  commands?: {
    dynamo?: DynamoCommandConstructors;
    dynamoControl?: { DescribeTableCommand: CommandCtor };
    redshift?: RedshiftDataCommandConstructors;
    sqs?: SqsCommandConstructors;
  };
}): Promise<RuntimeDependencies> {
  if (
    !input.clients?.dynamoDocumentClient ||
    !input.clients.dynamoControlClient ||
    !input.clients.redshiftDataClient ||
    !input.clients.sqsClient
  ) {
    await assertProductionRuntimePreflight(input.env);
  } else {
    validateProductionRuntimeEnv(input.env);
  }
  const config = validateProductionRuntimeEnv(input.env);
  const aws = await resolveAwsRuntime(input, config.awsRegion);
  const users = new DynamoUserRepository({
    client: aws.dynamoDocumentClient,
    tableName: config.authTableName,
    commands: aws.dynamo,
  });
  const sessions = new DynamoSessionRepository({
    client: aws.dynamoDocumentClient,
    tableName: config.authTableName,
    commands: aws.dynamo,
  });
  const auth = createDefaultAuthDependencies({
    env: "production",
    users,
    sessions,
    sessionSecret: input.sessionSecret,
    roleIds: config.roleIds,
    session: {
      absoluteTtlSeconds: 60 * 60 * 8,
      idleTtlSeconds: 60 * 30,
    },
  });
  const executor = new RedshiftDataApiSqlExecutor({
    client: aws.redshiftDataClient,
    commands: aws.redshift,
    config: config.redshift,
  });
  const provider = new SqsGovernanceProvider({
    client: aws.sqsClient,
    commands: aws.sqs,
    exportQueueUrl: config.exportQueueUrl,
    actionEmailQueueUrl: config.actionEmailQueueUrl,
  });
  const journal = new DynamoGovernanceJournalStore({
    client: aws.dynamoDocumentClient,
    tableName: config.governanceTableName,
    commands: aws.dynamo,
  });
  const governanceConfig = new DynamoGovernanceConfigRepository({
    client: aws.dynamoDocumentClient,
    tableName: config.governanceConfigTableName,
    commands: aws.dynamo,
  });
  const governanceRateLimiter = new DynamoGovernanceRateLimiter({
    client: aws.dynamoDocumentClient,
    tableName: config.governanceTableName,
    commands: aws.dynamo,
    maxRequests: config.governanceRateLimit.maxRequests,
    windowSeconds: config.governanceRateLimit.windowSeconds,
  });

  return {
    auth,
    operationalSummaryRepository: new RedshiftOperationalSummaryRepository(
      executor,
    ),
    governanceService: createGovernanceService({
      clock: { now: () => new Date() },
      rolePolicy: auth.rolePolicy,
      config: governanceConfig,
      journal,
      provider,
    }),
    governanceRateLimiter,
    readinessChecks: [
      new DynamoTablesReadyCheck({
        client: aws.dynamoControlClient,
        DescribeTableCommand: aws.dynamoControl.DescribeTableCommand,
        tableNames: [
          config.authTableName,
          config.governanceTableName,
          config.governanceConfigTableName,
        ],
      }),
      new SqsQueuesReadyCheck({
        client: aws.sqsClient,
        commands: aws.sqs,
        queueUrls: [config.exportQueueUrl, config.actionEmailQueueUrl],
      }),
      new RedshiftReadyCheck(executor),
    ],
  };
}

export class DynamoUserRepository implements UserRepository {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      tableName: string;
      commands?: DynamoCommandConstructors;
    },
  ) {}

  async findByUsername(username: string): Promise<UserCredential | null> {
    const canonicalUsername = canonicalizeUsername(username);
    const item = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: authUserKey(canonicalUsername),
      ConsistentRead: true,
    });
    return parseUserCredential((item as { Item?: unknown }).Item);
  }

  async findPrincipalByUserId(userId: string) {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: authPrincipalKey(userId),
      ConsistentRead: true,
    });
    return parsePrincipalRecord((result as { Item?: unknown }).Item, userId);
  }

  async findLoginFailures(
    username: string,
    loginSourceId?: string,
  ): Promise<LoginFailureRecord | null> {
    const canonicalUsername = canonicalizeUsername(username);
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: loginFailureKey(canonicalUsername, loginSourceId),
      ConsistentRead: true,
    });
    return parseLoginFailure((result as { Item?: unknown }).Item);
  }

  async recordLoginFailure(
    username: string,
    failedAt: Date,
    policy: AuthDependencies["loginRateLimit"],
    loginSourceId?: string,
  ): Promise<void> {
    const canonicalUsername = canonicalizeUsername(username);
    const key = loginFailureKey(canonicalUsername, loginSourceId);
    const nowIso = failedAt.toISOString();
    const cutoffIso = new Date(
      failedAt.getTime() - policy.windowSeconds * 1000,
    ).toISOString();
    const lockedUntilIso = new Date(
      failedAt.getTime() + policy.lockoutSeconds * 1000,
    ).toISOString();
    const base = {
      TableName: this.input.tableName,
      Key: key,
      ExpressionAttributeValues: {
        ":username": canonicalUsername,
        ":now": nowIso,
        ":cutoff": cutoffIso,
        ":one": 1,
        ":zero": 0,
        ":preLockCount": policy.maxFailures - 1,
        ":lockedUntil": lockedUntilIso,
      },
    };

    if (
      await this.tryUpdate({
        ...base,
        ConditionExpression:
          "attribute_not_exists(pk) OR firstFailedAt < :cutoff",
        UpdateExpression:
          "SET username = :username, firstFailedAt = :now, failureCount = :one REMOVE lockedUntil",
      })
    ) {
      return;
    }
    const lockUpdate = {
      ...base,
      ConditionExpression:
        "firstFailedAt >= :cutoff AND failureCount >= :preLockCount",
      UpdateExpression:
        "SET username = :username, failureCount = failureCount + :one, lockedUntil = :lockedUntil",
    };
    if (await this.tryUpdate(lockUpdate)) {
      return;
    }
    try {
      await this.clientSend("UpdateCommand", {
        ...base,
        ConditionExpression:
          "firstFailedAt >= :cutoff AND failureCount < :preLockCount",
        UpdateExpression:
          "SET username = :username, failureCount = failureCount + :one",
      });
    } catch (error) {
      if (!isConditionalFailure(error) || !(await this.tryUpdate(lockUpdate))) {
        throw error;
      }
    }
  }

  async clearLoginFailures(
    username: string,
    loginSourceId?: string,
  ): Promise<void> {
    await this.clientSend("DeleteCommand", {
      TableName: this.input.tableName,
      Key: loginFailureKey(canonicalizeUsername(username), loginSourceId),
    });
  }

  private async tryUpdate(input: Record<string, unknown>): Promise<boolean> {
    try {
      await this.clientSend("UpdateCommand", input);
      return true;
    } catch (error) {
      if (isConditionalFailure(error)) {
        return false;
      }
      throw error;
    }
  }

  private async clientSend(
    commandName: keyof DynamoCommandConstructors,
    input: Record<string, unknown>,
  ) {
    const commands = this.input.commands ?? plainDynamoCommands;
    return this.input.client.send(new commands[commandName](input));
  }
}

export function createDynamoAuthUserWriteContract(user: UserCredential): {
  credential: {
    pk: string;
    sk: string;
    username: string;
    passwordHash: string;
    principal: Principal;
  };
  principal: { pk: string; sk: string; principal: Principal };
} {
  const username = canonicalizeUsername(user.username);
  const principal = PrincipalSchema.parse(user.principal);
  return {
    credential: {
      ...authUserKey(username),
      username,
      passwordHash: user.passwordHash,
      principal,
    },
    principal: {
      ...authPrincipalKey(principal.userId),
      principal,
    },
  };
}

export class DynamoSessionRepository implements SessionRepository {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      tableName: string;
      commands?: DynamoCommandConstructors;
      now?: () => Date;
    },
  ) {}

  async create(record: SessionRecord): Promise<void> {
    const parsed = SessionRecordSchema.parse(record);
    const ttl = epochSeconds(parsed.expiresAt);
    await this.clientSend("TransactWriteCommand", {
      TransactItems: [
        {
          Put: {
            TableName: this.input.tableName,
            Item: {
              ...sessionKey(parsed.sessionId),
              entityType: "session",
              ...parsed,
              ttl,
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
        {
          Put: {
            TableName: this.input.tableName,
            Item: {
              ...sessionTokenKey(parsed.tokenHash),
              entityType: "session_token",
              sessionId: parsed.sessionId,
              tokenHash: parsed.tokenHash,
              ttl,
            },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
      ],
    });
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const token = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: sessionTokenKey(tokenHash),
      ConsistentRead: true,
    });
    const sessionId = z
      .object({ sessionId: z.string().min(1) })
      .safeParse((token as { Item?: unknown }).Item);
    if (!sessionId.success) {
      return null;
    }
    const session = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: sessionKey(sessionId.data.sessionId),
      ConsistentRead: true,
    });
    const parsed = SessionRecordSchema.safeParse(
      (session as { Item?: unknown }).Item,
    );
    if (!parsed.success || isSessionInactive(parsed.data, this.now())) {
      return null;
    }
    return parsed.data;
  }

  async updateIdleExpiry(
    sessionId: string,
    idleExpiresAt: Date,
  ): Promise<void> {
    await this.clientSend("UpdateCommand", {
      TableName: this.input.tableName,
      Key: sessionKey(sessionId),
      ConditionExpression:
        "attribute_exists(pk) AND (attribute_not_exists(revokedAt) OR revokedAt = :null) AND expiresAt > :now AND idleExpiresAt > :now",
      UpdateExpression: "SET idleExpiresAt = :idleExpiresAt",
      ExpressionAttributeValues: {
        ":idleExpiresAt": idleExpiresAt.toISOString(),
        ":now": this.now().toISOString(),
        ":null": null,
      },
    });
  }

  async revoke(sessionId: string, revokedAt: Date): Promise<void> {
    try {
      await this.clientSend("UpdateCommand", {
        TableName: this.input.tableName,
        Key: sessionKey(sessionId),
        ConditionExpression:
          "attribute_exists(pk) AND (attribute_not_exists(revokedAt) OR revokedAt = :null)",
        UpdateExpression: "SET revokedAt = :revokedAt",
        ExpressionAttributeValues: {
          ":revokedAt": revokedAt.toISOString(),
          ":null": null,
        },
      });
    } catch (error) {
      if (isConditionalFailure(error)) {
        return;
      }
      throw error;
    }
  }

  private now(): Date {
    return this.input.now?.() ?? new Date();
  }

  private async clientSend(
    commandName: keyof DynamoCommandConstructors,
    input: Record<string, unknown>,
  ) {
    const commands = this.input.commands ?? plainDynamoCommands;
    return this.input.client.send(new commands[commandName](input));
  }
}

export class DynamoGovernanceJournalStore implements GovernanceJournalStore {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      tableName: string;
      commands?: DynamoCommandConstructors;
    },
  ) {}

  async reserveJobWithIntent(
    record: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<GovernanceJobReservation> {
    const existing = await this.findByIdempotency(record);
    if (existing) {
      return existing.requestHash === record.requestHash &&
        existing.actorUserId === record.actorUserId
        ? { status: "existing", job: existing }
        : { status: "conflict" };
    }

    try {
      await this.clientSend("TransactWriteCommand", {
        TransactItems: [
          {
            Put: {
              TableName: this.input.tableName,
              Item: jobItem(record),
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
          {
            Put: {
              TableName: this.input.tableName,
              Item: idempotencyItem(record),
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
          {
            Put: {
              TableName: this.input.tableName,
              Item: auditItem(event),
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
        ],
      });
      return { status: "reserved", job: record };
    } catch (error) {
      if (!isConditionalFailure(error)) {
        throw error;
      }
      const raced = await this.findByIdempotency(record);
      if (!raced) {
        return { status: "conflict" };
      }
      return raced.requestHash === record.requestHash &&
        raced.actorUserId === record.actorUserId
        ? { status: "existing", job: raced }
        : { status: "conflict" };
    }
  }

  async findByJobIdForActor(
    kind: GovernanceJobRecord["kind"],
    jobId: string,
    actorUserId: string,
  ): Promise<GovernanceJobRecord | null> {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: governanceJobKey(kind, jobId),
      ConsistentRead: true,
    });
    const parsed = GovernanceJobRecordSchema.safeParse(
      (result as { Item?: unknown }).Item,
    );
    if (!parsed.success) {
      return null;
    }
    return parsed.data.kind === kind && parsed.data.actorUserId === actorUserId
      ? parsed.data
      : null;
  }

  async persistAcceptedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    await this.recordOutcome(job, event, "accepted");
  }

  async persistProviderFailedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    await this.recordOutcome(job, event, "failed");
  }

  private async recordOutcome(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
    status: GovernanceJobRecord["status"],
  ): Promise<void> {
    await this.clientSend("TransactWriteCommand", {
      TransactItems: [
        {
          Update: {
            TableName: this.input.tableName,
            Key: governanceJobKey(job.kind, job.jobId),
            ConditionExpression:
              "attribute_exists(pk) AND #status = :pending AND #kind = :kind AND actorUserId = :actorUserId AND requestHash = :requestHash AND idempotencyKeyHash = :idempotencyKeyHash",
            UpdateExpression: "SET #status = :status",
            ExpressionAttributeNames: { "#status": "status", "#kind": "kind" },
            ExpressionAttributeValues: {
              ":pending": "pending",
              ":status": status,
              ":kind": job.kind,
              ":actorUserId": job.actorUserId,
              ":requestHash": job.requestHash,
              ":idempotencyKeyHash": job.idempotencyKeyHash,
            },
          },
        },
        {
          Put: {
            TableName: this.input.tableName,
            Item: auditItem(event),
            ConditionExpression: "attribute_not_exists(pk)",
          },
        },
      ],
    });
  }

  private async findByIdempotency(
    record: GovernanceJobRecord,
  ): Promise<GovernanceJobRecord | null> {
    const pointer = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: governanceIdempotencyKey(record.kind, record.idempotencyKeyHash),
      ConsistentRead: true,
    });
    const parsedPointer = z
      .object({
        kind: z.enum(["export", "action_email"]),
        jobId: z.string().min(1),
      })
      .safeParse((pointer as { Item?: unknown }).Item);
    if (!parsedPointer.success) {
      return null;
    }
    const job = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: governanceJobKey(parsedPointer.data.kind, parsedPointer.data.jobId),
      ConsistentRead: true,
    });
    const parsedJob = GovernanceJobRecordSchema.safeParse(
      (job as { Item?: unknown }).Item,
    );
    return parsedJob.success ? parsedJob.data : null;
  }

  private async clientSend(
    commandName: keyof DynamoCommandConstructors,
    input: Record<string, unknown>,
  ) {
    const commands = this.input.commands ?? plainDynamoCommands;
    return this.input.client.send(new commands[commandName](input));
  }
}

export class DynamoGovernanceConfigRepository
  implements GovernanceConfigRepository
{
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      tableName: string;
      commands?: DynamoCommandConstructors;
    },
  ) {}

  async findExportConfig(request: {
    reportId: string;
    scope: GovernedScope;
    requestedAt: string;
  }) {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: configKey("export", request.scope, request.reportId),
      ConsistentRead: true,
    });
    const item = (result as { Item?: unknown }).Item;
    if (item === undefined) {
      return null;
    }
    const parsed = ExportConfigItemSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error("export governance config failed validation");
    }
    if (
      !matchesEffectiveConfig({
        item: parsed.data,
        idKey: "reportId",
        id: request.reportId,
        scope: request.scope,
        requestedAt: request.requestedAt,
      })
    ) {
      return null;
    }
    return {
      reportId: parsed.data.reportId,
      allowedFormats: parsed.data.allowedFormats,
      containsPhi: parsed.data.containsPhi,
      enabled: parsed.data.enabled,
      effectiveFrom: parsed.data.effectiveFrom,
      effectiveUntil: parsed.data.effectiveUntil,
      providerTemplateId: parsed.data.providerTemplateId,
      recipientGroupId: parsed.data.recipientGroupId,
    };
  }

  async findActionEmailConfig(request: {
    actionId: string;
    scope: GovernedScope;
    requestedAt: string;
  }) {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: configKey("action_email", request.scope, request.actionId),
      ConsistentRead: true,
    });
    const item = (result as { Item?: unknown }).Item;
    if (item === undefined) {
      return null;
    }
    const parsed = ActionEmailConfigItemSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error("action email governance config failed validation");
    }
    if (
      !matchesEffectiveConfig({
        item: parsed.data,
        idKey: "actionId",
        id: request.actionId,
        scope: request.scope,
        requestedAt: request.requestedAt,
      })
    ) {
      return null;
    }
    return {
      actionId: parsed.data.actionId,
      containsPatientDetail: parsed.data.containsPatientDetail,
      enabled: parsed.data.enabled,
      effectiveFrom: parsed.data.effectiveFrom,
      effectiveUntil: parsed.data.effectiveUntil,
      providerTemplateId: parsed.data.providerTemplateId,
      recipientGroupId: parsed.data.recipientGroupId,
    };
  }

  private async clientSend(
    commandName: keyof DynamoCommandConstructors,
    input: Record<string, unknown>,
  ) {
    const commands = this.input.commands ?? plainDynamoCommands;
    return this.input.client.send(new commands[commandName](input));
  }
}

export class DynamoGovernanceRateLimiter implements GovernanceRateLimiter {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      tableName: string;
      commands?: DynamoCommandConstructors;
      maxRequests: number;
      windowSeconds: number;
      now?: () => Date;
    },
  ) {}

  async consume(request: Parameters<GovernanceRateLimiter["consume"]>[0]) {
    const parsed = z
      .object({
        principal: z.object({ userId: z.string().min(1) }),
        route: z.enum(["export.create", "action_email.create"]),
      })
      .safeParse(request);
    if (!parsed.success) {
      return false;
    }

    const nowMs = (this.input.now?.() ?? new Date()).getTime();
    if (!Number.isFinite(nowMs)) {
      return false;
    }
    const windowMs = this.input.windowSeconds * 1000;
    const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
    const ttl = Math.floor((windowStartMs + windowMs) / 1000) + 60;
    const key = governanceRateLimitKey(
      parsed.data.principal.userId,
      parsed.data.route,
      windowStartMs,
    );

    try {
      const commands = this.input.commands ?? plainDynamoCommands;
      await this.input.client.send(
        new commands.UpdateCommand({
          TableName: this.input.tableName,
          Key: key,
          ConditionExpression:
            "attribute_not_exists(pk) OR (#count < :maxRequests AND windowStartMs = :windowStartMs)",
          UpdateExpression:
            "SET entityType = :entityType, actorUserId = :actorUserId, route = :route, windowStartMs = :windowStartMs, ttl = :ttl ADD #count :one",
          ExpressionAttributeNames: { "#count": "count" },
          ExpressionAttributeValues: {
            ":entityType": "governance_rate_limit",
            ":actorUserId": parsed.data.principal.userId,
            ":route": parsed.data.route,
            ":windowStartMs": windowStartMs,
            ":ttl": ttl,
            ":one": 1,
            ":maxRequests": this.input.maxRequests,
          },
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
}

export class RedshiftDataApiSqlExecutor implements SqlExecutor {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      commands?: RedshiftDataCommandConstructors;
      config: RedshiftDataApiConfig;
      cancelTimeoutMs?: number;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    },
  ) {}

  async query<T>(
    text: string,
    parameters: readonly SqlParameter[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<readonly T[]> {
    const controller = new AbortController();
    const signal = options?.abortSignal ?? controller.signal;
    const commands = this.input.commands ?? plainRedshiftCommands;
    const statement = parameterizeSql(text, parameters);
    const executeInput = {
      ...redshiftTarget(this.input.config),
      Sql: statement.sql,
      Parameters: statement.parameters,
    } satisfies ExecuteStatementCommandInput;
    throwIfAborted(signal);
    const execute = (await this.input.client.send(
      new commands.ExecuteStatementCommand(executeInput),
      { abortSignal: signal },
    )) as { Id?: string };
    if (!execute.Id) {
      throw new Error("Redshift Data API did not return a statement ID");
    }

    try {
      await this.pollStatement(execute.Id, signal);
      return await this.collectResults<T>(execute.Id, signal);
    } catch (error) {
      controller.abort();
      await this.tryCancel(execute.Id);
      throw error;
    }
  }

  private async pollStatement(id: string, signal: AbortSignal): Promise<void> {
    const commands = this.input.commands ?? plainRedshiftCommands;
    const startedAt = Date.now();
    let delayMs = this.input.config.initialBackoffMs;
    while (Date.now() - startedAt <= this.input.config.pollTimeoutMs) {
      throwIfAborted(signal);
      const description = (await this.input.client.send(
        new commands.DescribeStatementCommand({ Id: id }),
        { abortSignal: signal },
      )) as { Status?: string; Error?: string };
      if (description.Status === "FINISHED") {
        return;
      }
      if (description.Status === "FAILED" || description.Status === "ABORTED") {
        throw new Error("Redshift Data API statement reached terminal error");
      }
      if (
        description.Status !== "SUBMITTED" &&
        description.Status !== "PICKED" &&
        description.Status !== "STARTED"
      ) {
        throw new Error("Redshift Data API statement returned unknown status");
      }
      await (this.input.sleep ?? sleep)(delayMs, signal);
      delayMs = Math.min(delayMs * 2, this.input.config.maxBackoffMs);
    }
    throw new Error("Redshift Data API statement timed out");
  }

  private async collectResults<T>(
    id: string,
    signal: AbortSignal,
  ): Promise<T[]> {
    const commands = this.input.commands ?? plainRedshiftCommands;
    const rows: T[] = [];
    let nextToken: string | undefined;
    do {
      throwIfAborted(signal);
      const page = (await this.input.client.send(
        new commands.GetStatementResultCommand({
          Id: id,
          ...(nextToken ? { NextToken: nextToken } : {}),
        }),
        { abortSignal: signal },
      )) as RedshiftResultPage;
      const columns = (page.ColumnMetadata ?? []).map((column, index) =>
        column.name && column.name.trim() !== ""
          ? column.name
          : `column_${index}`,
      );
      for (const record of page.Records ?? []) {
        rows.push(recordToObject(columns, record) as T);
      }
      nextToken = page.NextToken;
    } while (nextToken);
    return rows;
  }

  private async tryCancel(id: string): Promise<void> {
    const commands = this.input.commands ?? plainRedshiftCommands;
    const timeoutMs = Math.max(
      0,
      this.input.cancelTimeoutMs ?? REDSHIFT_CANCEL_TIMEOUT_MS,
    );
    try {
      await this.input.client.send(
        new commands.CancelStatementCommand({ Id: id }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
    } catch {
      return;
    }
  }
}

export class SqsGovernanceProvider implements GovernanceProvider {
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      commands?: SqsCommandConstructors;
      exportQueueUrl: string;
      actionEmailQueueUrl: string;
    },
  ) {}

  async enqueueExport(
    request: Parameters<GovernanceProvider["enqueueExport"]>[0],
  ) {
    const config = GovernanceQueueConfigSchema.parse(request);
    const parsed = GovernedExportRequestSchema.omit({
      idempotencyKey: true,
    }).parse({
      scope: request.scope,
      reportId: request.reportId,
      format: request.format,
      period: request.period,
      filters: request.filters,
    });
    await this.send(this.input.exportQueueUrl, request.jobId, "export", {
      schemaVersion: 1,
      kind: "export",
      jobId: request.jobId,
      actorUserId: request.actorUserId,
      ...parsed,
      requestedAt: request.requestedAt,
      providerTemplateId: config.providerTemplateId,
      recipientGroupId: config.recipientGroupId,
    });
  }

  async enqueueActionEmail(
    request: Parameters<GovernanceProvider["enqueueActionEmail"]>[0],
  ) {
    const config = GovernanceQueueConfigSchema.parse(request);
    const parsed = GovernedActionEmailRequestSchema.omit({
      idempotencyKey: true,
    }).parse({
      scope: request.scope,
      actionId: request.actionId,
      period: request.period,
      filters: request.filters,
    });
    await this.send(
      this.input.actionEmailQueueUrl,
      request.jobId,
      "action_email",
      {
        schemaVersion: 1,
        kind: "action_email",
        jobId: request.jobId,
        actorUserId: request.actorUserId,
        ...parsed,
        requestedAt: request.requestedAt,
        providerTemplateId: config.providerTemplateId,
        recipientGroupId: config.recipientGroupId,
      },
    );
  }

  private async send(
    queueUrl: string,
    jobId: string,
    kind: "export" | "action_email",
    payload: Record<string, unknown>,
  ) {
    const commands = this.input.commands ?? plainSqsCommands;
    await this.input.client.send(
      new commands.SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(payload),
        MessageGroupId: `${kind}:${sha256((payload.scope as GovernedScope) ?? {})}`,
        MessageDeduplicationId: jobId,
      }),
    );
  }
}

export class DynamoTablesReadyCheck implements ReadinessCheck {
  readonly name = "dynamodb";
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      DescribeTableCommand: CommandCtor;
      tableNames: string[];
    },
  ) {}

  async check(signal?: AbortSignal): Promise<void> {
    for (const tableName of this.input.tableNames) {
      const result = (await this.input.client.send(
        new this.input.DescribeTableCommand({ TableName: tableName }),
        { abortSignal: signal },
      )) as { Table?: { TableStatus?: string } };
      if (result.Table?.TableStatus !== "ACTIVE") {
        throw new Error("DynamoDB table is not active");
      }
    }
  }
}

export class SqsQueuesReadyCheck implements ReadinessCheck {
  readonly name = "sqs";
  constructor(
    private readonly input: {
      client: AwsCommandClient;
      commands?: SqsCommandConstructors;
      queueUrls: string[];
    },
  ) {}

  async check(signal?: AbortSignal): Promise<void> {
    const commands = this.input.commands ?? plainSqsCommands;
    for (const queueUrl of this.input.queueUrls) {
      await this.input.client.send(
        new commands.GetQueueAttributesCommand({
          QueueUrl: queueUrl,
          AttributeNames: ["QueueArn"],
        }),
        { abortSignal: signal },
      );
    }
  }
}

export class RedshiftReadyCheck implements ReadinessCheck {
  readonly name = "redshift";
  constructor(private readonly executor: SqlExecutor) {}
  async check(signal?: AbortSignal): Promise<void> {
    await this.executor.query("select 1 as ready", [], { abortSignal: signal });
  }
}

async function resolveAwsRuntime(
  input: Parameters<typeof createProductionRuntimeDependencies>[0],
  region: string,
) {
  if (
    input.clients?.dynamoDocumentClient &&
    input.clients.dynamoControlClient &&
    input.clients.redshiftDataClient &&
    input.clients.sqsClient
  ) {
    return {
      dynamoDocumentClient: input.clients.dynamoDocumentClient,
      dynamoControlClient: input.clients.dynamoControlClient,
      redshiftDataClient: input.clients.redshiftDataClient,
      sqsClient: input.clients.sqsClient,
      dynamo: input.commands?.dynamo ?? plainDynamoCommands,
      dynamoControl: input.commands?.dynamoControl ?? {
        DescribeTableCommand: PlainCommand,
      },
      redshift: input.commands?.redshift ?? plainRedshiftCommands,
      sqs: input.commands?.sqs ?? plainSqsCommands,
    };
  }

  const dynamicImport = Function("specifier", "return import(specifier)") as (
    specifier: string,
  ) => Promise<Record<string, unknown>>;
  const dynamoClientModule = await dynamicImport("@aws-sdk/client-dynamodb");
  const dynamoLibModule = await dynamicImport("@aws-sdk/lib-dynamodb");
  const redshiftModule = await dynamicImport("@aws-sdk/client-redshift-data");
  const sqsModule = await dynamicImport("@aws-sdk/client-sqs");
  const DynamoDBClient = dynamoClientModule.DynamoDBClient as new (
    input: Record<string, unknown>,
  ) => unknown;
  const DynamoDBDocumentClient = dynamoLibModule.DynamoDBDocumentClient as {
    from(client: unknown): AwsCommandClient;
  };
  const RedshiftDataClient = redshiftModule.RedshiftDataClient as new (
    input: Record<string, unknown>,
  ) => AwsCommandClient;
  const SQSClient = sqsModule.SQSClient as new (
    input: Record<string, unknown>,
  ) => AwsCommandClient;
  const dynamoControlClient = new DynamoDBClient({
    region,
  }) as AwsCommandClient;
  return {
    dynamoDocumentClient: DynamoDBDocumentClient.from(dynamoControlClient),
    dynamoControlClient,
    redshiftDataClient: new RedshiftDataClient({ region }),
    sqsClient: new SQSClient({ region }),
    dynamo: dynamoLibModule as unknown as DynamoCommandConstructors,
    dynamoControl: dynamoClientModule as unknown as {
      DescribeTableCommand: CommandCtor;
    },
    redshift: redshiftModule as unknown as RedshiftDataCommandConstructors,
    sqs: sqsModule as unknown as SqsCommandConstructors,
  };
}

async function assertAwsSdkModulesAvailable(): Promise<void> {
  const dynamicImport = Function("specifier", "return import(specifier)") as (
    specifier: string,
  ) => Promise<unknown>;
  for (const moduleName of [
    "@aws-sdk/client-dynamodb",
    "@aws-sdk/lib-dynamodb",
    "@aws-sdk/client-redshift-data",
    "@aws-sdk/client-sqs",
  ]) {
    await dynamicImport(moduleName);
  }
}

function checkedIdentifier(label: string, pattern: RegExp) {
  return z
    .string()
    .trim()
    .min(1)
    .refine((value) => !placeholderPattern.test(value), {
      message: `${label} must not be a placeholder`,
    })
    .refine((value) => pattern.test(value), {
      message: `${label} is malformed`,
    });
}

function checkedOptionalIdentifier(label: string, pattern: RegExp) {
  return z
    .string()
    .optional()
    .transform((value) => (value?.trim() === "" ? undefined : value?.trim()))
    .pipe(checkedIdentifier(label, pattern).optional());
}

function checkedUrl(label: string) {
  return z
    .string()
    .trim()
    .min(1)
    .url()
    .refine((value) => value.startsWith("https://sqs."), {
      message: `${label} must be an SQS HTTPS queue URL`,
    })
    .refine((value) => value.endsWith(".fifo"), {
      message: `${label} must point to a FIFO queue`,
    })
    .refine((value) => !placeholderPattern.test(value), {
      message: `${label} must not be a placeholder`,
    });
}

function assertConfiguredQueueUrl(
  value: string,
  label: string,
  region: string,
  accountId: string,
  ctx: z.RefinementCtx,
): void {
  const url = new URL(value);
  const queuePath = url.pathname.split("/").filter(Boolean);
  if (
    url.protocol !== "https:" ||
    url.hostname !== `sqs.${region}.amazonaws.com` ||
    queuePath[0] !== accountId ||
    queuePath.length !== 2 ||
    !queuePath[1]?.endsWith(".fifo")
  ) {
    ctx.addIssue({
      code: "custom",
      path: [label],
      message: `${label} must be an SQS FIFO URL in the configured account and region`,
    });
  }
}

function arnMatchesRegionAndAccount(
  arn: string,
  region: string,
  accountId: string,
): boolean {
  const parts = arn.split(":");
  return parts[3] === region && parts[4] === accountId;
}

function checkedOptionalArn(label: string, service: string) {
  return z
    .string()
    .optional()
    .transform((value) => (value?.trim() === "" ? undefined : value?.trim()))
    .pipe(
      z
        .string()
        .regex(
          new RegExp(
            `^arn:aws:${service}:[a-z]{2}-[a-z]+-[0-9]:[0-9]{12}:secret:.+-[A-Za-z0-9]{6}$`,
          ),
          `${label} is malformed`,
        )
        .refine(
          (value) => !placeholderPattern.test(value.split(":").at(-1) ?? ""),
          {
            message: `${label} must not be a placeholder`,
          },
        )
        .optional(),
    );
}

function canonicalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function authUserKey(username: string) {
  return { pk: `USER#USERNAME#${username}`, sk: "CREDENTIAL" };
}

function authPrincipalKey(userId: string) {
  return { pk: `USER#ID#${userId}`, sk: "PRINCIPAL" };
}

function loginFailureKey(username: string, loginSourceId?: string) {
  return {
    pk: loginSourceId
      ? `LOGIN_FAILURE#${username}#SOURCE#${loginSourceId}`
      : `LOGIN_FAILURE#${username}`,
    sk: "STATE",
  };
}

function sessionKey(sessionId: string) {
  return { pk: `SESSION#${sessionId}`, sk: "STATE" };
}

function sessionTokenKey(tokenHash: string) {
  return { pk: `SESSION_TOKEN#${tokenHash}`, sk: "LOOKUP" };
}

function parseUserCredential(item: unknown): UserCredential | null {
  const parsed = z
    .object({
      username: z.string().min(1),
      passwordHash: z.string().min(1),
      principal: PrincipalSchema,
    })
    .safeParse(item);
  return parsed.success ? parsed.data : null;
}

function parsePrincipalRecord(
  item: unknown,
  expectedUserId: string,
): Principal | null {
  const parsed = z
    .object({
      principal: PrincipalSchema,
    })
    .safeParse(item);
  if (!parsed.success || parsed.data.principal.userId !== expectedUserId) {
    return null;
  }
  return parsed.data.principal;
}

function parseLoginFailure(item: unknown): LoginFailureRecord | null {
  if (item === undefined) {
    return null;
  }
  const parsed = z
    .object({
      username: z.string().min(1),
      failureCount: z.number().int().nonnegative(),
      firstFailedAt: z.string().datetime(),
      lockedUntil: z.string().datetime().nullable().optional(),
    })
    .safeParse(item);
  if (!parsed.success) {
    throw new Error("login failure record failed validation");
  }
  return {
    username: parsed.data.username,
    failureCount: parsed.data.failureCount,
    firstFailedAt: new Date(parsed.data.firstFailedAt),
    lockedUntil: parsed.data.lockedUntil
      ? new Date(parsed.data.lockedUntil)
      : null,
  };
}

function epochSeconds(isoDate: string): number {
  return Math.floor(new Date(isoDate).getTime() / 1_000);
}

function isSessionInactive(session: SessionRecord, now: Date): boolean {
  return (
    session.revokedAt !== null ||
    new Date(session.expiresAt).getTime() <= now.getTime() ||
    new Date(session.idleExpiresAt).getTime() <= now.getTime()
  );
}

function isConditionalFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    String(error.name).includes("Conditional")
  );
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error("operation aborted");
}

const ScopeSchema = z.object({
  orgId: z.string().min(1),
  clusterId: z.string().min(1),
  unitId: z.string().min(1),
});

const GovernanceJobRecordSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("export"),
      jobId: z.string().min(1),
      idempotencyKeyHash: z.string().min(1),
      requestHash: z.string().min(1),
      status: z.enum(["pending", "accepted", "running", "succeeded", "failed"]),
      actorUserId: z.string().min(1),
      scope: ScopeSchema,
      reportId: z.string().min(1),
      format: z.enum(["xlsx", "csv", "pdf"]),
      requestedAt: z.string().datetime(),
      containsPhi: z.boolean(),
    })
    .passthrough(),
  z
    .object({
      kind: z.literal("action_email"),
      jobId: z.string().min(1),
      idempotencyKeyHash: z.string().min(1),
      requestHash: z.string().min(1),
      status: z.enum(["pending", "accepted", "running", "succeeded", "failed"]),
      actorUserId: z.string().min(1),
      scope: ScopeSchema,
      actionId: z.string().min(1),
      requestedAt: z.string().datetime(),
      containsPatientDetail: z.boolean(),
    })
    .passthrough(),
]);

const ExportConfigItemSchema = z
  .object({
    reportId: z.string().min(1),
    allowedFormats: z.array(z.enum(["xlsx", "csv", "pdf"])).min(1),
    containsPhi: z.boolean(),
    enabled: z.boolean(),
    effectiveFrom: z.string().datetime(),
    effectiveUntil: z.string().datetime().nullable(),
    providerTemplateId: GovernanceIdSchema,
    recipientGroupId: GovernanceIdSchema,
    scopeKey: z.string().min(1),
  })
  .passthrough();

const ActionEmailConfigItemSchema = z
  .object({
    actionId: z.string().min(1),
    containsPatientDetail: z.boolean(),
    enabled: z.boolean(),
    effectiveFrom: z.string().datetime(),
    effectiveUntil: z.string().datetime().nullable(),
    providerTemplateId: GovernanceIdSchema,
    recipientGroupId: GovernanceIdSchema,
    scopeKey: z.string().min(1),
  })
  .passthrough();

const GovernanceQueueConfigSchema = z.object({
  providerTemplateId: GovernanceIdSchema,
  recipientGroupId: GovernanceIdSchema,
});

function governanceJobKey(kind: GovernanceJobRecord["kind"], jobId: string) {
  return { pk: `GOV#JOB#${kind}#${jobId}`, sk: "JOB" };
}

function governanceIdempotencyKey(
  kind: GovernanceJobRecord["kind"],
  idempotencyKeyHash: string,
) {
  return { pk: `GOV#IDEMPOTENCY#${kind}#${idempotencyKeyHash}`, sk: "POINTER" };
}

function governanceAuditKey(event: GovernanceAuditEvent) {
  return { pk: `GOV#AUDIT#${event.jobId}`, sk: `EVENT#${event.eventId}` };
}

function jobItem(record: GovernanceJobRecord) {
  return {
    ...governanceJobKey(record.kind, record.jobId),
    entityType: "governance_job",
    ...record,
    gsi1pk: `ACTOR#${record.actorUserId}#${record.kind}`,
    gsi1sk: `JOB#${record.jobId}`,
  };
}

function idempotencyItem(record: GovernanceJobRecord) {
  return {
    ...governanceIdempotencyKey(record.kind, record.idempotencyKeyHash),
    entityType: "governance_idempotency",
    kind: record.kind,
    jobId: record.jobId,
    actorUserId: record.actorUserId,
    requestHash: record.requestHash,
  };
}

function auditItem(event: GovernanceAuditEvent) {
  return {
    ...governanceAuditKey(event),
    entityType: "governance_audit",
    ...event,
  };
}

function configKey(
  kind: "export" | "action_email",
  scope: GovernedScope,
  id: string,
) {
  return {
    pk: `CONFIG#${kind.toUpperCase()}#${scopeKey(scope)}#${id}`,
    sk: "APPROVED",
  };
}

function scopeKey(scope: GovernedScope): string {
  return `ORG#${scope.orgId}#CLUSTER#${scope.clusterId}#UNIT#${scope.unitId}`;
}

function governanceRateLimitKey(
  actorUserId: string,
  route: "export.create" | "action_email.create",
  windowStartMs: number,
) {
  return {
    pk: `GOV#RATE#${actorUserId}#${route}`,
    sk: `WINDOW#${windowStartMs}`,
  };
}

function matchesEffectiveConfig<
  TItem extends {
    scopeKey: string;
    enabled: boolean;
    effectiveFrom: string;
    effectiveUntil: string | null;
  },
>(input: {
  item: TItem;
  idKey: keyof TItem;
  id: string;
  scope: GovernedScope;
  requestedAt: string;
}): boolean {
  const requestedAt = parseStrictInstant(input.requestedAt);
  const effectiveFrom = parseStrictInstant(input.item.effectiveFrom);
  const effectiveUntil =
    input.item.effectiveUntil === null
      ? null
      : parseStrictInstant(input.item.effectiveUntil);
  if (!requestedAt || !effectiveFrom || effectiveUntil === false) {
    return false;
  }
  return (
    input.item.enabled &&
    input.item.scopeKey === scopeKey(input.scope) &&
    input.item[input.idKey] === input.id &&
    effectiveFrom.getTime() <= requestedAt.getTime() &&
    (effectiveUntil === null ||
      requestedAt.getTime() < effectiveUntil.getTime())
  );
}

function parseStrictInstant(value: string): Date | false {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) {
    return false;
  }
  return date;
}

function parameterizeSql(text: string, parameters: readonly SqlParameter[]) {
  const used = new Set<number>();
  const sql = rewriteSqlPlaceholders(text, used);
  const expected = new Set(parameters.map((_value, index) => index + 1));
  const hasMismatch =
    used.size !== expected.size ||
    [...used].some((index) => !expected.has(index));
  if (hasMismatch) {
    throw new Error("SQL parameter placeholders do not match parameters");
  }
  return {
    sql,
    parameters: parameters.map((value, index) => ({
      name: `p${index + 1}`,
      value: redshiftParameterValue(value),
    })),
  };
}

function rewriteSqlPlaceholders(text: string, used: Set<number>): string {
  let output = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];

    if (char === "'") {
      const end = consumeSingleQuoted(text, index);
      output += text.slice(index, end);
      index = end;
      continue;
    }
    if (char === '"') {
      const end = consumeDoubleQuoted(text, index);
      output += text.slice(index, end);
      index = end;
      continue;
    }
    if (char === "-" && next === "-") {
      const end = consumeLineComment(text, index);
      output += text.slice(index, end);
      index = end;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) {
        throw new Error("SQL contains an unterminated block comment");
      }
      output += text.slice(index, end + 2);
      index = end + 2;
      continue;
    }
    if (char === "$") {
      if (next && /[0-9]/.test(next)) {
        const match = /^\$([0-9]+)/.exec(text.slice(index));
        if (!match) {
          throw new Error("SQL contains an invalid placeholder token");
        }
        const token = match[1];
        const after = text[index + match[0].length] ?? "";
        if (token.startsWith("0") || /[A-Za-z0-9_$]/.test(after)) {
          throw new Error("SQL contains an invalid placeholder token");
        }
        const placeholderIndex = Number.parseInt(token, 10);
        if (placeholderIndex < 1) {
          throw new Error("SQL parameter indexes start at one");
        }
        used.add(placeholderIndex);
        output += `:p${placeholderIndex}`;
        index += match[0].length;
        continue;
      }

      const delimiter = dollarQuoteDelimiter(text, index);
      if (!delimiter) {
        throw new Error("SQL contains an invalid dollar token");
      }
      const end = text.indexOf(delimiter, index + delimiter.length);
      if (end === -1) {
        throw new Error("SQL contains an unterminated dollar-quoted string");
      }
      output += text.slice(index, end + delimiter.length);
      index = end + delimiter.length;
      continue;
    }

    output += char;
    index += 1;
  }
  return output;
}

function consumeSingleQuoted(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === "'") {
      if (text[index + 1] === "'") {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  throw new Error("SQL contains an unterminated single-quoted string");
}

function consumeDoubleQuoted(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '"') {
      if (text[index + 1] === '"') {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  throw new Error("SQL contains an unterminated double-quoted identifier");
}

function consumeLineComment(text: string, start: number): number {
  const newline = text.indexOf("\n", start + 2);
  return newline === -1 ? text.length : newline;
}

function dollarQuoteDelimiter(text: string, start: number): string | null {
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(start));
  return match ? match[0] : null;
}

function redshiftTarget(config: RedshiftDataApiConfig) {
  return {
    Database: config.database,
    SecretArn: config.secretArn,
    ...(config.serverlessWorkgroupName
      ? { WorkgroupName: config.serverlessWorkgroupName }
      : {}),
    ...(config.clusterIdentifier
      ? { ClusterIdentifier: config.clusterIdentifier }
      : {}),
  };
}

function redshiftParameterValue(value: SqlParameter) {
  if (value === null) {
    throw new Error(
      "null SQL parameters are not supported by Redshift Data API binds",
    );
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("SQL parameters must be finite numbers");
    }
    return value.toString();
  }
  if (typeof value === "boolean") {
    return value.toString();
  }
  return value;
}

type RedshiftResultPage = {
  ColumnMetadata?: Array<{ name?: string }>;
  Records?: RedshiftField[][];
  NextToken?: string;
};

type RedshiftField = {
  isNull?: boolean;
  stringValue?: string;
  longValue?: number;
  doubleValue?: number;
  booleanValue?: boolean;
  blobValue?: Uint8Array;
};

function recordToObject(columns: string[], record: RedshiftField[]) {
  return Object.fromEntries(
    columns.map((column, index) => [column, fieldValue(record[index] ?? {})]),
  );
}

function fieldValue(field: RedshiftField) {
  if (field.isNull) {
    return null;
  }
  if ("stringValue" in field) {
    return field.stringValue;
  }
  if ("longValue" in field) {
    return field.longValue;
  }
  if ("doubleValue" in field) {
    return field.doubleValue;
  }
  if ("booleanValue" in field) {
    return field.booleanValue;
  }
  if ("blobValue" in field) {
    return field.blobValue;
  }
  return null;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  throwIfAborted(signal);
  const abortSignal = signal;
  return new Promise((resolve, reject) => {
    function onAbort() {
      clearTimeout(timeout);
      abortSignal.removeEventListener("abort", onAbort);
      reject(
        abortSignal.reason instanceof Error
          ? abortSignal.reason
          : new Error("operation aborted"),
      );
    }
    const timeout = setTimeout(() => {
      abortSignal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal.addEventListener("abort", onAbort, { once: true });
  });
}
