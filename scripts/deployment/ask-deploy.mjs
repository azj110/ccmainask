#!/usr/bin/env node
/**
 * Deploy plan for the ccmainask deployment (Action MCP, US-0.7 / US-0.8).
 *
 * The CDK bootstrap roles are missing in the account, so `cdk deploy` cannot run. Both stacks are
 * bootstrapless (BootstraplessSynthesizer: the Lambda ZIP is uploaded first and the template names
 * it), so a release is: upload the ZIP → `cdk synth` → `aws cloudformation deploy` → read the site
 * URL. This script builds that exact command list and refuses any stack that is not ccmainask's.
 *
 *   node scripts/deployment/ask-deploy.mjs --stage uat|prod --zip <file> --zip-sha256 <hex> --sha <commit>
 *        [--out <dir>] [--execute]
 *
 * Without --execute it only prints the plan. --execute runs only inside GitHub Actions
 * (GITHUB_ACTIONS=true), with the AWS role the workflow assumed through OIDC: never from a laptop.
 * Settings come from environment variables (GitHub repository variables, none secret):
 *   ASK_AWS_ACCOUNT, ASK_REDSHIFT_CLUSTER, ASK_REDSHIFT_DATABASE, ASK_ALERT_EMAIL (optional),
 *   ASK_UAT_ARTIFACT_BUCKET, ASK_UAT_ADMISSION_VERSION, ASK_PROD_ARTIFACT_BUCKET, ASK_PROD_ADMISSION_VERSION,
 *   ASK_UAT_CFN_ROLE_ARN / ASK_PROD_CFN_ROLE_ARN (optional: the CloudFormation service role, so the
 *   GitHub role itself needs no rights to create resources)
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STACKS = {
  uat: { name: "aster-own-uat-ask", app: "src/own-uat-app.ts" },
  prod: { name: "aster-ask-prod", app: "src/ask-prod-app.ts" },
};
const ALLOWED = new Set(Object.values(STACKS).map((s) => s.name));
/** Named so a reader sees it: the owner's other UAT copy, built from the same code. */
export const FORBIDDEN_STACKS = ["aster-own-uat-ayush"];

/** Throws unless the stack is one of ccmainask's two. Returns a plain-language line. */
export function assertDeployTarget(stackName) {
  if (FORBIDDEN_STACKS.includes(stackName) || /ayush/i.test(stackName))
    throw new Error(
      `Deploy target: refused. ${stackName} is the owner's other UAT copy and this pipeline must never touch it.`,
    );
  if (!ALLOWED.has(stackName))
    throw new Error(
      `Deploy target: refused. ${stackName} is not a ccmainask stack (allowed: ${[...ALLOWED].join(", ")}).`,
    );
  return `Deploy target: passed. ${stackName} is a ccmainask stack.`;
}

const hex64 = /^[a-f0-9]{64}$/;
const sha40 = /^[a-f0-9]{40}$/;

function need(env, key, pattern) {
  const v = (env[key] ?? "").trim();
  if (!v || (pattern && !pattern.test(v)))
    throw new Error(`Deploy settings: ${key} is missing or malformed.`);
  return v;
}

/**
 * @param {{ stage: string, zip: string, zipSha256: string, sha: string, out?: string, env?: Record<string,string|undefined> }} input
 */
