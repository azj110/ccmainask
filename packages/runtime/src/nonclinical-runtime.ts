import { requestWait, requestSignal } from "./request-work.js";
import { DEPLOY_ACCOUNT, DEPLOY_SUFFIX } from "./deploy-account.js";
import { randomUUID } from "node:crypto";
import {
  DynamoDBClient,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
} from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import {
  createDefaultAuthDependencies,
  type UserRepository,
} from "@aster/auth";
import {
  PrincipalSchema,
  type GovernedScope,
  type Principal,
} from "@aster/contracts";
import {
  loadNonclinicalSessionSecret,
  type NonclinicalSessionSecretClient,
} from "./nonclinical-session-secret.js";
import {
  DynamoUserRepository,
  DynamoSessionRepository,
  DynamoGovernanceConfigRepository,
  DynamoGovernanceRateLimiter,
  type AwsCommandClient,
  type DynamoCommandConstructors,
  type ReadinessCheck,
  type GovernanceRateLimiter,
} from "./index.js";
import { createFirstActivation } from "./nonclinical-activation.js";

export const NONCLINICAL_SCOPE = Object.freeze({
  orgId: "nonclinical",
  clusterId: "sandbox",
  unitId: "unit-1",
});
export const NONCLINICAL_TABLES = Object.freeze({
  auth: "aster-stage1-nonclinical-auth",
  governance: "aster-stage1-nonclinical-governance",
  config: "aster-stage1-nonclinical-config",
});
export const REST_NONCLINICAL_TABLES = Object.freeze({
  auth: `aster-stage1-nonclinical-rest-auth${DEPLOY_SUFFIX}`,
  governance: `aster-stage1-nonclinical-rest-governance${DEPLOY_SUFFIX}`,
  config: `aster-stage1-nonclinical-rest-config${DEPLOY_SUFFIX}`,
});
const ACCOUNT = DEPLOY_ACCOUNT;
const REGION = "ap-south-1";
const UNAVAILABLE = "Nonclinical runtime unavailable";
const forbidden =
  /(?:REDSHIFT|SQS|CLINICAL|SOURCE|ACTION|EXPORT|PET|PATIENT|REPORT|OPP|CONVERSION)|^AUTH_SESSION_SECRET$|^AWS_ENDPOINT_URL(?:_|$)/;

export function validateNonclinicalRuntimeEnv(env: NodeJS.ProcessEnv) {
  if (
    env.ASTER_RUNTIME_PROFILE !== "nonclinical" ||
    env.AWS_REGION !== REGION ||
    env.AWS_ACCOUNT_ID !== ACCOUNT ||
    Object.keys(env).some((key) => forbidden.test(key))
  ) {
    throw new Error(UNAVAILABLE);
  }
  const names = [
    env.ASTER_AUTH_TABLE_NAME,
    env.ASTER_GOVERNANCE_TABLE_NAME,
    env.ASTER_GOVERNANCE_CONFIG_TABLE_NAME,
  ];
  const tables = env.REST_API_ID ? REST_NONCLINICAL_TABLES : NONCLINICAL_TABLES;
  if (
    (env.REST_API_ID !== undefined &&
      !/^[a-z0-9]{10}$/.test(env.REST_API_ID)) ||
    names[0] !== tables.auth ||
    names[1] !== tables.governance ||
    names[2] !== tables.config ||
    new Set(names).size !== 3 ||
    (env.ASTER_ROLE_IDS !== undefined &&
      env.ASTER_ROLE_IDS !== "nonclinical-admin,nonclinical-viewer")
  ) {
    throw new Error(UNAVAILABLE);
  }
  return { region: REGION, accountId: ACCOUNT, tables };
}

