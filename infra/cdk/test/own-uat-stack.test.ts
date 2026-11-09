import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { OwnUatStack, type OwnUatInputs } from "../src/stacks/own-uat-stack.js";

const zip = join(mkdtempSync(join(tmpdir(), "own-uat-")), "a.zip");
writeFileSync(zip, "PK");
const base: OwnUatInputs = {
  artifactZip: zip,
  artifactSha256: "a".repeat(64),
  admissionVersion: 2,
};
const env = { account: "111111111111", region: "ap-south-1" };
const synth = (inputs: OwnUatInputs = base) =>
  Template.fromStack(new OwnUatStack(new App(), "t", inputs, { env }));
// Mirrors validateNonclinicalRuntimeEnv: these keys make the runtime refuse to start.
const forbidden =
  /(?:REDSHIFT|SQS|CLINICAL|SOURCE|ACTION|EXPORT|PET|PATIENT|REPORT|OPP|CONVERSION)|^AUTH_SESSION_SECRET$|^AWS_ENDPOINT_URL(?:_|$)/;

describe("own UAT stack", () => {
  it("runs the API the runtime accepts: own account, exact tables, stage uat", () => {
    const t = synth();
    const fns = t.findResources("AWS::Lambda::Function");
    const api = Object.values(fns).find(
      (f) =>
        f.Properties.Handler ===
        "apps/api/dist/nonclinical-rest-entry.restHandler",
    );
    const vars = api?.Properties.Environment.Variables;
    expect(vars).toMatchObject({
      AWS_ACCOUNT_ID: "111111111111",
      ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-rest-auth",
      ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-rest-governance",
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME:
        "aster-stage1-nonclinical-rest-config",
      ADMISSION_PARAMETER_VERSION: "2",
      NODE_ENV: "production",
    });
    for (const f of Object.values(fns))
      expect(
        Object.keys(f.Properties.Environment.Variables).filter((k) =>
          forbidden.test(k),
        ),
      ).toEqual([]);
    t.hasResourceProperties("AWS::ApiGateway::Stage", { StageName: "uat" });
  });

  it("keeps costs low: no NAT, no provisioned concurrency, arm64", () => {
    const t = synth();
    t.resourceCountIs("AWS::EC2::NatGateway", 0);
    t.resourceCountIs("AWS::Lambda::Alias", 0);
    t.allResourcesProperties("AWS::Lambda::Function", {
      Architectures: ["arm64"],
    });
  });

  it("warms the figure cache on a schedule with the job the entry expects", () => {
    const t = synth();
    t.resourceCountIs("AWS::Events::Rule", 2);
    t.hasResourceProperties("AWS::Events::Rule", {
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "warm" }),
        }),
      ]),
    });
    t.hasResourceProperties("AWS::DynamoDB::Table", {
      TableName: "aster-stage1-octa-figure-cache",
      KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }],
    });
  });

  it("adds the Redshift endpoint only when access is configured", () => {
    synth().resourceCountIs("AWS::Redshift::EndpointAccess", 0);
    synth({
      ...base,
      redshift: { clusterIdentifier: "arete1", ownerAccount: "417675911859" },
    }).hasResourceProperties("AWS::Redshift::EndpointAccess", {
      ClusterIdentifier: "arete1",
      ResourceOwner: "417675911859",
    });
  });

  it("refuses bad inputs", () => {
    expect(() => synth({ ...base, artifactSha256: "x" })).toThrow();
    expect(() =>
      synth({
        ...base,
        redshift: { clusterIdentifier: "arete1", ownerAccount: "111111111111" },
      }),
    ).toThrow();
  });
});
