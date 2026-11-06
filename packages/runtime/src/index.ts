import { createHash } from "node:crypto";
export {
  invocationDeadline,
  requestWork,
  checkRequest,
  requestSignal,
  requestWait,
  withRequestWork,
  RequestDeadlineError,
} from "./request-work.js";
export {
  NONCLINICAL_SCOPE,
  NONCLINICAL_TABLES,
  REST_NONCLINICAL_TABLES,
  validateNonclinicalRuntimeEnv,
  validateNonclinicalApiEnv,
  assertNonclinicalPrincipal,
  createNonclinicalRuntimeDependencies,
  NonclinicalDynamoReadyCheck,
} from "./nonclinical-runtime.js";
export {
  createFirstActivation,
  issueFirstActivation,
} from "./nonclinical-activation.js";
export type {
  NonclinicalRuntimeDependencies,
  NonclinicalRuntimeClients,
  NonclinicalRuntimeCommands,
  NonclinicalApiConfig,
} from "./nonclinical-runtime.js";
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
  SERVICE_WINDOW_PROVISIONAL_MAX_DAYS,
  ConversionSavedViewSchema,
  ConversionRecipientSavedViewCursorSchema,
  type ConversionSavedView,
  OppServiceListValueSchema,
  PrincipalSchema,
  SessionRecordSchema,
  type GovernedScope,
  GovernedScopeSchema,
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
  serviceWindowRepository: DynamoGovernanceConfigRepository;
  petCapabilityRepository: DynamoGovernanceConfigRepository;
  oppServiceListRepository: DynamoGovernanceConfigRepository;
  conversionSavedViewRepository: DynamoGovernanceConfigRepository;
  operationalSummaryRepository: RedshiftOperationalSummaryRepository;
  governanceService: ReturnType<typeof createGovernanceService>;
  governanceRateLimiter: GovernanceRateLimiter;
  readinessChecks: ReadinessCheck[];
};