export type NonclinicalApiConfig = {
  releaseId: string;
  allowedOrigin: string;
  allowedHost: string;
  apiGatewayHost?: string;
  albOriginHost?: string;
  albTargetGroupArn?: string;
  port: number;
};
export function validateNonclinicalApiEnv(
  env: NodeJS.ProcessEnv,
): NonclinicalApiConfig {
  validateNonclinicalRuntimeEnv(env);
  if (
    env.NODE_ENV !== "production" ||
    !env.APP_RELEASE_ID ||
    !env.ALLOWED_ORIGIN ||
    Boolean(env.API_GATEWAY_HOST) ===
      Boolean(env.ALB_ORIGIN_HOST && env.ALB_TARGET_GROUP_ARN) ||
    (env.API_GATEWAY_HOST &&
      (env.ALB_ORIGIN_HOST || env.ALB_TARGET_GROUP_ARN)) ||
    (env.TRUSTED_PROXY_HOPS && env.TRUSTED_PROXY_HOPS !== "0")
  )
    throw new Error("Nonclinical API configuration unavailable");
  const origin = new URL(env.ALLOWED_ORIGIN);
  if (
    origin.protocol !== "https:" ||
    origin.origin !== env.ALLOWED_ORIGIN ||
    origin.username ||
    origin.password ||
    !origin.hostname
  )
    throw new Error("Nonclinical API origin unavailable");
  const port = env.PORT === undefined ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Nonclinical API port unavailable");
  if (env.API_GATEWAY_HOST) {
    if (
      !/^[a-z0-9]+\.execute-api\.ap-south-1\.amazonaws\.com$/.test(
        env.API_GATEWAY_HOST,
      )
    )
      throw new Error("Nonclinical API gateway host unavailable");
  } else if (
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(env.ALB_ORIGIN_HOST ?? "") ||
    !/^arn:aws:elasticloadbalancing:ap-south-1:417675911859:targetgroup\/[a-zA-Z0-9-]+\/[0-9a-f]{16}$/.test(
      env.ALB_TARGET_GROUP_ARN ?? "",
    )
  )
    throw new Error("Nonclinical ALB configuration unavailable");
  return {
    releaseId: env.APP_RELEASE_ID,
    allowedOrigin: origin.origin,
    allowedHost: origin.host,
    ...(env.API_GATEWAY_HOST ? { apiGatewayHost: env.API_GATEWAY_HOST } : {}),
    ...(env.ALB_ORIGIN_HOST ? { albOriginHost: env.ALB_ORIGIN_HOST } : {}),
    ...(env.ALB_TARGET_GROUP_ARN
      ? { albTargetGroupArn: env.ALB_TARGET_GROUP_ARN }
      : {}),
    port,
  };
}

export function assertNonclinicalPrincipal(value: unknown): Principal {
  const principal = PrincipalSchema.parse(value);
  const admin = principal.roleId === "nonclinical-admin";
  if (
    (!admin && principal.roleId !== "nonclinical-viewer") ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(principal.userId) ||
    new Set(principal.permissions).size !== (admin ? 2 : 1) ||
    !principal.permissions.includes("dashboard.read") ||
    admin !== principal.permissions.includes("admin.write") ||
    principal.scope.authorizedUnits.length !== 1 ||
    !sameScope(principal.scope.authorizedUnits[0]) ||
    principal.scope.admin !== admin ||
    principal.scope.patientDetail ||
    principal.scope.phiExport === true ||
    principal.scope.reportIds.length ||
    principal.scope.exportIds.length ||
    (principal.scope.actionIds?.length ?? 0)
  ) {
    throw new Error("Nonclinical principal rejected");
  }
  return principal;
}

function sameScope(scope: GovernedScope | undefined): boolean {
  return (
    !!scope &&
    scope.orgId === NONCLINICAL_SCOPE.orgId &&
    scope.clusterId === NONCLINICAL_SCOPE.clusterId &&
    scope.unitId === NONCLINICAL_SCOPE.unitId
  );
}

export type NonclinicalRuntimeDependencies = {
  profile: "nonclinical";
  scope: typeof NONCLINICAL_SCOPE;
  auth: ReturnType<typeof createDefaultAuthDependencies>;
  serviceWindowRepository: Pick<
    DynamoGovernanceConfigRepository,
    | "findServiceWindowConfig"
    | "listServiceWindowAudit"
    | "saveServiceWindowConfig"
  >;
  governanceRateLimiter: Pick<GovernanceRateLimiter, "consume">;
  readinessChecks: ReadinessCheck[];
  activateFirstUser: (token: string, password: string) => Promise<boolean>;
  limitActivation: (sourceId: string) => Promise<boolean>;
  limitLogin: (sourceId: string, now: Date) => Promise<boolean>;
};

type ControlCommand = { readonly input: Record<string, unknown> };
type ControlCtor = new (input: Record<string, unknown>) => ControlCommand;
export type NonclinicalRuntimeClients = {
  dynamoDocumentClient: AwsCommandClient;
  dynamoControlClient: AwsCommandClient;
  ssmClient: NonclinicalSessionSecretClient;
};
export type NonclinicalRuntimeCommands = {
  dynamo: DynamoCommandConstructors;
  control: {
    DescribeTableCommand: ControlCtor;
    DescribeTimeToLiveCommand: ControlCtor;
  };
};

