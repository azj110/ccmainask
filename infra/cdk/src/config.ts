import { RemovalPolicy, aws_logs as logs } from "aws-cdk-lib";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { Construct } from "constructs";

export type StageName = "nonprod" | "prod";

export type CapacityConfig = {
  desired: number;
  min: number;
  max: number;
};

export type RuntimeConfig = {
  apiImageDigest: string;
  releaseEvidenceDigest: string;
  webAssetManifestDigest: string;
  migrationManifestDigest: string;
  authSessionSecretArn: string;
  albCertificateArn: string;
  albOriginHostname: string;
  albOriginHostedZoneId: string;
  albOriginHostedZoneName: string;
  s3PrefixListId: string;
  dynamodbPrefixListId: string;
  redshift:
    | {
        mode: "serverless";
        database: string;
        workgroupName: string;
        secretArn: string;
      }
    | {
        mode: "provisioned";
        database: string;
        clusterIdentifier: string;
        secretArn: string;
      };
  governanceRateLimit: {
    maxRequests: number;
    windowSeconds: number;
  };
  prodApprovalReference?: string;
  rollbackReferenceDigest?: string;
  alarmTopicArn?: string;
};

export type FoundationConfig = {
  stage: StageName;
  account: string;
  region: string;
  removalPolicy: RemovalPolicy;
  terminationProtection: boolean;
  deletionProtection: boolean;
  logRetention: logs.RetentionDays;
  capacity: CapacityConfig;
  apiRuntimeReady: boolean;
  runtime?: RuntimeConfig;
  domains: {
    webDomainNames: string[];
    cloudFrontCertificateArn?: string;
  };
  wafRateLimit: number;
};

export const AUTHORITATIVE_ACCOUNT = "417675911859";
export const AUTHORITATIVE_REGION = "ap-south-1";

const imageDigestPattern = /^sha256:[a-f0-9]{64}$/;
const accountPattern = /^[0-9]{12}$/;
const sha256Pattern = /^[a-f0-9]{64}$/;
const maxReleaseEvidenceManifestBytes = 1024 * 1024;

export function configFromContext(scope: Construct): FoundationConfig {
  const stageContext = readRequiredContext(scope, "stage");
  if (stageContext !== "nonprod" && stageContext !== "prod") {
    throw new Error("CDK context stage must be either nonprod or prod");
  }
  const stage: StageName = stageContext;

  return buildFoundationConfig({
    stage,
    account: readRequiredContext(scope, "account"),
    region: readRequiredContext(scope, "region"),
    apiRuntimeReady: readOptionalContext(scope, "apiRuntimeReady"),
    apiImageDigest: readOptionalContext(scope, "apiImageDigest"),
    releaseEvidenceDigest: readOptionalContext(scope, "releaseEvidenceDigest"),
    webAssetManifestDigest: readOptionalContext(
      scope,
      "webAssetManifestDigest",
    ),
    migrationManifestDigest: readOptionalContext(
      scope,
      "migrationManifestDigest",
    ),
    releaseEvidenceManifest: readReleaseEvidenceContext(
      scope,
      "releaseEvidenceManifest",
    ),
    releaseEvidenceManifestPath: readOptionalContext(
      scope,
      "releaseEvidenceManifestPath",
    ),
    unsignedLocalTemplateSmoke: readOptionalContext(
      scope,
      "unsignedLocalTemplateSmoke",
    ),
    prodApprovalReference: readOptionalContext(scope, "prodApprovalReference"),
    rollbackReferenceDigest: readOptionalContext(
      scope,
      "rollbackReferenceDigest",
    ),
    authSessionSecretArn: readOptionalContext(scope, "authSessionSecretArn"),
    webDomainNames: parseCsv(readOptionalContext(scope, "webDomainNames")),
    cloudFrontCertificateArn: readOptionalContext(
      scope,
      "cloudFrontCertificateArn",
    ),
    albCertificateArn: readOptionalContext(scope, "albCertificateArn"),
    albOriginHostname: readOptionalContext(scope, "albOriginHostname"),
    albOriginHostedZoneId: readOptionalContext(scope, "albOriginHostedZoneId"),
    albOriginHostedZoneName: readOptionalContext(
      scope,
      "albOriginHostedZoneName",
    ),
    s3PrefixListId: readOptionalContext(scope, "s3PrefixListId"),
    dynamodbPrefixListId: readOptionalContext(scope, "dynamodbPrefixListId"),
    redshiftMode: readOptionalContext(scope, "redshiftMode"),
    redshiftDatabase: readOptionalContext(scope, "redshiftDatabase"),
    redshiftWorkgroupName: readOptionalContext(scope, "redshiftWorkgroupName"),
    redshiftClusterIdentifier: readOptionalContext(
      scope,
      "redshiftClusterIdentifier",
    ),
    redshiftSecretArn: readOptionalContext(scope, "redshiftSecretArn"),
    governanceRateLimitMax: readOptionalContext(
      scope,
      "governanceRateLimitMax",
    ),
    governanceRateLimitWindowSeconds: readOptionalContext(
      scope,
      "governanceRateLimitWindowSeconds",
    ),
    alarmTopicArn: readOptionalContext(scope, "alarmTopicArn"),
    wafRateLimit: readOptionalContext(scope, "wafRateLimit"),
  });
}