export function planDeploy(input) {
  const env = input.env ?? process.env;
  const stage = input.stage;
  if (stage !== "uat" && stage !== "prod")
    throw new Error("Deploy settings: --stage must be uat or prod.");
  const stack = STACKS[stage];
  const guard = assertDeployTarget(stack.name);
  if (!hex64.test(input.zipSha256 ?? ""))
    throw new Error("Deploy settings: --zip-sha256 must be 64 hex characters.");
  if (!sha40.test(input.sha ?? ""))
    throw new Error(
      "Deploy settings: --sha must be the full 40-character commit.",
    );
  if (!input.zip) throw new Error("Deploy settings: --zip is required.");
  const up = stage.toUpperCase();
  const account = need(env, "ASK_AWS_ACCOUNT", /^\d{12}$/);
  const bucket = need(
    env,
    `ASK_${up}_ARTIFACT_BUCKET`,
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
  );
  const admission = need(env, `ASK_${up}_ADMISSION_VERSION`, /^[1-9]\d{0,5}$/);
  const cluster = need(env, "ASK_REDSHIFT_CLUSTER", /^[a-z][a-z0-9-]{0,62}$/);
  const database = need(
    env,
    "ASK_REDSHIFT_DATABASE",
    /^[a-z_][a-z0-9_$]{0,126}$/,
  );
  const alertEmail = (env.ASK_ALERT_EMAIL ?? "").trim();
  const cfnRole = (env[`ASK_${up}_CFN_ROLE_ARN`] ?? "").trim();
  if (
    cfnRole &&
    !/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/.test(cfnRole)
  )
    throw new Error(`Deploy settings: ASK_${up}_CFN_ROLE_ARN is malformed.`);
  if (alertEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail))
    throw new Error("Deploy settings: ASK_ALERT_EMAIL is malformed.");
  const key = `releases/${input.sha}/${input.zipSha256}.zip`;
  const out = input.out ?? "cdk.out.release";
  const context = {
    account,
    ...(stage === "uat" ? { suffix: "ask" } : {}),
    artifactBucket: bucket,
    artifactKey: key,
    artifactSha256: input.zipSha256,
    admissionVersion: admission,
    connectorCluster: cluster,
    connectorDatabase: database,
    ...(alertEmail ? { alertEmail } : {}),
  };
  const steps = [
    {
      label: "Upload the release ZIP",
      cwd: ".",
      argv: [
        "aws",
        "s3",
        "cp",
        input.zip,
        `s3://${bucket}/${key}`,
        "--only-show-errors",
      ],
    },
    {
      label: "Synthesize the template (cdk synth, no bootstrap)",
      cwd: "infra/cdk",
      argv: [
        "npx",
        "cdk",
        "synth",
        "--app",
        `npx tsx ${stack.app}`,
        "-o",
        out,
        "-q",
        ...Object.entries(context).flatMap(([k, v]) => ["-c", `${k}=${v}`]),
      ],
    },
    {
      label: "Deploy with CloudFormation",
      cwd: "infra/cdk",
      argv: [
        "aws",
        "cloudformation",
        "deploy",
        "--stack-name",
        stack.name,
        "--template-file",
        `${out}/${stack.name}.template.json`,
        "--s3-bucket",
        bucket,
        "--s3-prefix",
        `templates/${input.sha}`,
        "--capabilities",
        "CAPABILITY_IAM",
        ...(cfnRole ? ["--role-arn", cfnRole] : []),
        "--no-fail-on-empty-changeset",
        "--tags",
        `ask-release=${input.sha}`,
        `ask-stage=${stage}`,
      ],
    },
    {
      label: "Read the site address",
      cwd: ".",
      capture: "siteUrl",
      argv: [
        "aws",
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        stack.name,
        "--query",
        "Stacks[0].Outputs[?OutputKey=='SiteUrl'].OutputValue",
        "--output",
        "text",
      ],
    },
  ];
  return { stage, stackName: stack.name, guard, artifactKey: key, steps };
}

export function describePlan(plan) {
  return [
    plan.guard,
    ...plan.steps.map(
      (s, n) => `${n + 1}. ${s.label}: (in ${s.cwd}) ${s.argv.join(" ")}`,
    ),
  ].join("\n");
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (!t.startsWith("--")) throw new Error(`unexpected argument ${t}`);
    if (t === "--execute") args.execute = true;
    else args[t.slice(2)] = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const plan = planDeploy({
    stage: args.stage,
    zip: args.zip,
    zipSha256: args["zip-sha256"],
    sha: args.sha,
    out: args.out,
  });
  process.stdout.write(`${describePlan(plan)}\n`);
  if (!args.execute) return;
  if (process.env.GITHUB_ACTIONS !== "true")
    throw new Error(
      "Deploy: refused. --execute runs only in the GitHub release workflow, never from a laptop.",
    );
  const root = path.resolve(import.meta.dirname, "../..");
  const captured = {};
  for (const step of plan.steps) {
    const r = spawnSync(step.argv[0], step.argv.slice(1), {
      cwd: path.join(root, step.cwd),
      stdio: step.capture ? ["ignore", "pipe", "inherit"] : "inherit",
      encoding: "utf8",
    });
    if (r.status !== 0)
      throw new Error(
        `Deploy ${plan.stage}: failed at "${step.label}". Nothing after it ran; see the log above.`,
      );
    if (step.capture) captured[step.capture] = r.stdout.trim();
  }
  const line = `Deploy ${plan.stage}: passed. ${plan.stackName} is on release ${plan.artifactKey} at ${captured.siteUrl}.`;
  process.stdout.write(`${line}\n`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `site_url=${captured.siteUrl}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  if (args["result-file"]) writeFileSync(args["result-file"], `${line}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${msg}\n`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${msg}\n`);
    process.exitCode = 1;
  }
}
