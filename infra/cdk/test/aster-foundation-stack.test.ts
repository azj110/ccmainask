import { App, RemovalPolicy, aws_logs as logs } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  AUTHORITATIVE_ACCOUNT,
  AUTHORITATIVE_REGION,
  buildFoundationConfig,
  type FoundationConfig,
  type StageName,
} from "../src/config.js";
import { AsterFoundationStack } from "../src/stacks/aster-foundation-stack.js";

const digest =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const authSessionSecretArn =
  "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/nonprod/auth-session-AbCdEf";
const albCertificateArn =
  "arn:aws:acm:ap-south-1:417675911859:certificate/11111111-2222-3333-4444-555555555555";
const cloudFrontCertificateArn =
  "arn:aws:acm:us-east-1:417675911859:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const albOriginHostname = "api-origin.command.example.com";
const albOriginHostedZoneId = "Z0123456789ABCDEFGHIJ";
const albOriginHostedZoneName = "command.example.com";
const s3PrefixListId = "pl-0123456789abcdef0";
const dynamodbPrefixListId = "pl-11111111111111111";
const redshiftSecretArn =
  "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf";

describe("AsterFoundationStack", () => {
  it("defaults apiRuntimeReady=false and only requires runtime inputs when explicitly enabled", () => {
    const config = buildFoundationConfig({
      account: AUTHORITATIVE_ACCOUNT,
      region: AUTHORITATIVE_REGION,
      stage: "nonprod",
    });

    expect(config.apiRuntimeReady).toBe(false);
    expect(config.runtime).toBeUndefined();

    expect(() =>
      buildFoundationConfig({
        account: "000000000000",
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
      }),
    ).toThrow(AUTHORITATIVE_ACCOUNT);

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: "maybe",
      }),
    ).toThrow("apiRuntimeReady");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
      }),
    ).toThrow("apiImageDigest");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
      }),
    ).toThrow("albCertificateArn");
  });

  it("fails closed for invalid runtime prerequisites and requires prod alarm topics", () => {
    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "prod",
      }),
    ).toThrow("prod requires webDomainNames");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: "latest",
        authSessionSecretArn,
        albCertificateArn,
      }),
    ).toThrow("sha256");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:us-east-1:417675911859:secret:wrong",
        albCertificateArn,
      }),
    ).toThrow("Secrets Manager ARN");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:partial",
        albCertificateArn,
      }),
    ).toThrow("complete Secrets Manager ARN");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn:
          "arn:aws:acm:us-east-1:417675911859:certificate/not-in-region",
      }),
    ).toThrow("ALB ACM certificate");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        s3PrefixListId: "not-a-prefix-list",
      }),
    ).toThrow("s3PrefixListId");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "prod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/prod/auth-session-AbCdEf",
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        webDomainNames: ["command.example.com"],
        cloudFrontCertificateArn,
        s3PrefixListId,
        dynamodbPrefixListId,
        redshiftMode: "serverless",
        redshiftDatabase: "astercc",
        redshiftWorkgroupName: "wg-prod",
        redshiftSecretArn,
      }),
    ).toThrow("alarmTopicArn");
  });

  it("sets prod retention, deletion, capacity, and termination protection intent even in false mode", () => {
    const stack = createStack("prod");
    const template = Template.fromStack(stack);

    expect(stack.terminationProtectionIntent).toBe(true);
    expect(prodConfig().removalPolicy).toBe(RemovalPolicy.RETAIN);
    expect(prodConfig().logRetention).toBe(logs.RetentionDays.ONE_YEAR);

    template.hasResourceProperties("AWS::ECR::Repository", {
      ImageScanningConfiguration: { ScanOnPush: true },
      ImageTagMutability: "IMMUTABLE",
    });
    template.hasResourceProperties("AWS::ECR::Repository", {
      LifecyclePolicy: Match.objectLike({
        LifecyclePolicyText: Match.serializedJson(
          Match.objectLike({
            rules: Match.arrayWith([
              Match.objectLike({
                selection: Match.objectLike({
                  countNumber: 30,
                  countType: "imageCountMoreThan",
                }),
              }),
            ]),
          }),
        ),
      }),
    });
  });

  it("keeps static web assets private behind CloudFront OAC with security headers, logging, and scoped SPA fallback", () => {
    const template = Template.fromStack(createStack("nonprod"));

    template.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
    template.resourceCountIs(
      "AWS::CloudFront::CloudFrontOriginAccessIdentity",
      0,
    );
    template.resourceCountIs("AWS::CloudFront::Function", 1);
    template.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: {
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({ Override: true }),
          StrictTransportSecurity: Match.objectLike({ Override: true }),
        }),
      },
    });
    template.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          FunctionAssociations: Match.arrayWith([
            Match.objectLike({ EventType: "viewer-request" }),
          ]),
          ViewerProtocolPolicy: "redirect-to-https",
        }),
        Logging: Match.objectLike({ Prefix: "cloudfront/web/" }),
      }),
    });
    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "s3:GetObject",
            Condition: Match.objectLike({
              StringEquals: Match.objectLike({
                "AWS:SourceArn": Match.anyValue(),
              }),
            }),
            Principal: { Service: "cloudfront.amazonaws.com" },
          }),
        ]),
      },
    });

    const serialized = JSON.stringify(template.toJSON());
    expect(serialized).toContain("/api");
    expect(serialized).toContain("/auth");
    expect(serialized).not.toContain("CustomErrorResponses");
  });

  it("creates no ECS, task definition, ALB, listener, or secret injection resources when apiRuntimeReady=false", () => {
    const template = Template.fromStack(createStack("nonprod"));

    template.resourceCountIs("AWS::ECS::Cluster", 0);
    template.resourceCountIs("AWS::ECS::Service", 0);
    template.resourceCountIs("AWS::ECS::TaskDefinition", 0);
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 0);
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 0);
    template.resourceCountIs("AWS::SecretsManager::Secret", 0);
    template.resourceCountIs("AWS::WAFv2::WebACL", 0);
    template.resourceCountIs("AWS::CloudWatch::Alarm", 0);
    template.resourceCountIs("AWS::IAM::OIDCProvider", 0);
    template.resourceCountIs("AWS::Route53::RecordSet", 0);
  });

  it("creates HTTPS-only ALB routing behind CloudFront with non-cached same-origin API/auth behaviors when runtime is enabled", () => {
    const template = Template.fromStack(
      createStack("nonprod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        webDomainNames: ["command.example.com"],
        cloudFrontCertificateArn,
      }),
    );

    template.hasResourceProperties(
      "AWS::ElasticLoadBalancingV2::LoadBalancer",
      {
        LoadBalancerAttributes: Match.arrayWith([
          {
            Key: "access_logs.s3.enabled",
            Value: "true",
          },
        ]),
        Scheme: "internet-facing",
      },
    );
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 2);
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Certificates: Match.anyValue(),
      Port: 443,
      Protocol: "HTTPS",
    });
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      DefaultActions: Match.arrayWith([
        Match.objectLike({
          RedirectConfig: Match.objectLike({
            Port: "443",
            Protocol: "HTTPS",
            StatusCode: "HTTP_301",
          }),
          Type: "redirect",
        }),
      ]),
      Port: 80,
      Protocol: "HTTP",
    });
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
      HealthCheckPath: "/ready",
      TargetType: "ip",
    });
    template.hasResourceProperties("AWS::ECS::Service", {
      DeploymentConfiguration: Match.objectLike({
        DeploymentCircuitBreaker: {
          Enable: true,
          Rollback: true,
        },
        MaximumPercent: 200,
        MinimumHealthyPercent: 100,
      }),
      NetworkConfiguration: {
        AwsvpcConfiguration: Match.objectLike({
          AssignPublicIp: "DISABLED",
        }),
      },
    });
    template.hasResourceProperties("AWS::ECS::TaskDefinition", {
      ContainerDefinitions: Match.arrayWith([
        Match.objectLike({
          Environment: Match.arrayWith([
            { Name: "ALLOWED_ORIGIN", Value: "https://command.example.com" },
            { Name: "APP_RELEASE_ID", Value: digest },
            { Name: "ASTER_GOVERNANCE_RATE_LIMIT_MAX", Value: "30" },
            {
              Name: "ASTER_GOVERNANCE_RATE_LIMIT_WINDOW_SECONDS",
              Value: "60",
            },
            { Name: "ASTER_ROLE_IDS", Value: "unit_operator" },
            { Name: "AWS_ACCOUNT_ID", Value: AUTHORITATIVE_ACCOUNT },
            { Name: "AWS_REGION", Value: AUTHORITATIVE_REGION },
            { Name: "NODE_ENV", Value: "production" },
            { Name: "REDSHIFT_DATABASE", Value: "astercc" },
            { Name: "REDSHIFT_MODE", Value: "serverless" },
            { Name: "REDSHIFT_SECRET_ARN", Value: redshiftSecretArn },
            { Name: "REDSHIFT_WORKGROUP_NAME", Value: "wg-prod" },
          ]),
          Secrets: Match.arrayWith([
            Match.objectLike({
              Name: "AUTH_SESSION_SECRET",
              ValueFrom: authSessionSecretArn,
            }),
          ]),
        }),
      ]),
    });
    expect(JSON.stringify(template.toJSON())).toContain(`@${digest}`);
    template.hasResourceProperties("AWS::CloudFront::OriginRequestPolicy", {
      OriginRequestPolicyConfig: {
        CookiesConfig: { CookieBehavior: "all" },
        HeadersConfig: Match.objectLike({
          HeaderBehavior: "whitelist",
          Headers: Match.arrayWith([
            "Content-Type",
            "Origin",
            "X-Aster-CSRF",
            "X-CSRF-Token",
            "X-Governed-Mutation",
          ]),
        }),
        QueryStringsConfig: { QueryStringBehavior: "all" },
      },
    });
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            AllowedMethods: [
              "GET",
              "HEAD",
              "OPTIONS",
              "PUT",
              "PATCH",
              "POST",
              "DELETE",
            ],
            PathPattern: "api/*",
            TargetOriginId: "ApiAlbOrigin",
            ViewerProtocolPolicy: "redirect-to-https",
          }),
          Match.objectLike({
            AllowedMethods: [
              "GET",
              "HEAD",
              "OPTIONS",
              "PUT",
              "PATCH",
              "POST",
              "DELETE",
            ],
            PathPattern: "auth/*",
            TargetOriginId: "ApiAlbOrigin",
            ViewerProtocolPolicy: "redirect-to-https",
          }),
          Match.objectLike({
            PathPattern: "m2",
            TargetOriginId: "ApiAlbOrigin",
          }),
          Match.objectLike({
            PathPattern: "m2/*",
            TargetOriginId: "ApiAlbOrigin",
          }),
          Match.objectLike({
            PathPattern: "ready",
            TargetOriginId: "ApiAlbOrigin",
          }),
          Match.objectLike({
            PathPattern: "version",
            TargetOriginId: "ApiAlbOrigin",
          }),
        ]),
        Origins: Match.arrayWith([
          Match.objectLike({
            CustomOriginConfig: Match.objectLike({
              OriginProtocolPolicy: "https-only",
            }),
            DomainName: albOriginHostname,
            Id: "ApiAlbOrigin",
          }),
        ]),
      }),
    });
    template.hasResourceProperties("AWS::Route53::RecordSet", {
      HostedZoneId: albOriginHostedZoneId,
      Name: `${albOriginHostname}.`,
      Type: "A",
      AliasTarget: Match.objectLike({
        DNSName: Match.anyValue(),
        HostedZoneId: Match.anyValue(),
      }),
    });
    template.hasResourceProperties("AWS::Route53::RecordSet", {
      HostedZoneId: albOriginHostedZoneId,
      Name: `${albOriginHostname}.`,
      Type: "AAAA",
      AliasTarget: Match.objectLike({
        DNSName: Match.anyValue(),
        HostedZoneId: Match.anyValue(),
      }),
    });
  });

  it("fails closed for missing or invalid runtime origin DNS inputs", () => {
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
      }),
    ).toThrow("albOriginHostname");

    for (const albOriginHostname of [
      "*.command.example.com",
      "https://api-origin.command.example.com",
      "api-origin.command.example.com/path",
      "api-origin.other.example.com",
    ]) {
      expect(() =>
        nonprodConfig({
          apiRuntimeReady: true,
          apiImageDigest: digest,
          authSessionSecretArn,
          albCertificateArn,
          albOriginHostname,
          albOriginHostedZoneId,
          albOriginHostedZoneName,
        }),
      ).toThrow("albOriginHostname");
    }

    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId: "",
        albOriginHostedZoneName,
      }),
    ).toThrow("albOriginHostedZoneId");
  });

  it("fails closed for missing runtime data-plane context", () => {
    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        s3PrefixListId,
      }),
    ).toThrow("dynamodbPrefixListId");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        s3PrefixListId,
        dynamodbPrefixListId,
      }),
    ).toThrow("redshiftMode");
  });

  it("creates encrypted runtime tables, FIFO queues, scoped grants, and bootstrap outputs", () => {
    const template = Template.fromStack(
      createStack("prod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/prod/auth-session-AbCdEf",
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        alarmTopicArn: "arn:aws:sns:ap-south-1:417675911859:aster-prod-alerts",
      }),
    );

    template.resourceCountIs("AWS::DynamoDB::Table", 3);
    template.hasResourceProperties("AWS::DynamoDB::Table", {
      BillingMode: "PAY_PER_REQUEST",
      DeletionProtectionEnabled: true,
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      SSESpecification: Match.objectLike({ SSEEnabled: true }),
      TimeToLiveSpecification: {
        AttributeName: "ttl",
        Enabled: true,
      },
    });
    template.resourceCountIs("AWS::SQS::Queue", 4);
    template.hasResourceProperties("AWS::SQS::Queue", {
      FifoQueue: true,
      KmsMasterKeyId: Match.anyValue(),
      RedrivePolicy: Match.anyValue(),
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(["sqs:SendMessage"]),
            Resource: Match.anyValue(),
          }),
          Match.objectLike({
            Action: Match.arrayWith(["redshift-data:ExecuteStatement"]),
            Resource:
              "arn:aws:redshift-serverless:ap-south-1:417675911859:workgroup/wg-prod",
          }),
        ]),
      },
    });

    const serialized = JSON.stringify(template.toJSON());
    expect(serialized).toContain("AuthTableName");
    expect(serialized).toContain("GovernanceConfigTableName");
    expect(serialized).toContain("ExportQueueUrl");
    expect(serialized).toContain("ActionEmailQueueUrl");
    expect(serialized).not.toContain("redshift-data:GetClusterCredentials");
  });

  it("requires provisioned Redshift secret auth and bounded governance rate limits", () => {
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        redshiftMode: "provisioned",
        redshiftWorkgroupName: "",
        redshiftClusterIdentifier: "prod-cluster",
        redshiftSecretArn: "",
      }),
    ).toThrow("redshiftSecretArn");
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        governanceRateLimitMax: "0",
      }),
    ).toThrow("governanceRateLimitMax");
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        governanceRateLimitWindowSeconds: "3601",
      }),
    ).toThrow("governanceRateLimitWindowSeconds");

    const config = nonprodConfig({
      apiRuntimeReady: true,
      apiImageDigest: digest,
      authSessionSecretArn,
      albCertificateArn,
      albOriginHostname,
      albOriginHostedZoneId,
      albOriginHostedZoneName,
      redshiftMode: "provisioned",
      redshiftWorkgroupName: "",
      redshiftClusterIdentifier: "prod-cluster",
      redshiftSecretArn,
      governanceRateLimitMax: "12",
      governanceRateLimitWindowSeconds: "120",
    });

    expect(config.runtime?.redshift).toEqual({
      mode: "provisioned",
      database: "astercc",
      clusterIdentifier: "prod-cluster",
      secretArn: redshiftSecretArn,
    });
    expect(config.runtime?.governanceRateLimit).toEqual({
      maxRequests: 12,
      windowSeconds: 120,
    });
  });

  it("adds managed WAF rule groups, rate limiting, and optional SNS alarm wiring in runtime mode", () => {
    const template = Template.fromStack(
      createStack("nonprod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
        alarmTopicArn:
          "arn:aws:sns:ap-south-1:417675911859:aster-nonprod-alerts",
      }),
    );

    template.hasResourceProperties("AWS::WAFv2::WebACL", {
      Scope: "REGIONAL",
      Rules: Match.arrayWith([
        Match.objectLike({
          Name: "ManagedCommonRuleSet",
          Statement: {
            ManagedRuleGroupStatement: {
              Name: "AWSManagedRulesCommonRuleSet",
              VendorName: "AWS",
            },
          },
        }),
        Match.objectLike({
          Name: "ManagedKnownBadInputsRuleSet",
          Statement: {
            ManagedRuleGroupStatement: {
              Name: "AWSManagedRulesKnownBadInputsRuleSet",
              VendorName: "AWS",
            },
          },
        }),
        Match.objectLike({
          Name: "ManagedAmazonIpReputationList",
          Statement: {
            ManagedRuleGroupStatement: {
              Name: "AWSManagedRulesAmazonIpReputationList",
              VendorName: "AWS",
            },
          },
        }),
        Match.objectLike({
          Name: "IpRateLimit",
          Statement: {
            RateBasedStatement: Match.objectLike({
              AggregateKeyType: "IP",
              Limit: 1000,
            }),
          },
        }),
      ]),
    });
    template.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
    template.resourceCountIs("AWS::CloudWatch::Alarm", 4);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmActions: [
        "arn:aws:sns:ap-south-1:417675911859:aster-nonprod-alerts",
      ],
    });
  });

  it("keeps task egress bounded to endpoint security groups and the VPC resolver", () => {
    const template = Template.fromStack(
      createStack("nonprod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
      }),
    );
    const templateJson = template.toJSON();

    const taskGroupId = findSecurityGroupIdByDescription(
      templateJson,
      "Aster API task security group",
    );
    const egressResources = findSecurityGroupEgress(templateJson, taskGroupId);

    template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
      VpcEndpointType: "Gateway",
    });
    const serialized = JSON.stringify(templateJson);
    expect(serialized).toContain(".s3");
    expect(serialized).toContain(".dynamodb");
    expect(serialized).toContain(".sqs");
    expect(serialized).toContain(".redshift-data");

    expect(
      egressResources.some(
        (resource) =>
          referencesLogicalId(resource.GroupId, taskGroupId) &&
          resource.DestinationSecurityGroupId !== undefined &&
          resource.IpProtocol === "tcp" &&
          resource.ToPort === 443,
      ),
    ).toBe(true);
    expect(
      egressResources.some(
        (resource) =>
          referencesLogicalId(resource.GroupId, taskGroupId) &&
          resource.CidrIp === "10.84.0.2/32" &&
          resource.IpProtocol === "udp" &&
          resource.ToPort === 53,
      ),
    ).toBe(true);
    expect(
      egressResources.some(
        (resource) =>
          referencesLogicalId(resource.GroupId, taskGroupId) &&
          resource.CidrIp === "10.84.0.2/32" &&
          resource.IpProtocol === "tcp" &&
          resource.ToPort === 53,
      ),
    ).toBe(true);
    expect(
      egressResources.some(
        (resource) =>
          referencesLogicalId(resource.GroupId, taskGroupId) &&
          resource.DestinationPrefixListId !== undefined &&
          resource.IpProtocol === "tcp" &&
          resource.ToPort === 443,
      ),
    ).toBe(true);
    expect(
      egressResources.some((resource) => resource.CidrIp === "0.0.0.0/0"),
    ).toBe(false);
  });

  it("does not create GitHub OIDC providers or deploy roles in any mode", () => {
    const falseTemplate = Template.fromStack(createStack("nonprod"));
    const trueTemplate = Template.fromStack(
      createStack("nonprod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        albOriginHostedZoneId,
        albOriginHostedZoneName,
      }),
    );

    falseTemplate.resourceCountIs("AWS::IAM::OIDCProvider", 0);
    trueTemplate.resourceCountIs("AWS::IAM::OIDCProvider", 0);

    const serialized = JSON.stringify(trueTemplate.toJSON());
    expect(serialized).not.toContain("token.actions.githubusercontent.com");
    expect(serialized).not.toContain("AssumeRoleWithWebIdentity");
  });
});

