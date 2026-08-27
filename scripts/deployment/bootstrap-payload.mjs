#!/usr/bin/env node
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const passwordHashPattern =
  /^scrypt:v1:16384:8:1:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{86}$/;
const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const itemNamePattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const transactWriteMaxItems = 100;
const dynamodbItemMaxBytes = 400 * 1024;
const transactWriteMaxBytes = 4 * 1024 * 1024;
const bootstrapItemSizeLimitBytes = 350 * 1024;
const bootstrapTransactionSizeLimitBytes = Math.floor(3.5 * 1024 * 1024);

export function generateBootstrapPayload(input) {
  assertNoSensitiveFields(input);
  const stage = enumValue(input.stage, ["nonprod", "prod"], "stage");
  const authTableName = checkedTable(input.authTableName, "authTableName");
  const governanceConfigTableName = checkedTable(
    input.governanceConfigTableName,
    "governanceConfigTableName",
  );
  const users = arrayOf(input.users, "users").map(validateUser);
  assertUnique(
    users.map((user) => canonicalUsername(user.username)),
    "canonical usernames",
  );
  assertUnique(
    users.map((user) => user.principal.userId),
    "userIds",
  );
  const governanceConfig = validateGovernanceConfig(input.governanceConfig);
  const authWrites = users.flatMap((user) => [
    {
      TableName: authTableName,
      Item: {
        pk: `USER#USERNAME#${canonicalUsername(user.username)}`,
        sk: "CREDENTIAL",
        entityType: "user_credential",
        username: canonicalUsername(user.username),
        passwordHash: user.passwordHash,
        principal: user.principal,
      },
    },
    {
      TableName: authTableName,
      Item: {
        pk: `USER#ID#${user.principal.userId}`,
        sk: "PRINCIPAL",
        entityType: "user_principal",
        principal: user.principal,
      },
    },
  ]);
  const governanceWrites = [
    ...governanceConfig.exports.map((config) => configItem("export", config)),
    ...governanceConfig.actionEmails.map((config) =>
      configItem("action_email", config),
    ),
  ].map((Item) => ({ TableName: governanceConfigTableName, Item }));

  const transactWritePayload = transactWritePayloadFor([
    ...authWrites,
    ...governanceWrites,
  ]);
  return {
    schemaVersion: "aster-dynamodb-bootstrap/v1",
    stage,
    tables: {
      authTableName,
      governanceConfigTableName,
    },
    transactWritePayload,
    metadata: {
      userCount: users.length,
      authRecordCount: authWrites.length,
      governanceConfigCount: governanceWrites.length,
      containsPlaintextPassword: false,
      containsRecipientAddress: false,
      transactionalApplicationRequired: true,
      unprocessedItemRetryRequired: false,
    },
  };
}

export function payloadMetadata(payload) {
  return {
    schemaVersion: payload.schemaVersion,
    stage: payload.stage,
    tables: payload.tables,
    metadata: {
      ...payload.metadata,
      payloadSha256: sha256Json(payload),
    },
  };
}