export function buildFoundationConfig(input: {
  stage: StageName;
  account: string;
  region: string;
  apiRuntimeReady?: boolean | string;
  apiImageDigest?: string;
  releaseEvidenceDigest?: string;
  webAssetManifestDigest?: string;
  migrationManifestDigest?: string;
  releaseEvidenceManifest?: unknown;
  releaseEvidenceManifestPath?: string;
  unsignedLocalTemplateSmoke?: boolean | string;
  prodApprovalReference?: string;
  rollbackReferenceDigest?: string;
  authSessionSecretArn?: string;
  webDomainNames?: string[];
  cloudFrontCertificateArn?: string;
  albCertificateArn?: string;
  albOriginHostname?: string;
  albOriginHostedZoneId?: string;
  albOriginHostedZoneName?: string;
  s3PrefixListId?: string;
  dynamodbPrefixListId?: string;
  redshiftMode?: string;
  redshiftDatabase?: string;
  redshiftWorkgroupName?: string;
  redshiftClusterIdentifier?: string;
  redshiftSecretArn?: string;
  governanceRateLimitMax?: string;
  governanceRateLimitWindowSeconds?: string;
  alarmTopicArn?: string;
  wafRateLimit?: number | string;
}): FoundationConfig {
  assertAccountAndRegion(input.account, input.region);
  assertDomainInputs(input);

  const prod = input.stage === "prod";
  const apiRuntimeReady = parseApiRuntimeReady(input.apiRuntimeReady);
  const runtime = apiRuntimeReady
    ? buildRuntimeConfig({
        account: input.account,
        alarmTopicArn: input.alarmTopicArn,
        albCertificateArn: input.albCertificateArn,
        albOriginHostname: input.albOriginHostname,
        albOriginHostedZoneId: input.albOriginHostedZoneId,
        albOriginHostedZoneName: input.albOriginHostedZoneName,
        s3PrefixListId: input.s3PrefixListId,
        dynamodbPrefixListId: input.dynamodbPrefixListId,
        redshiftMode: input.redshiftMode,
        redshiftDatabase: input.redshiftDatabase,
        redshiftWorkgroupName: input.redshiftWorkgroupName,
        redshiftClusterIdentifier: input.redshiftClusterIdentifier,
        redshiftSecretArn: input.redshiftSecretArn,
        governanceRateLimitMax: input.governanceRateLimitMax,
        governanceRateLimitWindowSeconds:
          input.governanceRateLimitWindowSeconds,
        apiImageDigest: input.apiImageDigest,
        releaseEvidenceDigest: input.releaseEvidenceDigest,
        webAssetManifestDigest: input.webAssetManifestDigest,
        migrationManifestDigest: input.migrationManifestDigest,
        releaseEvidenceManifest:
          input.releaseEvidenceManifest ??
          readReleaseEvidenceFile(input.releaseEvidenceManifestPath),
        unsignedLocalTemplateSmoke: parseBooleanContext(
          input.unsignedLocalTemplateSmoke,
          "unsignedLocalTemplateSmoke",
        ),
        prodApprovalReference: input.prodApprovalReference,
        rollbackReferenceDigest: input.rollbackReferenceDigest,
        authSessionSecretArn: input.authSessionSecretArn,
        prod,
        region: input.region,
      })
    : undefined;

  return {
    stage: input.stage,
    account: input.account,
    region: input.region,
    removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    terminationProtection: prod,
    deletionProtection: prod,
    logRetention: prod
      ? logs.RetentionDays.ONE_YEAR
      : logs.RetentionDays.ONE_MONTH,
    capacity: prod
      ? { desired: 2, min: 2, max: 6 }
      : { desired: 1, min: 1, max: 2 },
    apiRuntimeReady,
    runtime,
    domains: {
      webDomainNames: input.webDomainNames ?? [],
      cloudFrontCertificateArn: input.cloudFrontCertificateArn,
    },
    wafRateLimit: parseWafRateLimit(input.wafRateLimit, prod),
  };
}

