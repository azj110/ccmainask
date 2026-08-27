#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const authoritativeAccount = "417675911859";
const authoritativeRegion = "ap-south-1";

export function createRollbackDryRunPlan(input) {
  const current = validateReleaseRef(input.current, "current");
  const previous = validateReleaseRef(input.previous, "previous");
  if (
    !input.approval ||
    typeof input.approval !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(input.approval)
  ) {
    throw new Error("rollback dry-run requires an explicit approval reference");
  }
  assertRollbackTargetCompatible(current.target, previous.target);
  assertMigrationCompatible(current.migrations, previous.migrations);
  return {
    schemaVersion: "aster-rollback-dry-run/v1",
    mode: "dry-run",
    actions: [
      `select previous API image ${previous.imageDigest}`,
      `select previous web asset manifest ${previous.webAssetManifestDigest}`,
      "verify migration compatibility before changing runtime pointers",
      "manual deploy execution remains external",
    ],
    current,
    previous,
    approval: input.approval,
  };
}

export function writeRollbackDryRunPlan(
  input,
  write = (text) => process.stdout.write(text),
) {
  const plan = createRollbackDryRunPlan(input);
  write(`${JSON.stringify(plan, null, 2)}\n`);
  return plan;
}

function validateReleaseRef(value, label) {
  if (!value || typeof value !== "object") {
    throw new Error(`${label} release reference is required`);
  }
  if (value.schemaVersion !== "aster-cdk-release-evidence-manifest/v1") {
    throw new Error(`${label} release reference schemaVersion is invalid`);
  }
  const evidence = value.evidence;
  if (
    !evidence ||
    typeof evidence !== "object" ||
    evidence.schemaVersion !== "aster-release-evidence/v1"
  ) {
    throw new Error(`${label} release evidence schemaVersion is invalid`);
  }
  const releaseEvidenceDigest = sha256Json(evidence);
  if (value.releaseEvidenceDigest !== releaseEvidenceDigest) {
    throw new Error(`${label} release evidence digest is inconsistent`);
  }
  const imageDigest = String(evidence.dockerImageDigest ?? "");
  const webAssetManifestDigest = String(
    evidence.webBundle?.manifestSha256 ?? "",
  );
  const migrationManifest = evidence.migrationManifest;
  const migrationManifestDigest = recomputeMigrationManifestDigest(
    migrationManifest,
    label,
  );
  if (!digestPattern.test(imageDigest)) {
    throw new Error(`${label} image digest is required`);
  }
  if (!shaPattern.test(webAssetManifestDigest)) {
    throw new Error(`${label} web asset manifest digest is required`);
  }
  if (evidence.migrationManifestSha256 !== migrationManifestDigest) {
    throw new Error(`${label} migration manifest digest is inconsistent`);
  }
  assertRequiredEqual(value.imageDigest, imageDigest, label, "imageDigest");
  assertOptionalEqual(
    value.apiImageDigest,
    imageDigest,
    label,
    "apiImageDigest",
  );
  assertRequiredEqual(
    value.webAssetManifestDigest,
    webAssetManifestDigest,
    label,
    "webAssetManifestDigest",
  );
  assertRequiredEqual(
    value.migrationManifestDigest,
    migrationManifestDigest,
    label,
    "migrationManifestDigest",
  );
  return {
    schemaVersion: value.schemaVersion,
    imageDigest,
    webAssetManifestDigest,
    migrationManifestDigest,
    releaseEvidenceDigest,
    migrations: deriveMigrationCompatibility(migrationManifest),
    target: normalizeMigrationTarget(migrationManifest.target, label),
  };
}

function assertRequiredEqual(actual, expected, label, key) {
  if (actual !== expected) {
    throw new Error(`${label} ${key} does not match release evidence`);
  }
}

function assertOptionalEqual(actual, expected, label, key) {
  if (actual !== undefined && actual !== expected) {
    throw new Error(`${label} ${key} does not match release evidence`);
  }
}

