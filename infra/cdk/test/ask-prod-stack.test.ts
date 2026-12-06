import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  ASK_PROD_ALARMS,
  ASK_PROD_DB_USERS,
  ASK_PROD_STACK_NAME,
  AskProdStack,
  type AskProdInputs,
} from "../src/stacks/ask-prod-stack.js";
import { OwnUatStack } from "../src/stacks/own-uat-stack.js";

const env = { account: "417675911859", region: "ap-south-1" };
const inputs: AskProdInputs = {
  artifactBucket: "aster-ask-prod-artifacts",
  artifactKey: "releases/aster-rest-uat-abc.zip",
  artifactSha256: "b".repeat(64),
  admissionVersion: 1,
  redshiftClusterId: "care-cluster",
  redshiftDatabase: "care",
  alertEmail: "alerts@example.com",
};
const stack = () =>
  new AskProdStack(new App(), ASK_PROD_STACK_NAME, inputs, { env });
const t = Template.fromStack(stack());
const json = JSON.stringify(t.toJSON());

describe("ccmainask production stack (US-0.12)", () => {
  it("GIVEN the production stack WHEN synthesized THEN it uses its own names, never UAT's", () => {
    expect(json).toContain("aster-stage1-nonclinical-rest-auth-askprod");
    expect(json).toContain("aster-stage1-nonclinical-rest-config-askprod");
    expect(json).not.toMatch(/-ask"|-ayush/);
    expect(stack().terminationProtection).toBe(true);
  });

  it("has its own database users through IAM, and no password anywhere", () => {
    const fns = t.findResources("AWS::Lambda::Function");
    const api = Object.values(fns).find(
      (f) =>
        f.Properties.FunctionName ===
        "aster-stage1-nonclinical-rest-api-askprod",
    );
    expect(api?.Properties.Environment.Variables).toMatchObject({
      CC_AI_DB_USER: ASK_PROD_DB_USERS.reader,
      CC_AI_DB_USER_MASKED: ASK_PROD_DB_USERS.readerMasked,
    });
    const warm = Object.values(fns).find(
      (f) => f.Properties.FunctionName === "aster-stage1-octa-warm-askprod",
    );
    expect(warm?.Properties.Environment.Variables).toMatchObject({
      CC_AI_REFRESH_USER: ASK_PROD_DB_USERS.refresher,
    });
    for (const user of Object.values(ASK_PROD_DB_USERS))
      expect(json).toContain(`dbuser:care-cluster/${user}`);
    // The UAT users are never granted to production.
    expect(json).not.toMatch(/dbuser:care-cluster\/cc_ai_reader"/);
    expect(json).not.toMatch(/dbuser:care-cluster\/cc_ai_refresher"/);
    expect(json).not.toMatch(/password"\s*:/i);
  });

  it("backs up the users and settings tables daily and monthly", () => {
    t.resourceCountIs("AWS::Backup::BackupPlan", 1);
    t.hasResourceProperties("AWS::Backup::BackupPlan", {
      BackupPlan: {
        BackupPlanRule: Match.arrayWith([
          Match.objectLike({
            RuleName: "Daily35Days",
            Lifecycle: { DeleteAfterDays: 35 },
          }),
          Match.objectLike({
            RuleName: "Monthly1Year",
            Lifecycle: { DeleteAfterDays: 365 },
          }),
        ]),
      },
    });
    const selection = JSON.stringify(
      t.findResources("AWS::Backup::BackupSelection"),
    );
    for (const logical of ["AuthTable", "ConfigTable", "GovernanceTable"])
      expect(selection).toContain(logical);
    t.hasResource("AWS::Backup::BackupVault", {
      DeletionPolicy: "Retain",
    });
    t.hasResourceProperties("AWS::DynamoDB::Table", {
      TableName: "aster-stage1-nonclinical-rest-auth-askprod",
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      DeletionProtectionEnabled: true,
    });
  });

  it("alarms on errors and response time, to the alert topic", () => {
    const alarms = Object.values(t.findResources("AWS::CloudWatch::Alarm"));
    const byName = (name: string) =>
      alarms.find(
        (a) => a.Properties.AlarmName === `${ASK_PROD_STACK_NAME}-${name}`,
      );
    for (const name of [
      "ApiErrors",
      "ApiThrottles",
      "Api5xx",
      "ApiLatencyP95",
      "WarmJobErrors",
    ]) {
      const a = byName(name);
      expect(a, name).toBeDefined();
      expect(a?.Properties.AlarmActions).toHaveLength(1);
    }
    expect(byName("ApiLatencyP95")?.Properties).toMatchObject({
      ExtendedStatistic: "p95",
      Threshold: ASK_PROD_ALARMS.apiLatencyP95Ms,
      MetricName: "Latency",
    });
    // The parity alarm from the connector copy stays.
    expect(json).toContain("CcAiParityAlarm");
    t.hasResourceProperties("AWS::SNS::Subscription", {
      Protocol: "email",
      Endpoint: "alerts@example.com",
    });
  });

  it("keeps logs three months and is bootstrapless (no CDK asset or bootstrap parameter)", () => {
    t.allResourcesProperties("AWS::Logs::LogGroup", { RetentionInDays: 90 });
    expect(json).not.toContain("BootstrapVersion");
    expect(json).not.toContain("cdk-hnb659fds");
  });

  it("leaves the UAT template exactly as before when no db users are passed", () => {
    const uat = Template.fromStack(
      new OwnUatStack(
        new App(),
        "aster-own-uat-ask",
        {
          suffix: "ask",
          artifactBucket: "b-ask",
          artifactKey: "k.zip",
          artifactSha256: "c".repeat(64),
          admissionVersion: 1,
          connector: {
            redshiftClusterId: "care-cluster",
            redshiftDatabase: "care",
          },
        },
        { env },
      ),
    );
    const text = JSON.stringify(uat.toJSON());
    expect(text).toContain("dbuser:care-cluster/cc_ai_reader");
    expect(text).not.toContain("_prod");
    expect(text).not.toContain("CC_AI_REFRESH_USER");
    uat.resourceCountIs("AWS::Backup::BackupPlan", 0);
  });
});