/** This factory deliberately does not construct or return any clinical provider, journal, export or metric source. */
export async function createNonclinicalRuntimeDependencies(input: {
  env: NodeJS.ProcessEnv;
  clients?: NonclinicalRuntimeClients;
  commands?: NonclinicalRuntimeCommands;
}): Promise<NonclinicalRuntimeDependencies> {
  const config = validateNonclinicalRuntimeEnv(input.env);
  if (Boolean(input.clients) !== Boolean(input.commands))
    throw new Error(UNAVAILABLE);
  const bounded = (client: AwsCommandClient): AwsCommandClient => ({
    send: (command, options) =>
      requestWait(() =>
        client.send(command, {
          abortSignal: requestSignal(options?.abortSignal),
        }),
      ),
  });
  const rawControl =
    input.clients?.dynamoControlClient ??
    new DynamoDBClient({ region: config.region });
  const control = bounded(rawControl);
  const document = bounded(
    input.clients?.dynamoDocumentClient ??
      DynamoDBDocumentClient.from(rawControl as DynamoDBClient),
  );
  const ssm =
    input.clients?.ssmClient ?? new SSMClient({ region: config.region });
  const commands: DynamoCommandConstructors =
    input.commands?.dynamo ??
    ({
      GetCommand,
      PutCommand,
      UpdateCommand,
      DeleteCommand,
      QueryCommand,
      TransactWriteCommand,
    } as unknown as DynamoCommandConstructors);
  const controlCommands: NonclinicalRuntimeCommands["control"] =
    input.commands?.control ??
    ({
      DescribeTableCommand,
      DescribeTimeToLiveCommand,
    } as unknown as NonclinicalRuntimeCommands["control"]);
  // No auth dependencies are constructed until the pinned SSM value has been verified.
  const secret = await loadNonclinicalSessionSecret(
    ssm,
    {},
    Boolean(input.env.REST_API_ID),
  );
  const users = new DynamoUserRepository({
    client: document,
    tableName: config.tables.auth,
    commands,
  });
  const guardedUsers: UserRepository = {
    async findByUsername(username) {
      const credential = await users.findByUsername(username);
      return credential
        ? {
            ...credential,
            principal: assertNonclinicalPrincipal(credential.principal),
          }
        : null;
    },
    async findPrincipalByUserId(userId) {
      const principal = await users.findPrincipalByUserId(userId);
      return principal ? assertNonclinicalPrincipal(principal) : null;
    },
    findLoginFailures: (...args) => users.findLoginFailures(...args),
    recordLoginFailure: (...args) => users.recordLoginFailure(...args),
    clearLoginFailures: (...args) => users.clearLoginFailures(...args),
  };
  const auth = createDefaultAuthDependencies({
    env: "production",
    users: guardedUsers,
    sessions: new DynamoSessionRepository({
      client: document,
      tableName: config.tables.auth,
      commands,
    }),
    sessionSecret: secret,
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    // Owner decision 2026-11-23: no separate inactivity sign-out. A sign-in lasts 8 hours, as its cookie does.
    session: { absoluteTtlSeconds: 28_800, idleTtlSeconds: 28_800 },
  });
  const repository = new DynamoGovernanceConfigRepository({
    client: document,
    tableName: config.tables.config,
    commands,
  });
  const scopeGuard = (scope: GovernedScope) => {
    if (!sameScope(scope)) throw new Error("Nonclinical scope rejected");
  };
  const serviceWindowRepository: NonclinicalRuntimeDependencies["serviceWindowRepository"] =
    {
      findServiceWindowConfig(request) {
        scopeGuard(request.scope);
        return repository.findServiceWindowConfig(request);
      },
      listServiceWindowAudit(request) {
        scopeGuard(request.scope);
        return repository.listServiceWindowAudit(request);
      },
      saveServiceWindowConfig(request) {
        scopeGuard(request.scope);
        return repository.saveServiceWindowConfig(request);
      },
    };
  const limiter = new DynamoGovernanceRateLimiter({
    client: document,
    tableName: config.tables.governance,
    commands,
    maxRequests: 30,
    windowSeconds: 60,
  });
  return {
    profile: "nonclinical",
    scope: NONCLINICAL_SCOPE,
    auth,
    activateFirstUser: createFirstActivation(
      document,
      commands,
      undefined,
      config.tables.auth,
    ),
    async limitActivation(sourceId) {
      const window = Math.floor(Date.now() / 60000);
      try {
        await document.send(
          new commands.UpdateCommand({
            TableName: config.tables.governance,
            Key: { pk: `ACTIVATION#RATE#${sourceId}`, sk: String(window) },
            UpdateExpression: "SET #ttl = :ttl ADD #count :one",
            ConditionExpression: "attribute_not_exists(pk) OR #count < :max",
            ExpressionAttributeNames: { "#count": "count", "#ttl": "ttl" },
            ExpressionAttributeValues: {
              ":ttl": window * 60 + 120,
              ":one": 1,
              ":max": 5,
            },
          }),
        );
        return true;
      } catch (error) {
        if (
          error instanceof Error &&
          error.name === "ConditionalCheckFailedException"
        )
          return false;
        throw error;
      }
    },
    async limitLogin(sourceId, now) {
      // ponytail: distributed botnets/global cost need separately approved managed edge protection if measured.
      const seconds = 60;
      const window = Math.floor(now.getTime() / (seconds * 1000));
      try {
        await document.send(
          new commands.UpdateCommand({
            TableName: config.tables.auth,
            Key: { pk: `LOGIN#RATE#SOURCE#${sourceId}`, sk: String(window) },
            UpdateExpression: "SET #ttl = :ttl ADD #count :one",
            ConditionExpression: "attribute_not_exists(pk) OR #count < :max",
            ExpressionAttributeNames: { "#count": "count", "#ttl": "ttl" },
            ExpressionAttributeValues: {
              ":ttl": (window + 2) * seconds,
              ":one": 1,
              ":max": 5,
            },
          }),
        );
      } catch (error) {
        if (
          error instanceof Error &&
          error.name === "ConditionalCheckFailedException"
        )
          return false;
        throw error;
      }
      return true;
    },
    serviceWindowRepository,
    governanceRateLimiter: {
      consume(request) {
        if (request.route !== "service_window.update")
          return Promise.resolve(false);
        return limiter.consume(request);
      },
    },
    readinessChecks: [
      new NonclinicalDynamoReadyCheck({
        document,
        control,
        commands,
        controlCommands,
        tables: config.tables,
      }),
    ],
  };
}