function recomputeMigrationManifestDigest(migrationManifest, label) {
  if (!migrationManifest || typeof migrationManifest !== "object") {
    throw new Error(`${label} migration manifest entries are required`);
  }
  if (
    migrationManifest.schemaVersion !== "aster-redshift-migration-manifest/v1"
  ) {
    throw new Error(`${label} migration manifest schemaVersion is invalid`);
  }
  const digest = sha256Json({
    schemaVersion: migrationManifest.schemaVersion,
    target: migrationManifest.target,
    migrations: migrationManifest.migrations,
  });
  if (migrationManifest.manifestSha256 !== digest) {
    throw new Error(`${label} migration manifest digest is inconsistent`);
  }
  return digest;
}

function normalizeMigrationTarget(target, label) {
  if (!target || typeof target !== "object") {
    throw new Error(`${label} migration target is required`);
  }
  const normalized = {
    stage: requiredString(target.stage, `${label} migration target stage`),
    account: requiredString(
      target.account,
      `${label} migration target account`,
    ),
    region: requiredString(target.region, `${label} migration target region`),
    database: requiredString(
      target.database,
      `${label} migration target database`,
    ),
  };
  if (normalized.stage !== "nonprod" && normalized.stage !== "prod") {
    throw new Error(`${label} migration target stage must be nonprod or prod`);
  }
  if (!/^\d{12}$/.test(normalized.account)) {
    throw new Error(`${label} migration target account must be 12 digits`);
  }
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(normalized.region)) {
    throw new Error(`${label} migration target region is invalid`);
  }
  if (!/^[A-Za-z][A-Za-z0-9_$]{0,126}$/.test(normalized.database)) {
    throw new Error(`${label} migration target database is invalid`);
  }
  if (normalized.stage === "prod") {
    if (normalized.account !== authoritativeAccount) {
      throw new Error(`account must be ${authoritativeAccount}`);
    }
    if (normalized.region !== authoritativeRegion) {
      throw new Error(`region must be ${authoritativeRegion}`);
    }
  }
  return normalized;
}

function assertRollbackTargetCompatible(current, previous) {
  for (const key of ["stage", "account", "region", "database"]) {
    if (current[key] !== previous[key]) {
      throw new Error(`rollback target ${key} must match current release`);
    }
  }
}

function requiredString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

function assertMigrationCompatible(current, previous) {
  const currentVersion = Number(current.version);
  const previousVersion = Number(previous.version);
  if (!Number.isInteger(currentVersion) || !Number.isInteger(previousVersion)) {
    throw new Error("migration versions are required");
  }
  if (previousVersion > currentVersion) {
    throw new Error("rollback target migration version is ahead of current");
  }
  if (
    previousVersion < currentVersion &&
    current.irreversibleAfter(previousVersion)
  ) {
    throw new Error("rollback across irreversible migration is forbidden");
  }
}

function deriveMigrationCompatibility(migrationManifest) {
  if (!Array.isArray(migrationManifest.migrations)) {
    throw new Error("migration manifest entries are required");
  }
  const versions = migrationManifest.migrations.map((entry) =>
    Number(entry.version),
  );
  if (versions.some((version) => !Number.isInteger(version))) {
    throw new Error("migration versions are required");
  }
  const version = versions.length > 0 ? Math.max(...versions) : 0;
  return {
    version,
    irreversibleAfter(previousVersion) {
      return migrationManifest.migrations.some(
        (entry) =>
          Number(entry.version) > previousVersion &&
          entry.irreversible === true,
      );
    },
  };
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const input = JSON.parse(await readFile(args.input, "utf8"));
  writeRollbackDryRunPlan(input);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${token}`);
    }
    args[token.slice(2)] = argv[index + 1];
    index += 1;
  }
  if (!args.input) {
    throw new Error("--input is required");
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
