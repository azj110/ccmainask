#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preflightMigrationDirectory } from "./redshift-migration-gate.mjs";

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const commitPattern = /^[a-f0-9]{40}$/;

export async function buildReleaseEvidence(input = {}, deps = {}) {
  const root = input.root ?? process.cwd();
  const git = deps.git ?? defaultGit;
  const runner = deps.runner ?? defaultRunner;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const npmVersion = deps.npmVersion ?? (await git(["npm", "--version"]));
  const commit = input.commit ?? (await git(["git", "rev-parse", "HEAD"]));
  const cleanTree =
    input.cleanTree ?? (await git(["git", "status", "--porcelain"])) === "";
  const migrationManifest =
    input.migrationManifest ??
    (await preflightMigrationDirectory({
      root,
      expected: input.migrationExpected,
    }));
  const checks =
    input.checks ??
    (input.generate === true
      ? await runLocalEvidenceCommands(root, runner)
      : {});
  const localImage =
    input.localImage ??
    (input.generate === true
      ? await inspectLocalImage(root, runner, checks.dockerBuild?.imageTag)
      : undefined);
  const webBundle =
    input.webBundleManifest ??
    (await hashTree(path.join(root, "apps", "web", "dist")));
  const productTruth =
    input.productTruth ??
    (await hashTree(path.join(root, "docs", "product_truth")));
  const webSource =
    input.webSource ?? (await hashTree(path.join(root, "apps", "web")));
  const migrationTree =
    input.migrationTree ??
    (await hashTree(path.join(root, "infra", "redshift", "migrations")));

  return {
    schemaVersion: "aster-release-evidence/v1",
    commit,
    cleanTree,
    nodeVersion,
    npmVersion: String(npmVersion).trim(),
    checks,
    dockerImageDigest: input.dockerImageDigest,
    externalRegistryDigest: { status: "external_registry_digest_required" },
    localImage,
    webBundle,
    webSource,
    productTruth,
    productTruthSha: productTruth.manifestSha256,
    migrationTree,
    migrationManifest,
    migrationManifestSha256: migrationManifest.manifestSha256,
    secretScan: input.secretScan ?? checks.secretScan,
    historyScan: input.historyScan ?? checks.historyScan,
    npmAudit: input.npmAudit ?? checks.npmAudit,
    sbom: input.sbom ?? checks.npmSbom,
    signing: { status: "external_required" },
  };
}

export function validateReleaseEvidence(evidence, expected = {}) {
  if (evidence.schemaVersion !== "aster-release-evidence/v1") {
    throw new Error("release evidence schemaVersion is invalid");
  }
  if (!commitPattern.test(evidence.commit)) {
    throw new Error(
      "release evidence must contain the exact 40-character commit",
    );
  }
  if (expected.commit && evidence.commit !== expected.commit) {
    throw new Error("release evidence commit does not match expected commit");
  }
  if (evidence.cleanTree !== true) {
    throw new Error("release gate requires a clean Git tree");
  }
  if (!/^24\./.test(evidence.nodeVersion)) {
    throw new Error("release gate requires Node 24.x");
  }
  if (!/^11\./.test(evidence.npmVersion)) {
    throw new Error("release gate requires npm 11.x");
  }
  for (const check of [
    "npmCi",
    "fullCi",
    "infraTests",
    "dockerBuild",
    "secretScan",
    "historyScan",
    "npmAudit",
  ]) {
    assertPassed(evidence.checks?.[check], check);
  }
  if (!digestPattern.test(String(evidence.dockerImageDigest ?? ""))) {
    throw new Error("release evidence requires an immutable image digest");
  }
  assertSha(evidence.webBundle?.manifestSha256, "web bundle manifest digest");
  assertSha(evidence.productTruthSha, "product-truth digest");
  assertSha(evidence.migrationManifestSha256, "migration manifest digest");
  assertSha(evidence.secretScan?.sha256, "secret scan evidence digest");
  assertSha(evidence.historyScan?.sha256, "history scan evidence digest");
  if (npmSupportsSbom(evidence.npmVersion)) {
    assertSha(evidence.sbom?.sha256, "native npm SBOM digest");
  }
  if (evidence.signing?.status !== "external_required") {
    throw new Error("release gate must not fake signing");
  }
  const report = {
    schemaVersion: "aster-release-evidence-validation/v1",
    status: "validation_only_not_deploy_ready",
    commit: evidence.commit,
    imageDigest: evidence.dockerImageDigest,
    webAssetManifestDigest: evidence.webBundle.manifestSha256,
    migrationManifestDigest: evidence.migrationManifestSha256,
    releaseEvidenceDigest: sha256Json(evidence),
    externalBlockers: [
      "external_registry_digest_required",
      "external_signing_verification_required",
    ],
    signing: evidence.signing,
  };
  if (evidence.externalRegistryDigest?.status) {
    report.externalRegistryDigest = evidence.externalRegistryDigest;
  }
  return report;
}