function readRequiredContext(scope: Construct, key: string): string {
  const value = readOptionalContext(scope, key);
  if (!value) {
    throw new Error(`CDK context ${key} is required`);
  }
  return value;
}

function readOptionalContext(
  scope: Construct,
  key: string,
): string | undefined {
  const value = scope.node.tryGetContext(key);
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function readReleaseEvidenceContext(
  scope: Construct,
  key: string,
): unknown | undefined {
  const value = scope.node.tryGetContext(key);
  if (typeof value === "string" && value.trim() !== "") {
    return JSON.parse(value);
  }
  return value;
}

function assertAccountAndRegion(account: string, region: string): void {
  if (!accountPattern.test(account)) {
    throw new Error("CDK context account must be a 12 digit AWS account ID");
  }
  if (account !== AUTHORITATIVE_ACCOUNT) {
    throw new Error(`CDK context account must be ${AUTHORITATIVE_ACCOUNT}`);
  }
  if (region !== AUTHORITATIVE_REGION) {
    throw new Error(`CDK context region must be ${AUTHORITATIVE_REGION}`);
  }
}

function buildRuntimeConfig(input: {
  account: string;
  alarmTopicArn?: string;
  albCertificateArn?: string;
  albOriginHostname?: string;
  albOriginHostedZoneId?: string;
  albOriginHostedZoneName?: string;
  s3PrefixListId?: string;
  dynamodbPrefixListId?: string;
  redshiftMode?: string;
  redshiftDatabase?: string;
  redshiftWorkgroupName?: string;
  redshiftClusterIdentifier?: string;
  redshiftSecretArn?: string;
  governanceRateLimitMax?: string;
  governanceRateLimitWindowSeconds?: string;
  apiImageDigest?: string;
  releaseEvidenceDigest?: string;
  webAssetManifestDigest?: string;
  migrationManifestDigest?: string;
  releaseEvidenceManifest?: unknown;
  unsignedLocalTemplateSmoke: boolean;
  prodApprovalReference?: string;
  rollbackReferenceDigest?: string;
  authSessionSecretArn?: string;
  prod: boolean;
  region: string;
}): RuntimeConfig {
  const releaseEvidence = validateReleaseEvidenceManifest(
    input.releaseEvidenceManifest,
    input.prod,
    input.unsignedLocalTemplateSmoke,
  );
  assertOptionalMatches(
    input.apiImageDigest,
    releaseEvidence.apiImageDigest,
    "apiImageDigest",
  );
  assertOptionalMatches(
    input.releaseEvidenceDigest,
    releaseEvidence.releaseEvidenceDigest,
    "releaseEvidenceDigest",
  );
  assertOptionalMatches(
    input.webAssetManifestDigest,
    releaseEvidence.webAssetManifestDigest,
    "webAssetManifestDigest",
  );
  assertOptionalMatches(
    input.migrationManifestDigest,
    releaseEvidence.migrationManifestDigest,
    "migrationManifestDigest",
  );
  const authSessionSecretArn = assertRequiredValue(
    input.authSessionSecretArn,
    "authSessionSecretArn is required when apiRuntimeReady=true",
  );
  const albCertificateArn = assertRequiredValue(
    input.albCertificateArn,
    "albCertificateArn is required when apiRuntimeReady=true",
  );
  assertImageDigest(releaseEvidence.apiImageDigest);
  assertSecretArn(authSessionSecretArn, input.account, input.region);
  assertAlbCertificateArn(albCertificateArn, input.account, input.region);

  const albOriginHostname = assertRequiredValue(
    input.albOriginHostname,
    "albOriginHostname is required when apiRuntimeReady=true",
  );
  const albOriginHostedZoneId = assertRequiredValue(
    input.albOriginHostedZoneId,
    "albOriginHostedZoneId is required when apiRuntimeReady=true",
  );
  const albOriginHostedZoneName = assertRequiredValue(
    input.albOriginHostedZoneName,
    "albOriginHostedZoneName is required when apiRuntimeReady=true",
  );
  assertAlbOriginDns(
    albOriginHostname,
    albOriginHostedZoneId,
    albOriginHostedZoneName,
  );
  const s3PrefixListId = assertRequiredValue(
    input.s3PrefixListId,
    "s3PrefixListId is required when apiRuntimeReady=true",
  );
  if (!/^pl-[a-f0-9]{8,}$/.test(s3PrefixListId)) {
    throw new Error("s3PrefixListId must be an AWS managed prefix list ID");
  }
  const dynamodbPrefixListId = assertRequiredValue(
    input.dynamodbPrefixListId,
    "dynamodbPrefixListId is required when apiRuntimeReady=true",
  );
  if (!/^pl-[a-f0-9]{8,}$/.test(dynamodbPrefixListId)) {
    throw new Error(
      "dynamodbPrefixListId must be an AWS managed prefix list ID",
    );
  }
  const redshift = buildRedshiftRuntimeConfig(input);
  const governanceRateLimit = {
    maxRequests: parseGovernanceRateLimitMax(input.governanceRateLimitMax),
    windowSeconds: parseGovernanceRateLimitWindowSeconds(
      input.governanceRateLimitWindowSeconds,
    ),
  };

  if (input.prod && !input.alarmTopicArn) {
    throw new Error(
      "alarmTopicArn is required for prod when apiRuntimeReady=true",
    );
  }
  const prodApprovalReference = input.prod
    ? assertApprovalReference(input.prodApprovalReference)
    : undefined;
  const rollbackReferenceDigest = input.prod
    ? assertRequiredSha256(
        input.rollbackReferenceDigest,
        "rollbackReferenceDigest is required for prod when apiRuntimeReady=true",
      )
    : undefined;
  if (input.alarmTopicArn) {
    assertAlarmTopicArn(input.alarmTopicArn, input.account, input.region);
  }

  return {
    apiImageDigest: releaseEvidence.apiImageDigest,
    releaseEvidenceDigest: releaseEvidence.releaseEvidenceDigest,
    webAssetManifestDigest: releaseEvidence.webAssetManifestDigest,
    migrationManifestDigest: releaseEvidence.migrationManifestDigest,
    authSessionSecretArn,
    albCertificateArn,
    albOriginHostname,
    albOriginHostedZoneId,
    albOriginHostedZoneName,
    s3PrefixListId,
    dynamodbPrefixListId,
    redshift,
    governanceRateLimit,
    prodApprovalReference,
    rollbackReferenceDigest,
    alarmTopicArn: input.alarmTopicArn,
  };
}

function buildRedshiftRuntimeConfig(input: {
  account: string;
  region: string;
  redshiftMode?: string;
  redshiftDatabase?: string;
  redshiftWorkgroupName?: string;
  redshiftClusterIdentifier?: string;
  redshiftSecretArn?: string;
}): RuntimeConfig["redshift"] {
  const mode = assertRequiredValue(
    input.redshiftMode,
    "redshiftMode is required when apiRuntimeReady=true",
  );
  if (mode !== "serverless" && mode !== "provisioned") {
    throw new Error("redshiftMode must be serverless or provisioned");
  }
  const database = assertRequiredValue(
    input.redshiftDatabase,
    "redshiftDatabase is required when apiRuntimeReady=true",
  );
  if (!/^[A-Za-z][A-Za-z0-9_$]{0,126}$/.test(database)) {
    throw new Error("redshiftDatabase must be a concrete database name");
  }

  if (mode === "serverless") {
    const workgroupName = assertRequiredValue(
      input.redshiftWorkgroupName,
      "redshiftWorkgroupName is required for serverless runtime",
    );
    if (!/^[A-Za-z0-9_.-]{3,128}$/.test(workgroupName)) {
      throw new Error("redshiftWorkgroupName must be concrete");
    }
    const secretArn = assertRequiredValue(
      input.redshiftSecretArn,
      "redshiftSecretArn is required for serverless runtime",
    );
    assertSecretArn(
      secretArn,
      input.account,
      input.region,
      "redshiftSecretArn",
    );
    if (input.redshiftClusterIdentifier) {
      throw new Error(
        "serverless runtime must not set provisioned Redshift identifiers",
      );
    }
    return { mode, database, workgroupName, secretArn };
  }

  const clusterIdentifier = assertRequiredValue(
    input.redshiftClusterIdentifier,
    "redshiftClusterIdentifier is required for provisioned runtime",
  );
  if (!/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(clusterIdentifier)) {
    throw new Error("redshiftClusterIdentifier must be concrete");
  }
  if (input.redshiftWorkgroupName) {
    throw new Error(
      "provisioned runtime must not set serverless Redshift workgroup",
    );
  }
  const secretArn = assertRequiredValue(
    input.redshiftSecretArn,
    "redshiftSecretArn is required for provisioned runtime",
  );
  assertSecretArn(secretArn, input.account, input.region, "redshiftSecretArn");
  return {
    mode,
    database,
    clusterIdentifier,
    secretArn,
  };
}

function parseGovernanceRateLimitMax(value: string | undefined): number {
  if (value === undefined) {
    return 30;
  }
  const parsed = Number.parseInt(value, 10);
  if (
    !Number.isInteger(parsed) ||
    String(parsed) !== value ||
    parsed < 1 ||
    parsed > 200
  ) {
    throw new Error(
      "governanceRateLimitMax must be an integer between 1 and 200",
    );
  }
  return parsed;
}

function parseGovernanceRateLimitWindowSeconds(
  value: string | undefined,
): number {
  if (value === undefined) {
    return 60;
  }
  const parsed = Number.parseInt(value, 10);
  if (
    !Number.isInteger(parsed) ||
    String(parsed) !== value ||
    parsed < 10 ||
    parsed > 3600
  ) {
    throw new Error(
      "governanceRateLimitWindowSeconds must be an integer between 10 and 3600",
    );
  }
  return parsed;
}

function assertRequiredValue(
  value: string | undefined,
  message: string,
): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}