/** One bounded canary per warm instance per minute, never one write per public request. */
export class NonclinicalDynamoReadyCheck implements ReadinessCheck {
  readonly name = "nonclinical-dynamodb";
  private verifiedUntil = 0;
  private inFlight?: Promise<void>;
  constructor(
    private readonly clients: {
      document: AwsCommandClient;
      control: AwsCommandClient;
      commands: DynamoCommandConstructors;
      controlCommands: {
        DescribeTableCommand: ControlCtor;
        DescribeTimeToLiveCommand: ControlCtor;
      };
      tables?: { auth: string; governance: string; config: string };
    },
  ) {}

  private get tables() {
    return this.clients.tables ?? NONCLINICAL_TABLES;
  }

  async check(signal?: AbortSignal): Promise<void> {
    if (Date.now() < this.verifiedUntil) return;
    if (!this.inFlight) {
      this.inFlight = this.probe(signal)
        .then(() => {
          this.verifiedUntil = Date.now() + 60_000;
        })
        .finally(() => {
          this.inFlight = undefined;
        });
    }
    return this.inFlight;
  }

  private async probe(signal?: AbortSignal) {
    const { control, document, commands, controlCommands } = this.clients;
    for (const [table, ttl] of [
      [this.tables.auth, true],
      [this.tables.governance, true],
      [this.tables.config, true],
    ] as const) {
      const response = (await control.send(
        new controlCommands.DescribeTableCommand({ TableName: table }),
        { abortSignal: signal },
      )) as {
        Table?: {
          TableName?: string;
          TableArn?: string;
          TableStatus?: string;
          BillingModeSummary?: { BillingMode?: string };
          TableClassSummary?: { TableClass?: string };
          KeySchema?: Array<{ AttributeName?: string; KeyType?: string }>;
          AttributeDefinitions?: Array<{
            AttributeName?: string;
            AttributeType?: string;
          }>;
        };
      };
      const item = response?.Table;
      if (
        item?.TableName !== table ||
        item.TableArn !==
          `arn:aws:dynamodb:${REGION}:${ACCOUNT}:table/${table}` ||
        item.TableStatus !== "ACTIVE" ||
        item.BillingModeSummary?.BillingMode !== "PAY_PER_REQUEST" ||
        (item.TableClassSummary?.TableClass !== undefined &&
          item.TableClassSummary.TableClass !== "STANDARD") ||
        JSON.stringify(item.KeySchema) !==
          JSON.stringify([
            { AttributeName: "pk", KeyType: "HASH" },
            { AttributeName: "sk", KeyType: "RANGE" },
          ]) ||
        JSON.stringify(item.AttributeDefinitions) !==
          JSON.stringify([
            { AttributeName: "pk", AttributeType: "S" },
            { AttributeName: "sk", AttributeType: "S" },
          ])
      )
        throw new Error(UNAVAILABLE);
      if (ttl) {
        const result = (await control.send(
          new controlCommands.DescribeTimeToLiveCommand({ TableName: table }),
          { abortSignal: signal },
        )) as {
          TimeToLiveDescription?: {
            AttributeName?: string;
            TimeToLiveStatus?: string;
          };
        };
        if (
          result?.TimeToLiveDescription?.AttributeName !== "ttl" ||
          result.TimeToLiveDescription.TimeToLiveStatus !== "ENABLED"
        )
          throw new Error(UNAVAILABLE);
      }
    }
    const key = { pk: `CANARY#NONCLINICAL#${randomUUID()}`, sk: "PROBE" };
    const tokenKey = { ...key, sk: "PROBE#TOKEN" };
    const sent = (ctor: ControlCtor, input: Record<string, unknown>) =>
      document.send(new ctor(input), { abortSignal: signal });
    // Auth and config writes must be permitted; condition failure proves conditional-write authorization.
    // Unique key avoids interfering with any person's rows. Cleanup in finally is mandatory.
    let authAttempted = false;
    let configAttempted = false;
    let governanceAttempted = false;
    let probeError: unknown;
    let cleanupFailed = false;
    try {
      await sent(commands.GetCommand, {
        TableName: this.tables.auth,
        Key: key,
        ConsistentRead: true,
      });
      await sent(commands.GetCommand, {
        TableName: this.tables.config,
        Key: key,
        ConsistentRead: true,
      });
      await sent(commands.QueryCommand, {
        TableName: this.tables.config,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": key.pk },
        Limit: 1,
        ConsistentRead: true,
      });
      authAttempted = true;
      await sent(commands.UpdateCommand, {
        TableName: this.tables.auth,
        Key: key,
        UpdateExpression: "SET #probe = :value, #ttl = :ttl",
        ConditionExpression: "attribute_not_exists(pk)",
        ExpressionAttributeNames: { "#probe": "probe", "#ttl": "ttl" },
        ExpressionAttributeValues: {
          ":value": "readiness",
          ":ttl": Math.floor(Date.now() / 1000) + 300,
        },
      });
      await sent(commands.TransactWriteCommand, {
        TransactItems: [
          {
            Put: {
              TableName: this.tables.auth,
              Item: { ...tokenKey, ttl: Math.floor(Date.now() / 1000) + 300 },
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
        ],
      });
      configAttempted = true;
      await sent(commands.TransactWriteCommand, {
        TransactItems: [
          {
            Put: {
              TableName: this.tables.config,
              Item: {
                ...key,
                probe: "readiness",
                ttl: Math.floor(Date.now() / 1000) + 300,
              },
              ConditionExpression: "attribute_not_exists(pk)",
            },
          },
        ],
      });
      governanceAttempted = true;
      await sent(commands.UpdateCommand, {
        TableName: this.tables.governance,
        Key: key,
        UpdateExpression: "SET #probe = :value, #ttl = :ttl",
        ConditionExpression: "attribute_not_exists(pk)",
        ExpressionAttributeNames: { "#probe": "probe", "#ttl": "ttl" },
        ExpressionAttributeValues: {
          ":value": "readiness",
          ":ttl": Math.floor(Date.now() / 1000) + 300,
        },
      });
    } catch (error) {
      probeError = error;
    } finally {
      // A denial is not readiness, including denial of cleanup. Never swallow cleanup errors.
      for (const [attempted, table, itemKey] of [
        [governanceAttempted, this.tables.governance, key],
        [configAttempted, this.tables.config, key],
        [authAttempted, this.tables.auth, tokenKey],
        [authAttempted, this.tables.auth, key],
      ] as const) {
        if (!attempted) continue;
        try {
          await document.send(
            new commands.DeleteCommand({
              TableName: table,
              Key: itemKey,
            }),
            { abortSignal: AbortSignal.timeout(500) },
          );
        } catch {
          cleanupFailed = true;
        }
      }
    }
    if (cleanupFailed || probeError) throw new Error(UNAVAILABLE);
  }
}
