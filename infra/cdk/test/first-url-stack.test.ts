import { createHash } from "node:crypto";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  FirstUrlEdgeStack,
  FirstUrlStack,
  type FirstUrlInputs,
} from "../src/stacks/first-url-stack.js";

// Fictitious identifiers only: this file never discovers an AWS account or creates resources.
const id = "00000000-0000-4000-8000-000000000000";
const input: FirstUrlInputs = {
  hostname: "commandcenter.aretehealth.tech",
  viewerCertificateArn: `arn:aws:acm:us-east-1:417675911859:certificate/${id}`,
  albCertificateArn: `arn:aws:acm:ap-south-1:417675911859:certificate/${id}`,
  runtimeRoleArn: "arn:aws:iam::417675911859:role/fixture-first-url-runtime",
  artifactBucket: "fixture-artifact-bucket",
  artifactKey: "first-url/fixture.zip",
  artifactVersion: "fixture-version",
  artifactSha256: "a".repeat(64),
  webBucketName: "fixture-web-assets-bucket",
  managedOriginSecurityGroupId: "sg-aaaaaaaa",
  webAclArn: `arn:aws:wafv2:us-east-1:417675911859:global/webacl/fixture/${id}`,
};
const env = { account: "417675911859", region: "ap-south-1" };

function site(values = input) {
  const template = Template.fromStack(
    new FirstUrlStack(new App(), "FixtureSite", values, { env }),
  ).toJSON();
  return Object.values(template.Resources) as Array<{
    Type: string;
    Properties: Record<string, unknown>;
  }>;
}

