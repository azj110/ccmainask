import { App, RemovalPolicy, aws_logs as logs } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTHORITATIVE_ACCOUNT,
  AUTHORITATIVE_REGION,
  buildFoundationConfig,
  type FoundationConfig,
  type StageName,
} from "../src/config.js";
import {
  API_CONTAINER_STOP_TIMEOUT_SECONDS,
  API_TARGET_DEREGISTRATION_DELAY_SECONDS,
  AsterFoundationStack,
} from "../src/stacks/aster-foundation-stack.js";

const digest =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const webAssetManifestDigest =
  "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const migrationManifest = createMigrationManifest();
const migrationManifestDigest = migrationManifest.manifestSha256;
const releaseEvidenceManifest = createReleaseEvidenceManifest();
const releaseEvidenceDigest = releaseEvidenceManifest.releaseEvidenceDigest;
const rollbackReferenceDigest =
  "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const authSessionSecretArn =
  "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/nonprod/auth-session-AbCdEf";
const albCertificateArn =
  "arn:aws:acm:ap-south-1:417675911859:certificate/11111111-2222-3333-4444-555555555555";
const cloudFrontCertificateArn =
  "arn:aws:acm:us-east-1:417675911859:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const albOriginHostname = "api-origin.command.example.com";
const cloudFrontOriginPrefixListId = "pl-22222222222222222";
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
    ).toThrow("releaseEvidenceManifest");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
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
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
      }),
    ).toThrow("apiImageDigest must match releaseEvidenceManifest");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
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
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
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
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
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
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        cloudFrontOriginPrefixListId,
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
        webDomainNames: ["command.example.com"],
        cloudFrontCertificateArn,
        cloudFrontOriginPrefixListId,
        s3PrefixListId,
        dynamodbPrefixListId,
        redshiftMode: "serverless",
        redshiftDatabase: "astercc",
        redshiftWorkgroupName: "wg-prod",
        redshiftSecretArn,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
      }),
    ).toThrow("prod runtime is blocked");
  });

  it("requires one release evidence manifest and rejects mismatched independent digest context", () => {
    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
      }),
    ).toThrow("releaseEvidenceManifest");

    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest: "not-a-sha",
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
    ).toThrow("releaseEvidenceDigest must match releaseEvidenceManifest");
  });

  it("requires exact CDK release manifest schema and bounded external JSON paths", () => {
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        releaseEvidenceManifest: releaseEvidenceManifest.evidence,
        unsignedLocalTemplateSmoke: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
    ).toThrow("releaseEvidenceManifest schemaVersion");

    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        releaseEvidenceManifest: {
          ...releaseEvidenceManifest,
          evidence: {
            ...releaseEvidenceManifest.evidence,
            migrationManifestSha256: "f".repeat(64),
          },
        },
        unsignedLocalTemplateSmoke: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
    ).toThrow("digest does not match evidence");

    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        releaseEvidenceManifest: undefined,
        releaseEvidenceManifestPath: "release.json",
        unsignedLocalTemplateSmoke: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
    ).toThrow("absolute JSON file");

    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        releaseEvidenceManifest: undefined,
        releaseEvidenceManifestPath: path.join(process.cwd(), "package.json"),
        unsignedLocalTemplateSmoke: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
    ).toThrow("outside the Git worktree");

    const temp = mkdtempSync(path.join(tmpdir(), "aster-release-manifest-"));
    try {
      const manifestPath = path.join(temp, "release.json");
      writeFileSync(
        manifestPath,
        JSON.stringify(releaseEvidenceManifest),
        "utf8",
      );
      const config = nonprodConfig({
        apiRuntimeReady: true,
        releaseEvidenceManifest: undefined,
        releaseEvidenceManifestPath: manifestPath,
        unsignedLocalTemplateSmoke: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      });
      expect(config.runtime?.releaseEvidenceDigest).toBe(releaseEvidenceDigest);
      expect(JSON.stringify(config)).not.toContain(manifestPath);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("keeps prod runtime fail-closed until release evidence verification exists", () => {
    expect(() =>
      prodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/prod/auth-session-AbCdEf",
        albCertificateArn,
        albOriginHostname,
        alarmTopicArn: "arn:aws:sns:ap-south-1:417675911859:aster-prod-alerts",
        prodApprovalReference: undefined,
      }),
    ).toThrow("prod runtime is blocked");

    expect(() =>
      prodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/prod/auth-session-AbCdEf",
        albCertificateArn,
        albOriginHostname,
        alarmTopicArn: "arn:aws:sns:ap-south-1:417675911859:aster-prod-alerts",
        rollbackReferenceDigest: undefined,
      }),
    ).toThrow("prod runtime is blocked");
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
                  countType: "sinceImagePushed",
                  tagStatus: "untagged",
                }),
              }),
            ]),
          }),
        ),
      }),
    });
    expect(JSON.stringify(template.toJSON())).not.toContain(
      '"tagStatus":"tagged"',
    );
    expect(JSON.stringify(template.toJSON())).not.toContain(
      '"tagStatus":"any"',
    );
  });

  it("retains prod export and action queues and DLQs on delete and replacement", () => {
    const app = new App();
    const config: FoundationConfig = {
      ...nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
      }),
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      stage: "prod",
      terminationProtection: true,
    };
    const templateJson = Template.fromStack(
      new AsterFoundationStack(app, "queue-retention-prod-template", config, {
        env: {
          account: config.account,
          region: config.region,
        },
      }),
    ).toJSON();

    const queueResources = Object.values(templateJson.Resources).filter(
      (resource): resource is Record<string, unknown> =>
        (resource as { Type?: unknown }).Type === "AWS::SQS::Queue",
    );

    expect(queueResources).toHaveLength(4);
    for (const resource of queueResources) {
      expect(resource).toMatchObject({
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
      });
    }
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

    const functionCode = findOnlyCloudFrontFunctionCode(template.toJSON());
    expect(functionCode).toContain("x-aster-viewer-ip");
    expect(functionCode).toContain(
      "request.headers['x-aster-viewer-ip'] = { value: event.viewer.ip };",
    );
    expect(functionCode).not.toContain(
      "if (!request.headers['x-aster-viewer-ip'])",
    );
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

  it("creates internal HTTPS-only ALB routing through CloudFront VPC origin with non-cached same-origin API/auth behaviors when runtime is enabled", () => {
    const template = Template.fromStack(
      createStack("nonprod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        cloudFrontOriginPrefixListId,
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
        Scheme: "internal",
      },
    );
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 1);
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Certificates: Match.anyValue(),
      Port: 443,
      Protocol: "HTTPS",
      SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06",
    });
    template.resourceCountIs("AWS::CloudFront::VpcOrigin", 1);
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
      HealthCheckPath: "/ready",
      TargetType: "ip",
    });
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
      TargetGroupAttributes: Match.arrayWith([
        {
          Key: "deregistration_delay.timeout_seconds",
          Value: String(API_TARGET_DEREGISTRATION_DELAY_SECONDS),
        },
      ]),
    });
    expect(API_TARGET_DEREGISTRATION_DELAY_SECONDS).toBe(60);
    expect(API_CONTAINER_STOP_TIMEOUT_SECONDS).toBeGreaterThan(
      API_TARGET_DEREGISTRATION_DELAY_SECONDS,
    );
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
          StopTimeout: API_CONTAINER_STOP_TIMEOUT_SECONDS,
          Environment: Match.arrayWith([
            { Name: "ALLOWED_ORIGIN", Value: "https://command.example.com" },
            { Name: "APP_RELEASE_ID", Value: digest },
            {
              Name: "APP_RELEASE_EVIDENCE_DIGEST",
              Value: releaseEvidenceDigest,
            },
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
            {
              Name: "REDSHIFT_MIGRATION_MANIFEST_DIGEST",
              Value: migrationManifestDigest,
            },
            { Name: "REDSHIFT_MODE", Value: "serverless" },
            {
              Name: "WEB_ASSET_MANIFEST_DIGEST",
              Value: webAssetManifestDigest,
            },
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
            "x-aster-viewer-ip",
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
            FunctionAssociations: Match.arrayWith([
              Match.objectLike({ EventType: "viewer-request" }),
            ]),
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
            FunctionAssociations: Match.arrayWith([
              Match.objectLike({ EventType: "viewer-request" }),
            ]),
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
            DomainName: albOriginHostname,
            Id: "ApiAlbOrigin",
            VpcOriginConfig: Match.objectLike({
              VpcOriginId: Match.anyValue(),
            }),
          }),
        ]),
      }),
    });
    template.hasResourceProperties("AWS::CloudFront::VpcOrigin", {
      VpcOriginEndpointConfig: Match.objectLike({
        HTTPSPort: 443,
        OriginProtocolPolicy: "https-only",
        OriginSSLProtocols: ["TLSv1.2"],
      }),
    });
    template.resourceCountIs("AWS::Route53::RecordSet", 0);

    const templateJson = template.toJSON();
    const albGroupId = findSecurityGroupIdByDescription(
      templateJson,
      "Internal ALB ingress from CloudFront VPC origin and API target egress",
    );
    const albIngress = findSecurityGroupIngress(templateJson, albGroupId);
    expect(
      albIngress.some(
        (resource) =>
          referencesLogicalId(resource.GroupId, albGroupId) &&
          resource.SourcePrefixListId === cloudFrontOriginPrefixListId &&
          resource.IpProtocol === "tcp" &&
          resource.ToPort === 443,
      ),
    ).toBe(true);
    expect(
      albIngress.some(
        (resource) =>
          resource.CidrIp === "0.0.0.0/0" ||
          resource.CidrIpv6 === "::/0" ||
          resource.CidrIp === "10.84.0.0/16" ||
          resource.ToPort === 80,
      ),
    ).toBe(false);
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
    ]) {
      expect(() =>
        nonprodConfig({
          apiRuntimeReady: true,
          apiImageDigest: digest,
          authSessionSecretArn,
          albCertificateArn,
          albOriginHostname,
        }),
      ).toThrow("albOriginHostname");
    }
  });

  it("fails closed for missing runtime data-plane context", () => {
    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        s3PrefixListId,
        dynamodbPrefixListId,
        redshiftMode: "serverless",
        redshiftDatabase: "astercc",
        redshiftWorkgroupName: "wg-prod",
        redshiftSecretArn,
      }),
    ).toThrow("cloudFrontOriginPrefixListId");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        cloudFrontOriginPrefixListId: "vpc-cidr",
        s3PrefixListId,
        dynamodbPrefixListId,
        redshiftMode: "serverless",
        redshiftDatabase: "astercc",
        redshiftWorkgroupName: "wg-prod",
        redshiftSecretArn,
      }),
    ).toThrow("cloudFrontOriginPrefixListId");

    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        apiRuntimeReady: true,
        apiImageDigest: digest,
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        cloudFrontOriginPrefixListId,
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
        releaseEvidenceDigest,
        webAssetManifestDigest,
        migrationManifestDigest,
        releaseEvidenceManifest,
        unsignedLocalTemplateSmoke: true,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
        cloudFrontOriginPrefixListId,
        s3PrefixListId,
        dynamodbPrefixListId,
      }),
    ).toThrow("redshiftMode");
  });

  it("blocks prod runtime resources without verifier support", () => {
    expect(() =>
      createStack("prod", {
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:aster/prod/auth-session-AbCdEf",
        albCertificateArn,
        albOriginHostname,
        alarmTopicArn: "arn:aws:sns:ap-south-1:417675911859:aster-prod-alerts",
      }),
    ).toThrow("prod runtime is blocked");
  });

  it("requires provisioned Redshift secret auth and bounded governance rate limits", () => {
    expect(() =>
      nonprodConfig({
        apiRuntimeReady: true,
        apiImageDigest: digest,
        authSessionSecretArn,
        albCertificateArn,
        albOriginHostname,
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
        governanceRateLimitWindowSeconds: "3601",
      }),
    ).toThrow("governanceRateLimitWindowSeconds");

    const config = nonprodConfig({
      apiRuntimeReady: true,
      apiImageDigest: digest,
      authSessionSecretArn,
      albCertificateArn,
      albOriginHostname,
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
          Action: { Block: {} },
          Name: "MissingViewerIpHeader",
          Priority: 3,
          Statement: {
            NotStatement: {
              Statement: {
                SizeConstraintStatement: {
                  ComparisonOperator: "GT",
                  FieldToMatch: {
                    SingleHeader: {
                      Name: "x-aster-viewer-ip",
                    },
                  },
                  Size: 0,
                  TextTransformations: [
                    {
                      Priority: 0,
                      Type: "NONE",
                    },
                  ],
                },
              },
            },
          },
        }),
        Match.objectLike({
          Name: "IpRateLimit",
          Priority: 4,
          Statement: {
            RateBasedStatement: Match.objectLike({
              AggregateKeyType: "FORWARDED_IP",
              ForwardedIPConfig: {
                FallbackBehavior: "MATCH",
                HeaderName: "X-Aster-Viewer-IP",
              },
              Limit: 1000,
            }),
          },
        }),
      ]),
    });
    template.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
    template.resourceCountIs("AWS::CloudWatch::Alarm", 4);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      MetricName: "RunningTaskCount",
      TreatMissingData: "breaching",
    });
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
    template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "s3:GetObject",
            Effect: "Allow",
            Principal: { AWS: "*" },
            Resource: "arn:aws:s3:::prod-ap-south-1-starport-layer-bucket/*",
          }),
        ]),
      }),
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

  it("only enables S3 auto-delete object cleanup for nonprod DESTROY buckets", () => {
    const nonprodTemplate = Template.fromStack(createStack("nonprod"));
    const prodTemplate = Template.fromStack(createStack("prod"));

    nonprodTemplate.resourceCountIs("Custom::S3AutoDeleteObjects", 2);
    prodTemplate.resourceCountIs("Custom::S3AutoDeleteObjects", 0);
  });

  it("fails closed until API allowlisting exists for multiple web domains and strictly parses WAF rate limits", () => {
    expect(() =>
      buildFoundationConfig({
        account: AUTHORITATIVE_ACCOUNT,
        region: AUTHORITATIVE_REGION,
        stage: "nonprod",
        webDomainNames: ["command.example.com", "admin.command.example.com"],
        cloudFrontCertificateArn,
      }),
    ).toThrow("webDomainNames supports at most one domain");

    for (const wafRateLimit of ["100.5", "100abc"]) {
      expect(() =>
        buildFoundationConfig({
          account: AUTHORITATIVE_ACCOUNT,
          region: AUTHORITATIVE_REGION,
          stage: "nonprod",
          wafRateLimit,
        }),
      ).toThrow("wafRateLimit");
    }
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
      }),
    );

    falseTemplate.resourceCountIs("AWS::IAM::OIDCProvider", 0);
    trueTemplate.resourceCountIs("AWS::IAM::OIDCProvider", 0);

    const serialized = JSON.stringify(trueTemplate.toJSON());
    expect(serialized).not.toContain("token.actions.githubusercontent.com");
    expect(serialized).not.toContain("AssumeRoleWithWebIdentity");
  });

  it("keeps current operator docs free of obsolete ALB hosted-zone inputs", () => {
    const repoRoot = path.resolve(process.cwd(), "../..");
    const currentDocs = [
      readFileSync(path.join(repoRoot, "README.md"), "utf8"),
      readFileSync(
        path.join(repoRoot, "docs/engineering/m8_aws_cdk_foundation.md"),
        "utf8",
      ),
    ].join("\n");
    const obsoleteKeys = [
      "albOrigin" + "HostedZoneId",
      "albOrigin" + "HostedZoneName",
    ];

    for (const obsoleteKey of obsoleteKeys) {
      expect(currentDocs).not.toContain(obsoleteKey);
    }
    expect(currentDocs).toContain("cloudFrontOriginPrefixListId");
    expect(currentDocs).toContain("albOriginHostname");
    expect(currentDocs).toMatch(/before first deploy/i);
    expect(currentDocs).not.toMatch(/public\s+listener/i);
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
    cloudFrontOriginPrefixListId,
    s3PrefixListId,
    dynamodbPrefixListId,
    redshiftMode: "serverless",
    redshiftDatabase: "astercc",
    redshiftWorkgroupName: "wg-prod",
    redshiftSecretArn,
    releaseEvidenceManifest,
    unsignedLocalTemplateSmoke: true,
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
    cloudFrontOriginPrefixListId,
    s3PrefixListId,
    dynamodbPrefixListId,
    redshiftMode: "serverless",
    redshiftDatabase: "astercc",
    redshiftWorkgroupName: "wg-prod",
    redshiftSecretArn,
    releaseEvidenceManifest,
    unsignedLocalTemplateSmoke: true,
    prodApprovalReference: "CAB-123",
    rollbackReferenceDigest,
    ...overrides,
  });
}

