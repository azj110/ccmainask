import { createHash } from "node:crypto";
import {
  BootstraplessSynthesizer,
  RemovalPolicy,
  Stack,
  aws_apigateway as api,
  aws_dynamodb as ddb,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_wafv2 as waf,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

const region = "ap-south-1";
/** The original UAT account, or a separate copy's own account passed as `-c account=<12 digits>`. */
const check = (props: StackProps): string => {
  const account = props.env?.account;
  if (
    typeof account !== "string" ||
    !/^\d{12}$/.test(account) ||
    props.env?.region !== region
  )
    throw Error("Approved account/region only");
  return account;
};
/** Phase one has no method, stage, permission or public Lambda URL: read back TLS before proceeding. */
export class RestBootstrapStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, { ...props, synthesizer: new BootstraplessSynthesizer() });
    check(props);
    new api.CfnRestApi(this, "StrictRestApi", {
      name: "aster-stage1-nonclinical-rest-uat",
      endpointConfiguration: { types: ["REGIONAL"] },
      disableExecuteApiEndpoint: false,
      securityPolicy: "SecurityPolicy_TLS13_1_2_PFS_PQ_2025_09",
      endpointAccessMode: "STRICT",
      binaryMediaTypes: ["*/*"],
    });
  }
}
export type RestRuntimeInputs = {
  apiId: string;
  rootResourceId: string;
  roleArn: string;
  cloudWatchRoleArn: string;
  artifactBucket: string;
  artifactKey: string;
  artifactVersion: string;
  artifactSha256: string;
  admissionVersion: number;
};
export function validateRestInputs(
  i: RestRuntimeInputs,
  account = "417675911859",
): void {
  const role = new RegExp(
    `^arn:aws:iam::${account}:role\\/[A-Za-z0-9+=,.@_/-]+$`,
  );
  if (
    !/^\d{12}$/.test(account) ||
    !/^[a-z0-9]{10}$/.test(i.apiId) ||
    !/^[A-Za-z0-9]{1,32}$/.test(i.rootResourceId) ||
    !role.test(i.roleArn) ||
    !role.test(i.cloudWatchRoleArn) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(i.artifactBucket) ||
    !/^first-url\/[A-Za-z0-9/_-]+\.zip$/.test(i.artifactKey) ||
    !/^[A-Za-z0-9_.-]{1,128}$/.test(i.artifactVersion) ||
    !/^[a-f0-9]{64}$/.test(i.artifactSha256) ||
    !Number.isSafeInteger(i.admissionVersion) ||
    i.admissionVersion < 1
  )
    throw Error("Exact readback and immutable artifact required");
}
/** Phase two also requires read-back regional API Gateway Account CloudWatch role; no account mutation here. */
export class RestRuntimeStack extends Stack {
  constructor(
    scope: Construct,
    id: string,
    i: RestRuntimeInputs,
    props: StackProps,
  ) {
    super(scope, id, { ...props, synthesizer: new BootstraplessSynthesizer() });
    const account = check(props);
    validateRestInputs(i, account);
    const host = `${i.apiId}.execute-api.ap-south-1.amazonaws.com`;
    const variables = {
      ASTER_RUNTIME_PROFILE: "nonclinical",
      AWS_ACCOUNT_ID: account,
      ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-rest-auth",
      ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-rest-governance",
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME:
        "aster-stage1-nonclinical-rest-config",
      ASTER_ROLE_IDS: "nonclinical-admin,nonclinical-viewer",
      ALLOWED_ORIGIN: `https://${host}`,
      API_GATEWAY_HOST: host,
      REST_API_ID: i.apiId,
      ADMISSION_PARAMETER_VERSION: String(i.admissionVersion),
      APP_RELEASE_ID: i.artifactSha256,
      NODE_ENV: "production",
    };
    const fn = new lambda.CfnFunction(this, "NonclinicalHandler", {
      functionName: "aster-stage1-nonclinical-rest-api",
      runtime: "nodejs24.x",
      handler: "apps/api/dist/nonclinical-rest-entry.restHandler",
      role: i.roleArn,
      code: {
        s3Bucket: i.artifactBucket,
        s3Key: i.artifactKey,
        s3ObjectVersion: i.artifactVersion,
      },
      memorySize: 256,
      timeout: 15,
      reservedConcurrentExecutions: 10,
      environment: { variables },
    });
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          variables,
          role: i.roleArn,
          code: [
            i.artifactBucket,
            i.artifactKey,
            i.artifactVersion,
            i.artifactSha256,
          ],
        }),
      )
      .digest("hex")
      .slice(0, 20);
    const version = new lambda.CfnVersion(this, `PinnedVersion${fingerprint}`, {
      functionName: fn.ref,
      codeSha256: Buffer.from(i.artifactSha256, "hex").toString("base64"),
    });
    version.node.addDependency(fn);
    const alias = new lambda.CfnAlias(this, "UatAlias", {
      functionName: fn.ref,
      functionVersion: version.attrVersion,
      name: "uat",
    });
    new logs.LogGroup(this, "HandlerLogs", {
      logGroupName: `/aws/lambda/${fn.functionName}`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    for (const name of ["auth", "governance", "config"])
      new ddb.CfnTable(this, `${name}Table`, {
        tableName: `aster-stage1-nonclinical-rest-${name}`,
        billingMode: "PAY_PER_REQUEST",
        tableClass: "STANDARD",
        keySchema: [
          { attributeName: "pk", keyType: "HASH" },
          { attributeName: "sk", keyType: "RANGE" },
        ],
        attributeDefinitions: [
          { attributeName: "pk", attributeType: "S" },
          { attributeName: "sk", attributeType: "S" },
        ],
        timeToLiveSpecification: { attributeName: "ttl", enabled: true },
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        sseSpecification: {
          sseEnabled: true,
          sseType: "KMS",
          kmsMasterKeyId: "alias/aws/dynamodb",
        },
        deletionProtectionEnabled: true,
      });
    const integration = {
      type: "AWS_PROXY",
      integrationHttpMethod: "POST",
      uri: `arn:aws:apigateway:${region}:lambda:path/2015-03-31/functions/${alias.ref}/invocations`,
    };
    const proxy = new api.CfnResource(this, "ProxyResource", {
      restApiId: i.apiId,
      parentId: i.rootResourceId,
      pathPart: "{proxy+}",
    });
    const root = new api.CfnMethod(this, "RootAny", {
      restApiId: i.apiId,
      resourceId: i.rootResourceId,
      httpMethod: "ANY",
      authorizationType: "NONE",
      integration,
    });
    const proxyMethod = new api.CfnMethod(this, "ProxyAny", {
      restApiId: i.apiId,
      resourceId: proxy.ref,
      httpMethod: "ANY",
      authorizationType: "NONE",
      integration,
    });
    const deployment = new api.CfnDeployment(this, `Deployment${fingerprint}`, {
      restApiId: i.apiId,
    });
    deployment.node.addDependency(root);
    deployment.node.addDependency(proxyMethod);
    const accessLogs = new logs.LogGroup(this, "StageLogs", {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const stage = new api.CfnStage(this, "UatStage", {
      restApiId: i.apiId,
      deploymentId: deployment.ref,
      stageName: "uat",
      tracingEnabled: false,
      cacheClusterEnabled: false,
      accessLogSetting: {
        destinationArn: accessLogs.logGroupArn,
        format: '{"requestId":"$context.requestId","status":"$context.status"}',
      },
      methodSettings: [
        {
          resourcePath: "/*",
          httpMethod: "*",
          cachingEnabled: false,
          dataTraceEnabled: false,
          metricsEnabled: true,
          throttlingBurstLimit: 20,
          throttlingRateLimit: 10,
        },
      ],
    });
    const authScope: waf.CfnWebACL.StatementProperty = {
      andStatement: {
        statements: [
          {
            byteMatchStatement: {
              fieldToMatch: { method: {} },
              positionalConstraint: "EXACTLY",
              searchString: "POST",
              textTransformations: [{ priority: 0, type: "NONE" }],
            },
          },
          {
            regexMatchStatement: {
              fieldToMatch: { uriPath: {} },
              regexString: "^/(uat/)?auth/(login|activate)$",
              textTransformations: [
                { priority: 0, type: "URL_DECODE" },
                { priority: 1, type: "URL_DECODE" },
                { priority: 2, type: "NORMALIZE_PATH" },
                { priority: 3, type: "LOWERCASE" },
              ],
            },
          },
        ],
      },
    };
    const acl = new waf.CfnWebACL(this, "RegionalAcl", {
      name: "aster-rest-runtime-RegionalAcl",
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: "aster-rest-uat",
        sampledRequestsEnabled: false,
      },
      rules: (
        [
          ["AllIp", 100, "IP", undefined],
          ["AuthIp", 30, "IP", authScope],
          ["AuthAggregate", 2000, "CONSTANT", authScope],
        ] as const
      ).map(([name, limit, key, scope], priority) => ({
        name,
        priority,
        action: { block: {} },
        statement: {
          rateBasedStatement: {
            aggregateKeyType: key,
            limit,
            evaluationWindowSec: 300,
            ...(scope ? { scopeDownStatement: scope } : {}),
          },
        },
        visibilityConfig: {
          cloudWatchMetricsEnabled: true,
          metricName: name,
          sampledRequestsEnabled: false,
        },
      })),
    });
    const association = new waf.CfnWebACLAssociation(this, "StageAcl", {
      resourceArn: `arn:aws:apigateway:${region}::/restapis/${i.apiId}/stages/uat`,
      webAclArn: acl.attrArn,
    });
    association.node.addDependency(stage);
    new lambda.CfnPermission(this, "ApiInvokeOnly", {
      action: "lambda:InvokeFunction",
      principal: "apigateway.amazonaws.com",
      functionName: alias.ref,
      sourceAccount: account,
      sourceArn: `arn:aws:execute-api:${region}:${account}:${i.apiId}/uat/*/*`,
    }).node.addDependency(association);
  }
}