function assertImageDigest(apiImageDigest: string): void {
  if (!imageDigestPattern.test(apiImageDigest)) {
    throw new Error("apiImageDigest must be an immutable sha256 image digest");
  }
}

function assertRequiredSha256(
  value: string | undefined,
  message: string,
): string {
  const digest = assertRequiredValue(value, message);
  if (!sha256Pattern.test(digest)) {
    throw new Error(message.replace("is required", "must be a sha256 digest"));
  }
  return digest;
}

function assertOptionalMatches(
  supplied: string | undefined,
  derived: string,
  label: string,
): void {
  if (supplied !== undefined && supplied !== derived) {
    throw new Error(`${label} must match releaseEvidenceManifest`);
  }
}

function readReleaseEvidenceFile(filePath: string | undefined): unknown {
  if (!filePath) {
    return undefined;
  }
  if (!path.isAbsolute(filePath)) {
    throw new Error(
      "releaseEvidenceManifestPath must be an absolute JSON file",
    );
  }
  if (path.extname(filePath).toLowerCase() !== ".json") {
    throw new Error(
      "releaseEvidenceManifestPath must be an absolute JSON file",
    );
  }
  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size > maxReleaseEvidenceManifestBytes) {
    throw new Error(
      "releaseEvidenceManifestPath must be a bounded regular JSON file",
    );
  }
  const realFile = realpathSync(filePath);
  const repoRoot = findRepoRoot(process.cwd());
  if (repoRoot && isWithin(realFile, repoRoot)) {
    throw new Error(
      "releaseEvidenceManifestPath must point outside the Git worktree",
    );
  }
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function validateReleaseEvidenceManifest(
  value: unknown,
  prod: boolean,
  unsignedLocalTemplateSmoke: boolean,
): {
  apiImageDigest: string;
  releaseEvidenceDigest: string;
  webAssetManifestDigest: string;
  migrationManifestDigest: string;
} {
  if (!value || typeof value !== "object") {
    throw new Error(
      "releaseEvidenceManifest is required when apiRuntimeReady=true",
    );
  }
  const container = value as Record<string, unknown>;
  if (container.schemaVersion !== "aster-cdk-release-evidence-manifest/v1") {
    throw new Error("releaseEvidenceManifest schemaVersion is invalid");
  }
  const evidence = container.evidence as Record<string, unknown> | undefined;
  if (!evidence || evidence.schemaVersion !== "aster-release-evidence/v1") {
    throw new Error("releaseEvidenceManifest schemaVersion is invalid");
  }
  if (prod) {
    throw new Error(
      "prod runtime is blocked until release evidence signature verification exists",
    );
  }
  if (
    (evidence.signing as { status?: string } | undefined)?.status !==
    "external_required"
  ) {
    throw new Error("release evidence signing status is invalid");
  }
  if (!unsignedLocalTemplateSmoke) {
    throw new Error(
      "unsignedLocalTemplateSmoke=true is required for nonprod unsigned runtime template smoke",
    );
  }

  const apiImageDigest = String(evidence.dockerImageDigest ?? "");
  const webAssetManifestDigest = String(
    (evidence.webBundle as { manifestSha256?: unknown } | undefined)
      ?.manifestSha256 ?? "",
  );
  const migrationManifestDigest = String(
    evidence.migrationManifestSha256 ?? "",
  );
  const releaseEvidenceDigest = sha256Json(evidence);
  assertImageDigest(apiImageDigest);
  if (!sha256Pattern.test(webAssetManifestDigest)) {
    throw new Error(
      "webAssetManifestDigest must be derived from release evidence",
    );
  }
  if (!sha256Pattern.test(migrationManifestDigest)) {
    throw new Error(
      "migrationManifestDigest must be derived from release evidence",
    );
  }
  if (container.releaseEvidenceDigest !== releaseEvidenceDigest) {
    throw new Error("releaseEvidenceManifest digest does not match evidence");
  }
  const recomputedMigrationManifestDigest = recomputeMigrationManifestDigest(
    evidence.migrationManifest,
  );
  if (migrationManifestDigest !== recomputedMigrationManifestDigest) {
    throw new Error("migrationManifestDigest must match migration manifest");
  }
  validateRequiredTreeDigest(evidence.migrationTree, "migrationTree");
  return {
    apiImageDigest,
    releaseEvidenceDigest,
    webAssetManifestDigest,
    migrationManifestDigest: recomputedMigrationManifestDigest,
  };
}

