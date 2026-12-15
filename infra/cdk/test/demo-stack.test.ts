import { createHash } from "node:crypto";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import {
  ASK_PROD_STACK_NAME,
  AskProdStack,
} from "../src/stacks/ask-prod-stack.js";
import {
  DEMO_DB_USER,
  DEMO_STACK_NAME,
  DemoStack,
  type DemoInputs,
} from "../src/stacks/demo-stack.js";
import { OwnUatStack } from "../src/stacks/own-uat-stack.js";
import { LEAK_CHECK_IDS, assertLeakReport } from "../src/demo-gate.js";

// Invented names only (the demo catalogue is an open decision; these are placeholders).
const env = { account: "111111111111", region: "ap-south-1" };
const inputs: DemoInputs = {
  artifactBucket: "b-x",
  artifactKey: "k.zip",
  artifactSha256: "a".repeat(64),
  admissionVersion: 1,
  redshiftClusterId: "demo-cluster",
  redshiftDatabase: "warehouse",
  groupName: "Meridian Health",
  clusters: [
    { key: "north", label: "North" },
    { key: "south", label: "South" },
  ],
  units: [
    { key: "d01", label: "Riverside General", cluster: "north" },
    { key: "d02", label: "Oakfield Medical", cluster: "north" },
    { key: "d03", label: "Lakeshore Hospital", cluster: "south" },
  ],
};
const demoStack = () =>
  new DemoStack(new App(), DEMO_STACK_NAME, inputs, { env });
const t = Template.fromStack(demoStack());
const json = JSON.stringify(t.toJSON());
const hash = (o: unknown) =>
  createHash("sha256").update(JSON.stringify(o)).digest("hex");

describe("demo MCP stack (am-demo-mcp)", () => {
  it("uses its own names: own user table, settings, functions and address", () => {
    expect(json).toContain("aster-stage1-nonclinical-rest-auth-demo");
    expect(json).toContain("aster-stage1-nonclinical-rest-config-demo");
    expect(json).toContain("aster-stage1-nonclinical-rest-api-demo");
    expect(json).not.toMatch(/-askprod"|-ask"/);
    t.resourceCountIs("AWS::CloudFront::Distribution", 1);
  });

  it("has no scheduled jobs", () => {
    t.resourceCountIs("AWS::Events::Rule", 0);
    t.resourceCountIs("Custom::OctaWarmAfterDeploy", 0);
    expect(json).not.toContain("CcAiParityAlarm");
  });

  it("reads only as cc_demo_reader, through IAM, and holds no credential for real data", () => {
    const users = [...json.matchAll(/dbuser:demo-cluster\/([a-z_]+)/g)].map(
      (m) => m[1],
    );
    expect(new Set(users)).toEqual(new Set([DEMO_DB_USER]));
    expect(json).not.toMatch(/cc_ai_reader|cc_ai_refresher/);
    expect(json).not.toContain("/aster/stage1/nonclinical/rest/redshift");
    expect(json).not.toMatch(/password"\s*:/i);
    // The warm Lambda gets no Redshift grant at all.
    const policies = Object.values(t.findResources("AWS::IAM::Policy"));
    const warm = policies.filter((p) => JSON.stringify(p).includes("WarmRole"));
    expect(warm.length).toBeGreaterThan(0);
    for (const p of warm)
      expect(JSON.stringify(p.Properties.PolicyDocument)).not.toContain(
        "redshift",
      );
  });

  it("switches demo mode on in the API, with the invented catalogue", () => {
    const fns = Object.values(t.findResources("AWS::Lambda::Function"));
    const api = fns.find(
      (f) =>
        f.Properties.FunctionName === "aster-stage1-nonclinical-rest-api-demo",
    );
    const vars = api?.Properties.Environment.Variables;
    expect(vars).toMatchObject({
      CC_DEMO_MODE: "1",
      CC_DEMO_GROUP_NAME: "Meridian Health",
      CC_DEMO_SHOW_ACTIONS: "0",
      CC_AI_DB_USER: DEMO_DB_USER,
      CC_AI_DB_USER_MASKED: DEMO_DB_USER,
    });
    expect(JSON.parse(vars.CC_DEMO_UNITS)).toEqual(inputs.units);
  });

  it("refuses an invalid catalogue", () => {
    expect(
      () =>
        new DemoStack(
          new App(),
          "x",
          { ...inputs, units: [{ key: "d01", label: "A", cluster: "west" }] },
          { env },
        ),
    ).toThrow(/Demo unit invalid/);
  });

  it("leaves the live UAT and production templates byte-for-byte as before this lane", () => {
    // sha256 of each template, computed at 1dcd669 before the demo block existed. Integrator, 7 Dec: prod and
    // the UAT connector re-pinned at 336faa8 for the locked-record s3:PutObjectRetention grant (not demo). 15 Dec: prod and the UAT
    // connector re-pinned for the evidence files bucket (0e95b7f, fcba3e0), the only stack change since.
    const prod = Template.fromStack(
      new AskProdStack(
        new App(),
        ASK_PROD_STACK_NAME,
        {
          artifactBucket: "b-x",
          artifactKey: "k.zip",
          artifactSha256: "a".repeat(64),
          admissionVersion: 1,
          redshiftClusterId: "demo-cluster",
          redshiftDatabase: "warehouse",
          alertEmail: "alerts@example.com",
        },
        { env },
      ),
    ).toJSON();
    const base = {
      artifactBucket: "b-x",
      artifactKey: "k.zip",
      artifactSha256: "a".repeat(64),
      admissionVersion: 1,
    };
    const uatConnector = Template.fromStack(
      new OwnUatStack(
        new App(),
        "aster-own-uat-ask",
        {
          ...base,
          suffix: "ask",
          connector: {
            redshiftClusterId: "demo-cluster",
            redshiftDatabase: "warehouse",
          },
        },
        { env },
      ),
    ).toJSON();
    const uat = Template.fromStack(
      new OwnUatStack(
        new App(),
        "aster-own-uat-x",
        { ...base, suffix: "x" },
        { env },
      ),
    ).toJSON();
    expect(hash(prod)).toBe(
      "dd67da879733892eff26433379d857a09ef0485764f914d1e483a9cd93052d2a",
    );
    expect(hash(uatConnector)).toBe(
      "791e364dcf9b8381f9502ba6d38c2b829d3e011a230153dbfeaab92d4e192c0f",
    );
    expect(hash(uat)).toBe(
      "ce45f13380c8f247d9dace0196b7f81844f080e6c9c004b215fa4a93caefdedd",
    );
  });
});

describe("demo release gate (stack side)", () => {
  const pass = {
    ok: true,
    findings: [],
    checks: LEAK_CHECK_IDS.map((id) => ({ id, ok: true })),
  };
  it("accepts a passing leak report", () => {
    expect(assertLeakReport(JSON.stringify(pass)).ok).toBe(true);
  });
  it("blocks on one finding, a failed or missing check, or no report", () => {
    expect(() =>
      assertLeakReport(
        JSON.stringify({
          ...pass,
          ok: false,
          findings: [{ check: "data-scan" }],
        }),
      ),
    ).toThrow(/cannot deploy/);
    expect(() =>
      assertLeakReport(
        JSON.stringify({ ...pass, checks: pass.checks.slice(1) }),
      ),
    ).toThrow(/data-scan/);
    expect(() => assertLeakReport("not json")).toThrow(/cannot deploy/);
  });
});
