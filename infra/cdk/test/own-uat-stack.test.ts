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

  it("connector copy: bearer paths skip the site password, open SQL as cc_ai_reader, no shared rebuilds", async () => {
    const t = synth({
      ...base,
      connector: { redshiftClusterId: "arete1", redshiftDatabase: "dev" },
    });
    // Slim: only the copy's own jobs run (no warm-ups, reports, WhatsApp ticks or deploy warm-up).
    const rules = Object.keys(t.findResources("AWS::Events::Rule"));
    for (const gone of [
      "WarmAfterRefresh",
      "WarmFallback",
      "ScheduledWorkHourly",
      "WhatsAppTriggerTick",
    ])
      expect(
        rules.some((k) => k.startsWith(gone)),
        gone,
      ).toBe(false);
    expect(Object.keys(t.findResources("Custom::OctaWarmAfterDeploy"))).toEqual(
      [],
    );
    // The lists' table schedule is gone; every function only reads ccmain's shared tables.
    expect(
      Object.keys(t.findResources("AWS::Events::Rule")).some((k) =>
        k.startsWith("ListLeadsRefresh"),
      ),
    ).toBe(false);
    const fns = Object.values(t.findResources("AWS::Lambda::Function"));
    for (const f of fns)
      expect(
        f.Properties.Environment.Variables.ASTER_SHARED_TABLES_READ_ONLY,
      ).toBe("1");
    const api = fns.find((f) => f.Properties.Handler.includes("restHandler"))!;
    expect(api.Properties.Environment.Variables).toMatchObject({
      CC_AI_CLUSTER_ID: "arete1",
      CC_AI_DATABASE: "dev",
      CC_AI_DB_USER: "cc_ai_reader",
    });
    expect(JSON.stringify(t.toJSON())).toContain("dbuser:arete1/cc_ai_reader");
    expect(JSON.stringify(t.toJSON())).toContain(
      "dbuser:arete1/cc_ai_refresher",
    );
    expect(JSON.stringify(t.toJSON())).toContain(
      "dbuser:arete1/cc_ai_reader_m",
    );
    // Nightly parity at 10:30 IST with an alarm on gaps or a stale refresh.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 5 * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "cc-ai-parity" }),
        }),
      ]),
    });
    // Action MCP feed check at 10:00 IST, after the refresh (am-feedgate US-0.4, US-0.11).
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(30 4 * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({
            octaScheduled: true,
            job: "cc-ai-feed-check",
          }),
        }),
      ]),
    });
    // --- am-review --- digest and review pack, woken hourly on the IST hour (settings pick the time).
    for (const job of ["digest", "review-pack"])
      t.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "cron(30 * * * ? *)",
        Targets: Match.arrayWith([
          Match.objectLike({
            Input: JSON.stringify({ octaScheduled: true, job }),
          }),
        ]),
      });
    // --- end am-review ---
    // --- am-staff-wa --- the quiet-hours flush, woken hourly on the IST hour.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(30 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "staff-wa-flush" }),
        }),
      ]),
    });
    // --- end am-staff-wa ---
    // --- am-detection --- the three Action MCP jobs after the feed check (10:15, 10:20, 10:25 IST).
    for (const [cron, job] of [
      ["cron(45 4 * * ? *)", "action-detect"],
      ["cron(50 4 * * ? *)", "action-verify"],
      ["cron(55 4 * * ? *)", "action-escalate"],
    ])
      t.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: cron,
        Targets: Match.arrayWith([
          Match.objectLike({
            Input: JSON.stringify({ octaScheduled: true, job }),
          }),
        ]),
      });
    // --- end am-detection ---
    // --- am-worklist --- the worklist job, hourly on the IST half hour (09:30 is the default worklist time).
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "worklist" }),
        }),
      ]),
    });
    // --- end am-worklist ---
    // --- integrator --- bulk CRM transfers every 15 minutes.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(*/15 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "crm-transfers" }),
        }),
      ]),
    });
    // --- end integrator ---
    // --- am-rpa --- the robot smoke test, woken hourly on the IST hour.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(30 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({
            octaScheduled: true,
            job: "crm-robot-smoke",
          }),
        }),
      ]),
    });
    // --- end am-rpa ---
    // --- am-journey-engine --- the journey step runner every 15 minutes.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(*/15 * * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "journeys" }),
        }),
      ]),
    });
    // --- end am-journey-engine ---
    t.resourceCountIs("AWS::CloudWatch::Alarm", 1);
    t.resourceCountIs("AWS::SNS::Topic", 1);
    // The D-1 tables are rebuilt daily at 09:45 IST.
    t.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(15 4 * * ? *)",
      Targets: Match.arrayWith([
        Match.objectLike({
          Input: JSON.stringify({ octaScheduled: true, job: "cc-ai-refresh" }),
        }),
      ]),
    });
    // The viewer function keeps the caller's token on the connector's paths only.
    const fn = Object.values(t.findResources("AWS::CloudFront::Function"))[0];
    const raw = fn.Properties.FunctionCode as
      | string
      | { "Fn::Join": [string, unknown[]] };
    const code = (
      typeof raw === "string"
        ? raw
        : raw["Fn::Join"][1]
            .map((p) => (typeof p === "string" ? p : "api"))
            .join("")
    )
      .replace("import cf from 'cloudfront';", "")
      .replace(
        /const API_ORIGIN = [^;]+;/,
        "const API_ORIGIN = 'https://api';",
      );
    const handler = new Function("cf", `${code}; return handler;`)({
      kvs: () => ({ get: async () => "Basic site" }),
    }) as (
      e: unknown,
    ) => Promise<{ headers: Record<string, { value: string }> }>;
    const run = (uri: string) =>
      handler({
        request: { uri, headers: { authorization: { value: "Bearer t" } } },
        context: { distributionDomainName: "d.cloudfront.net" },
      });
    for (const uri of [
      "/uat/mcp",
      "/uat/oauth/token",
      "/.well-known/oauth-authorization-server/uat",
      "/uat/.well-known/oauth-protected-resource/uat/mcp",
    ])
      expect((await run(uri)).headers.authorization.value, uri).toBe(
        "Bearer t",
      );
    for (const uri of ["/uat/", "/uat/api/octa/data", "/uat/mcpx"])
      expect((await run(uri)).headers.authorization.value, uri).toBe(
        "Basic site",
      );
    // Without connector, no exemption exists.
    expect(JSON.stringify(synth().toJSON())).not.toContain(
      "register|authorize|token",
    );
  });

  // --- am-audit-rules --- US-4.19: the locked record cannot be edited or deleted before its retention date
  it("locked record: Object Lock in compliance mode, write-once for the Lambdas, no lock changes", () => {
    const t = synth({
      ...base,
      connector: { redshiftClusterId: "arete1", redshiftDatabase: "dev" },
    });
    const buckets = t.findResources("AWS::S3::Bucket", {
      Properties: { ObjectLockEnabled: true },
    });
    expect(Object.keys(buckets)).toHaveLength(1);
    const [id, bucket] = Object.entries(buckets)[0]!;
    expect(bucket.DeletionPolicy).toBe("Retain");
    expect(bucket.Properties).toMatchObject({
      BucketName: "aster-stage1-locked-record-ayush-417675911859",
      VersioningConfiguration: { Status: "Enabled" },
      ObjectLockConfiguration: {
        ObjectLockEnabled: "Enabled",
        Rule: { DefaultRetention: { Mode: "COMPLIANCE", Days: 365 } },
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    // Nobody may loosen the lock or remove a version; plain HTTP is refused.
    t.hasResourceProperties("AWS::S3::BucketPolicy", {
      Bucket: { Ref: id },
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: "Deny",
            Condition: { Bool: { "aws:SecureTransport": "false" } },
          }),
          Match.objectLike({
            Sid: "DenyLockChanges",
            Effect: "Deny",
            Action: Match.arrayWith([
              "s3:PutBucketObjectLockConfiguration",
              "s3:PutObjectLegalHold",
              "s3:BypassGovernanceRetention",
              "s3:DeleteObjectVersion",
            ]),
          }),
        ]),
      },
    });
    // The Lambdas only add and read entries.
    const actions = Object.values(t.findResources("AWS::IAM::Policy"))
      .flatMap(
        (p) =>
          p.Properties.PolicyDocument.Statement as {
            Action: string | string[];
          }[],
      )
      .flatMap((st) => [st.Action].flat())
      .filter((a) => a.startsWith("s3:"));
    // PutObjectRetention: each entry carries its own retain-until date (compliance mode: lengthen only).
    expect(new Set(actions)).toEqual(
      new Set(["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject"]),
    );
    const fns = Object.values(t.findResources("AWS::Lambda::Function"));
    for (const f of fns)
      expect(f.Properties.Environment.Variables.LOCKED_RECORD_BUCKET).toEqual({
        Ref: id,
      });
    // Not in the plain copy.
    expect(
      Object.keys(
        synth().findResources("AWS::S3::Bucket", {
          Properties: { ObjectLockEnabled: true },
        }),
      ),
    ).toEqual([]);
  });
  // --- end am-audit-rules ---

  // Seen 7 Dec 2026: an env name with ACTION in it stopped the API at start (every request 403). The runtime
  // refuses names matching this pattern (packages/runtime/src/nonclinical-runtime.ts, `forbidden`).
  it("gives the API no environment name the nonclinical runtime refuses", () => {
    const forbidden =
      /(?:REDSHIFT|SQS|CLINICAL|SOURCE|ACTION|EXPORT|PET|PATIENT|REPORT|OPP|CONVERSION)|^AUTH_SESSION_SECRET$|^AWS_ENDPOINT_URL(?:_|$)/;
    for (const t of [
      synth(),
      synth({
        ...base,
        connector: { redshiftClusterId: "arete1", redshiftDatabase: "dev" },
      }),
    ]) {
      const fns = Object.values(
        t.findResources("AWS::Lambda::Function"),
      ).filter((f) =>
        String(f.Properties.FunctionName ?? "").includes(
          "nonclinical-rest-api",
        ),
      );
      expect(fns.length).toBe(1);
      const names = Object.keys(
        fns[0]!.Properties.Environment?.Variables ?? {},
      );
      expect(names.filter((n) => forbidden.test(n))).toEqual([]);
    }
  });

  // --- am-actions-ux --- evidence files: private bucket, the API adds and reads under actions/ only
  it("action evidence files: private bucket, put and get only, named to the API", () => {
    const t = synth({
      ...base,
      connector: { redshiftClusterId: "arete1", redshiftDatabase: "dev" },
    });
    const buckets = Object.entries(t.findResources("AWS::S3::Bucket")).filter(
      ([, b]) =>
        String(b.Properties.BucketName).startsWith(
          "aster-stage1-action-files-",
        ),
    );
    expect(buckets).toHaveLength(1);
    const [id, bucket] = buckets[0]!;
    expect(bucket.DeletionPolicy).toBe("Retain");
    expect(bucket.Properties.PublicAccessBlockConfiguration).toMatchObject({
      BlockPublicAcls: true,
      RestrictPublicBuckets: true,
    });
    const json = JSON.stringify(t.toJSON());
    expect(json).toContain("EVIDENCE_FILES_BUCKET");
    expect(json).not.toMatch(/"s3:DeleteObject"/);
    void id;
    expect(JSON.stringify(synth().toJSON())).not.toContain(
      "EVIDENCE_FILES_BUCKET",
    );
  });
  // --- end am-actions-ux ---

  it("refuses bad inputs", () => {
    expect(() => synth({ ...base, suffix: "" })).toThrow();
    expect(() => synth({ ...base, suffix: "Ayush" })).toThrow();
    expect(() => synth({ ...base, artifactSha256: "x" })).toThrow();
  });
});