function recomputeMigrationManifestDigest(value: unknown): string {
  if (!value || typeof value !== "object") {
    throw new Error("migrationManifest is required in release evidence");
  }
  const manifest = value as Record<string, unknown>;
  if (manifest.schemaVersion !== "aster-redshift-migration-manifest/v1") {
    throw new Error("migrationManifest schemaVersion is invalid");
  }
  const digest = sha256Json({
    schemaVersion: manifest.schemaVersion,
    target: manifest.target,
    migrations: manifest.migrations,
  });
  if (manifest.manifestSha256 !== digest) {
    throw new Error("migrationManifest digest does not match content");
  }
  return digest;
}

function validateRequiredTreeDigest(value: unknown, label: string): void {
  if (!value || typeof value !== "object") {
    throw new Error(`${label} must be a tree digest object`);
  }
  const tree = value as Record<string, unknown>;
  if (!Array.isArray(tree.files) || tree.fileCount !== tree.files.length) {
    throw new Error(`${label} file list is inconsistent`);
  }
  const digest = sha256Json(tree.files);
  if (tree.manifestSha256 !== digest) {
    throw new Error(`${label} digest does not match content`);
  }
}

function findRepoRoot(start: string): string | undefined {
  let current = path.resolve(start);
  while (true) {
    const packageJson = path.join(current, "package.json");
    if (existsSync(packageJson)) {
      try {
        const parsed = JSON.parse(readFileSync(packageJson, "utf8")) as {
          name?: string;
        };
        if (parsed.name === "aster-command-center") {
          return realpathSync(current);
        }
      } catch {
        return undefined;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function isWithin(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function sha256Json(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(sortJson(value)))
    .digest("hex");
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sortJson(entry)]),
    );
  }
  return value;
}

