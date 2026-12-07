import {
  BootstraplessSynthesizer,
  CfnOutput,
  CfnResource,
  Duration,
  RemovalPolicy,
  Stack,
  aws_apigateway as api,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions,
  aws_cloudfront as cf,
  aws_cloudfront_origins as origins,
  aws_dynamodb as ddb,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

/**
 * A second, separate, low-cost copy of the OCTA UAT site beside the original in the same account.
 *
 * Browser → CloudFront (adds the admission header from a KeyValueStore, maps Origin)
 *        → API Gateway REST stage "uat" → API Lambda
 * EventBridge (:55 and :20 UTC) → warm Lambda → fills this copy's DynamoDB figure cache
 *
 * Every name carries the suffix, and the Lambdas run with ASTER_DEPLOY_SUFFIX, so this copy never
 * touches the original's tables, parameters, functions or API. The only shared things are read-only:
 * the Redshift cluster and its login parameter (the same data, read the same way as the original).
 * Secrets never enter the template: the admission header goes into the KeyValueStore and the SSM
 * SecureStrings under /aster/stage1/nonclinical/rest-<suffix>/auth/ are put separately.
 */
export type OwnUatInputs = {
  /** Lowercase letters or digits, e.g. "ayush". */
  suffix: string;
  /** Release ZIP already uploaded to this copy's artifact bucket. */
  artifactBucket: string;
  artifactKey: string;
  /** sha256 of the ZIP, used as APP_RELEASE_ID and to roll a new deployment. */
  artifactSha256: string;
  /** Version of /aster/stage1/nonclinical/rest-<suffix>/auth/basic-digests to pin. */
  admissionVersion: number;
  /**
   * The Claude connector copy (ccmainask, owner decisions 3 Dec 2026): its MCP and OAuth paths skip
   * the site password, open SQL reads schema cc_ai as cc_ai_reader through IAM, and the copy never
   * rebuilds ccmain's shared care.* tables (no list-leads schedule; warm-ups only read).
   */
  connector?: {
    redshiftClusterId: string;
    redshiftDatabase: string;
    /** Optional: who gets the parity / stale-refresh alarm (SNS email, confirmed by the recipient). */
    alertEmail?: string;
    /**
     * Optional Redshift users this copy signs in as through IAM. Default: the UAT users
     * (cc_ai_reader, cc_ai_reader_m, cc_ai_refresher). Production passes its own.
     */
    dbUsers?: ConnectorDbUsers;
    // --- am-demo-mcp ---
    /**
     * The demo MCP (docs/action-mcp/05-demo-mcp.md): no scheduled jobs, no Redshift grant on the
     * warm Lambda and no read of the shared Redshift login, so this copy holds no credential for real
     * data. Its database user (dbUsers) reads schema cc_demo only.
     */
    demo?: true;
    // --- end am-demo-mcp ---
  };
};

export type ConnectorDbUsers = {
  reader: string;
  readerMasked: string;
  refresher: string;
};

const REGION = "ap-south-1";
/** The Redshift user the connector's open SQL runs as (data/cc_ai/02-access.sql). */
const CC_AI_READER = "cc_ai_reader";
/** The Redshift user that may only run CALL cc_ai.refresh_daily() (data/cc_ai/03-daily.sql). */
const CC_AI_REFRESHER = "cc_ai_refresher";
/** Shared, read-only: the Redshift login both copies use (the app reads this exact name). */
const SHARED_REDSHIFT_PARAMETER = "/aster/stage1/nonclinical/rest/redshift";
// --- am-audit-rules --- the locked record bucket's default retention (the floor of audit.retention_days)
const LOCKED_RECORD_MIN_DAYS = 365;
// --- end am-audit-rules ---
/** Shared, read-only: the SMTP login emails are sent with (the app reads this exact name). */
const SHARED_SMTP_PARAMETER = "/aster/stage1/nonclinical/rest/smtp";

export function validateOwnUatInputs(i: OwnUatInputs): void {
  if (
    !/^[a-z0-9]{1,16}$/.test(i.suffix) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(i.artifactBucket) ||
    !/^[A-Za-z0-9/_.-]+\.zip$/.test(i.artifactKey) ||
    !/^[a-f0-9]{64}$/.test(i.artifactSha256) ||
    !Number.isSafeInteger(i.admissionVersion) ||
    i.admissionVersion < 1 ||
    (i.connector !== undefined &&
      (!/^[a-z][a-z0-9-]{0,62}$/.test(i.connector.redshiftClusterId) ||
        !/^[a-z_][a-z0-9_$]{0,126}$/.test(i.connector.redshiftDatabase) ||
        (i.connector.dbUsers !== undefined &&
          !Object.values(i.connector.dbUsers).every((u) =>
            /^[a-z_][a-z0-9_]{0,62}$/.test(u),
          ))))
  )
    throw Error("Own UAT inputs invalid");
}

/** The names this copy uses; they must match what the runtime derives from ASTER_DEPLOY_SUFFIX. */
export function ownUatNames(suffix: string) {
  const s = `-${suffix}`;
  return {
    tables: {
      auth: `aster-stage1-nonclinical-rest-auth${s}`,
      governance: `aster-stage1-nonclinical-rest-governance${s}`,
      config: `aster-stage1-nonclinical-rest-config${s}`,
    },
    figureCache: `aster-stage1-octa-figure-cache${s}`,
    parameterPath: `/aster/stage1/nonclinical/rest${s}`,
    apiFunction: `aster-stage1-nonclinical-rest-api${s}`,
    warmFunction: `aster-stage1-octa-warm${s}`,
    restApi: `aster-stage1-nonclinical-rest-uat${s}`,
  };
}

export class OwnUatStack extends Stack {
  /** Exposed so a wrapping stack (production) can add backups and alarms. */
  readonly tables: Record<"auth" | "governance" | "config", ddb.Table>;
  readonly apiFunction: lambda.Function;
  readonly warmFunction: lambda.Function;
  readonly restApiName: string;
  readonly apiLogs: logs.LogGroup;
  readonly warmLogs: logs.LogGroup;
  /** The connector's alarm topic (connector mode only). */
  readonly alerts?: sns.Topic;

  constructor(
    scope: Construct,
    id: string,
    i: OwnUatInputs,
    props: StackProps,
  ) {
    // No CDK bootstrap in the shared account: the ZIP is uploaded first, like the original stack.
    super(scope, id, { ...props, synthesizer: new BootstraplessSynthesizer() });
    const account = props.env?.account;
    if (
      typeof account !== "string" ||
      !/^\d{12}$/.test(account) ||
      props.env?.region !== REGION
    )
      throw Error("Own UAT needs an explicit 12-digit account in ap-south-1");
    validateOwnUatInputs(i);
    const names = ownUatNames(i.suffix);

    // ---- Tables (on demand: cents at 50 users).
    const table = (logical: string, name: string, sortKey: boolean) =>
      new ddb.Table(this, logical, {
        tableName: name,
        partitionKey: { name: "pk", type: ddb.AttributeType.STRING },
        ...(sortKey
          ? { sortKey: { name: "sk", type: ddb.AttributeType.STRING } }
          : {}),
        billingMode: ddb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: "ttl",
        encryption: ddb.TableEncryption.AWS_MANAGED,
        pointInTimeRecoverySpecification: {
          pointInTimeRecoveryEnabled: sortKey,
        },
        deletionProtection: sortKey,
        removalPolicy: sortKey ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      });
    const auth = table("AuthTable", names.tables.auth, true);
    const governance = table("GovernanceTable", names.tables.governance, true);
    const config = table("ConfigTable", names.tables.config, true);
    this.tables = { auth, governance, config };
    this.restApiName = names.restApi;
    const dbUsers: ConnectorDbUsers = i.connector?.dbUsers ?? {
      reader: CC_AI_READER,
      readerMasked: `${CC_AI_READER}_m`,
      refresher: CC_AI_REFRESHER,
    };
    const figureCache = table("FigureCacheTable", names.figureCache, false);

    // ---- API Gateway REST, stage "uat" (the app checks both).
    const restApi = new api.RestApi(this, "RestApi", {
      restApiName: names.restApi,
      endpointTypes: [api.EndpointType.REGIONAL],
      binaryMediaTypes: ["*/*"],
      deploy: false,
      cloudWatchRole: false,
    });
    const apiHost = `${restApi.restApiId}.execute-api.${REGION}.amazonaws.com`;

    // ---- CloudFront: the address people open (https://<domain>/uat/).
    const admissionStore = new cf.KeyValueStore(this, "AdmissionStore", {
      comment: 'Key "admission": the Basic header value for aster-uat',
    });
    const viewerFn = new cf.Function(this, "AdmissionFunction", {
      runtime: cf.FunctionRuntime.JS_2_0,
      keyValueStore: admissionStore,
      comment: "Adds the admission header and maps Origin to the API host",
      code: cf.FunctionCode.fromInline(
        [
          "import cf from 'cloudfront';",
          "const kvs = cf.kvs();",
          `const API_ORIGIN = 'https://${apiHost}';`,
          "async function handler(event) {",
          "  const request = event.request;",
          // The connector's own paths carry their own sign-in: keep the caller's bearer token.
          ...(i.connector
            ? [
                String.raw`  if (/^(\/uat)?\/(mcp|oauth\/(register|authorize|token)|\.well-known\/oauth-[a-z-]+(\/[A-Za-z0-9_-]+)*)$/.test(request.uri)) {`,
                "    const origin = request.headers['origin'];",
                "    if (origin && origin.value === 'https://' + event.context.distributionDomainName)",
                "      request.headers['origin'] = { value: API_ORIGIN };",
                "    return request;",
                "  }",
              ]
            : []),
          "  let admission;",
          "  try { admission = await kvs.get('admission'); } catch (e) {",
          "    return { statusCode: 503, statusDescription: 'Service Unavailable' };",
          "  }",
          "  request.headers['authorization'] = { value: admission };",
          "  const origin = request.headers['origin'];",
          "  if (origin && origin.value === 'https://' + event.context.distributionDomainName)",
          "    request.headers['origin'] = { value: API_ORIGIN };",
          "  return request;",
          "}",
        ].join("\n"),
      ),
    });
    // Nothing shared is cached: TTL 0 by default, and the key carries the session cookie.
    const cachePolicy = new cf.CachePolicy(this, "NoSharedCache", {
      defaultTtl: Duration.seconds(0),
      minTtl: Duration.seconds(0),
      maxTtl: Duration.seconds(1),
      headerBehavior: cf.CacheHeaderBehavior.allowList("authorization"),
      cookieBehavior: cf.CacheCookieBehavior.all(),
      queryStringBehavior: cf.CacheQueryStringBehavior.all(),
    });
    const behavior = (originPath?: string): cf.BehaviorOptions => ({
      origin: new origins.HttpOrigin(apiHost, {
        protocolPolicy: cf.OriginProtocolPolicy.HTTPS_ONLY,
        ...(originPath ? { originPath } : {}),
      }),
      viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cf.AllowedMethods.ALLOW_ALL,
      cachePolicy,
      originRequestPolicy: cf.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      functionAssociations: [
        {
          function: viewerFn,
          eventType: cf.FunctionEventType.VIEWER_REQUEST,
        },
      ],
    });
    const distribution = new cf.Distribution(this, "Site", {
      comment: `OCTA UAT (${i.suffix})`,
      priceClass: cf.PriceClass.PRICE_CLASS_200,
      defaultBehavior: behavior(),
      // OAuth discovery at the host root (RFC 8414 / 9728) reaches stage "uat" for the connector.
      ...(i.connector
        ? { additionalBehaviors: { "/.well-known/*": behavior("/uat") } }
        : {}),
    });
    const appUrl = `https://${distribution.distributionDomainName}/uat/`;

    // ---- Lambdas: one ZIP, two handlers. arm64 is ~20% cheaper; no provisioned concurrency.
    // Like the original, they run outside a VPC and reach Redshift's public endpoint: no NAT cost.
    const code = lambda.Code.fromBucket(
      s3.Bucket.fromBucketName(this, "Artifacts", i.artifactBucket),
      i.artifactKey,
    );
    const baseEnv = {
      ASTER_DEPLOY_SUFFIX: i.suffix,
      ASTER_RUNTIME_PROFILE: "nonclinical",
      AWS_ACCOUNT_ID: account,
      ASTER_AUTH_TABLE_NAME: names.tables.auth,
      ASTER_GOVERNANCE_TABLE_NAME: names.tables.governance,
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: names.tables.config,
      ASTER_OCTA_FIGURE_CACHE_TABLE: names.figureCache,
      OCTA_APP_URL: appUrl,
      ...(i.connector
        ? {
            ASTER_SHARED_TABLES_READ_ONLY: "1",
            CC_AI_CLUSTER_ID: i.connector.redshiftClusterId,
            CC_AI_DATABASE: i.connector.redshiftDatabase,
          }
        : {}),
      APP_RELEASE_ID: i.artifactSha256,
      NODE_ENV: "production",
    };
    // --- am-demo-mcp ---
    const demo = !!i.connector?.demo;
    // --- end am-demo-mcp ---
    const role = (logical: string) => {
      const r = new iam.Role(this, logical, {
        assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName(
            "service-role/AWSLambdaBasicExecutionRole",
          ),
        ],
      });
      r.addToPolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [
            `arn:aws:ssm:${REGION}:${account}:parameter${names.parameterPath}/*`,
            // --- am-demo-mcp --- the demo copy never reads the shared Redshift login
            ...(demo
              ? []
              : [
                  `arn:aws:ssm:${REGION}:${account}:parameter${SHARED_REDSHIFT_PARAMETER}`,
                ]),
            // --- end am-demo-mcp ---
            `arn:aws:ssm:${REGION}:${account}:parameter${SHARED_SMTP_PARAMETER}`,
          ],
        }),
      );
      for (const t of [auth, governance, config, figureCache])
        t.grantReadWriteData(r);
      return r;
    };
    const apiRole = role("ApiRole");
    if (i.connector) {
      // Open SQL as cc_ai_reader only (it can read schema cc_ai and nothing else).
      const cluster = `arn:aws:redshift:${REGION}:${account}`;
      apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ["redshift:GetClusterCredentials"],
          resources: [
            `${cluster}:dbuser:${i.connector.redshiftClusterId}/${dbUsers.reader}`,
            `${cluster}:dbuser:${i.connector.redshiftClusterId}/${dbUsers.readerMasked}`,
            `${cluster}:dbname:${i.connector.redshiftClusterId}/${i.connector.redshiftDatabase}`,
          ],
        }),
      );
      apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ["redshift-data:ExecuteStatement"],
          resources: [`${cluster}:cluster:${i.connector.redshiftClusterId}`],
        }),
      );
      apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: [
            "redshift-data:DescribeStatement",
            "redshift-data:GetStatementResult",
          ],
          resources: ["*"],
          conditions: {
            StringEquals: {
              "redshift-data:statement-owner-iam-userid": "${aws:userid}",
            },
          },
        }),
      );
    }
    const apiFn = new lambda.Function(this, "ApiFunction", {
      functionName: names.apiFunction,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "apps/api/dist/nonclinical-rest-entry.restHandler",
      code,
      memorySize: 1024,
      timeout: Duration.seconds(25),
      reservedConcurrentExecutions: 30,
      role: apiRole,
      environment: {
        ...baseEnv,
        ...(i.connector
          ? {
              CC_AI_CLUSTER_ID: i.connector.redshiftClusterId,
              CC_AI_DATABASE: i.connector.redshiftDatabase,
              CC_AI_DB_USER: dbUsers.reader,
              CC_AI_DB_USER_MASKED: dbUsers.readerMasked,
              CONNECTOR_PUBLIC_URL: `https://${distribution.distributionDomainName}/uat`,
            }
          : {}),
        ASTER_ROLE_IDS: "nonclinical-admin,nonclinical-viewer",
        ALLOWED_ORIGIN: `https://${apiHost}`,
        API_GATEWAY_HOST: apiHost,
        REST_API_ID: restApi.restApiId,
        ADMISSION_PARAMETER_VERSION: String(i.admissionVersion),
      },
      logGroup: (this.apiLogs = new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      })),
    });
    this.apiFunction = apiFn;
    const warmRole = role("WarmRole");
    const warmLogs = new logs.LogGroup(this, "WarmLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.warmLogs = warmLogs;
    // --- am-demo-mcp --- no job runs in the demo copy, so its warm Lambda gets no Redshift grant
    if (i.connector && !demo) {
      // --- end am-demo-mcp ---
      // The daily D-1 rebuild: start CALL cc_ai.refresh_daily() as cc_ai_refresher (it may run that only).
      const cluster = `arn:aws:redshift:${REGION}:${account}`;
      warmRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ["redshift:GetClusterCredentials"],
          resources: [
            `${cluster}:dbuser:${i.connector.redshiftClusterId}/${dbUsers.refresher}`,
            `${cluster}:dbuser:${i.connector.redshiftClusterId}/${dbUsers.reader}`,
            `${cluster}:dbname:${i.connector.redshiftClusterId}/${i.connector.redshiftDatabase}`,
          ],
        }),
      );
      warmRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ["redshift-data:ExecuteStatement"],
          resources: [`${cluster}:cluster:${i.connector.redshiftClusterId}`],
        }),
      );
    }
    // --- am-demo-mcp ---
    if (i.connector && !demo)
      // --- end am-demo-mcp ---
      warmRole.addToPolicy(
        new iam.PolicyStatement({
          actions: [
            "redshift-data:DescribeStatement",
            "redshift-data:GetStatementResult",
          ],
          resources: ["*"],
          conditions: {
            StringEquals: {
              "redshift-data:statement-owner-iam-userid": "${aws:userid}",
            },
          },
        }),
      );
    const warmFn = new lambda.Function(this, "WarmFunction", {
      functionName: names.warmFunction,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "apps/api/dist/octa/platform/scheduled-entry.scheduledHandler",
      code,
      memorySize: 512,
      timeout: Duration.seconds(900),
      reservedConcurrentExecutions: 1,
      role: warmRole,
      environment: baseEnv,
      logGroup: warmLogs,
      // Production only: the refresh signs in as its own user (the app's default is cc_ai_refresher).
      ...(i.connector?.dbUsers
        ? {
            environment: {
              ...baseEnv,
              CC_AI_REFRESH_USER: dbUsers.refresher,
              CC_AI_DB_USER: dbUsers.reader,
            },
          }
        : {}),
    });
    this.warmFunction = warmFn;

    // --- am-audit-rules --- the locked record (US-4.19), connector mode only. Object Lock in compliance mode:
    // no one, the root user included, can change or delete an entry before its retain-until date. Each entry
    // carries its own date (setting audit.retention_days); the bucket's default is the floor. The Lambdas
    // may only add entries and read them: no delete, no retention or lock change, no governance bypass.
    if (i.connector) {
      const locked = new s3.Bucket(this, "LockedRecordBucket", {
        bucketName: `aster-stage1-locked-record-${i.suffix}-${account}`,
        objectLockEnabled: true,
        objectLockDefaultRetention: s3.ObjectLockRetention.compliance(
          Duration.days(LOCKED_RECORD_MIN_DAYS),
        ),
        versioned: true,
        encryption: s3.BucketEncryption.S3_MANAGED,
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      locked.addToResourcePolicy(
        new iam.PolicyStatement({
          sid: "DenyLockChanges",
          effect: iam.Effect.DENY,
          principals: [new iam.AnyPrincipal()],
          actions: [
            "s3:PutBucketObjectLockConfiguration",
            // Integrator: s3:PutObjectRetention is not denied. S3 checks it on every PutObject that carries
            // its own retain-until date, so denying it refused every entry. In compliance mode a date can
            // only be lengthened, never shortened or removed, so allowing it does not loosen the lock.
            "s3:PutObjectLegalHold",
            "s3:BypassGovernanceRetention",
            "s3:DeleteObjectVersion",
          ],
          resources: [locked.bucketArn, locked.arnForObjects("*")],
        }),
      );
      for (const r of [apiRole, warmRole])
        r.addToPolicy(
          new iam.PolicyStatement({
            actions: ["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject"],
            resources: [locked.arnForObjects("locked/*")],
          }),
        );
      apiFn.addEnvironment("LOCKED_RECORD_BUCKET", locked.bucketName);
      warmFn.addEnvironment("LOCKED_RECORD_BUCKET", locked.bucketName);
    }
    // --- end am-audit-rules ---

    // --- am-actions-ux --- evidence files on actions (PRD US-1.10), connector mode only. Private, encrypted,
    // TLS only; the API may add a file and read it, never delete or overwrite (IfNoneMatch on every put).
    // Kept on stack delete; old versions expire after a year so a mistaken upload does not live forever.
    if (i.connector) {
      const files = new s3.Bucket(this, "ActionFilesBucket", {
        bucketName: `aster-stage1-action-files-${i.suffix}-${account}`,
        versioned: true,
        encryption: s3.BucketEncryption.S3_MANAGED,
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        removalPolicy: RemovalPolicy.RETAIN,
        lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(365) }],
      });
      apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ["s3:PutObject", "s3:GetObject"],
          resources: [files.arnForObjects("actions/*")],
        }),
      );
      apiFn.addEnvironment("EVIDENCE_FILES_BUCKET", files.bucketName);
    }
    // --- end am-actions-ux ---

    // ---- API: root and {proxy+}, ANY, Lambda proxy; stage "uat", throttled.
    const integration = new api.LambdaIntegration(apiFn, { proxy: true });
    restApi.root.addMethod("ANY", integration);
    restApi.root.addResource("{proxy+}").addMethod("ANY", integration);
    const deployment = new api.Deployment(this, "Deployment", {
      api: restApi,
    });
    deployment.addToLogicalId(i.artifactSha256);
    new api.Stage(this, "UatStage", {
      deployment,
      stageName: "uat",
      throttlingRateLimit: 30,
      throttlingBurstLimit: 60,
      metricsEnabled: false,
    });

    // ---- Warm schedule. The shared summary table is rebuilt at :45 UTC by the original's
    // refresh job, so this copy only reads it: warm at :55, with a :20 fallback. A warm-up also
    // rebuilds the patient lists' own table, care.octa_list_leads, if its last scheduled rebuild
    // (below) was missed.
    // The connector copy keeps only its own jobs (D-1 refresh, parity check): no dashboard warm-ups,
    // and no scheduled reports or WhatsApp sends that would repeat what ccmain already sends.
    const slim = !!i.connector;
    for (const [logical, minute] of slim
      ? []
      : ([
          ["WarmAfterRefresh", "55"],
          ["WarmFallback", "20"],
        ] as const))
      new events.Rule(this, logical, {
        schedule: events.Schedule.cron({ minute }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "warm",
            }),
            retryAttempts: 0,
          }),
        ],
      });
    // The patient lists' table at 9 am, noon, 3 pm, 6 pm and 9 pm IST (UTC+5:30): 03:30 to 15:30 UTC.
    // The connector copy's D-1 tables, daily at 09:45 IST (04:15 UTC), after ccmain's 9 am rebuild
    // of care.octa_list_leads and the overnight HIS and OCTA loads.
    // --- am-demo-mcp --- the demo copy has no scheduled jobs (its snapshot is rebuilt on demand)
    if (i.connector && !demo)
      // --- end am-demo-mcp ---
      new events.Rule(this, "CcAiDailyRefresh", {
        schedule: events.Schedule.cron({ minute: "15", hour: "4" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "cc-ai-refresh",
            }),
            retryAttempts: 1,
          }),
        ],
      });
    // Nightly parity at 10:30 IST, after the refresh: cc_ai against Command Center's own engine for
    // last month, per unit; a gap or a stale refresh logs cc_ai_parity_mismatch, which raises the alarm.
    // --- am-demo-mcp ---
    if (i.connector && !demo) {
      // --- end am-demo-mcp ---
      new events.Rule(this, "CcAiParity", {
        schedule: events.Schedule.cron({ minute: "0", hour: "5" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "cc-ai-parity",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // Action MCP feed check (am-feedgate, US-0.4/0.11) at 10:00 IST, after the 09:45 refresh. Parity at
      // 10:30 runs it again, so a refresh that finishes late is still checked the same morning.
      new events.Rule(this, "CcAiFeedCheck", {
        schedule: events.Schedule.cron({ minute: "30", hour: "4" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "cc-ai-feed-check",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- am-review --- the daily digest and the weekly review pack (US-1.20, US-1.23). Hourly on the IST
      // hour (UTC :30); each job reads its own day, hour and switches from the versioned settings and claims
      // once per day or week, so the extra wake-ups send nothing.
      for (const [logical, job] of [
        ["ActionDigest", "digest"],
        ["ActionReviewPack", "review-pack"],
      ] as const)
        new events.Rule(this, logical, {
          schedule: events.Schedule.cron({ minute: "30" }),
          targets: [
            new targets.LambdaFunction(warmFn, {
              event: events.RuleTargetInput.fromObject({
                octaScheduled: true,
                job,
              }),
              retryAttempts: 0,
            }),
          ],
        });
      // --- end am-review ---
      // --- am-staff-wa --- hourly on the IST hour: staff WhatsApp messages held by quiet hours go once they
      // end (the quiet hours are settings; each message keeps its key, so a wake-up never sends twice).
      new events.Rule(this, "ActionStaffWaFlush", {
        schedule: events.Schedule.cron({ minute: "30" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "staff-wa-flush",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- end am-staff-wa ---
      // --- am-detection --- Action MCP jobs (US-1.5-1.7, 1.9, 1.12, 1.13, 1.16), after the 10:00 IST feed
      // check: detection 10:15, verification 10:20, escalation 10:25 IST. Escalation acts on working days only.
      for (const [logical, minute, job] of [
        ["ActionDetect", "45", "action-detect"],
        ["ActionVerify", "50", "action-verify"],
        ["ActionEscalate", "55", "action-escalate"],
      ] as const)
        new events.Rule(this, logical, {
          schedule: events.Schedule.cron({ minute, hour: "4" }),
          targets: [
            new targets.LambdaFunction(warmFn, {
              event: events.RuleTargetInput.fromObject({
                octaScheduled: true,
                job,
              }),
              retryAttempts: 0,
            }),
          ],
        });
      // --- end am-detection ---
      // --- am-worklist --- the SLM worklist (US-2.4-2.13): hourly on the IST half hour (UTC :00), so the
      // 09:30 worklist time is met on the hour it names; times are settings, and each day is claimed once.
      new events.Rule(this, "ActionWorklist", {
        schedule: events.Schedule.cron({ minute: "0" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "worklist",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- end am-worklist ---
      // --- integrator --- am-crm-adapter's bulk pipeline transfers: every 15 minutes; batch size and the
      // allowed hours are settings, a failure pauses the run, and every route defaults to manual.
      new events.Rule(this, "ActionCrmTransfers", {
        schedule: events.Schedule.cron({ minute: "*/15" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "crm-transfers",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- end integrator ---
      // --- am-rpa --- the OCTA robot's nightly smoke test (US-4.17): hourly on the IST hour (UTC :30); the
      // job runs once a day at crm.robot.smoke_hour and reports "not configured" without a test lead.
      new events.Rule(this, "ActionCrmRobotSmoke", {
        schedule: events.Schedule.cron({ minute: "30" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "crm-robot-smoke",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- end am-rpa ---
      // --- am-journey-engine --- the journey step runner every 15 minutes (due steps, replies' no-reply rule,
      // the patient queue, auto-pause); its daily pass (converted, stuck check, triggers) claims once a day after
      // the hour in setting journeys.daily_pass_hour. Each message has a claimed key, so a run never sends twice.
      new events.Rule(this, "ActionJourneys", {
        schedule: events.Schedule.cron({ minute: "*/15" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "journeys",
            }),
            retryAttempts: 0,
          }),
        ],
      });
      // --- end am-journey-engine ---
      const mismatch = new logs.MetricFilter(this, "CcAiParityMismatch", {
        logGroup: warmLogs,
        filterPattern: logs.FilterPattern.literal('"cc_ai_parity_mismatch"'),
        metricNamespace: "AsterConnector",
        metricName: `ParityMismatch-${i.suffix}`,
        metricValue: "1",
      });
      const alerts = new sns.Topic(this, "ConnectorAlerts", {
        displayName: `Command Center connector (${i.suffix})`,
      });
      this.alerts = alerts;
      if (i.connector.alertEmail)
        alerts.addSubscription(
          new subs.EmailSubscription(i.connector.alertEmail),
        );
      new cloudwatch.Alarm(this, "CcAiParityAlarm", {
        alarmDescription:
          "The connector's cc_ai figures differ from Command Center's engine, or the D-1 refresh is stale.",
        metric: mismatch.metric({
          statistic: "Sum",
          period: Duration.hours(6),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(alerts));
      new CfnOutput(this, "ConnectorAlertsTopic", { value: alerts.topicArn });
    }
    if (!i.connector)
      new events.Rule(this, "ListLeadsRefresh", {
        schedule: events.Schedule.cron({ minute: "30", hour: "3,6,9,12,15" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "list-leads",
            }),
            retryAttempts: 0,
          }),
        ],
      });

    // ---- Scheduled reports, follow-up nudges and alerts (platform/scheduler.ts): hourly, on the hour.
    if (!slim)
      new events.Rule(this, "ScheduledWorkHourly", {
        schedule: events.Schedule.cron({ minute: "0" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "scheduled",
            }),
            retryAttempts: 0,
          }),
        ],
      });
    // ---- WhatsApp triggers (phase 2): the engine wakes every 15 minutes and decides what is due.
    if (!slim)
      new events.Rule(this, "WhatsAppTriggerTick", {
        schedule: events.Schedule.cron({ minute: "*/15" }),
        targets: [
          new targets.LambdaFunction(warmFn, {
            event: events.RuleTargetInput.fromObject({
              octaScheduled: true,
              job: "triggers",
            }),
            retryAttempts: 0,
          }),
        ],
      });

    // ---- First load after every deploy: CloudFormation calls the warm Lambda once per release
    // (a new artifactSha256 is an Update). The Lambda answers CloudFormation before it warms, so
    // the stack never waits on the warm-up; the API's first page then reads a filled cache.
    if (!slim) {
      const warmAfterDeploy = new CfnResource(this, "WarmAfterDeploy", {
        type: "Custom::OctaWarmAfterDeploy",
        properties: {
          ServiceToken: warmFn.functionArn,
          Release: i.artifactSha256,
        },
      });
      warmAfterDeploy.node.addDependency(apiFn);
    }

    new CfnOutput(this, "SiteUrl", { value: appUrl });
    new CfnOutput(this, "AdmissionStoreArn", {
      value: admissionStore.keyValueStoreArn,
    });
    new CfnOutput(this, "DistributionId", {
      value: distribution.distributionId,
    });
    new CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "WarmFunctionName", { value: warmFn.functionName });
  }
}