export function validateGeneratedLocalEvidence(evidence, expected = {}) {
  if (evidence.schemaVersion !== "aster-release-evidence/v1") {
    throw new Error("release evidence schemaVersion is invalid");
  }
  if (!commitPattern.test(evidence.commit)) {
    throw new Error(
      "release evidence must contain the exact 40-character commit",
    );
  }
  if (expected.commit && evidence.commit !== expected.commit) {
    throw new Error("release evidence commit does not match expected commit");
  }
  const requiredLocalChecks = [
    "npmCi",
    "fullCi",
    "infraTests",
    "dockerBuild",
    "secretScan",
    "historyScan",
    "npmAudit",
  ];
  const failedChecks = requiredLocalChecks.filter(
    (check) =>
      evidence.checks?.[check]?.status !== "passed" ||
      !shaPattern.test(String(evidence.checks?.[check]?.sha256 ?? "")),
  );
  const blockers = [
    "external_registry_digest_required",
    "external_signing_verification_required",
  ];
  if (!digestPattern.test(String(evidence.dockerImageDigest ?? ""))) {
    blockers.push("docker_image_digest_required_for_deploy_ready");
  }
  for (const check of failedChecks) {
    blockers.push(`${check}_not_passed`);
  }
  return {
    schemaVersion: "aster-release-local-validation/v1",
    status: "local_only_not_deploy_ready",
    commit: evidence.commit,
    localCommandStatus: failedChecks.length === 0 ? "passed" : "failed",
    localImage: evidence.localImage,
    imageDigest: evidence.dockerImageDigest,
    releaseEvidenceDigest: sha256Json(evidence),
    blockers,
    externalBlockers: [
      "external_registry_digest_required",
      "external_signing_verification_required",
    ],
    signing: evidence.signing,
  };
}

function assertPassed(value, label) {
  if (
    !value ||
    value.status !== "passed" ||
    !shaPattern.test(String(value.sha256 ?? ""))
  ) {
    throw new Error(`${label} must have passed evidence with a sha256 digest`);
  }
}

function assertSha(value, label) {
  if (!shaPattern.test(String(value ?? ""))) {
    throw new Error(`${label} must be a sha256 digest`);
  }
}

function npmSupportsSbom(version) {
  return Number.parseInt(String(version).split(".")[0] ?? "0", 10) >= 10;
}

async function hashTree(root) {
  const files = await listFiles(root);
  if (files.length === 0) {
    throw new Error(`${root} has no files to hash`);
  }
  const entries = [];
  for (const file of files) {
    entries.push({
      file: path.relative(root, file).replaceAll(path.sep, "/"),
      sha256: await hashFile(file),
    });
  }
  return {
    fileCount: entries.length,
    files: entries,
    manifestSha256: sha256Json(entries),
  };
}

async function runLocalEvidenceCommands(root, runner) {
  const commands = {
    npmCi: ["npm", "ci"],
    fullCi: ["npm", "run", "ci"],
    infraTests: ["npm", "run", "test:infra"],
    dockerBuild: [
      "docker",
      "build",
      "-t",
      `aster-command-center:${Date.now()}`,
      ".",
    ],
    secretScan: ["npm", "run", "scan:secrets"],
    historyScan: ["node", "scripts/security/history-secret-scan.mjs", "--json"],
    npmAudit: ["npm", "audit", "--omit=dev"],
    npmSbom: ["npm", "sbom", "--json"],
  };
  const checks = {};
  for (const [key, command] of Object.entries(commands)) {
    const receipt = await runner(command, { cwd: root, shell: false });
    checks[key] = receiptEvidence(receipt);
    if (key === "dockerBuild") {
      checks[key].imageTag = command[4];
    }
  }
  return checks;
}

async function inspectLocalImage(root, runner, tag) {
  if (!tag) {
    return undefined;
  }
  const receipt = await runner(
    ["docker", "image", "inspect", tag, "--format", "{{.Id}}"],
    { cwd: root, shell: false },
  );
  return receiptEvidence(receipt);
}

function receiptEvidence(receipt) {
  const status = Number(receipt.status ?? 1);
  return {
    status: status === 0 ? "passed" : "failed",
    exitStatus: status,
    sha256: sha256Json({
      status,
      stdoutSha256: sha256(String(receipt.stdout ?? "")),
      stderrSha256: sha256(String(receipt.stderr ?? "")),
    }),
  };
}

async function listFiles(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

async function hashFile(file) {
  const info = await stat(file);
  if (!info.isFile()) {
    throw new Error(`${file} is not a file`);
  }
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function sha256Json(value) {
  return createHash("sha256")
    .update(JSON.stringify(sortJson(value)))
    .digest("hex");
}

function sortJson(value) {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sortJson(entry)]),
    );
  }
  return value;
}

async function defaultGit(command) {
  const { spawnSync } = await import("node:child_process");
  const [cmd, ...args] = command;
  const result = spawnSync(cmd, args, { encoding: "utf8", shell: false });
  if (result.status !== 0) {
    throw new Error(result.stderr || `${command.join(" ")} failed`);
  }
  return result.stdout.trim();
}

async function defaultRunner(command, options = {}) {
  const { spawnSync } = await import("node:child_process");
  const [cmd, ...args] = command;
  const result = spawnSync(cmd, args, {
    cwd: options.cwd,
    encoding: "utf8",
    shell: false,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.generate) {
    const evidence = await buildReleaseEvidence({
      root: process.cwd(),
      generate: true,
      migrationExpected: {
        stage: args.stage,
        account: args.account,
        region: args.region,
        database: args.database,
      },
    });
    const report = validateGeneratedLocalEvidence(evidence, {
      commit: args.commit,
    });
    process.stdout.write(
      `${JSON.stringify({ evidence, validation: report }, null, 2)}\n`,
    );
    return;
  }
  const evidence = JSON.parse(await readFile(args.evidence, "utf8"));
  const report = validateReleaseEvidence(evidence, { commit: args.commit });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--generate") {
      args.generate = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${token}`);
    }
    args[token.slice(2)] = argv[index + 1];
    index += 1;
  }
  if (!args.generate && !args.evidence) {
    throw new Error("--evidence is required");
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
