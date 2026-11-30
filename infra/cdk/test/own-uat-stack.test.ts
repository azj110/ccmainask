import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  OwnUatStack,
  ownUatNames,
  type OwnUatInputs,
} from "../src/stacks/own-uat-stack.js";

const base: OwnUatInputs = {
  suffix: "ayush",
  artifactBucket: "aster-own-uat-ayush-artifacts",
  artifactKey: "releases/aster-rest-uat-abc.zip",
  artifactSha256: "a".repeat(64),
  admissionVersion: 2,
};
const env = { account: "417675911859", region: "ap-south-1" };
const synth = (inputs: OwnUatInputs = base) =>
  Template.fromStack(new OwnUatStack(new App(), "t", inputs, { env }));
// Mirrors validateNonclinicalRuntimeEnv: these keys make the runtime refuse to start.
const forbidden =
  /(?:REDSHIFT|SQS|CLINICAL|SOURCE|ACTION|EXPORT|PET|PATIENT|REPORT|OPP|CONVERSION)|^AUTH_SESSION_SECRET$|^AWS_ENDPOINT_URL(?:_|$)/;
// The original UAT's names in the same account: this copy must never use one.
const original = [
  "aster-stage1-nonclinical-rest-auth",
  "aster-stage1-nonclinical-rest-governance",
  "aster-stage1-nonclinical-rest-config",
  "aster-stage1-octa-figure-cache",
  "aster-stage1-nonclinical-rest-api",
  "aster-stage1-octa-warm",
  "aster-stage1-nonclinical-rest-scheduled",
  "aster-stage1-nonclinical-rest-uat",
];

describe("own UAT stack", () => {
  it("uses the names the runtime derives from ASTER_DEPLOY_SUFFIX", () => {
    // Same strings as packages/runtime/test/deploy-suffix.test.ts.
    expect(ownUatNames("ayush")).toMatchObject({
      tables: {
        auth: "aster-stage1-nonclinical-rest-auth-ayush",
        governance: "aster-stage1-nonclinical-rest-governance-ayush",
        config: "aster-stage1-nonclinical-rest-config-ayush",
      },
      parameterPath: "/aster/stage1/nonclinical/rest-ayush",
    });
    const fns = synth().findResources("AWS::Lambda::Function");
    for (const f of Object.values(fns)) {
      const vars = f.Properties.Environment.Variables;
      expect(vars).toMatchObject({
        ASTER_DEPLOY_SUFFIX: "ayush",
        AWS_ACCOUNT_ID: "417675911859",
        ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-rest-auth-ayush",
        ASTER_GOVERNANCE_CONFIG_TABLE_NAME:
          "aster-stage1-nonclinical-rest-config-ayush",
        ASTER_OCTA_FIGURE_CACHE_TABLE: "aster-stage1-octa-figure-cache-ayush",
      });
      expect(Object.keys(vars).filter((k) => forbidden.test(k))).toEqual([]);
    }
  });

  it("never names a resource like the original", () => {
    const t = synth();
    const named = [
      ...Object.values(t.findResources("AWS::DynamoDB::Table")).map(
        (r) => r.Properties.TableName,
      ),
      ...Object.values(t.findResources("AWS::Lambda::Function")).map(
        (r) => r.Properties.FunctionName,
      ),
      ...Object.values(t.findResources("AWS::ApiGateway::RestApi")).map(
        (r) => r.Properties.Name,
      ),
    ];
    expect(named).toHaveLength(7);
    for (const name of named) {
      expect(original).not.toContain(name);
      expect(name).toMatch(/-ayush$/);
    }
  });

  it("reads only its own parameters and the shared Redshift and SMTP logins", () => {
    const t = synth();
    const ssm = Object.values(t.findResources("AWS::IAM::Policy")).flatMap(
      (p) =>
        p.Properties.PolicyDocument.Statement.filter(
          (s: { Action: unknown }) => s.Action === "ssm:GetParameter",
        ).flatMap((s: { Resource: string[] }) => s.Resource),
    );
    expect(new Set(ssm)).toEqual(
      new Set([
        "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/rest-ayush/*",
        "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/rest/redshift",
        "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/rest/smtp",
      ]),
    );
  });

  it("keeps costs low: no VPC, no provisioned concurrency, arm64, stage uat", () => {
    const t = synth();
    t.resourceCountIs("AWS::EC2::VPC", 0);
    t.resourceCountIs("AWS::Lambda::Alias", 0);
    t.allResourcesProperties("AWS::Lambda::Function", {
      Architectures: ["arm64"],
    });
    t.hasResourceProperties("AWS::ApiGateway::Stage", { StageName: "uat" });
  });

  it("warms the figure cache on a schedule with the job the entry expects", () => {
    const t = synth();
    t.resourceCountIs("AWS::Events::Rule", 5);
    t.hasResourceProperties("AWS::Events::Rule", {
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "warm" }),
        }),
      ]),
    });
  });

  it("rebuilds the lists' table at 9, 12, 3, 6 and 9 IST", () => {
    synth().hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(30 3,6,9,12,15 * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "list-leads" }),
        }),
      ]),
    });
  });

  it("runs scheduled reports hourly and the WhatsApp trigger tick every 15 minutes", () => {
    const t = synth();
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "scheduled" }),
        }),
      ]),
    });
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(*/15 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "triggers" }),
        }),
      ]),
    });
  });

  it("warms the figure cache once per release, right after it deploys", () => {
    const t = synth();
    t.hasResourceProperties("Custom::OctaWarmAfterDeploy", {
      ServiceToken: {
        "Fn::GetAtt": [Match.stringLikeRegexp("^WarmFunction"), "Arn"],
      },
      Release: "a".repeat(64),
    });
  });

  it("refuses bad inputs", () => {
    expect(() => synth({ ...base, suffix: "" })).toThrow();
    expect(() => synth({ ...base, suffix: "Ayush" })).toThrow();
    expect(() => synth({ ...base, artifactSha256: "x" })).toThrow();
  });
});