export type GovernanceRateLimiter = {
  consume(request: {
    principal: { userId: string };
    route:
      | "export.create"
      | "action_email.create"
      | "service_window.update"
      | "pet_capability.update"
      | "conversion_view.create"
      | "conversion_view.update"
      | "conversion_view.shares.update";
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
  if (
    env.ASTER_RUNTIME_PROFILE !== undefined &&
    env.ASTER_RUNTIME_PROFILE !== "clinical"
  ) {
    throw new Error("Invalid clinical runtime profile");
  }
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
    serviceWindowRepository: governanceConfig,
    petCapabilityRepository: governanceConfig,
    oppServiceListRepository: governanceConfig,
    conversionSavedViewRepository: governanceConfig,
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
    // DynamoDB rejects any request carrying a value its expressions do not use.
    const base = { TableName: this.input.tableName, Key: key };
    const counted = {
      ":username": canonicalUsername,
      ":cutoff": cutoffIso,
      ":one": 1,
    };
    const preLock = { ...counted, ":preLockCount": policy.maxFailures - 1 };

    if (
      await this.tryUpdate({
        ...base,
        ConditionExpression:
          "attribute_not_exists(pk) OR firstFailedAt < :cutoff",
        UpdateExpression:
          "SET username = :username, firstFailedAt = :now, failureCount = :one REMOVE lockedUntil",
        ExpressionAttributeValues: { ...counted, ":now": nowIso },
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
      ExpressionAttributeValues: {
        ...preLock,
        ":lockedUntil": lockedUntilIso,
      },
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
        ExpressionAttributeValues: preLock,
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

  async createConversionSavedView(input: ConversionSavedView) {
    const view = ConversionSavedViewSchema.parse(input);
    if (view.version !== 1)
      throw new Error("Conversion view failed validation");
    const key = conversionViewKey(view.scope, view.ownerUserId, view.id);
    try {
      await this.clientSend("PutCommand", {
        TableName: this.input.tableName,
        Item: {
          ...key,
          entityType: "conversion_saved_view",
          scopeKey: scopeKey(view.scope),
          ...view,
        },
        ConditionExpression: "attribute_not_exists(pk)",
      });
      return view;
    } catch (error) {
      if (isConditionalFailure(error))
        return { status: "conditional_failed" as const };
      throw error;
    }
  }

  async findConversionSavedView(request: {
    scope: GovernedScope;
    ownerUserId: string;
    id: string;
  }) {
    const scope = GovernedScopeSchema.parse(request.scope);
    const id = z.uuid().parse(request.id);
    const ownerUserId = z
      .string()
      .min(1)
      .refine((id) => id === id.trim())
      .parse(request.ownerUserId);
    const key = conversionViewKey(scope, ownerUserId, id);
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: key,
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion view failed validation");
    if (!Object.prototype.hasOwnProperty.call(result, "Item")) return null;
    return validatedConversionView(
      (result as { Item: unknown }).Item,
      scope,
      ownerUserId,
      id,
    );
  }

  async findConversionSavedViewShares(request: {
    scope: GovernedScope;
    ownerUserId: string;
    id: string;
  }) {
    const scope = GovernedScopeSchema.parse(request.scope);
    const ownerUserId = ConversionViewOwnerSchema.parse(request.ownerUserId);
    const id = z.uuid().parse(request.id);
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: conversionViewKey(scope, ownerUserId, id),
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion view failed validation");
    if (!Object.prototype.hasOwnProperty.call(result, "Item")) return null;
    const item = ConversionViewItemSchema.parse(
      (result as { Item: unknown }).Item,
    );
    const view = validatedConversionView(item, scope, ownerUserId, id);
    if (item.sharedWithUserIds?.includes(ownerUserId))
      throw new Error("Conversion view ACL failed validation");
    return {
      id: view.id,
      scope: view.scope,
      ownerUserId: view.ownerUserId,
      version: view.version,
      updatedAt: view.updatedAt,
      sharedWithUserIds: item.sharedWithUserIds ?? [],
    };
  }

  async listConversionSavedViews(request: {
    scope: GovernedScope;
    ownerUserId: string;
    cursor?: string;
  }) {
    const scope = GovernedScopeSchema.parse(request.scope);
    const ownerUserId = z
      .string()
      .min(1)
      .refine((id) => id === id.trim())
      .parse(request.ownerUserId);
    const cursor =
      request.cursor === undefined ? undefined : z.uuid().parse(request.cursor);
    const pk = conversionViewKey(scope, ownerUserId, "").pk;
    const prefix = `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#`;
    const result = await this.clientSend("QueryCommand", {
      TableName: this.input.tableName,
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
      ExpressionAttributeValues: { ":pk": pk, ":prefix": prefix },
      ConsistentRead: true,
      Limit: 20,
      ...(cursor
        ? { ExclusiveStartKey: { pk, sk: `${prefix}${cursor}` } }
        : {}),
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion view page failed validation");
    const page = result as { Items?: unknown; LastEvaluatedKey?: unknown };
    const items = Object.prototype.hasOwnProperty.call(page, "Items")
      ? page.Items
      : [];
    if (!Array.isArray(items) || items.length > 20)
      throw new Error("Conversion view page failed validation");
    const views = items.map((item) =>
      validatedConversionView(item, scope, ownerUserId),
    );
    let nextCursor: string | null = null;
    if (page.LastEvaluatedKey !== undefined) {
      const last = z
        .object({ pk: z.literal(pk), sk: z.string().startsWith(prefix) })
        .strict()
        .parse(page.LastEvaluatedKey);
      nextCursor = z.uuid().parse(last.sk.slice(prefix.length));
      if (
        items.length === 0 ||
        (items[items.length - 1] as { sk?: string }).sk !== last.sk
      )
        throw new Error("Conversion view cursor failed validation");
    }
    return {
      views,
      nextCursor,
    };
  }

  async findConversionRecipientSavedView(request: {
    scope: GovernedScope;
    recipientUserId: string;
    ownerUserId: string;
    id: string;
  }): Promise<ConversionSavedView | null> {
    const scope = GovernedScopeSchema.parse(request.scope);
    const recipientUserId = ConversionViewOwnerSchema.max(128).parse(
      request.recipientUserId,
    );
    const ownerUserId = ConversionViewOwnerSchema.parse(request.ownerUserId);
    const id = z.uuid().parse(request.id);
    const key = conversionRecipientPointerKey(
      scope,
      recipientUserId,
      ownerUserId,
      id,
    );
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: key,
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion recipient pointer failed validation");
    if (!Object.prototype.hasOwnProperty.call(result, "Item")) return null;
    validatedConversionRecipientPointer(
      (result as { Item: unknown }).Item,
      scope,
      recipientUserId,
      ownerUserId,
      id,
    );
    return this.readConversionRecipientCanonical(
      scope,
      recipientUserId,
      ownerUserId,
      id,
    );
  }

  async listConversionRecipientSavedViews(request: {
    scope: GovernedScope;
    recipientUserId: string;
    cursor?: string;
  }): Promise<{ views: ConversionSavedView[]; nextCursor: string | null }> {
    const scope = GovernedScopeSchema.parse(request.scope);
    const recipientUserId = ConversionViewOwnerSchema.max(128).parse(
      request.recipientUserId,
    );
    const pk = conversionViewKey(scope, "", "").pk;
    const prefix = `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#`;
    let startKey: { pk: string; sk: string } | undefined;
    if (request.cursor !== undefined) {
      const cursor = ConversionRecipientSavedViewCursorSchema.parse(
        request.cursor,
      );
      const sk = Buffer.from(cursor, "base64url").toString("utf8");
      if (Buffer.from(sk).toString("base64url") !== cursor)
        throw new Error("Conversion recipient cursor failed validation");
      parseConversionRecipientSortKey(sk, prefix);
      startKey = { pk, sk };
    }
    const result = await this.clientSend("QueryCommand", {
      TableName: this.input.tableName,
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
      ExpressionAttributeValues: { ":pk": pk, ":prefix": prefix },
      ConsistentRead: true,
      Limit: 20,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion recipient page failed validation");
    const page = result as { Items?: unknown; LastEvaluatedKey?: unknown };
    const items = Object.prototype.hasOwnProperty.call(page, "Items")
      ? page.Items
      : [];
    if (!Array.isArray(items) || items.length > 20)
      throw new Error("Conversion recipient page failed validation");
    const pointers = items.map((item) =>
      validatedConversionRecipientPointer(item, scope, recipientUserId),
    );
    let nextCursor: string | null = null;
    if (page.LastEvaluatedKey !== undefined) {
      const last = z
        .object({ pk: z.literal(pk), sk: z.string() })
        .strict()
        .safeParse(page.LastEvaluatedKey);
      if (
        !last.success ||
        !items.length ||
        last.data.sk !== pointers[pointers.length - 1]!.sk
      )
        throw new Error("Conversion recipient cursor failed validation");
      nextCursor = Buffer.from(last.data.sk).toString("base64url");
      ConversionRecipientSavedViewCursorSchema.parse(nextCursor);
    }
    const views: ConversionSavedView[] = [];
    for (const pointer of pointers) {
      const view = await this.readConversionRecipientCanonical(
        scope,
        recipientUserId,
        pointer.ownerUserId,
        pointer.id,
      );
      if (view) views.push(view);
    }
    return { views, nextCursor };
  }

  private async readConversionRecipientCanonical(
    scope: GovernedScope,
    recipientUserId: string,
    ownerUserId: string,
    id: string,
  ): Promise<ConversionSavedView | null> {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: conversionViewKey(scope, ownerUserId, id),
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Conversion view failed validation");
    if (!Object.prototype.hasOwnProperty.call(result, "Item")) return null;
    const item = (result as { Item: unknown }).Item;
    const view = validatedConversionView(item, scope, ownerUserId, id);
    const acl = ConversionViewItemSchema.parse(item).sharedWithUserIds;
    if (acl?.includes(ownerUserId))
      throw new Error("Conversion view ACL failed validation");
    return acl?.includes(recipientUserId) ? view : null;
  }

  async updateConversionSavedViewShares(request: {
    scope: GovernedScope;
    ownerUserId: string;
    id: string;
    sharedWithUserIds: string[];
    expectedVersion: number;
    updatedAt: string;
  }) {
    const parsed = z
      .object({
        scope: GovernedScopeSchema,
        ownerUserId: ConversionViewOwnerSchema,
        id: z.uuid(),
        sharedWithUserIds: ConversionViewAclSchema,
        expectedVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER - 1),
        updatedAt: z
          .string()
          .datetime()
          .refine((value) => !!parseStrictInstant(value)),
      })
      .strict()
      .parse(request);
    if (parsed.sharedWithUserIds.includes(parsed.ownerUserId))
      throw new Error("Conversion view shares failed validation");
    const key = conversionViewKey(parsed.scope, parsed.ownerUserId, parsed.id);
    const response = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: key,
      ConsistentRead: true,
    });
    if (!response || typeof response !== "object" || Array.isArray(response))
      throw new Error("Conversion view failed validation");
    if (!Object.prototype.hasOwnProperty.call(response, "Item"))
      return { status: "not_found" as const };
    const stored = ConversionViewItemSchema.parse(
      (response as { Item: unknown }).Item,
    );
    validatedConversionView(
      stored,
      parsed.scope,
      parsed.ownerUserId,
      parsed.id,
    );
    if (stored.sharedWithUserIds?.includes(parsed.ownerUserId))
      throw new Error("Conversion view shares failed validation");
    if (stored.version !== parsed.expectedVersion)
      return { status: "conditional_failed" as const };
    const previous = stored.sharedWithUserIds ?? [];
    const current = parsed.sharedWithUserIds;
    const pointerKey = (recipient: string) =>
      conversionRecipientPointerKey(
        parsed.scope,
        recipient,
        parsed.ownerUserId,
        parsed.id,
      );
    const transactions: Record<string, unknown>[] = [
      {
        Put: {
          TableName: this.input.tableName,
          Item: {
            ...stored,
            sharedWithUserIds: current,
            version: parsed.expectedVersion + 1,
            updatedAt: parsed.updatedAt,
          },
          ConditionExpression:
            "#version = :expectedVersion AND #owner = :owner AND #scopeKey = :scopeKey AND #entityType = :entityType",
          ExpressionAttributeNames: {
            "#version": "version",
            "#owner": "ownerUserId",
            "#scopeKey": "scopeKey",
            "#entityType": "entityType",
          },
          ExpressionAttributeValues: {
            ":expectedVersion": parsed.expectedVersion,
            ":owner": parsed.ownerUserId,
            ":scopeKey": scopeKey(parsed.scope),
            ":entityType": "conversion_saved_view",
          },
        },
      },
    ];
    for (const recipient of current.filter((id) => !previous.includes(id))) {
      transactions.push({
        Put: {
          TableName: this.input.tableName,
          Item: {
            ...pointerKey(recipient),
            entityType: "conversion_saved_view_share",
            id: parsed.id,
            scope: parsed.scope,
            ownerUserId: parsed.ownerUserId,
            recipientUserId: recipient,
          },
          ConditionExpression: "attribute_not_exists(pk)",
        },
      });
    }
    for (const recipient of previous.filter((id) => !current.includes(id))) {
      transactions.push({
        Delete: {
          TableName: this.input.tableName,
          Key: pointerKey(recipient),
          ConditionExpression: "attribute_exists(pk)",
        },
      });
    }
    if (transactions.length > 41)
      throw new Error("Conversion view transaction exceeds limit");
    try {
      await this.clientSend("TransactWriteCommand", {
        TransactItems: transactions,
      });
    } catch (error) {
      const canceled = error as {
        name?: string;
        CancellationReasons?: Array<{ Code?: string }>;
      };
      if (
        canceled?.name === "TransactionCanceledException" &&
        Array.isArray(canceled.CancellationReasons) &&
        canceled.CancellationReasons.length === transactions.length &&
        canceled.CancellationReasons[0]?.Code === "ConditionalCheckFailed" &&
        canceled.CancellationReasons.slice(1).every(
          (reason) => reason?.Code === "None",
        )
      )
        return { status: "conditional_failed" as const };
      throw error;
    }
    return {
      id: parsed.id,
      scope: parsed.scope,
      ownerUserId: parsed.ownerUserId,
      version: parsed.expectedVersion + 1,
      updatedAt: parsed.updatedAt,
      sharedWithUserIds: current,
    };
  }

  async updateConversionSavedView(request: {
    view: ConversionSavedView;
    expectedVersion: number;
  }) {
    const view = ConversionSavedViewSchema.parse(request.view);
    const expectedVersion = z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER - 1)
      .parse(request.expectedVersion);
    if (view.version !== expectedVersion + 1)
      throw new Error("Conversion view version failed validation");
    try {
      await this.clientSend("UpdateCommand", {
        TableName: this.input.tableName,
        Key: conversionViewKey(view.scope, view.ownerUserId, view.id),
        ConditionExpression:
          "#version = :expectedVersion AND #owner = :owner AND #scopeKey = :scopeKey AND #entityType = :entityType",
        UpdateExpression:
          "SET #name = :name, #config = :config, #version = :version, #updatedAt = :updatedAt",
        ExpressionAttributeNames: {
          "#version": "version",
          "#owner": "ownerUserId",
          "#scopeKey": "scopeKey",
          "#entityType": "entityType",
          "#name": "name",
          "#config": "config",
          "#updatedAt": "updatedAt",
        },
        ExpressionAttributeValues: {
          ":expectedVersion": expectedVersion,
          ":owner": view.ownerUserId,
          ":scopeKey": scopeKey(view.scope),
          ":entityType": "conversion_saved_view",
          ":name": view.name,
          ":config": view.config,
          ":version": view.version,
          ":updatedAt": view.updatedAt,
        },
      });
      return view;
    } catch (error) {
      if (isConditionalFailure(error))
        return { status: "conditional_failed" as const };
      throw error;
    }
  }

  async saveServiceWindowConfig(request: {
    scope: GovernedScope;
    days: number;
    expectedVersion: number;
    actorUserId: string;
    approvedAt: string;
    restoredFromVersion?: number;
  }) {
    const parsed = z
      .object({
        scope: z
          .object({
            orgId: GovernanceIdSchema,
            clusterId: GovernanceIdSchema,
            unitId: GovernanceIdSchema,
          })
          .strict(),
        days: z
          .number()
          .int()
          .positive()
          .max(
            SERVICE_WINDOW_PROVISIONAL_MAX_DAYS,
            "provisional service window maximum is 30 days",
          ),
        expectedVersion: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER - 1),
        actorUserId: GovernanceIdSchema,
        approvedAt: z.string().datetime(),
        restoredFromVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
      })
      .strict()
      .parse(request);
    if (!parseStrictInstant(parsed.approvedAt)) {
      throw new Error("invalid service window approval timestamp");
    }
    if (parsed.restoredFromVersion !== undefined) {
      if (parsed.restoredFromVersion >= parsed.expectedVersion)
        return { status: "conflict" as const };
      const prior = await this.listServiceWindowAudit({
        scope: parsed.scope,
        beforeVersion: parsed.restoredFromVersion + 1,
      });
      if (
        prior.entries[0]?.version !== parsed.restoredFromVersion ||
        prior.entries[0]?.days !== parsed.days
      )
        return { status: "conflict" as const };
    }
    const scopeId = scopeKey(parsed.scope);
    const version = parsed.expectedVersion + 1;
    const value = {
      days: parsed.days,
      version,
      source: "configured" as const,
      approvedByUserId: parsed.actorUserId,
      approvedAt: parsed.approvedAt,
    };
    try {
      await this.clientSend("TransactWriteCommand", {
        TransactItems: [
          {
            Put: {
              TableName: this.input.tableName,
              Item: {
                ...configKey("service_window", parsed.scope, "service-window"),
                entityType: "service_window_config",
                scopeKey: scopeId,
                days: parsed.days,
                version,
                approvedByUserId: parsed.actorUserId,
                approvedAt: parsed.approvedAt,
              },
              ConditionExpression:
                parsed.expectedVersion === 0
                  ? "attribute_not_exists(pk)"
                  : "#version = :expectedVersion AND #scopeKey = :scopeKey",
              ...(parsed.expectedVersion === 0
                ? {}
                : {
                    ExpressionAttributeNames: {
                      "#version": "version",
                      "#scopeKey": "scopeKey",
                    },
                    ExpressionAttributeValues: {
                      ":expectedVersion": parsed.expectedVersion,
                      ":scopeKey": scopeId,
                    },
                  }),
            },
          },
          {
            Put: {
              TableName: this.input.tableName,
              Item: {
                pk: `CONFIG#AUDIT#SERVICE_WINDOW#${scopeId}`,
                sk: `VERSION#${String(version).padStart(16, "0")}`,
                entityType: "service_window_audit",
                scopeKey: scopeId,
                previousVersion: parsed.expectedVersion,
                version,
                days: parsed.days,
                actorUserId: parsed.actorUserId,
                approvedByUserId: parsed.actorUserId,
                approvedAt: parsed.approvedAt,
                ...(parsed.restoredFromVersion === undefined
                  ? {}
                  : { restoredFromVersion: parsed.restoredFromVersion }),
              },
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
        ],
      });
    } catch (error) {
      const canceled = error as {
        name?: string;
        CancellationReasons?: Array<{ Code?: string }>;
      };
      if (
        canceled?.name === "TransactionCanceledException" &&
        Array.isArray(canceled.CancellationReasons) &&
        canceled.CancellationReasons.length === 2 &&
        canceled.CancellationReasons[0]?.Code === "ConditionalCheckFailed" &&
        canceled.CancellationReasons[1]?.Code === "None"
      ) {
        return { status: "conflict" as const };
      }
      throw error;
    }
    return { status: "updated" as const, value };
  }

  async savePetCapabilityConfig(request: {
    scope: GovernedScope;
    enabled: boolean;
    expectedVersion: number;
    actorUserId: string;
    approvedAt: string;
  }) {
    const parsed = z
      .object({
        scope: z
          .object({
            orgId: GovernanceIdSchema,
            clusterId: GovernanceIdSchema,
            unitId: GovernanceIdSchema,
          })
          .strict(),
        enabled: z.boolean(),
        expectedVersion: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER - 1),
        actorUserId: GovernanceIdSchema,
        approvedAt: z.string().datetime(),
      })
      .strict()
      .parse(request);
    if (!parseStrictInstant(parsed.approvedAt))
      throw new Error("invalid PET approval timestamp");
    const scopeId = scopeKey(parsed.scope);
    const version = parsed.expectedVersion + 1;
    const value = {
      source: "configured" as const,
      enabled: parsed.enabled,
      version,
      approvedByUserId: parsed.actorUserId,
      approvedAt: parsed.approvedAt,
    };
    try {
      await this.clientSend("TransactWriteCommand", {
        TransactItems: [
          {
            Put: {
              TableName: this.input.tableName,
              Item: {
                ...configKey("pet_capability", parsed.scope, "pet-capability"),
                entityType: "pet_capability_config",
                scopeKey: scopeId,
                enabled: parsed.enabled,
                version,
                approvedByUserId: parsed.actorUserId,
                approvedAt: parsed.approvedAt,
              },
              ConditionExpression:
                parsed.expectedVersion === 0
                  ? "attribute_not_exists(pk)"
                  : "#version = :expectedVersion AND #scopeKey = :scopeKey",
              ...(parsed.expectedVersion === 0
                ? {}
                : {
                    ExpressionAttributeNames: {
                      "#version": "version",
                      "#scopeKey": "scopeKey",
                    },
                    ExpressionAttributeValues: {
                      ":expectedVersion": parsed.expectedVersion,
                      ":scopeKey": scopeId,
                    },
                  }),
            },
          },
          {
            Put: {
              TableName: this.input.tableName,
              Item: {
                pk: `CONFIG#AUDIT#PET_CAPABILITY#${scopeId}`,
                sk: `VERSION#${String(version).padStart(16, "0")}`,
                entityType: "pet_capability_audit",
                scopeKey: scopeId,
                previousVersion: parsed.expectedVersion,
                version,
                enabled: parsed.enabled,
                actorUserId: parsed.actorUserId,
                approvedByUserId: parsed.actorUserId,
                approvedAt: parsed.approvedAt,
              },
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
        ],
      });
    } catch (error) {
      const canceled = error as {
        name?: string;
        CancellationReasons?: Array<{ Code?: string }>;
      };
      if (
        canceled?.name === "TransactionCanceledException" &&
        Array.isArray(canceled.CancellationReasons) &&
        canceled.CancellationReasons.length === 2 &&
        canceled.CancellationReasons[0]?.Code === "ConditionalCheckFailed" &&
        canceled.CancellationReasons[1]?.Code === "None"
      ) {
        return { status: "conflict" as const };
      }
      throw error;
    }
    return { status: "updated" as const, value };
  }

  async findOppServiceListConfig(request: { scope: GovernedScope }) {
    const scope = z
      .object({
        orgId: GovernanceIdSchema,
        clusterId: GovernanceIdSchema,
        unitId: GovernanceIdSchema,
      })
      .strict()
      .parse(request.scope);
    const key = configKey("opp_service_list", scope, "opp-services");
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: key,
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("OPP service list config failed validation");
    if (!Object.prototype.hasOwnProperty.call(result, "Item"))
      return { source: "unset" as const, version: 0 as const };
    const item = (result as { Item?: unknown }).Item;
    const parsed = OppServiceListConfigItemSchema.safeParse(item);
    if (
      !parsed.success ||
      parsed.data.pk !== key.pk ||
      parsed.data.sk !== key.sk ||
      parsed.data.scopeKey !== scopeKey(scope)
    )
      throw new Error("OPP service list config failed validation");
    const value = {
      source: "configured" as const,
      serviceIds: parsed.data.serviceIds,
      version: parsed.data.version,
      approvedByUserId: parsed.data.approvedByUserId,
      approvedAt: parsed.data.approvedAt,
    };
    if (!OppServiceListValueSchema.safeParse(value).success)
      throw new Error("OPP service list config failed validation");
    return value;
  }

  async findPetCapabilityConfig(request: { scope: GovernedScope }) {
    const scope = z
      .object({
        orgId: GovernanceIdSchema,
        clusterId: GovernanceIdSchema,
        unitId: GovernanceIdSchema,
      })
      .strict()
      .parse(request.scope);
    const key = configKey("pet_capability", scope, "pet-capability");
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: key,
      ConsistentRead: true,
    });
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new Error("PET capability config failed validation");
    }
    const item = (result as { Item?: unknown }).Item;
    if (item === undefined)
      return { source: "unset" as const, version: 0 as const };
    const parsed = PetCapabilityConfigItemSchema.safeParse(item);
    if (
      !parsed.success ||
      parsed.data.pk !== key.pk ||
      parsed.data.sk !== key.sk ||
      parsed.data.scopeKey !== scopeKey(scope) ||
      !parseStrictInstant(parsed.data.approvedAt)
    )
      throw new Error("PET capability config failed validation");
    return {
      source: "configured" as const,
      enabled: parsed.data.enabled,
      version: parsed.data.version,
      approvedByUserId: parsed.data.approvedByUserId,
      approvedAt: parsed.data.approvedAt,
    };
  }

  async findServiceWindowConfig(request: { scope: GovernedScope }) {
    const result = await this.clientSend("GetCommand", {
      TableName: this.input.tableName,
      Key: configKey("service_window", request.scope, "service-window"),
      ConsistentRead: true,
    });
    const item = (result as { Item?: unknown }).Item;
    if (item === undefined) {
      return { days: 7, version: 0, source: "default" as const };
    }
    const parsed = ServiceWindowConfigItemSchema.safeParse(item);
    if (
      !parsed.success ||
      parsed.data.scopeKey !== scopeKey(request.scope) ||
      !parseStrictInstant(parsed.data.approvedAt)
    ) {
      throw new Error("service window config failed validation");
    }
    return {
      days: parsed.data.days,
      version: parsed.data.version,
      source: "configured" as const,
      approvedByUserId: parsed.data.approvedByUserId,
      approvedAt: parsed.data.approvedAt,
    };
  }

  async listPetCapabilityAudit(request: {
    scope: GovernedScope;
    beforeVersion?: number;
  }) {
    const parsed = z
      .object({
        scope: z
          .object({
            orgId: GovernanceIdSchema,
            clusterId: GovernanceIdSchema,
            unitId: GovernanceIdSchema,
          })
          .strict(),
        beforeVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
      })
      .strict()
      .parse(request);
    const scopeId = scopeKey(parsed.scope);
    const pk = `CONFIG#AUDIT#PET_CAPABILITY#${scopeId}`;
    if (parsed.beforeVersion === 1)
      return { entries: [], nextBeforeVersion: null };
    const result = await this.clientSend("QueryCommand", {
      TableName: this.input.tableName,
      ...(parsed.beforeVersion === undefined
        ? {
            KeyConditionExpression:
              "pk = :pk AND begins_with(sk, :versionPrefix)",
            ExpressionAttributeValues: {
              ":pk": pk,
              ":versionPrefix": "VERSION#",
            },
          }
        : {
            KeyConditionExpression:
              "pk = :pk AND sk BETWEEN :versionStart AND :before",
            ExpressionAttributeValues: {
              ":pk": pk,
              ":versionStart": "VERSION#0000000000000001",
              ":before": `VERSION#${String(parsed.beforeVersion - 1).padStart(16, "0")}`,
            },
          }),
      ScanIndexForward: false,
      ConsistentRead: true,
      Limit: 20,
    });
    const items = (result as { Items?: unknown; LastEvaluatedKey?: unknown })
      .Items;
    const raw = items === undefined ? [] : items;
    if (!Array.isArray(raw) || raw.length > 20)
      throw new Error("PET audit failed validation");
    const entries = raw.map((item) => {
      const checked = PetCapabilityAuditItemSchema.safeParse(item);
      if (
        !checked.success ||
        checked.data.pk !== pk ||
        checked.data.scopeKey !== scopeId ||
        checked.data.sk !==
          `VERSION#${String(checked.data.version).padStart(16, "0")}` ||
        checked.data.previousVersion !== checked.data.version - 1 ||
        checked.data.actorUserId !== checked.data.approvedByUserId ||
        (parsed.beforeVersion !== undefined &&
          checked.data.version >= parsed.beforeVersion) ||
        !parseStrictInstant(checked.data.approvedAt)
      )
        throw new Error("PET audit failed validation");
      return {
        previousVersion: checked.data.previousVersion,
        version: checked.data.version,
        enabled: checked.data.enabled,
        actorUserId: checked.data.actorUserId,
        approvedByUserId: checked.data.approvedByUserId,
        approvedAt: checked.data.approvedAt,
      };
    });
    if (
      parsed.beforeVersion !== undefined &&
      entries.length > 0 &&
      entries[0]!.version !== parsed.beforeVersion - 1
    )
      throw new Error("PET audit failed validation");
    if (
      entries.some(
        (entry, index) =>
          index > 0 && entry.version !== entries[index - 1]!.version - 1,
      )
    )
      throw new Error("PET audit failed validation");
    const cursor = (result as { LastEvaluatedKey?: unknown }).LastEvaluatedKey;
    if (cursor !== undefined) {
      const parsedCursor = z
        .object({ pk: z.string(), sk: z.string() })
        .passthrough()
        .safeParse(cursor);
      const last = entries[entries.length - 1];
      if (
        !parsedCursor.success ||
        !last ||
        parsedCursor.data.pk !== pk ||
        parsedCursor.data.sk !==
          `VERSION#${String(last.version).padStart(16, "0")}`
      )
        throw new Error("PET audit cursor failed validation");
      return { entries, nextBeforeVersion: last.version };
    }
    return { entries, nextBeforeVersion: null };
  }

  async listServiceWindowAudit(request: {
    scope: GovernedScope;
    beforeVersion?: number;
  }) {
    const parsed = z
      .object({
        scope: z
          .object({
            orgId: GovernanceIdSchema,
            clusterId: GovernanceIdSchema,
            unitId: GovernanceIdSchema,
          })
          .strict(),
        beforeVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
      })
      .strict()
      .parse(request);
    const scopeId = scopeKey(parsed.scope);
    const pk = `CONFIG#AUDIT#SERVICE_WINDOW#${scopeId}`;
    if (parsed.beforeVersion === 1)
      return { entries: [], nextBeforeVersion: null };
    const result = await this.clientSend("QueryCommand", {
      TableName: this.input.tableName,
      ...(parsed.beforeVersion === undefined
        ? {
            KeyConditionExpression:
              "pk = :pk AND begins_with(sk, :versionPrefix)",
            ExpressionAttributeValues: {
              ":pk": pk,
              ":versionPrefix": "VERSION#",
            },
          }
        : {
            KeyConditionExpression:
              "pk = :pk AND sk BETWEEN :versionStart AND :before",
            ExpressionAttributeValues: {
              ":pk": pk,
              ":versionStart": "VERSION#0000000000000001",
              ":before": `VERSION#${String(parsed.beforeVersion - 1).padStart(16, "0")}`,
            },
          }),
      ScanIndexForward: false,
      ConsistentRead: true,
      Limit: 20,
    });
    const items = (result as { Items?: unknown; LastEvaluatedKey?: unknown })
      .Items;
    const raw = items === undefined ? [] : items;
    if (!Array.isArray(raw) || raw.length > 20)
      throw new Error("service window audit failed validation");
    const entries = raw.map((item) => {
      const checked = ServiceWindowAuditItemSchema.safeParse(item);
      if (
        !checked.success ||
        checked.data.pk !== pk ||
        checked.data.scopeKey !== scopeId ||
        checked.data.sk !==
          `VERSION#${String(checked.data.version).padStart(16, "0")}` ||
        checked.data.previousVersion !== checked.data.version - 1 ||
        checked.data.actorUserId !== checked.data.approvedByUserId ||
        (checked.data.restoredFromVersion !== undefined &&
          checked.data.restoredFromVersion >= checked.data.previousVersion) ||
        (parsed.beforeVersion !== undefined &&
          checked.data.version >= parsed.beforeVersion) ||
        !parseStrictInstant(checked.data.approvedAt)
      )
        throw new Error("service window audit failed validation");
      return {
        previousVersion: checked.data.previousVersion,
        version: checked.data.version,
        days: checked.data.days,
        actorUserId: checked.data.actorUserId,
        approvedByUserId: checked.data.approvedByUserId,
        approvedAt: checked.data.approvedAt,
        ...(checked.data.restoredFromVersion === undefined
          ? {}
          : { restoredFromVersion: checked.data.restoredFromVersion }),
      };
    });
    if (
      parsed.beforeVersion !== undefined &&
      entries.length > 0 &&
      entries[0]!.version !== parsed.beforeVersion - 1
    )
      throw new Error("service window audit failed validation");
    if (
      entries.some(
        (entry, index) =>
          index > 0 && entry.version !== entries[index - 1]!.version - 1,
      )
    )
      throw new Error("service window audit failed validation");
    const cursor = (result as { LastEvaluatedKey?: unknown }).LastEvaluatedKey;
    if (cursor !== undefined) {
      const parsedCursor = z
        .object({ pk: z.string(), sk: z.string() })
        .passthrough()
        .safeParse(cursor);
      const last = entries[entries.length - 1];
      if (
        !parsedCursor.success ||
        !last ||
        parsedCursor.data.pk !== pk ||
        parsedCursor.data.sk !==
          `VERSION#${String(last.version).padStart(16, "0")}`
      )
        throw new Error("service window audit cursor failed validation");
      return { entries, nextBeforeVersion: last.version };
    }
    return { entries, nextBeforeVersion: null };
  }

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
        route: z.enum([
          "export.create",
          "action_email.create",
          "service_window.update",
          "pet_capability.update",
          "conversion_view.create",
          "conversion_view.update",
          "conversion_view.shares.update",
        ]),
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
            "SET entityType = :entityType, actorUserId = :actorUserId, route = :route, windowStartMs = :windowStartMs, #ttl = :ttl ADD #count :one",
          ExpressionAttributeNames: { "#count": "count", "#ttl": "ttl" },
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
    error.name === "ConditionalCheckFailedException"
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

const OppServiceListConfigItemSchema = z
  .object({
    pk: z.string().min(1),
    sk: z.literal("APPROVED"),
    entityType: z.literal("opp_service_list_config"),
    scopeKey: z.string().min(1),
    serviceIds: z.array(z.string()),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    approvedByUserId: GovernanceIdSchema,
    approvedAt: z.string().datetime(),
  })
  .strict();

const PetCapabilityConfigItemSchema = z
  .object({
    pk: z.string().min(1),
    sk: z.literal("APPROVED"),
    entityType: z.literal("pet_capability_config"),
    scopeKey: z.string().min(1),
    enabled: z.boolean(),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    approvedByUserId: GovernanceIdSchema,
    approvedAt: z.string().datetime(),
  })
  .strict();

const PetCapabilityAuditItemSchema = PetCapabilityConfigItemSchema.omit({
  sk: true,
  entityType: true,
}).extend({
  sk: z.string().min(1),
  entityType: z.literal("pet_capability_audit"),
  previousVersion: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER - 1),
  actorUserId: GovernanceIdSchema,
});

const ServiceWindowConfigItemSchema = z
  .object({
    scopeKey: z.string().min(1),
    days: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    approvedByUserId: GovernanceIdSchema,
    approvedAt: z.string().datetime(),
  })
  .passthrough();

const ServiceWindowAuditItemSchema = ServiceWindowConfigItemSchema.extend({
  pk: z.string().min(1),
  sk: z.string().min(1),
  entityType: z.literal("service_window_audit"),
  previousVersion: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER - 1),
  actorUserId: GovernanceIdSchema,
  restoredFromVersion: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
});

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

const ConversionViewOwnerSchema = z
  .string()
  .min(1)
  .refine((id) => id === id.trim());
const ConversionViewAclSchema = z
  .array(ConversionViewOwnerSchema.max(128))
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length);
const ConversionViewItemSchema = ConversionSavedViewSchema.extend({
  pk: z.string().min(1),
  sk: z.string().min(1),
  entityType: z.literal("conversion_saved_view"),
  scopeKey: z.string().min(1),
  sharedWithUserIds: ConversionViewAclSchema.optional(),
}).strict();

function conversionViewKey(
  scope: GovernedScope,
  ownerUserId: string,
  id: string,
) {
  return {
    pk: `CONFIG#CONVERSION_VIEW#${scopeKey(scope)}`,
    sk: `OWNER#${encodeURIComponent(ownerUserId)}#VIEW#${id}`,
  };
}

const ConversionRecipientPointerSchema = z
  .object({
    pk: z.string(),
    sk: z.string(),
    entityType: z.literal("conversion_saved_view_share"),
    id: z.uuid(),
    scope: GovernedScopeSchema,
    ownerUserId: ConversionViewOwnerSchema,
    recipientUserId: ConversionViewOwnerSchema.max(128),
  })
  .strict();

function conversionRecipientPointerKey(
  scope: GovernedScope,
  recipientUserId: string,
  ownerUserId: string,
  id: string,
) {
  return {
    pk: conversionViewKey(scope, ownerUserId, id).pk,
    sk: `RECIPIENT#${encodeURIComponent(recipientUserId)}#VIEW#${encodeURIComponent(ownerUserId)}#${id}`,
  };
}

function parseConversionRecipientSortKey(sk: string, prefix: string) {
  if (!sk.startsWith(prefix))
    throw new Error("Conversion recipient cursor failed validation");
  const remainder = sk.slice(prefix.length);
  const divider = remainder.lastIndexOf("#");
  if (divider < 1)
    throw new Error("Conversion recipient cursor failed validation");
  let ownerUserId: string;
  try {
    ownerUserId = decodeURIComponent(remainder.slice(0, divider));
  } catch {
    throw new Error("Conversion recipient cursor failed validation");
  }
  ConversionViewOwnerSchema.parse(ownerUserId);
  const id = z.uuid().parse(remainder.slice(divider + 1));
  if (`${encodeURIComponent(ownerUserId)}#${id}` !== remainder)
    throw new Error("Conversion recipient cursor failed validation");
  return { ownerUserId, id };
}

function validatedConversionRecipientPointer(
  item: unknown,
  scope: GovernedScope,
  recipientUserId: string,
  ownerUserId?: string,
  id?: string,
) {
  const parsed = ConversionRecipientPointerSchema.safeParse(item);
  if (!parsed.success)
    throw new Error("Conversion recipient pointer failed validation");
  const pointer = parsed.data;
  const key = conversionRecipientPointerKey(
    scope,
    recipientUserId,
    pointer.ownerUserId,
    pointer.id,
  );
  if (
    pointer.pk !== key.pk ||
    pointer.sk !== key.sk ||
    pointer.scope.orgId !== scope.orgId ||
    pointer.scope.clusterId !== scope.clusterId ||
    pointer.scope.unitId !== scope.unitId ||
    pointer.recipientUserId !== recipientUserId ||
    (ownerUserId !== undefined && pointer.ownerUserId !== ownerUserId) ||
    (id !== undefined && pointer.id !== id)
  )
    throw new Error("Conversion recipient pointer failed validation");
  return pointer;
}

function validatedConversionView(
  item: unknown,
  scope: GovernedScope,
  ownerUserId: string,
  id?: string,
): ConversionSavedView {
  const parsed = ConversionViewItemSchema.safeParse(item);
  if (!parsed.success) throw new Error("Conversion view failed validation");
  const {
    pk,
    sk,
    entityType,
    scopeKey: storedScopeKey,
    sharedWithUserIds: _sharedWithUserIds,
    ...view
  } = parsed.data;
  void _sharedWithUserIds;
  if (
    entityType !== "conversion_saved_view" ||
    pk !== conversionViewKey(scope, ownerUserId, view.id).pk ||
    sk !== conversionViewKey(scope, ownerUserId, view.id).sk ||
    storedScopeKey !== scopeKey(scope) ||
    view.ownerUserId !== ownerUserId ||
    (id !== undefined && view.id !== id) ||
    view.scope.orgId !== scope.orgId ||
    view.scope.clusterId !== scope.clusterId ||
    view.scope.unitId !== scope.unitId
  )
    throw new Error("Conversion view failed validation");
  return view;
}

function configKey(
  kind:
    | "export"
    | "action_email"
    | "service_window"
    | "pet_capability"
    | "opp_service_list",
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
  route: Parameters<GovernanceRateLimiter["consume"]>[0]["route"],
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
export {
  admitted,
  loadAdmissionDigests,
  ADMISSION_ARN,
  REST_ADMISSION_ARN,
} from "./nonclinical-admission.js";