export async function writePayloadToUserPath(
  payload,
  outPath,
  cwd = process.cwd(),
) {
  if (!path.isAbsolute(outPath)) {
    throw new Error(
      "output path must be absolute and outside the Git worktree",
    );
  }
  const resolved = path.resolve(outPath);
  const repo = path.resolve(cwd);
  if (resolved === repo || resolved.startsWith(`${repo}${path.sep}`)) {
    throw new Error(
      "bootstrap output must not be written inside the Git worktree",
    );
  }
  assertBootstrapPayloadSize(payload);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(payload, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return resolved;
}

export function assertBootstrapPayloadSize(payload) {
  const transactItems = arrayOf(
    payload.TransactItems ?? payload.transactWritePayload?.TransactItems,
    "TransactItems",
  );
  if (transactItems.length > transactWriteMaxItems) {
    throw new Error(
      `bootstrap transaction payload has ${transactItems.length} actions and exceeds DynamoDB TransactWriteItems limit of ${transactWriteMaxItems}`,
    );
  }

  for (const [index, entry] of transactItems.entries()) {
    const item = entry?.Put?.Item;
    if (!item || typeof item !== "object") {
      throw new Error("bootstrap transaction entries must contain Put.Item");
    }
    const itemBytes = byteLengthOfDeterministicJson(item);
    if (itemBytes > bootstrapItemSizeLimitBytes) {
      throw new Error(
        `bootstrap payload item ${index + 1} exceeds 350 KiB offline safety limit; DynamoDB item hard limit is ${formatKiB(dynamodbItemMaxBytes)}`,
      );
    }
  }

  const transactionBytes = byteLengthOfDeterministicJson({
    TransactItems: transactItems,
  });
  if (transactionBytes > bootstrapTransactionSizeLimitBytes) {
    throw new Error(
      `bootstrap transaction payload exceeds 3.5 MiB offline safety limit; DynamoDB TransactWriteItems hard limit is ${formatMiB(transactWriteMaxBytes)}`,
    );
  }
}

function validateUser(user) {
  if (!user || typeof user !== "object") {
    throw new Error("user entries must be objects");
  }
  const username = nonEmpty(user.username, "username");
  if (!passwordHashPattern.test(String(user.passwordHash ?? ""))) {
    throw new Error("users must provide an existing scrypt passwordHash");
  }
  const principal = validatePrincipal(user.principal);
  return {
    username,
    passwordHash: user.passwordHash,
    principal,
  };
}

function validatePrincipal(principal) {
  if (!principal || typeof principal !== "object") {
    throw new Error("principal is required");
  }
  const permissions = arrayOf(principal.permissions, "principal.permissions");
  assertUnique(permissions, "principal.permissions");
  for (const permission of permissions) {
    enumValue(
      permission,
      [
        "dashboard.read",
        "patient_detail.read",
        "report.read",
        "export.run",
        "phi_export.run",
        "action.send",
        "admin.write",
      ],
      "permission",
    );
  }
  const scope = principal.scope;
  if (!scope || typeof scope !== "object") {
    throw new Error("principal.scope is required");
  }
  const authorizedUnits = arrayOf(
    scope.authorizedUnits,
    "scope.authorizedUnits",
  ).map(validateScope);
  if (authorizedUnits.length === 0) {
    throw new Error("scope.authorizedUnits must be non-empty");
  }
  assertUnique(authorizedUnits.map(scopeKey), "scope.authorizedUnits");
  const reportIds = arrayOf(scope.reportIds, "reportIds").map((value) =>
    id(value, "reportId"),
  );
  const exportIds = arrayOf(scope.exportIds, "exportIds").map((value) =>
    id(value, "exportId"),
  );
  const actionIds = arrayOf(scope.actionIds ?? [], "actionIds").map((value) =>
    id(value, "actionId"),
  );
  assertUnique(reportIds, "reportIds");
  assertUnique(exportIds, "exportIds");
  assertUnique(actionIds, "actionIds");
  return {
    userId: id(principal.userId, "principal.userId"),
    displayName: nonEmpty(principal.displayName, "principal.displayName"),
    roleId: id(principal.roleId, "principal.roleId"),
    permissions,
    scope: {
      authorizedUnits,
      patientDetail: booleanValue(scope.patientDetail, "patientDetail"),
      phiExport: booleanValue(scope.phiExport, "phiExport"),
      reportIds,
      exportIds,
      actionIds,
      admin: booleanValue(scope.admin, "admin"),
    },
  };
}

function validateGovernanceConfig(config) {
  if (!config || typeof config !== "object") {
    throw new Error("governanceConfig is required");
  }
  const exports = arrayOf(config.exports ?? [], "governanceConfig.exports").map(
    validateExportConfig,
  );
  const actionEmails = arrayOf(
    config.actionEmails ?? [],
    "governanceConfig.actionEmails",
  ).map(validateActionEmailConfig);
  assertUnique(
    exports.map((entry) => configKey("export", entry)),
    "export config keys",
  );
  assertUnique(
    actionEmails.map((entry) => configKey("action_email", entry)),
    "action email config keys",
  );
  return { exports, actionEmails };
}

function validateExportConfig(config) {
  const base = validateGovernanceBase(config);
  const validated = {
    ...base,
    reportId: id(config.reportId, "reportId"),
    allowedFormats: arrayOf(config.allowedFormats, "allowedFormats").map(
      (format) => enumValue(format, ["xlsx", "csv", "pdf"], "format"),
    ),
    containsPhi: booleanValue(config.containsPhi, "containsPhi"),
  };
  assertUnique(validated.allowedFormats, "allowedFormats");
  assertEffectiveRange(validated);
  return validated;
}

function validateActionEmailConfig(config) {
  const base = validateGovernanceBase(config);
  const validated = {
    ...base,
    actionId: id(config.actionId, "actionId"),
    containsPatientDetail: booleanValue(
      config.containsPatientDetail,
      "containsPatientDetail",
    ),
  };
  assertEffectiveRange(validated);
  return validated;
}

function validateGovernanceBase(config) {
  if (!config || typeof config !== "object") {
    throw new Error("governance config entries must be objects");
  }
  return {
    scope: validateScope(config.scope),
    enabled: booleanValue(config.enabled, "enabled"),
    effectiveFrom: isoInstant(config.effectiveFrom, "effectiveFrom"),
    effectiveUntil:
      config.effectiveUntil === null
        ? null
        : isoInstant(config.effectiveUntil, "effectiveUntil"),
    providerTemplateId: id(config.providerTemplateId, "providerTemplateId"),
    recipientGroupId: id(config.recipientGroupId, "recipientGroupId"),
  };
}

function assertEffectiveRange(config) {
  if (
    config.effectiveUntil !== null &&
    new Date(config.effectiveUntil).getTime() <=
      new Date(config.effectiveFrom).getTime()
  ) {
    throw new Error(
      "effectiveUntil must be null or greater than effectiveFrom",
    );
  }
}

function configItem(kind, config) {
  const resourceId = kind === "export" ? config.reportId : config.actionId;
  const scope = scopeKey(config.scope);
  return {
    pk: `CONFIG#${kind.toUpperCase()}#${scope}#${resourceId}`,
    sk: "APPROVED",
    entityType: `governance_${kind}_config`,
    scopeKey: scope,
    ...config,
  };
}

function configKey(kind, config) {
  const resourceId = kind === "export" ? config.reportId : config.actionId;
  return `${kind}:${scopeKey(config.scope)}:${resourceId}`;
}

function validateScope(scope) {
  if (!scope || typeof scope !== "object") {
    throw new Error("scope is required");
  }
  return {
    orgId: id(scope.orgId, "orgId"),
    clusterId: id(scope.clusterId, "clusterId"),
    unitId: id(scope.unitId, "unitId"),
  };
}

function assertNoSensitiveFields(value, pathParts = []) {
  if (typeof value === "string") {
    if (emailPattern.test(value)) {
      throw new Error(
        "recipient addresses are not accepted in bootstrap input",
      );
    }
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    const lowered = key.toLowerCase();
    if (
      [
        "password",
        "plaintextpassword",
        "recipient",
        "recipients",
        "email",
        "to",
        "cc",
        "bcc",
        "address",
      ].includes(lowered)
    ) {
      throw new Error(`${[...pathParts, key].join(".")} is not accepted`);
    }
    assertNoSensitiveFields(entry, [...pathParts, key]);
  }
}

function scopeKey(scope) {
  return `ORG#${scope.orgId}#CLUSTER#${scope.clusterId}#UNIT#${scope.unitId}`;
}

function transactWritePayloadFor(writes) {
  if (writes.length > transactWriteMaxItems) {
    throw new Error(
      `bootstrap payload requires ${writes.length} writes and cannot be represented as one DynamoDB transaction`,
    );
  }
  const payload = {
    TransactItems: writes.map(({ TableName, Item }) => ({
      Put: {
        TableName,
        Item,
        ConditionExpression:
          "attribute_not_exists(pk) AND attribute_not_exists(sk)",
      },
    })),
  };
  assertBootstrapPayloadSize(payload);
  return payload;
}

function byteLengthOfDeterministicJson(value) {
  return Buffer.byteLength(JSON.stringify(sortJson(value)), "utf8");
}

function formatKiB(bytes) {
  return `${Math.floor(bytes / 1024)} KiB`;
}

function formatMiB(bytes) {
  return `${bytes / 1024 / 1024} MiB`;
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) {
      throw new Error(`${label} must not contain duplicates`);
    }
    seen.add(value);
  }
}

function canonicalUsername(username) {
  return username.trim().toLowerCase();
}

function checkedTable(value, label) {
  const table = nonEmpty(value, label);
  if (!/^[A-Za-z0-9_.-]{3,255}$/.test(table)) {
    throw new Error(`${label} is malformed`);
  }
  return table;
}

function id(value, label) {
  const text = nonEmpty(value, label);
  if (!itemNamePattern.test(text)) {
    throw new Error(`${label} is malformed`);
  }
  return text;
}

function nonEmpty(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

function arrayOf(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  return value;
}

function enumValue(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw new Error(`${label} must be one of ${allowed.join(", ")}`);
  }
  return value;
}

function booleanValue(value, label) {
  if (typeof value !== "boolean") {
    throw new Error(`${label} must be boolean`);
  }
  return value;
}

function isoInstant(value, label) {
  const text = nonEmpty(value, label);
  const date = new Date(text);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== text) {
    throw new Error(`${label} must be an ISO instant`);
  }
  return text;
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
  const payload = generateBootstrapPayload(input);
  if (args.out) {
    await writePayloadToUserPath(payload, args.out);
  }
  const metadata = payloadMetadata(payload);
  process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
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