describe("offline first URL boundaries", () => {
  it("synthesizes direct CloudFormation without CDK bootstrap or assets", () => {
    for (const template of [
      Template.fromStack(
        new FirstUrlStack(new App(), "NoBootstrapSite", input, { env }),
      ).toJSON(),
      Template.fromStack(
        new FirstUrlEdgeStack(new App(), "NoBootstrapEdge", {
          env: { ...env, region: "us-east-1" },
        }),
      ).toJSON(),
    ]) {
      expect(template.Parameters?.BootstrapVersion).toBeUndefined();
      expect(template.Rules?.CheckBootstrapVersion).toBeUndefined();
      expect(JSON.stringify(template)).not.toContain("cdk-hnb659fds-assets");
    }
  });
  it("rejects incomplete or wrong-account imported prerequisites", () => {
    expect(() =>
      site({ ...input, viewerCertificateArn: input.albCertificateArn }),
    ).toThrow();
    expect(() =>
      site({
        ...input,
        runtimeRoleArn: input.runtimeRoleArn.replace(
          "417675911859",
          "111111111111",
        ),
      }),
    ).toThrow();
    expect(() => site({ ...input, hostname: "example.test" })).toThrow();
    expect(() => site({ ...input, artifactSha256: "bad" })).toThrow();
    expect(() =>
      site({
        ...input,
        registerTarget: true,
        managedOriginSecurityGroupId: undefined,
      }),
    ).toThrow();
  });
  it("synthesizes only isolated site resources with precise origin, auth, and runtime controls", () => {
    const resources = site();
    const of = (type: string) =>
      resources
        .filter((resource) => resource.Type === type)
        .map((resource) => resource.Properties);
    expect(of("AWS::EC2::NatGateway")).toHaveLength(0);
    expect(of("AWS::EC2::Route")).toHaveLength(0);
    expect(of("AWS::EC2::Subnet")).toHaveLength(2);
    expect(JSON.stringify(of("AWS::EC2::Subnet"))).toContain("Fn::GetAZs");
    expect(JSON.stringify(of("AWS::EC2::Subnet"))).not.toContain("dummy1a");
    expect(of("AWS::DynamoDB::Table")).toHaveLength(3);
    expect(
      of("AWS::DynamoDB::Table")
        .map((t) => t.TableName)
        .sort(),
    ).toEqual([
      "aster-stage1-nonclinical-auth",
      "aster-stage1-nonclinical-config",
      "aster-stage1-nonclinical-governance",
    ]);
    expect(
      of("AWS::DynamoDB::Table").every(
        (t) =>
          t.BillingMode === "PAY_PER_REQUEST" &&
          JSON.stringify(t).includes('"TimeToLiveSpecification"') &&
          JSON.stringify(t).includes('"PointInTimeRecoveryEnabled":true'),
      ),
    ).toBe(true);
    expect(of("AWS::IAM::Role")).toHaveLength(0);
    expect(of("AWS::Lambda::Url")).toHaveLength(0);
    expect(of("AWS::ApiGatewayV2::Api")).toHaveLength(0);
    const fn = of("AWS::Lambda::Function")[0];
    expect(fn.Code).toMatchObject({
      S3Bucket: input.artifactBucket,
      S3ObjectVersion: input.artifactVersion,
    });
    expect(JSON.stringify(fn)).not.toContain("AUTH_SESSION_SECRET");
    expect(fn.Environment).toMatchObject({
      Variables: {
        ALLOWED_ORIGIN: `https://${input.hostname}`,
        ALB_ORIGIN_HOST: input.hostname,
      },
    });
    const invoke = of("AWS::Lambda::Permission")[0];
    expect(invoke.Principal).toBe("elasticloadbalancing.amazonaws.com");
    expect(invoke.SourceAccount).toBe(env.account);
    expect(invoke.SourceArn).toBeDefined();
    expect(of("AWS::CloudFront::KeyValueStore")).toHaveLength(1);
    const viewer = of("AWS::CloudFront::Function")[0];
    expect(viewer.FunctionConfig).toMatchObject({
      Runtime: "cloudfront-js-2.0",
    });
    expect(viewer.FunctionCode).toContain(input.hostname);
    const distribution = of("AWS::CloudFront::Distribution")[0]
      .DistributionConfig as Record<string, unknown>;
    const serialized = JSON.stringify(distribution);
    const behavior = distribution as {
      DefaultCacheBehavior: {
        FunctionAssociations: unknown[];
        ViewerProtocolPolicy: string;
      };
      CacheBehaviors: Array<{
        FunctionAssociations: unknown[];
        CachePolicyId: string;
        AllowedMethods: string[];
      }>;
      CustomErrorResponses: Array<{ ErrorCachingMinTTL: number }>;
    };
    expect(behavior.DefaultCacheBehavior.FunctionAssociations).toHaveLength(1);
    expect(behavior.CacheBehaviors).toHaveLength(5);
    expect(
      behavior.CacheBehaviors.every(
        (b) =>
          b.FunctionAssociations.length === 1 &&
          b.CachePolicyId === "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" &&
          b.AllowedMethods.length === 7,
      ),
    ).toBe(true);
    expect(
      behavior.CustomErrorResponses.every((r) => r.ErrorCachingMinTTL === 0),
    ).toBe(true);
    const policy = of("AWS::CloudFront::OriginRequestPolicy")[0];
    expect(JSON.stringify(policy)).toContain("payorGroupIds");
    expect(JSON.stringify(policy)).not.toContain("Authorization");
    expect(serialized).toContain("https-only");
    expect(serialized).toContain("4135ea2d-6df8-44a3-9df3-4b5a84be39ad"); // AWS managed CachingDisabled ID
    expect(of("AWS::CloudFront::VpcOrigin")).toHaveLength(1);
    expect(
      of("AWS::CloudFront::VpcOrigin")[0].VpcOriginEndpointConfig,
    ).toMatchObject({
      HTTPSPort: 443,
      OriginProtocolPolicy: "https-only",
      OriginSSLProtocols: ["TLSv1.2"],
    });
    expect(JSON.stringify(of("AWS::S3::BucketPolicy"))).toContain(
      "AWS:SourceArn",
    );
    expect(JSON.stringify(of("AWS::S3::BucketPolicy"))).toContain(
      "cloudfront.amazonaws.com",
    );
    expect(JSON.stringify(of("AWS::CloudFront::Function"))).toContain(
      "KeyValueStoreAssociations",
    );
    const raw = Template.fromStack(
      new FirstUrlStack(new App(), "DependencyFixture", input, { env }),
    ).toJSON();
    expect(
      JSON.stringify(
        Object.entries(raw.Resources).filter(
          ([, r]) =>
            (r as { Type: string }).Type === "AWS::CloudFront::VpcOrigin",
        ),
      ),
    ).toContain("GatewayAttachment");
    expect(serialized).not.toContain("redirect-to-https");
    expect(of("AWS::WAFv2::WebACL")).toHaveLength(0);
    const hash = createHash("sha256")
      .update(JSON.stringify(resources))
      .digest("hex");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("creates CloudFront-scope WAF only in the edge region", () => {
    const template = Template.fromStack(
      new FirstUrlEdgeStack(new App(), "FixtureEdge", {
        env: { ...env, region: "us-east-1" },
      }),
    );
    const acl = Object.values(
      template.toJSON().Resources as Record<
        string,
        {
          Type: string;
          Properties: {
            Scope: string;
            Rules: Array<{
              Statement: { RateBasedStatement: { Limit: number } };
            }>;
          };
        }
      >,
    ).find((r) => r.Type === "AWS::WAFv2::WebACL");
    expect(acl?.Properties.Scope).toBe("CLOUDFRONT");
    expect(
      acl?.Properties.Rules.map((r) => r.Statement.RateBasedStatement.Limit),
    ).toEqual([100, 30, 2000]);
  });
  it("keeps first phase closed, then registers exact alias with managed SG only", () => {
    const first = site({ ...input, managedOriginSecurityGroupId: undefined });
    expect(
      JSON.stringify(first.filter((r) => r.Type === "AWS::EC2::SecurityGroup")),
    ).not.toContain("sg-aaaaaaaa");
    expect(
      first.find((r) => r.Type === "AWS::ElasticLoadBalancingV2::TargetGroup")
        ?.Properties.Targets ?? [],
    ).toEqual([]);
    const second = site({ ...input, registerTarget: true });
    const ingress = second.filter((r) =>
      ["AWS::EC2::SecurityGroupIngress", "AWS::EC2::SecurityGroup"].includes(
        r.Type,
      ),
    );
    expect(JSON.stringify(ingress)).toContain(
      input.managedOriginSecurityGroupId,
    );
    expect(
      JSON.stringify(
        ingress.map((r) => r.Properties.SecurityGroupIngress ?? []),
      ),
    ).not.toContain("CidrIp");
    expect(
      JSON.stringify(
        second.find(
          (r) => r.Type === "AWS::ElasticLoadBalancingV2::TargetGroup",
        ),
      ),
    ).toContain("aster-stage1-nonclinical-api:uat");
  });
});
