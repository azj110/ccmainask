import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  aws_apigateway as api,
  aws_cloudfront as cf,
  aws_cloudfront_origins as origins,
  aws_dynamodb as ddb,
  aws_ec2 as ec2,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_redshift as redshift,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

/**
 * A separate, low-cost copy of the OCTA UAT site in its own AWS account.
 *
 * Browser → CloudFront (adds the admission header from a KeyValueStore, maps Origin)
 *        → API Gateway REST stage "uat" → API Lambda (in a private VPC, no NAT)
 * EventBridge (:55 and :20 UTC) → warm Lambda → fills the DynamoDB figure cache
 * Both Lambdas reach Redshift through a Redshift-managed VPC endpoint to the shared
 * cluster in the data account, once that account has authorised this one.
 *
 * Secrets never enter the template: the admission header value goes into the KeyValueStore,
 * and the SSM SecureStrings (admission digests, session HMAC, Redshift login) are put by hand.
 */
export type OwnUatInputs = {
  /** Local path of the release ZIP (apps/api/dist, node_modules, web-assets.json). */
  artifactZip: string;
  /** sha256 of the ZIP, used as APP_RELEASE_ID. */
  artifactSha256: string;
  /** Version of /aster/stage1/nonclinical/rest/auth/basic-digests to pin. */
  admissionVersion: number;
  /** Shared Redshift cluster, its owning account, and whether access is authorised yet. */
  redshift?: { clusterIdentifier: string; ownerAccount: string };
};

const REGION = "ap-south-1";
const PREFIX = "aster-stage1-nonclinical-rest";
// The runtime only accepts these exact table names (REST_NONCLINICAL_TABLES).
const TABLES = {
  auth: `${PREFIX}-auth`,
  governance: `${PREFIX}-governance`,
  config: `${PREFIX}-config`,
} as const;
const FIGURE_CACHE_TABLE = "aster-stage1-octa-figure-cache";
const PARAMETER_PATH = "/aster/stage1/nonclinical/rest";

export function validateOwnUatInputs(i: OwnUatInputs): void {
  if (
    !i.artifactZip.endsWith(".zip") ||
    !/^[a-f0-9]{64}$/.test(i.artifactSha256) ||
    !Number.isSafeInteger(i.admissionVersion) ||
    i.admissionVersion < 1 ||
    (i.redshift &&
      (!/^[a-z][a-z0-9-]{0,62}$/.test(i.redshift.clusterIdentifier) ||
        !/^\d{12}$/.test(i.redshift.ownerAccount)))
  )
    throw Error("Own UAT inputs invalid");
}