function createReleaseEvidenceManifest() {
  const evidence = {
    schemaVersion: "aster-release-evidence/v1",
    commit: "b".repeat(40),
    cleanTree: true,
    nodeVersion: "24.3.0",
    npmVersion: "11.5.0",
    dockerImageDigest: digest,
    webBundle: { manifestSha256: webAssetManifestDigest },
    migrationTree: createMigrationTree(),
    migrationManifest,
    migrationManifestSha256: migrationManifestDigest,
    signing: { status: "external_required" },
  };
  return {
    schemaVersion: "aster-cdk-release-evidence-manifest/v1",
    evidence,
    releaseEvidenceDigest: sha256Json(evidence),
  };
}

function createMigrationManifest() {
  const content = {
    schemaVersion: "aster-redshift-migration-manifest/v1",
    target: {
      stage: "nonprod",
      account: AUTHORITATIVE_ACCOUNT,
      region: AUTHORITATIVE_REGION,
      database: "astercc",
    },
    migrations: [
      {
        version: 6,
        prefix: "006",
        file: "006_m4_hitech_operational_summary.sql",
        sha256:
          "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        irreversible: false,
      },
    ],
  };
  return {
    ...content,
    manifestSha256: sha256Json(content),
  };
}

function createMigrationTree() {
  const files = [
    {
      file: "006_m4_hitech_operational_summary.sql",
      sha256:
        "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    },
  ];
  return {
    fileCount: files.length,
    files,
    manifestSha256: sha256Json(files),
  };
}

function sha256Json(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(sortJson(value)))
    .digest("hex");
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sortJson(entry)]),
    );
  }
  return value;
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