function assertApprovalReference(value: string | undefined): string {
  const reference = assertRequiredValue(
    value,
    "prodApprovalReference is required for prod when apiRuntimeReady=true",
  );
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(reference)) {
    throw new Error("prodApprovalReference must be a concrete approval id");
  }
  return reference;
}

function assertSecretArn(
  secretArn: string,
  account: string,
  region: string,
  label = "authSessionSecretArn",
): void {
  const prefix = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  if (
    !secretArn.startsWith(prefix) ||
    !/-[A-Za-z0-9]{6}$/.test(secretArn.slice(prefix.length))
  ) {
    throw new Error(
      `${label} must be a complete Secrets Manager ARN in the configured account and region`,
    );
  }
}

function assertAlbCertificateArn(
  certificateArn: string,
  account: string,
  region: string,
): void {
  if (
    !certificateArn.startsWith(`arn:aws:acm:${region}:${account}:certificate/`)
  ) {
    throw new Error("ALB ACM certificate must be in the configured region");
  }
}

function assertAlbOriginDns(
  hostname: string,
  hostedZoneId: string,
  hostedZoneName: string,
): void {
  assertDnsName(hostedZoneName, "albOriginHostedZoneName");
  assertDnsName(hostname, "albOriginHostname");
  if (hostedZoneId.trim() === "") {
    throw new Error(
      "albOriginHostedZoneId is required when apiRuntimeReady=true",
    );
  }

  const normalizedHostname = stripTrailingDot(hostname);
  const normalizedHostedZoneName = stripTrailingDot(hostedZoneName);
  if (
    normalizedHostname === normalizedHostedZoneName ||
    !normalizedHostname.endsWith(`.${normalizedHostedZoneName}`)
  ) {
    throw new Error("albOriginHostname must belong to albOriginHostedZoneName");
  }
}

