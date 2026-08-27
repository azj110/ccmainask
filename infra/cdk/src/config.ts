import { RemovalPolicy, aws_logs as logs } from "aws-cdk-lib";
import type { Construct } from "constructs";

export type StageName = "nonprod" | "prod";

export type CapacityConfig = {
  desired: number;
  min: number;
  max: number;
};

export type RuntimeConfig = {
  apiImageDigest: string;
  authSessionSecretArn: string;
  albCertificateArn: string;
  albOriginHostname: string;
  albOriginHostedZoneId: string;
  albOriginHostedZoneName: string;
  s3PrefixListId: string;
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
  authSessionSecretArn?: string;
  webDomainNames?: string[];
  cloudFrontCertificateArn?: string;
  albCertificateArn?: string;
  albOriginHostname?: string;
  albOriginHostedZoneId?: string;
  albOriginHostedZoneName?: string;
  s3PrefixListId?: string;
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
        apiImageDigest: input.apiImageDigest,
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
  apiImageDigest?: string;
  authSessionSecretArn?: string;
  prod: boolean;
  region: string;
}): RuntimeConfig {
  const apiImageDigest = assertRequiredValue(
    input.apiImageDigest,
    "apiImageDigest is required when apiRuntimeReady=true",
  );
  const authSessionSecretArn = assertRequiredValue(
    input.authSessionSecretArn,
    "authSessionSecretArn is required when apiRuntimeReady=true",
  );
  const albCertificateArn = assertRequiredValue(
    input.albCertificateArn,
    "albCertificateArn is required when apiRuntimeReady=true",
  );
  assertImageDigest(apiImageDigest);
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

  if (input.prod && !input.alarmTopicArn) {
    throw new Error(
      "alarmTopicArn is required for prod when apiRuntimeReady=true",
    );
  }
  if (input.alarmTopicArn) {
    assertAlarmTopicArn(input.alarmTopicArn, input.account, input.region);
  }

  return {
    apiImageDigest,
    authSessionSecretArn,
    albCertificateArn,
    albOriginHostname,
    albOriginHostedZoneId,
    albOriginHostedZoneName,
    s3PrefixListId,
    alarmTopicArn: input.alarmTopicArn,
  };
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

function assertSecretArn(
  secretArn: string,
  account: string,
  region: string,
): void {
  const prefix = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  if (
    !secretArn.startsWith(prefix) ||
    !/-[A-Za-z0-9]{6}$/.test(secretArn.slice(prefix.length))
  ) {
    throw new Error(
      "authSessionSecretArn must be a complete Secrets Manager ARN in the configured account and region",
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
  throw new Error("apiRuntimeReady must be either true or false");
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