function findSecurityGroupIngress(
  templateJson: unknown,
  logicalId: string,
): Array<{
  CidrIp?: string;
  CidrIpv6?: string;
  GroupId?: unknown;
  IpProtocol?: string;
  SourcePrefixListId?: string;
  ToPort?: number;
}> {
  const resources =
    (templateJson as { Resources?: Record<string, unknown> }).Resources ?? {};

  const detachedIngress = Object.values(resources)
    .filter((resource) => {
      const maybeResource = resource as {
        Type?: string;
        Properties?: {
          GroupId?: unknown;
        };
      };
      return (
        maybeResource.Type === "AWS::EC2::SecurityGroupIngress" &&
        referencesLogicalId(maybeResource.Properties?.GroupId, logicalId)
      );
    })
    .map(
      (resource) =>
        ((resource as { Properties?: Record<string, unknown> }).Properties ??
          {}) as {
          CidrIp?: string;
          CidrIpv6?: string;
          GroupId?: unknown;
          IpProtocol?: string;
          SourcePrefixListId?: string;
          ToPort?: number;
        },
    );
  const securityGroup = resources[logicalId] as
    | {
        Type?: string;
        Properties?: {
          SecurityGroupIngress?: Array<{
            CidrIp?: string;
            CidrIpv6?: string;
            IpProtocol?: string;
            SourcePrefixListId?: string;
            ToPort?: number;
          }>;
        };
      }
    | undefined;
  const inlineIngress =
    securityGroup?.Type === "AWS::EC2::SecurityGroup"
      ? (securityGroup.Properties?.SecurityGroupIngress ?? []).map((entry) => ({
          ...entry,
          GroupId: { Ref: logicalId },
        }))
      : [];

  return [...detachedIngress, ...inlineIngress];
}

function findOnlyCloudFrontFunctionCode(templateJson: unknown): string {
  const resources =
    (templateJson as { Resources?: Record<string, unknown> }).Resources ?? {};
  const functions = Object.values(resources).filter(
    (resource) =>
      (resource as { Type?: string }).Type === "AWS::CloudFront::Function",
  );
  expect(functions).toHaveLength(1);
  return String(
    (functions[0] as { Properties?: { FunctionCode?: string } }).Properties
      ?.FunctionCode ?? "",
  );
}

function referencesLogicalId(value: unknown, logicalId: string): boolean {
  return JSON.stringify(value).includes(logicalId);
}