export class OwnUatStack extends Stack {
  /** Fixed AZs, so synth needs no account lookup. */
  override get availabilityZones(): string[] {
    return ["ap-south-1a", "ap-south-1b"];
  }
  constructor(
    scope: Construct,
    id: string,
    i: OwnUatInputs,
    props: StackProps,
  ) {
    super(scope, id, props);
    const account = props.env?.account;
    if (
      typeof account !== "string" ||
      !/^\d{12}$/.test(account) ||
      props.env?.region !== REGION
    )
      throw Error("Own UAT needs an explicit 12-digit account in ap-south-1");
    validateOwnUatInputs(i);
    if (i.redshift?.ownerAccount === account)
      throw Error("Use the managed endpoint only across accounts");

    // ---- Network: private subnets only. No NAT gateway (the largest avoidable cost).
    const vpc = new ec2.Vpc(this, "Vpc", {
      availabilityZones: ["ap-south-1a", "ap-south-1b"],
      natGateways: 0,
      subnetConfiguration: [
        {
          name: "private",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
    });
    const subnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
    });
    const lambdaSg = new ec2.SecurityGroup(this, "LambdaSg", {
      vpc,
      description: "OCTA Lambdas",
      allowAllOutbound: true,
    });
    // DynamoDB: free gateway endpoint.
    vpc.addGatewayEndpoint("DynamoDb", {
      service: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
    });
    // SSM: one interface endpoint in one AZ (about $7–8/month); reachable from both subnets.
    const endpointSg = new ec2.SecurityGroup(this, "EndpointSg", {
      vpc,
      description: "SSM endpoint",
      allowAllOutbound: false,
    });
    endpointSg.addIngressRule(lambdaSg, ec2.Port.tcp(443), "Lambdas to SSM");
    vpc.addInterfaceEndpoint("Ssm", {
      service: ec2.InterfaceVpcEndpointAwsService.SSM,
      subnets: { subnets: [subnets.subnets[0]] },
      securityGroups: [endpointSg],
      privateDnsEnabled: true,
    });

    // ---- Redshift-managed VPC endpoint to the shared cluster (only once authorised).
    if (i.redshift) {
      const redshiftSg = new ec2.SecurityGroup(this, "RedshiftEndpointSg", {
        vpc,
        description: "Redshift managed endpoint",
        allowAllOutbound: false,
      });
      redshiftSg.addIngressRule(
        lambdaSg,
        ec2.Port.tcp(5439),
        "Lambdas to Redshift",
      );
      const subnetGroup = new redshift.CfnClusterSubnetGroup(
        this,
        "RedshiftSubnets",
        {
          description: "OCTA own UAT Redshift endpoint",
          subnetIds: subnets.subnetIds,
        },
      );
      const endpoint = new redshift.CfnEndpointAccess(
        this,
        "RedshiftEndpoint",
        {
          endpointName: "octa-own-uat",
          clusterIdentifier: i.redshift.clusterIdentifier,
          resourceOwner: i.redshift.ownerAccount,
          subnetGroupName: subnetGroup.ref,
          vpcSecurityGroupIds: [redshiftSg.securityGroupId],
        },
      );
      new CfnOutput(this, "RedshiftEndpointAddress", {
        value: endpoint.attrAddress,
        description: `Put this as "host" in ${PARAMETER_PATH}/redshift`,
      });
    }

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
    const auth = table("AuthTable", TABLES.auth, true);
    const governance = table("GovernanceTable", TABLES.governance, true);
    const config = table("ConfigTable", TABLES.config, true);
    const figureCache = table("FigureCacheTable", FIGURE_CACHE_TABLE, false);

    // ---- API Gateway REST, stage "uat" (the app checks both).
    const restApi = new api.RestApi(this, "RestApi", {
      restApiName: `${PREFIX}-uat`,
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
    const distribution = new cf.Distribution(this, "Site", {
      comment: "OCTA own UAT",
      priceClass: cf.PriceClass.PRICE_CLASS_200,
      defaultBehavior: {
        origin: new origins.HttpOrigin(apiHost, {
          protocolPolicy: cf.OriginProtocolPolicy.HTTPS_ONLY,
        }),
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cf.AllowedMethods.ALLOW_ALL,
        cachePolicy,
        originRequestPolicy:
          cf.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        functionAssociations: [
          {
            function: viewerFn,
            eventType: cf.FunctionEventType.VIEWER_REQUEST,
          },
        ],
      },
    });
    const appUrl = `https://${distribution.distributionDomainName}/uat/`;

    // ---- Lambdas: one ZIP, two handlers. arm64 is ~20% cheaper; no provisioned concurrency.
    const code = lambda.Code.fromAsset(i.artifactZip);
    const parameterArn = `arn:aws:ssm:${REGION}:${account}:parameter${PARAMETER_PATH}/*`;
    const baseEnv = {
      ASTER_RUNTIME_PROFILE: "nonclinical",
      AWS_ACCOUNT_ID: account,
      ASTER_AUTH_TABLE_NAME: TABLES.auth,
      ASTER_GOVERNANCE_TABLE_NAME: TABLES.governance,
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: TABLES.config,
      ASTER_OCTA_FIGURE_CACHE_TABLE: FIGURE_CACHE_TABLE,
      OCTA_APP_URL: appUrl,
      APP_RELEASE_ID: i.artifactSha256,
      NODE_ENV: "production",
    };
    const role = (logical: string) => {
      const r = new iam.Role(this, logical, {
        assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName(
            "service-role/AWSLambdaVPCAccessExecutionRole",
          ),
        ],
      });
      r.addToPolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [parameterArn],
        }),
      );
      for (const t of [auth, governance, config, figureCache])
        t.grantReadWriteData(r);
      return r;
    };
    const apiFn = new lambda.Function(this, "ApiFunction", {
      functionName: `${PREFIX}-api`,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "apps/api/dist/nonclinical-rest-entry.restHandler",
      code,
      memorySize: 1024,
      timeout: Duration.seconds(25),
      reservedConcurrentExecutions: 30,
      role: role("ApiRole"),
      vpc,
      vpcSubnets: { subnets: subnets.subnets },
      securityGroups: [lambdaSg],
      environment: {
        ...baseEnv,
        ASTER_ROLE_IDS: "nonclinical-admin,nonclinical-viewer",
        ALLOWED_ORIGIN: `https://${apiHost}`,
        API_GATEWAY_HOST: apiHost,
        REST_API_ID: restApi.restApiId,
        ADMISSION_PARAMETER_VERSION: String(i.admissionVersion),
      },
      logGroup: new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    const warmFn = new lambda.Function(this, "WarmFunction", {
      functionName: "aster-stage1-octa-warm",
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "apps/api/dist/octa/platform/scheduled-entry.scheduledHandler",
      code,
      memorySize: 512,
      timeout: Duration.seconds(900),
      reservedConcurrentExecutions: 1,
      role: role("WarmRole"),
      vpc,
      vpcSubnets: { subnets: subnets.subnets },
      securityGroups: [lambdaSg],
      environment: baseEnv,
      logGroup: new logs.LogGroup(this, "WarmLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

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

    // ---- Warm schedule. The shared summary table is rebuilt at :45 UTC by the data
    // account's own job, so this copy only reads: warm at :55, with a :20 fallback.
    for (const [logical, minute] of [
      ["WarmAfterRefresh", "55"],
      ["WarmFallback", "20"],
    ] as const)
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

    new CfnOutput(this, "SiteUrl", { value: appUrl });
    new CfnOutput(this, "AdmissionStoreArn", {
      value: admissionStore.keyValueStoreArn,
    });
    new CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "WarmFunctionName", { value: warmFn.functionName });
  }
}