function createStack(
  stage: StageName,
  overrides: Partial<Parameters<typeof buildFoundationConfig>[0]> = {},
): AsterFoundationStack {
  const app = new App();
  const config =
    stage === "prod" ? prodConfig(overrides) : nonprodConfig(overrides);
  return new AsterFoundationStack(
    app,
    `aster-command-center-${stage}`,
    config,
    {
      env: {
        account: config.account,
        region: config.region,
      },
      terminationProtection: config.terminationProtection,
    },
  );
}

function nonprodConfig(
  overrides: Partial<Parameters<typeof buildFoundationConfig>[0]> = {},
): FoundationConfig {
  return buildFoundationConfig({
    account: AUTHORITATIVE_ACCOUNT,
    region: AUTHORITATIVE_REGION,
    stage: "nonprod",
    s3PrefixListId,
    dynamodbPrefixListId,
    redshiftMode: "serverless",
    redshiftDatabase: "astercc",
    redshiftWorkgroupName: "wg-prod",
    redshiftSecretArn,
    ...overrides,
  });
}

function prodConfig(
  overrides: Partial<Parameters<typeof buildFoundationConfig>[0]> = {},
): FoundationConfig {
  return buildFoundationConfig({
    account: AUTHORITATIVE_ACCOUNT,
    region: AUTHORITATIVE_REGION,
    stage: "prod",
    webDomainNames: ["command.example.com"],
    cloudFrontCertificateArn,
    s3PrefixListId,
    dynamodbPrefixListId,
    redshiftMode: "serverless",
    redshiftDatabase: "astercc",
    redshiftWorkgroupName: "wg-prod",
    redshiftSecretArn,
    ...overrides,
  });
}

