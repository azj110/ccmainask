import {
  BootstraplessSynthesizer,
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_certificatemanager as acm,
  aws_cloudfront as cf,
  aws_cloudfront_origins as origins,
  aws_dynamodb as ddb,
  aws_ec2 as ec2,
  aws_elasticloadbalancingv2 as elb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_wafv2 as waf,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import { firstUrlSource } from "../first-url-source.mjs";

const account = "417675911859";
const region = "ap-south-1";
const tables = ["auth", "governance", "config"] as const;
const parameterArn = `arn:aws:ssm:${region}:${account}:parameter/aster/stage1/nonclinical/auth/session-hmac`;

export type FirstUrlInputs = {
  hostname: string;
  viewerCertificateArn: string;
  albCertificateArn: string;
  runtimeRoleArn: string;
  artifactBucket: string;
  artifactKey: string;
  artifactVersion: string;
  artifactSha256: string;
  webBucketName: string;
  managedOriginSecurityGroupId?: string;
  registerTarget?: boolean;
  webAclArn: string;
};

export function validateFirstUrlInputs(i: FirstUrlInputs): void {
  firstUrlSource(
    i.hostname,
    `arn:aws:cloudfront::${account}:key-value-store/00000000-0000-4000-8000-000000000000`,
  );
  if (
    !/^arn:aws:acm:us-east-1:417675911859:certificate\/[0-9a-f-]{36}$/.test(
      i.viewerCertificateArn,
    ) ||
    !/^arn:aws:acm:ap-south-1:417675911859:certificate\/[0-9a-f-]{36}$/.test(
      i.albCertificateArn,
    ) ||
    !/^arn:aws:iam::417675911859:role\/[A-Za-z0-9+=,.@_/-]+$/.test(
      i.runtimeRoleArn,
    ) ||
    !/^arn:aws:wafv2:us-east-1:417675911859:global\/webacl\/[A-Za-z0-9_-]+\/[0-9a-f-]{36}$/.test(
      i.webAclArn,
    ) ||
    (i.managedOriginSecurityGroupId !== undefined &&
      !/^sg-[0-9a-f]{8,17}$/.test(i.managedOriginSecurityGroupId)) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(i.artifactBucket) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(i.webBucketName) ||
    i.artifactBucket === i.webBucketName ||
    !/^first-url\/[A-Za-z0-9/_-]+\.zip$/.test(i.artifactKey) ||
    !/^[A-Za-z0-9_.-]{1,128}$/.test(i.artifactVersion) ||
    !/^[a-f0-9]{64}$/.test(i.artifactSha256)
  )
    throw new Error(
      "First URL requires exact imported ARNs, origin SG, and immutable artifact coordinates",
    );
}

export class FirstUrlEdgeStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, { ...props, synthesizer: new BootstraplessSynthesizer() });
    if (props.env?.region !== "us-east-1" || props.env.account !== account)
      throw new Error("CloudFront WAF must be us-east-1 in approved account");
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
            orStatement: {
              statements: ["/auth/login", "/auth/activate"].map((path) => ({
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: "EXACTLY",
                  searchString: path,
                  textTransformations: [{ priority: 0, type: "NONE" }],
                },
              })),
            },
          },
        ],
      },
    };
    const limits = [
      ["AllIp", 100, "IP", undefined],
      ["AuthIp", 30, "IP", authScope],
      ["AuthAggregate", 2000, "CONSTANT", authScope],
    ] as const;
    const acl = new waf.CfnWebACL(this, "ViewerAcl", {
      scope: "CLOUDFRONT",
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: "aster-first-url",
        sampledRequestsEnabled: false,
      },
      rules: limits.map(([name, limit, key, scope], priority) => ({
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
    new CfnOutput(this, "ViewerAclArn", { value: acl.attrArn });
  }
}

export class FirstUrlStack extends Stack {
  public override get availabilityZones(): string[] {
    return [Fn.select(0, Fn.getAzs(region)), Fn.select(1, Fn.getAzs(region))];
  }

  constructor(
    scope: Construct,
    id: string,
    i: FirstUrlInputs,
    props: StackProps,
  ) {
    super(scope, id, { ...props, synthesizer: new BootstraplessSynthesizer() });
    if (props.env?.account !== account || props.env.region !== region)
      throw new Error("First URL is Mumbai only");
    validateFirstUrlInputs(i);
    const vpc = new ec2.Vpc(this, "IsolatedVpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.236.0.0/24"),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          name: "isolated",
          cidrMask: 27,
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });
    // CloudFront VPC origins require an attached IGW, not a public subnet or default route.
    const igw = new ec2.CfnInternetGateway(this, "VpcOriginGateway");
    const attachment = new ec2.CfnVPCGatewayAttachment(
      this,
      "GatewayAttachment",
      {
        vpcId: vpc.vpcId,
        internetGatewayId: igw.ref,
      },
    );
    const sg = new ec2.SecurityGroup(this, "AlbIngress", {
      vpc,
      allowAllOutbound: false,
    });
    // ponytail: staged SG ID readback is manual; no CFN attribute exposes CloudFront's managed SG.
    // Provision VPC origin first with no ingress, verify its service-managed SG, then supply that exact ID for this ingress update.
    if (i.managedOriginSecurityGroupId)
      sg.addIngressRule(
        ec2.Peer.securityGroupId(i.managedOriginSecurityGroupId),
        ec2.Port.tcp(443),
      );
    const alb = new elb.ApplicationLoadBalancer(this, "PrivateAlb", {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      internetFacing: false,
      securityGroup: sg,
      deletionProtection: true,
    });
    const fn = new lambda.CfnFunction(this, "NonclinicalHandler", {
      functionName: "aster-stage1-nonclinical-api",
      runtime: "nodejs24.x",
      handler: "nonclinical-entry.albHandler",
      role: i.runtimeRoleArn,
      code: {
        s3Bucket: i.artifactBucket,
        s3Key: i.artifactKey,
        s3ObjectVersion: i.artifactVersion,
      },
      memorySize: 256,
      timeout: 15,
      reservedConcurrentExecutions: 10,
      environment: {
        variables: {
          ASTER_RUNTIME_PROFILE: "nonclinical",
          AWS_ACCOUNT_ID: account,
          ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
          ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
          ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
          ASTER_ROLE_IDS: "nonclinical-admin,nonclinical-viewer",
          ALLOWED_ORIGIN: `https://${i.hostname}`,
          ALB_ORIGIN_HOST: i.hostname,
          APP_RELEASE_ID: i.artifactSha256,
          NODE_ENV: "production",
          ALB_TARGET_GROUP_ARN: "placeholder",
        },
      },
    });
    const group = new elb.CfnTargetGroup(this, "AliasTarget", {
      targetType: "lambda",
      targets: [],
      targetGroupAttributes: [
        { key: "lambda.multi_value_headers.enabled", value: "true" },
      ],
    });
    fn.addPropertyOverride(
      "Environment.Variables.ALB_TARGET_GROUP_ARN",
      group.ref,
    );
    const version = new lambda.CfnVersion(this, "PinnedVersion", {
      functionName: fn.ref,
      codeSha256: Buffer.from(i.artifactSha256, "hex").toString("base64"),
    });
    version.node.addDependency(fn);
    const alias = new lambda.CfnAlias(this, "UatAlias", {
      functionName: fn.ref,
      functionVersion: version.attrVersion,
      name: "uat",
    });
    const permission = new lambda.CfnPermission(this, "AlbInvokeOnly", {
      action: "lambda:InvokeFunction",
      principal: "elasticloadbalancing.amazonaws.com",
      functionName: alias.ref,
      sourceAccount: account,
      sourceArn: group.ref,
    });
    // Two phases break the function -> target group -> alias creation cycle.
    // Registration is an explicit second update after alias and managed SG readback.
    if (i.registerTarget) {
      if (!i.managedOriginSecurityGroupId)
        throw new Error("registration requires verified VPC origin SG");
      group.addPropertyOverride("Targets", [
        {
          Id: `arn:aws:lambda:${region}:${account}:function:aster-stage1-nonclinical-api:uat`,
        },
      ]);
    }
    permission.node.addDependency(alias);
    const listener = new elb.CfnListener(this, "TlsListener", {
      loadBalancerArn: alb.loadBalancerArn,
      port: 443,
      protocol: "HTTPS",
      certificates: [{ certificateArn: i.albCertificateArn }],
      defaultActions: [
        {
          type: "fixed-response",
          fixedResponseConfig: {
            statusCode: "403",
            contentType: "text/plain",
            messageBody: "Forbidden",
          },
        },
      ],
    });
    new elb.CfnListenerRule(this, "CanonicalHostOnly", {
      listenerArn: listener.ref,
      priority: 1,
      conditions: [
        { field: "host-header", hostHeaderConfig: { values: [i.hostname] } },
      ],
      actions: [{ type: "forward", targetGroupArn: group.ref }],
    });
    new logs.LogGroup(this, "HandlerLogs", {
      logGroupName: `/aws/lambda/${fn.functionName}`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    for (const name of tables) {
      new ddb.CfnTable(this, `${name}Table`, {
        tableName: `aster-stage1-nonclinical-${name}`,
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
    }
    const bucket = new s3.Bucket(this, "WebAssets", {
      bucketName: i.webBucketName,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const kvs = new cf.KeyValueStore(this, "AdmissionDigests", {
      keyValueStoreName: "aster-first-url-admission",
    });
    const admission = new cf.Function(this, "ViewerAdmission", {
      runtime: cf.FunctionRuntime.JS_2_0,
      keyValueStore: kvs,
      // The generator validates an ARN but does not embed it; CDK binds the real token separately.
      code: cf.FunctionCode.fromInline(
        firstUrlSource(
          i.hostname,
          `arn:aws:cloudfront::${account}:key-value-store/00000000-0000-4000-8000-000000000000`,
        ),
      ),
    });
    const association = [
      { eventType: cf.FunctionEventType.VIEWER_REQUEST, function: admission },
    ];
    const apiPolicy = new cf.OriginRequestPolicy(this, "NarrowApiForwarding", {
      headerBehavior: cf.OriginRequestHeaderBehavior.allowList(
        "Host",
        "Origin",
        "Content-Type",
        "x-aster-csrf",
      ),
      cookieBehavior: cf.OriginRequestCookieBehavior.all(),
      queryStringBehavior: cf.OriginRequestQueryStringBehavior.allowList(
        "orgId",
        "clusterId",
        "period",
        "from",
        "to",
        "caseMix",
        "payorIds",
        "payorGroupIds",
      ),
    });
    const apiOrigin = origins.VpcOrigin.withApplicationLoadBalancer(alb, {
      protocolPolicy: cf.OriginProtocolPolicy.HTTPS_ONLY,
      httpsPort: 443,
      originSslProtocols: [cf.OriginSslPolicy.TLS_V1_2],
    });
    const distribution = new cf.Distribution(this, "PrivateSite", {
      domainNames: [i.hostname],
      certificate: acm.Certificate.fromCertificateArn(
        this,
        "ViewerCertificate",
        i.viewerCertificateArn,
      ),
      webAclId: i.webAclArn,
      defaultRootObject: "index.html",
      minimumProtocolVersion: cf.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        allowedMethods: cf.AllowedMethods.ALLOW_GET_HEAD,
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.HTTPS_ONLY,
        functionAssociations: association,
      },
      errorResponses: [400, 403, 404, 405, 500, 502, 503, 504].map(
        (httpStatus) => ({ httpStatus, ttl: Duration.seconds(0) }),
      ),
    });
    for (const path of ["api/*", "auth/*", "health", "ready", "version"]) {
      distribution.addBehavior(path, apiOrigin, {
        allowedMethods: cf.AllowedMethods.ALLOW_ALL,
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.HTTPS_ONLY,
        cachePolicy: cf.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: apiPolicy,
        functionAssociations: association,
      });
    }
    for (const resource of this.node.findAll()) {
      if (resource instanceof cf.CfnVpcOrigin)
        resource.addResourceDependency(attachment);
    }
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("cloudfront.amazonaws.com")],
        actions: ["s3:GetObject"],
        resources: [bucket.arnForObjects("*")],
        conditions: {
          StringEquals: {
            "AWS:SourceArn": `arn:aws:cloudfront::${account}:distribution/${distribution.distributionId}`,
          },
        },
      }),
    );
    new CfnOutput(this, "DnsCnameRequest", {
      value: `${i.hostname} CNAME ${distribution.distributionDomainName}`,
    });
    new CfnOutput(this, "OriginManagedSgReadback", {
      value: i.managedOriginSecurityGroupId ?? "STAGED_NO_INGRESS",
    });
    new CfnOutput(this, "SessionParameterPrerequisite", {
      value: parameterArn,
    });
    new CfnOutput(this, "AlbDnsForTransportOnly", {
      value: alb.loadBalancerDnsName,
    });
  }
}
