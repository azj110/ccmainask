import {
  CfnOutput,
  Duration,
  Stack,
  type StackProps,
  aws_certificatemanager as acm,
  aws_cloudfront as cloudfront,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cloudwatchActions,
  aws_cloudfront_origins as cloudfrontOrigins,
  aws_dynamodb as dynamodb,
  aws_ec2 as ec2,
  aws_ecr as ecr,
  aws_ecs as ecs,
  aws_elasticloadbalancingv2 as elbv2,
  aws_iam as iam,
  aws_kms as kms,
  aws_logs as logs,
  aws_s3 as s3,
  aws_secretsmanager as secretsmanager,
  aws_sqs as sqs,
  aws_sns as sns,
  aws_wafv2 as wafv2,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { FoundationConfig, RuntimeConfig } from "../config.js";

type WebResources = {
  bucket: s3.Bucket;
  distribution: cloudfront.Distribution;
  viewerRequestFunction: cloudfront.Function;
};

type ApiRuntimeResources = {
  cluster: ecs.Cluster;
  loadBalancer: elbv2.ApplicationLoadBalancer;
  service: ecs.FargateService;
  targetGroup: elbv2.ApplicationTargetGroup;
};

type RuntimeDataResources = {
  authTable: dynamodb.Table;
  governanceTable: dynamodb.Table;
  governanceConfigTable: dynamodb.Table;
  exportQueue: sqs.Queue;
  actionEmailQueue: sqs.Queue;
};

export const API_TARGET_DEREGISTRATION_DELAY_SECONDS = 60;
export const API_CONTAINER_STOP_TIMEOUT_SECONDS = 70;

export class AsterFoundationStack extends Stack {
  public readonly terminationProtectionIntent: boolean;

  constructor(
    scope: Construct,
    id: string,
    private readonly config: FoundationConfig,
    props: StackProps,
  ) {
    super(scope, id, props);
    this.terminationProtectionIntent = config.terminationProtection;

    const accessLogsBucket = this.createAccessLogsBucket();
    const repository = this.createApiRepository();
    const web = this.createWebDistribution(accessLogsBucket);

    new CfnOutput(this, "WebDistributionDomainName", {
      value: web.distribution.distributionDomainName,
    });
    new CfnOutput(this, "ApiRepositoryUri", {
      value: repository.repositoryUri,
    });
    new CfnOutput(this, "ApiRuntimeReady", {
      value: String(this.config.apiRuntimeReady),
    });

    if (!this.config.apiRuntimeReady || !this.config.runtime) {
      return;
    }

    const alarmTopic = this.config.runtime.alarmTopicArn
      ? sns.Topic.fromTopicArn(
          this,
          "AlarmTopic",
          this.config.runtime.alarmTopicArn,
        )
      : undefined;
    const logKey = this.createApiLogKey();
    const data = this.createRuntimeDataResources();
    const runtime = this.createApiRuntime(
      web.distribution,
      accessLogsBucket,
      logKey,
      repository,
      data,
      this.config.runtime,
    );

    this.attachApiBehaviors(
      web.distribution,
      web.viewerRequestFunction,
      runtime.loadBalancer,
      this.config.runtime,
    );
    this.createWaf(runtime.loadBalancer);
    this.createAlarms(runtime, alarmTopic);

    new CfnOutput(this, "ApiLoadBalancerDnsName", {
      value: runtime.loadBalancer.loadBalancerDnsName,
    });
    new CfnOutput(this, "AuthTableName", { value: data.authTable.tableName });
    new CfnOutput(this, "GovernanceTableName", {
      value: data.governanceTable.tableName,
    });
    new CfnOutput(this, "GovernanceConfigTableName", {
      value: data.governanceConfigTable.tableName,
    });
    new CfnOutput(this, "ExportQueueUrl", { value: data.exportQueue.queueUrl });
    new CfnOutput(this, "ActionEmailQueueUrl", {
      value: data.actionEmailQueue.queueUrl,
    });
  }

  public override get availabilityZones(): string[] {
    return [`${this.config.region}a`, `${this.config.region}b`];
  }

  private createAccessLogsBucket(): s3.Bucket {
    return new s3.Bucket(this, "AccessLogsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      autoDeleteObjects: this.config.stage !== "prod",
      lifecycleRules: [
        {
          expiration: Duration.days(this.config.stage === "prod" ? 365 : 90),
        },
      ],
      objectOwnership: s3.ObjectOwnership.OBJECT_WRITER,
      publicReadAccess: false,
      removalPolicy: this.config.removalPolicy,
    });
  }

  private createApiRepository(): ecr.Repository {
    return new ecr.Repository(this, "ApiRepository", {
      encryption: ecr.RepositoryEncryption.AES_256,
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      lifecycleRules: [
        {
          description:
            "Expire only untagged images; tagged digests are retained",
          maxImageAge: Duration.days(this.config.stage === "prod" ? 30 : 7),
          tagStatus: ecr.TagStatus.UNTAGGED,
        },
      ],
      removalPolicy: this.config.removalPolicy,
    });
  }

  private createApiLogKey(): kms.Key {
    return new kms.Key(this, "LogKey", {
      alias: `alias/aster-command-center-${this.config.stage}-logs`,
      enableKeyRotation: true,
      removalPolicy: this.config.removalPolicy,
    });
  }

  private createRuntimeDataResources(): RuntimeDataResources {
    const dataKey = new kms.Key(this, "RuntimeDataKey", {
      alias: `alias/aster-command-center-${this.config.stage}-runtime-data`,
      enableKeyRotation: true,
      removalPolicy: this.config.removalPolicy,
    });
    const queueKey = new kms.Key(this, "RuntimeQueueKey", {
      alias: `alias/aster-command-center-${this.config.stage}-queues`,
      enableKeyRotation: true,
      removalPolicy: this.config.removalPolicy,
    });
    const tableProps = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: dataKey,
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      pointInTimeRecovery: true,
      removalPolicy: this.config.removalPolicy,
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: "ttl",
      deletionProtection: this.config.deletionProtection,
    };

    const authTable = new dynamodb.Table(this, "AuthTable", tableProps);
    authTable.addGlobalSecondaryIndex({
      indexName: "gsi1",
      partitionKey: { name: "gsi1pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "gsi1sk", type: dynamodb.AttributeType.STRING },
    });
    const governanceTable = new dynamodb.Table(
      this,
      "GovernanceTable",
      tableProps,
    );
    governanceTable.addGlobalSecondaryIndex({
      indexName: "gsi1",
      partitionKey: { name: "gsi1pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "gsi1sk", type: dynamodb.AttributeType.STRING },
    });
    const governanceConfigTable = new dynamodb.Table(
      this,
      "GovernanceConfigTable",
      tableProps,
    );

    const exportDlq = new sqs.Queue(this, "ExportDlq", {
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: queueKey,
      fifo: true,
      removalPolicy: this.config.removalPolicy,
      retentionPeriod: Duration.days(14),
    });
    const actionEmailDlq = new sqs.Queue(this, "ActionEmailDlq", {
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: queueKey,
      fifo: true,
      removalPolicy: this.config.removalPolicy,
      retentionPeriod: Duration.days(14),
    });
    const exportQueue = new sqs.Queue(this, "ExportQueue", {
      contentBasedDeduplication: false,
      deadLetterQueue: { maxReceiveCount: 3, queue: exportDlq },
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: queueKey,
      fifo: true,
      removalPolicy: this.config.removalPolicy,
      retentionPeriod: Duration.days(4),
      visibilityTimeout: Duration.minutes(5),
    });
    const actionEmailQueue = new sqs.Queue(this, "ActionEmailQueue", {
      contentBasedDeduplication: false,
      deadLetterQueue: { maxReceiveCount: 3, queue: actionEmailDlq },
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: queueKey,
      fifo: true,
      removalPolicy: this.config.removalPolicy,
      retentionPeriod: Duration.days(4),
      visibilityTimeout: Duration.minutes(5),
    });

    return {
      authTable,
      governanceTable,
      governanceConfigTable,
      exportQueue,
      actionEmailQueue,
    };
  }

  private createWebDistribution(accessLogsBucket: s3.Bucket): WebResources {
    const webBucket = new s3.Bucket(this, "WebAssetsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      autoDeleteObjects: this.config.stage !== "prod",
      publicReadAccess: false,
      removalPolicy: this.config.removalPolicy,
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: "s3/web-assets/",
      versioned: true,
    });

    const responseHeadersPolicy = new cloudfront.ResponseHeadersPolicy(
      this,
      "WebSecurityHeaders",
      {
        securityHeadersBehavior: {
          contentSecurityPolicy: {
            contentSecurityPolicy:
              "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; connect-src 'self' https:; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'",
            override: true,
          },
          contentTypeOptions: { override: true },
          frameOptions: {
            frameOption: cloudfront.HeadersFrameOption.DENY,
            override: true,
          },
          referrerPolicy: {
            referrerPolicy:
              cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
            override: true,
          },
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(365),
            includeSubdomains: true,
            override: true,
            preload: true,
          },
          xssProtection: {
            modeBlock: true,
            override: true,
            protection: true,
          },
        },
      },
    );

    const spaRewriteFunction = new cloudfront.Function(
      this,
      "SpaRewriteFunction",
      {
        code: cloudfront.FunctionCode.fromInline(
          `
function handler(event) {
  var request = event.request;
  request.headers['x-aster-viewer-ip'] = { value: event.viewer.ip };
  var uri = request.uri;
  var reserved = ['/api', '/auth', '/m2', '/health', '/ready', '/version'];

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return request;
  }

  for (var i = 0; i < reserved.length; i += 1) {
    if (uri === reserved[i] || uri.indexOf(reserved[i] + '/') === 0) {
      return request;
    }
  }

  if (uri !== '/' && uri.indexOf('.') === -1) {
    request.uri = '/index.html';
  }

  return request;
}
        `.trim(),
        ),
      },
    );

    const certificate = this.config.domains.cloudFrontCertificateArn
      ? acm.Certificate.fromCertificateArn(
          this,
          "WebCertificate",
          this.config.domains.cloudFrontCertificateArn,
        )
      : undefined;

    const distribution = new cloudfront.Distribution(this, "WebDistribution", {
      certificate,
      defaultBehavior: {
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD_OPTIONS,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: spaRewriteFunction,
          },
        ],
        origin: this.createS3OacOrigin(webBucket),
        responseHeadersPolicy,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      defaultRootObject: "index.html",
      domainNames:
        this.config.domains.webDomainNames.length > 0
          ? this.config.domains.webDomainNames
          : undefined,
      enableLogging: true,
      logBucket: accessLogsBucket,
      logFilePrefix: "cloudfront/web/",
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
    });

    const originAccessControl = new cloudfront.CfnOriginAccessControl(
      this,
      "WebOriginAccessControl",
      {
        originAccessControlConfig: {
          name: `aster-command-center-${this.config.stage}-web-oac`,
          originAccessControlOriginType: "s3",
          signingBehavior: "always",
          signingProtocol: "sigv4",
        },
      },
    );
    const cfnDistribution = distribution.node
      .defaultChild as cloudfront.CfnDistribution;
    cfnDistribution.addPropertyOverride(
      "DistributionConfig.Origins.0.OriginAccessControlId",
      originAccessControl.attrId,
    );
    cfnDistribution.addPropertyOverride(
      "DistributionConfig.Origins.0.S3OriginConfig.OriginAccessIdentity",
      "",
    );

    webBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        conditions: {
          StringEquals: {
            "AWS:SourceArn": `arn:aws:cloudfront::${this.config.account}:distribution/${distribution.distributionId}`,
          },
        },
        principals: [new iam.ServicePrincipal("cloudfront.amazonaws.com")],
        resources: [webBucket.arnForObjects("*")],
      }),
    );

    return {
      bucket: webBucket,
      distribution,
      viewerRequestFunction: spaRewriteFunction,
    };
  }

  private createS3OacOrigin(bucket: s3.Bucket): cloudfront.IOrigin {
    return cloudfrontOrigins.S3BucketOrigin.withBucketDefaults(bucket);
  }

  private attachApiBehaviors(
    distribution: cloudfront.Distribution,
    viewerRequestFunction: cloudfront.Function,
    loadBalancer: elbv2.IApplicationLoadBalancer,
    runtimeConfig: RuntimeConfig,
  ): void {
    const originRequestPolicy = new cloudfront.OriginRequestPolicy(
      this,
      "ApiOriginRequestPolicy",
      {
        cookieBehavior: cloudfront.OriginRequestCookieBehavior.all(),
        headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList(
          "Accept",
          "Content-Type",
          "Origin",
          "Referer",
          "x-aster-viewer-ip",
          "X-Aster-CSRF",
          "X-CSRF-Token",
          "X-Governed-Mutation",
          "X-Requested-With",
        ),
        queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
      },
    );
    const albOrigin = this.createAlbOrigin(loadBalancer, runtimeConfig);

    for (const pathPattern of [
      "api",
      "api/*",
      "auth",
      "auth/*",
      "m2",
      "m2/*",
      "health",
      "ready",
      "version",
    ]) {
      distribution.addBehavior(pathPattern, albOrigin, {
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: viewerRequestFunction,
          },
        ],
        originRequestPolicy,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      });
    }
  }

  private createAlbOrigin(
    loadBalancer: elbv2.IApplicationLoadBalancer,
    runtimeConfig: RuntimeConfig,
  ): cloudfront.IOrigin {
    return cloudfrontOrigins.VpcOrigin.withApplicationLoadBalancer(
      loadBalancer,
      {
        domainName: runtimeConfig.albOriginHostname,
        httpsPort: 443,
        originId: "ApiAlbOrigin",
        originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      },
    );
  }

  private createApiRuntime(
    distribution: cloudfront.Distribution,
    accessLogsBucket: s3.IBucket,
    logKey: kms.IKey,
    repository: ecr.IRepository,
    data: RuntimeDataResources,
    runtimeConfig: RuntimeConfig,
  ): ApiRuntimeResources {
    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.84.0.0/16"),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "public",
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: "private",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    const endpointSecurityGroup = new ec2.SecurityGroup(
      this,
      "EndpointSecurityGroup",
      {
        allowAllOutbound: false,
        description: "VPC endpoint ingress from private API tasks",
        vpc,
      },
    );
    const taskSecurityGroup = new ec2.SecurityGroup(
      this,
      "ApiTaskSecurityGroup",
      {
        allowAllOutbound: false,
        description: "Aster API task security group",
        vpc,
      },
    );

    taskSecurityGroup.connections.allowTo(
      endpointSecurityGroup,
      ec2.Port.tcp(443),
      "allow private tasks to reach required AWS service endpoints",
    );
    taskSecurityGroup.addEgressRule(
      ec2.Peer.ipv4("10.84.0.2/32"),
      ec2.Port.udp(53),
      "allow DNS queries to the VPC resolver",
    );
    taskSecurityGroup.addEgressRule(
      ec2.Peer.ipv4("10.84.0.2/32"),
      ec2.Port.tcp(53),
      "allow TCP DNS fallback to the VPC resolver",
    );
    endpointSecurityGroup.connections.allowFrom(
      taskSecurityGroup,
      ec2.Port.tcp(443),
      "allow AWS service endpoint traffic from API tasks",
    );

    this.addInterfaceEndpoint(
      vpc,
      "EcrApiEndpoint",
      ec2.InterfaceVpcEndpointAwsService.ECR,
      endpointSecurityGroup,
    );
    this.addInterfaceEndpoint(
      vpc,
      "EcrDockerEndpoint",
      ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      endpointSecurityGroup,
    );
    this.addInterfaceEndpoint(
      vpc,
      "LogsEndpoint",
      ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      endpointSecurityGroup,
    );
    this.addInterfaceEndpoint(
      vpc,
      "SecretsEndpoint",
      ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      endpointSecurityGroup,
    );
    this.addInterfaceEndpoint(
      vpc,
      "SqsEndpoint",
      ec2.InterfaceVpcEndpointAwsService.SQS,
      endpointSecurityGroup,
    );
    this.addInterfaceEndpoint(
      vpc,
      "RedshiftDataEndpoint",
      new ec2.InterfaceVpcEndpointAwsService(
        `com.amazonaws.${this.config.region}.redshift-data`,
      ),
      endpointSecurityGroup,
    );
    const s3Endpoint = vpc.addGatewayEndpoint("S3Endpoint", {
      service: ec2.GatewayVpcEndpointAwsService.S3,
      subnets: [{ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }],
    });
    s3Endpoint.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        principals: [new iam.AnyPrincipal()],
        resources: ["arn:aws:s3:::prod-ap-south-1-starport-layer-bucket/*"],
      }),
    );
    vpc.addGatewayEndpoint("DynamoDbEndpoint", {
      service: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
      subnets: [{ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }],
    });
    taskSecurityGroup.addEgressRule(
      ec2.Peer.prefixList(runtimeConfig.s3PrefixListId),
      ec2.Port.tcp(443),
      "allow ECR image layer pulls through the S3 gateway endpoint",
    );
    taskSecurityGroup.addEgressRule(
      ec2.Peer.prefixList(runtimeConfig.dynamodbPrefixListId),
      ec2.Port.tcp(443),
      "allow DynamoDB access through the gateway endpoint",
    );

    const loadBalancerSecurityGroup = new ec2.SecurityGroup(
      this,
      "AlbSecurityGroup",
      {
        allowAllOutbound: false,
        description:
          "Internal ALB ingress from CloudFront VPC origin and API target egress",
        vpc,
      },
    );
    loadBalancerSecurityGroup.addIngressRule(
      ec2.Peer.prefixList(runtimeConfig.cloudFrontOriginPrefixListId),
      ec2.Port.tcp(443),
      "allow CloudFront VPC origin traffic to the HTTPS listener",
    );
    loadBalancerSecurityGroup.connections.allowTo(
      taskSecurityGroup,
      ec2.Port.tcp(3000),
      "forward only to the API task port",
    );
    taskSecurityGroup.connections.allowFrom(
      loadBalancerSecurityGroup,
      ec2.Port.tcp(3000),
      "accept ALB traffic on the API port",
    );

    const cluster = new ecs.Cluster(this, "ApiCluster", {
      containerInsights: true,
      vpc,
    });

    const executionRole = new iam.Role(this, "ApiTaskExecutionRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description:
        "Execution role for image pull, log writes, and secret injection",
    });
    const taskRole = new iam.Role(this, "ApiTaskRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: "Runtime role for API data-plane access",
    });

    const apiLogGroup = new logs.LogGroup(this, "ApiLogGroup", {
      encryptionKey: logKey,
      logGroupName: `/aster-command-center/${this.config.stage}/api`,
      removalPolicy: this.config.removalPolicy,
      retention: this.config.logRetention,
    });

    apiLogGroup.grantWrite(executionRole);
    repository.grantPull(executionRole);

    const authSessionSecret = secretsmanager.Secret.fromSecretCompleteArn(
      this,
      "AuthSessionSecret",
      runtimeConfig.authSessionSecretArn,
    );
    authSessionSecret.grantRead(executionRole);
    data.authTable.grantReadWriteData(taskRole);
    data.governanceTable.grantReadWriteData(taskRole);
    data.governanceConfigTable.grantReadData(taskRole);
    data.exportQueue.grantSendMessages(taskRole);
    data.actionEmailQueue.grantSendMessages(taskRole);
    this.grantRedshiftData(taskRole, runtimeConfig);
    if (runtimeConfig.redshift.secretArn) {
      const redshiftSecret = secretsmanager.Secret.fromSecretCompleteArn(
        this,
        "RedshiftSecret",
        runtimeConfig.redshift.secretArn,
      );
      redshiftSecret.grantRead(taskRole);
    }

    const taskDefinition = new ecs.FargateTaskDefinition(
      this,
      "ApiTaskDefinition",
      {
        cpu: 512,
        executionRole,
        memoryLimitMiB: 1024,
        taskRole,
      },
    );

    taskDefinition.addContainer("ApiContainer", {
      environment: {
        ALLOWED_ORIGIN: this.resolveAllowedOrigin(distribution),
        APP_RELEASE_ID: runtimeConfig.apiImageDigest,
        APP_RELEASE_EVIDENCE_DIGEST: runtimeConfig.releaseEvidenceDigest,
        ASTER_ACTION_EMAIL_QUEUE_URL: data.actionEmailQueue.queueUrl,
        ASTER_AUTH_TABLE_NAME: data.authTable.tableName,
        ASTER_EXPORT_QUEUE_URL: data.exportQueue.queueUrl,
        ASTER_GOVERNANCE_CONFIG_TABLE_NAME:
          data.governanceConfigTable.tableName,
        ASTER_GOVERNANCE_TABLE_NAME: data.governanceTable.tableName,
        ASTER_GOVERNANCE_RATE_LIMIT_MAX: String(
          runtimeConfig.governanceRateLimit.maxRequests,
        ),
        ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS: String(
          runtimeConfig.governanceRateLimit.windowSeconds,
        ),
        ASTER_ROLE_IDS: "unit_operator",
        AWS_ACCOUNT_ID: this.config.account,
        AWS_REGION: this.config.region,
        NODE_ENV: "production",
        PORT: "3000",
        REDSHIFT_DATABASE: runtimeConfig.redshift.database,
        REDSHIFT_MIGRATION_MANIFEST_DIGEST:
          runtimeConfig.migrationManifestDigest,
        REDSHIFT_MODE: runtimeConfig.redshift.mode,
        WEB_ASSET_MANIFEST_DIGEST: runtimeConfig.webAssetManifestDigest,
        ...(runtimeConfig.prodApprovalReference
          ? {
              ASTER_PROD_APPROVAL_REFERENCE:
                runtimeConfig.prodApprovalReference,
            }
          : {}),
        ...(runtimeConfig.rollbackReferenceDigest
          ? {
              ASTER_ROLLBACK_REFERENCE_DIGEST:
                runtimeConfig.rollbackReferenceDigest,
            }
          : {}),
        ...(runtimeConfig.redshift.mode === "serverless"
          ? {
              REDSHIFT_SECRET_ARN: runtimeConfig.redshift.secretArn,
              REDSHIFT_WORKGROUP_NAME: runtimeConfig.redshift.workgroupName,
            }
          : {
              REDSHIFT_CLUSTER_IDENTIFIER:
                runtimeConfig.redshift.clusterIdentifier,
              REDSHIFT_SECRET_ARN: runtimeConfig.redshift.secretArn,
            }),
      },
      image: ecs.ContainerImage.fromRegistry(
        repository.repositoryUriForDigest(runtimeConfig.apiImageDigest),
      ),
      logging: ecs.LogDrivers.awsLogs({
        logGroup: apiLogGroup,
        streamPrefix: "api",
      }),
      portMappings: [{ containerPort: 3000 }],
      readonlyRootFilesystem: true,
      secrets: {
        AUTH_SESSION_SECRET: ecs.Secret.fromSecretsManager(authSessionSecret),
      },
      stopTimeout: Duration.seconds(API_CONTAINER_STOP_TIMEOUT_SECONDS),
    });

    const loadBalancer = new elbv2.ApplicationLoadBalancer(this, "ApiAlb", {
      deletionProtection: this.config.deletionProtection,
      internetFacing: false,
      securityGroup: loadBalancerSecurityGroup,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    });
    loadBalancer.logAccessLogs(accessLogsBucket, "alb/api");

    const targetGroup = new elbv2.ApplicationTargetGroup(
      this,
      "ApiTargetGroup",
      {
        deregistrationDelay: Duration.seconds(
          API_TARGET_DEREGISTRATION_DELAY_SECONDS,
        ),
        healthCheck: {
          healthyHttpCodes: "200",
          interval: Duration.seconds(30),
          path: "/ready",
          timeout: Duration.seconds(5),
        },
        port: 3000,
        protocol: elbv2.ApplicationProtocol.HTTP,
        targetType: elbv2.TargetType.IP,
        vpc,
      },
    );

    loadBalancer.addListener("HttpsListener", {
      certificates: [
        acm.Certificate.fromCertificateArn(
          this,
          "AlbCertificate",
          runtimeConfig.albCertificateArn,
        ),
      ],
      defaultTargetGroups: [targetGroup],
      open: false,
      port: 443,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
    });

    const service = new ecs.FargateService(this, "ApiService", {
      assignPublicIp: false,
      circuitBreaker: { rollback: true },
      cluster,
      desiredCount: this.config.capacity.desired,
      maxHealthyPercent: 200,
      minHealthyPercent: 100,
      securityGroups: [taskSecurityGroup],
      taskDefinition,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    });
    service.attachToApplicationTargetGroup(targetGroup);

    const scaling = service.autoScaleTaskCount({
      maxCapacity: this.config.capacity.max,
      minCapacity: this.config.capacity.min,
    });
    scaling.scaleOnCpuUtilization("CpuScaling", {
      targetUtilizationPercent: 60,
    });

    return { cluster, loadBalancer, service, targetGroup };
  }

  private resolveAllowedOrigin(distribution: cloudfront.Distribution): string {
    const publicHost =
      this.config.domains.webDomainNames[0] ??
      distribution.distributionDomainName;
    return `https://${publicHost}`;
  }

  private addInterfaceEndpoint(
    vpc: ec2.Vpc,
    id: string,
    service: ec2.InterfaceVpcEndpointAwsService,
    securityGroup: ec2.SecurityGroup,
  ): void {
    vpc.addInterfaceEndpoint(id, {
      privateDnsEnabled: true,
      securityGroups: [securityGroup],
      service,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    });
  }

  private grantRedshiftData(
    taskRole: iam.Role,
    runtimeConfig: RuntimeConfig,
  ): void {
    const redshiftResource =
      runtimeConfig.redshift.mode === "serverless"
        ? `arn:aws:redshift-serverless:${this.config.region}:${this.config.account}:workgroup/${runtimeConfig.redshift.workgroupName}`
        : `arn:aws:redshift:${this.config.region}:${this.config.account}:cluster:${runtimeConfig.redshift.clusterIdentifier}`;
    taskRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "redshift-data:BatchExecuteStatement",
          "redshift-data:CancelStatement",
          "redshift-data:DescribeStatement",
          "redshift-data:ExecuteStatement",
          "redshift-data:GetStatementResult",
        ],
        resources: [redshiftResource],
      }),
    );
  }

  private createWaf(loadBalancer: elbv2.ApplicationLoadBalancer): void {
    // CDK does not case-convert SingleHeader inside this deep WAF statement union;
    // runtime synthesis validation requires the CloudFormation property name.
    const viewerIpHeader = {
      Name: "x-aster-viewer-ip",
    } as unknown as wafv2.CfnWebACL.SingleHeaderProperty;
    const webAcl = new wafv2.CfnWebACL(this, "ApiWebAcl", {
      defaultAction: { allow: {} },
      rules: [
        {
          name: "ManagedCommonRuleSet",
          overrideAction: { none: {} },
          priority: 0,
          statement: {
            managedRuleGroupStatement: {
              name: "AWSManagedRulesCommonRuleSet",
              vendorName: "AWS",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "api-managed-common",
            sampledRequestsEnabled: true,
          },
        },
        {
          name: "ManagedKnownBadInputsRuleSet",
          overrideAction: { none: {} },
          priority: 1,
          statement: {
            managedRuleGroupStatement: {
              name: "AWSManagedRulesKnownBadInputsRuleSet",
              vendorName: "AWS",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "api-managed-known-bad-inputs",
            sampledRequestsEnabled: true,
          },
        },
        {
          name: "ManagedAmazonIpReputationList",
          overrideAction: { none: {} },
          priority: 2,
          statement: {
            managedRuleGroupStatement: {
              name: "AWSManagedRulesAmazonIpReputationList",
              vendorName: "AWS",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "api-managed-ip-reputation",
            sampledRequestsEnabled: true,
          },
        },
        {
          action: { block: {} },
          name: "MissingViewerIpHeader",
          priority: 3,
          statement: {
            notStatement: {
              statement: {
                sizeConstraintStatement: {
                  comparisonOperator: "GT",
                  fieldToMatch: {
                    singleHeader: viewerIpHeader,
                  },
                  size: 0,
                  textTransformations: [
                    {
                      priority: 0,
                      type: "NONE",
                    },
                  ],
                },
              },
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "api-missing-viewer-ip-header",
            sampledRequestsEnabled: true,
          },
        },
        {
          action: { block: {} },
          name: "IpRateLimit",
          priority: 4,
          statement: {
            rateBasedStatement: {
              aggregateKeyType: "FORWARDED_IP",
              forwardedIpConfig: {
                fallbackBehavior: "MATCH",
                headerName: "X-Aster-Viewer-IP",
              },
              limit: this.config.wafRateLimit,
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "api-ip-rate-limit",
            sampledRequestsEnabled: true,
          },
        },
      ],
      scope: "REGIONAL",
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: `aster-${this.config.stage}-api-waf`,
        sampledRequestsEnabled: true,
      },
    });

    new wafv2.CfnWebACLAssociation(this, "ApiWebAclAssociation", {
      resourceArn: loadBalancer.loadBalancerArn,
      webAclArn: webAcl.attrArn,
    });
  }

  private createAlarms(
    runtime: ApiRuntimeResources,
    alarmTopic: sns.ITopic | undefined,
  ): void {
    const alarms = [
      new cloudwatch.Alarm(this, "ApiAlb5xxAlarm", {
        alarmDescription: "ALB target 5xx responses are above baseline",
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 2,
        metric: runtime.targetGroup.metricHttpCodeTarget(
          elbv2.HttpCodeTarget.TARGET_5XX_COUNT,
          { period: Duration.minutes(1), statistic: "Sum" },
        ),
        threshold: 5,
      }),
      new cloudwatch.Alarm(this, "ApiUnhealthyHostsAlarm", {
        alarmDescription: "API target group has unhealthy hosts",
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 2,
        metric: runtime.targetGroup.metricUnhealthyHostCount({
          period: Duration.minutes(1),
          statistic: "Maximum",
        }),
        threshold: 1,
      }),
      new cloudwatch.Alarm(this, "ApiLatencyAlarm", {
        alarmDescription: "API target response time is above baseline",
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 3,
        metric: runtime.targetGroup.metricTargetResponseTime({
          period: Duration.minutes(1),
          statistic: "p95",
        }),
        threshold: 1,
      }),
      new cloudwatch.Alarm(this, "ApiRunningTaskCountAlarm", {
        alarmDescription: "API running task count is below configured minimum",
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        evaluationPeriods: 2,
        metric: new cloudwatch.Metric({
          dimensionsMap: {
            ClusterName: runtime.cluster.clusterName,
            ServiceName: runtime.service.serviceName,
          },
          metricName: "RunningTaskCount",
          namespace: "ECS/ContainerInsights",
          period: Duration.minutes(1),
          statistic: "Minimum",
        }),
        threshold: this.config.capacity.min,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      }),
    ];

    if (!alarmTopic) {
      return;
    }

    for (const alarm of alarms) {
      alarm.addAlarmAction(new cloudwatchActions.SnsAction(alarmTopic));
    }
  }
}