function findSecurityGroupIdByDescription(
  templateJson: unknown,
  description: string,
): string {
  const resources =
    (templateJson as { Resources?: Record<string, unknown> }).Resources ?? {};

  for (const [logicalId, resource] of Object.entries(resources)) {
    const maybeResource = resource as {
      Type?: string;
      Properties?: {
        GroupDescription?: string;
      };
    };
    if (
      maybeResource.Type === "AWS::EC2::SecurityGroup" &&
      maybeResource.Properties?.GroupDescription === description
    ) {
      return logicalId;
    }
  }

  throw new Error(`missing security group: ${description}`);
}

function findSecurityGroupEgress(
  templateJson: unknown,
  logicalId: string,
): Array<{
  CidrIp?: string;
  DestinationPrefixListId?: unknown;
  DestinationSecurityGroupId?: unknown;
  GroupId?: unknown;
  IpProtocol?: string;
  ToPort?: number;
}> {
  const resources =
    (templateJson as { Resources?: Record<string, unknown> }).Resources ?? {};

  const detachedEgress = Object.values(resources)
    .filter((resource) => {
      const maybeResource = resource as {
        Type?: string;
        Properties?: {
          GroupId?: unknown;
        };
      };
      return (
        maybeResource.Type === "AWS::EC2::SecurityGroupEgress" &&
        referencesLogicalId(maybeResource.Properties?.GroupId, logicalId)
      );
    })
    .map(
      (resource) =>
        ((resource as { Properties?: Record<string, unknown> }).Properties ??
          {}) as {
          CidrIp?: string;
          DestinationPrefixListId?: unknown;
          DestinationSecurityGroupId?: unknown;
          GroupId?: unknown;
          IpProtocol?: string;
          ToPort?: number;
        },
    );
  const securityGroup = resources[logicalId] as
    | {
        Type?: string;
        Properties?: {
          SecurityGroupEgress?: Array<{
            CidrIp?: string;
            DestinationPrefixListId?: unknown;
            DestinationSecurityGroupId?: unknown;
            GroupId?: unknown;
            IpProtocol?: string;
            ToPort?: number;
          }>;
        };
      }
    | undefined;
  const inlineEgress =
    securityGroup?.Type === "AWS::EC2::SecurityGroup"
      ? (securityGroup.Properties?.SecurityGroupEgress ?? []).map((entry) => ({
          ...entry,
          GroupId: { Ref: logicalId },
        }))
      : [];

  return [...detachedEgress, ...inlineEgress];
}

function referencesLogicalId(value: unknown, logicalId: string): boolean {
  return JSON.stringify(value).includes(logicalId);
}
