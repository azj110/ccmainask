import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  RestBootstrapStack,
  RestRuntimeStack,
} from "../src/stacks/rest-url-stack.js";

const env = { account: "417675911859", region: "ap-south-1" };
const input = {
  apiId: "abcdefghij",
  rootResourceId: "abcdefghij",
  roleArn: "arn:aws:iam::417675911859:role/fixture-rest",
  cloudWatchRoleArn: "arn:aws:iam::417675911859:role/fixture-apigw-logs",
  artifactBucket: "fixture-rest-artifact-bucket",
  artifactKey: "first-url/fixture.zip",
  artifactVersion: "fixture-version",
  artifactSha256: "a".repeat(64),
  admissionVersion: 1,
};

describe("strict REST offline synthesis", () => {
  it("sets TLS on the generated Regional REST API before any route", () => {
    const template = Template.fromStack(
      new RestBootstrapStack(new App(), "FixtureBootstrap", { env }),
    );
    template.hasResourceProperties("AWS::ApiGateway::RestApi", {
      SecurityPolicy: "SecurityPolicy_TLS13_1_2_PFS_PQ_2025_09",
      EndpointAccessMode: "STRICT",
      EndpointConfiguration: { Types: ["REGIONAL"] },
      DisableExecuteApiEndpoint: false,
    });
    template.resourceCountIs("AWS::ApiGateway::Stage", 0);
    template.resourceCountIs("AWS::Lambda::Permission", 0);
  });

  it("scopes Lambda invocation to exact stage and depends on WAF association", () => {
    const template = Template.fromStack(
      new RestRuntimeStack(new App(), "FixtureRuntime", input, { env }),
    ).toJSON();
    const resources = Object.values(template.Resources) as Array<{
      Type: string;
      Properties: Record<string, unknown>;
      DependsOn?: string[];
    }>;
    const get = (type: string) =>
      resources.filter((resource) => resource.Type === type);
    expect(get("AWS::ApiGateway::Method")).toHaveLength(2);
    expect(get("AWS::WAFv2::WebACLAssociation")).toHaveLength(1);
    expect(get("AWS::Lambda::Permission")).toHaveLength(1);
    expect(get("AWS::Lambda::Permission")[0].Properties.SourceArn).toBe(
      "arn:aws:execute-api:ap-south-1:417675911859:abcdefghij/uat/*/*",
    );
    expect(JSON.stringify(template)).not.toContain("FunctionUrlConfig");
    expect(get("AWS::ApiGateway::Stage")[0].Properties.StageName).toBe("uat");
    const names = get("AWS::DynamoDB::Table")
      .map((r) => r.Properties.TableName)
      .sort();
    expect(names).toEqual([
      "aster-stage1-nonclinical-rest-auth",
      "aster-stage1-nonclinical-rest-config",
      "aster-stage1-nonclinical-rest-governance",
    ]);
    const variables = (
      get("AWS::Lambda::Function")[0].Properties.Environment as {
        Variables: Record<string, string>;
      }
    ).Variables;
    expect(variables.REST_API_ID).toBe(input.apiId);
    expect(
      [
        variables.ASTER_AUTH_TABLE_NAME,
        variables.ASTER_GOVERNANCE_CONFIG_TABLE_NAME,
        variables.ASTER_GOVERNANCE_TABLE_NAME,
      ].sort(),
    ).toEqual(names);
    expect(JSON.stringify(template)).not.toContain(
      '"aster-stage1-nonclinical-auth"',
    );
    expect(
      get("AWS::ApiGateway::Stage")[0].Properties.AccessLogSetting,
    ).toBeDefined();
  });

  it("names the regional ACL inside the existing bounded CreateWebACL policy", () => {
    const template = Template.fromStack(
      new RestRuntimeStack(new App(), "aster-rest-runtime", input, { env }),
    );
    const acls = template.findResources("AWS::WAFv2::WebACL") as Record<
      string,
      { Properties: { Name?: string } }
    >;
    expect(Object.keys(acls)).toHaveLength(1);
    const name = Object.values(acls)[0].Properties.Name;
    expect(name).toBe("aster-rest-runtime-RegionalAcl");
    expect(
      `arn:aws:wafv2:ap-south-1:${env.account}:regional/webacl/${name}/fixture-id`,
    ).toMatch(
      /^arn:aws:wafv2:ap-south-1:417675911859:regional\/webacl\/aster-rest-runtime-RegionalAcl[^/]*\/[^/]+$/,
    );
  });

  it("refuses runtime synthesis without explicit regional API Gateway logging role readback", () => {
    expect(
      () =>
        new RestRuntimeStack(
          new App(),
          "MissingLogs",
          {
            ...input,
            cloudWatchRoleArn: "",
          },
          { env },
        ),
    ).toThrow("Exact readback and immutable artifact required");
  });
});