function assertDnsName(value: string, label: string): void {
  if (
    value.includes("://") ||
    value.includes("/") ||
    value.includes("*") ||
    value.trim() !== value ||
    value === "" ||
    value.length > 253
  ) {
    throw new Error(`${label} must be a concrete DNS name`);
  }
  const normalized = stripTrailingDot(value);
  if (
    normalized
      .split(".")
      .some(
        (labelPart) =>
          !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(labelPart),
      )
  ) {
    throw new Error(`${label} must be a concrete DNS name`);
  }
}

function stripTrailingDot(value: string): string {
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

function assertAlarmTopicArn(
  topicArn: string,
  account: string,
  region: string,
): void {
  if (!topicArn.startsWith(`arn:aws:sns:${region}:${account}:`)) {
    throw new Error(
      "alarmTopicArn must be an SNS topic ARN in the configured account and region",
    );
  }
}

function assertDomainInputs(input: {
  stage: StageName;
  webDomainNames?: string[];
  cloudFrontCertificateArn?: string;
  account: string;
}): void {
  if (
    input.stage === "prod" &&
    ((input.webDomainNames?.length ?? 0) === 0 ||
      !input.cloudFrontCertificateArn)
  ) {
    throw new Error(
      "prod requires webDomainNames and a CloudFront ACM certificate",
    );
  }
  if (
    (input.webDomainNames?.length ?? 0) > 0 &&
    !input.cloudFrontCertificateArn
  ) {
    throw new Error(
      "cloudFrontCertificateArn is required when webDomainNames are supplied",
    );
  }
  if (
    input.cloudFrontCertificateArn &&
    (input.webDomainNames?.length ?? 0) === 0
  ) {
    throw new Error(
      "webDomainNames are required when cloudFrontCertificateArn is supplied",
    );
  }
  for (const domainName of input.webDomainNames ?? []) {
    assertDnsName(domainName, "webDomainNames");
  }
  if (
    input.cloudFrontCertificateArn &&
    !input.cloudFrontCertificateArn.startsWith(
      `arn:aws:acm:us-east-1:${input.account}:certificate/`,
    )
  ) {
    throw new Error("CloudFront ACM certificate must be in us-east-1");
  }
}

function parseCsv(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseApiRuntimeReady(value: boolean | string | undefined): boolean {
  return parseBooleanContext(value, "apiRuntimeReady");
}

function parseBooleanContext(
  value: boolean | string | undefined,
  label: string,
): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new Error(`${label} must be either true or false`);
}

function parseWafRateLimit(
  value: number | string | undefined,
  prod: boolean,
): number {
  if (value === undefined) {
    return prod ? 2000 : 1000;
  }
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 100 || parsed > 20000) {
    throw new Error("wafRateLimit must be an integer between 100 and 20000");
  }
  return parsed;
}
