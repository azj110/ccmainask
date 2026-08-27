#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const expectedAccount = "417675911859";
export const expectedRegion = "ap-south-1";
const filenamePattern = /^([0-9]{3})_([a-z][a-z0-9_]*)\.sql$/;
const hexPattern = /^[a-f0-9]{64}$/;
const destructivePattern =
  /\b(drop\s+(schema|table|view|database)|truncate\s+table|delete\s+from|alter\s+table\s+\S+\s+drop|rename\s+to)\b/i;
const transactionPattern = /\b(begin|start\s+transaction|commit|rollback)\b/i;
const safeMigrationFilenamePattern = /^[0-9]{3}_[a-z][a-z0-9_]*\.sql$/;
export const redshiftBatchExecuteStatementMaxSqls = 40;

export async function preflightMigrationDirectory(input = {}) {
  const root = input.root ?? process.cwd();
  const migrationsDir =
    input.migrationsDir ?? path.join(root, "infra", "redshift", "migrations");
  const expected = validateExpectedTarget(input.expected ?? {});
  const names = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));
  if (names.length === 0) {
    throw new Error("Redshift migrations directory must contain SQL files");
  }

  const migrations = [];
  const seenVersions = new Set();
  for (const [index, file] of names.entries()) {
    const match = filenamePattern.exec(file);
    if (!match) {
      throw new Error(`migration file ${file} must use NNN_name.sql naming`);
    }
    const version = Number.parseInt(match[1], 10);
    if (version !== index + 1) {
      throw new Error("migration versions must be contiguous from 001");
    }
    if (seenVersions.has(version)) {
      throw new Error(`migration version ${match[1]} is duplicated`);
    }
    seenVersions.add(version);

    const absolutePath = path.join(migrationsDir, file);
    const sql = await readFile(absolutePath, "utf8");
    assertForwardOnlySql(file, sql);
    migrations.push({
      version,
      prefix: match[1],
      name: match[2],
      file,
      sha256: sha256(sql),
      transactionPolicy: "runner_serial_transaction",
      destructive: false,
      irreversible: true,
    });
  }

  return {
    schemaVersion: "aster-redshift-migration-manifest/v1",
    target: expected,
    transactionPolicy:
      "dry-run by default; apply uses one serial runner transaction per migration",
    lockPolicy:
      "runner locks aster_cc.schema_migration_lock before each migration",
    appliedTable: "aster_cc.schema_migrations",
    migrations,
    manifestSha256: sha256Json({
      schemaVersion: "aster-redshift-migration-manifest/v1",
      target: expected,
      migrations,
    }),
  };
}

export function validateAppliedMigrations(manifest, appliedRows, options = {}) {
  const byVersion = new Map();
  for (const row of appliedRows) {
    const version = Number(row.version);
    const checksum = String(row.sha256 ?? row.checksum_sha256 ?? "");
    if (!Number.isInteger(version) || !hexPattern.test(checksum)) {
      throw new Error("applied migration row is malformed");
    }
    if (byVersion.has(version)) {
      throw new Error(`applied migration version ${version} is duplicated`);
    }
    byVersion.set(version, {
      sha256: checksum,
      fileName:
        row.file_name === undefined ? undefined : String(row.file_name ?? ""),
      manifestSha256:
        row.manifest_sha256 === undefined
          ? undefined
          : String(row.manifest_sha256 ?? ""),
    });
  }

  for (const migration of manifest.migrations) {
    const applied = byVersion.get(migration.version);
    if (!applied) {
      continue;
    }
    if (applied.sha256 !== migration.sha256) {
      throw new Error(
        `checksum drift detected for migration ${migration.prefix}`,
      );
    }
    if (
      options.requireMetadata === true ||
      applied.fileName !== undefined ||
      applied.manifestSha256 !== undefined
    ) {
      if (applied.fileName !== migration.file) {
        throw new Error(
          `file name drift detected for migration ${migration.prefix}`,
        );
      }
      if (applied.manifestSha256 !== manifest.manifestSha256) {
        throw new Error(
          `manifest drift detected for migration ${migration.prefix}`,
        );
      }
    }
  }

  const highestKnown = manifest.migrations.at(-1)?.version ?? 0;
  for (const version of byVersion.keys()) {
    if (version > highestKnown) {
      throw new Error(`database has unknown applied migration ${version}`);
    }
  }

  for (let version = 1; version <= byVersion.size; version += 1) {
    if (!byVersion.has(version)) {
      throw new Error("applied migrations must be an exact contiguous prefix");
    }
  }

  return {
    appliedCount: byVersion.size,
    pending: manifest.migrations
      .filter((migration) => !byVersion.has(migration.version))
      .map((migration) => migration.file),
  };
}

export async function planMigrationExecution(input) {
  const manifest =
    input.manifest ??
    (await preflightMigrationDirectory({
      root: input.root,
      migrationsDir: input.migrationsDir,
      expected: input.expected,
    }));
  const applied = validateAppliedMigrations(manifest, input.appliedRows ?? []);
  return {
    mode: input.apply === true ? "apply" : "dry-run",
    manifestSha256: manifest.manifestSha256,
    target: manifest.target,
    appliedCount: applied.appliedCount,
    pending: applied.pending,
    statements: [
      "ensure migration table exists",
      "ensure migration lock table exists",
      ...applied.pending.map((file) => `apply ${file} in serial transaction`),
    ],
  };
}

export async function executeMigrationPlan(input) {
  if (input.apply !== true) {
    return planMigrationExecution(input);
  }
  if (input.validatedAuthority) {
    assertCarriedMigrationApplyAuthority(input, input.validatedAuthority);
  } else {
    await validateMigrationApplyAuthority(input);
  }
  const batchExecutor = input.batchExecutor ?? input.executor;
  if (!batchExecutor?.executeTransactionBatch || !batchExecutor?.query) {
    throw new Error(
      "apply requires an explicit Redshift batch transaction executor",
    );
  }
  const root = input.root ?? process.cwd();
  const migrationsDir =
    input.migrationsDir ?? path.join(root, "infra", "redshift", "migrations");
  const manifest = await preflightMigrationDirectory(input);
  await batchExecutor.executeTransactionBatch(bootstrapMigrationStatements(), {
    label: "bootstrap",
  });
  const rows = await batchExecutor.query(readAppliedMigrationsSql(), []);
  const applied = validateAppliedMigrations(manifest, rows, {
    requireMetadata: true,
  });
  for (const file of applied.pending) {
    const migration = manifest.migrations.find((entry) => entry.file === file);
    if (!migration) {
      throw new Error(`missing migration ${file}`);
    }
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    const migrationStatements = splitSqlStatements(sql, file);
    const latestRows = await batchExecutor.query(
      readAppliedMigrationsSql(),
      [],
    );
    const latest = validateAppliedMigrations(manifest, latestRows, {
      requireMetadata: true,
    });
    if (!latest.pending.includes(file)) {
      continue;
    }
    try {
      await batchExecutor.executeTransactionBatch(
        [
          lockSql(),
          ...migrationStatements,
          insertAppliedMigrationSql({
            version: migration.version,
            fileName: migration.file,
            sha256: migration.sha256,
            manifestSha256: manifest.manifestSha256,
          }),
        ],
        { label: `migration ${migration.prefix}` },
      );
    } catch (error) {
      const finalRows = await batchExecutor.query(
        readAppliedMigrationsSql(),
        [],
      );
      const finalApplied = validateAppliedMigrations(manifest, finalRows, {
        requireMetadata: true,
      });
      if (!finalApplied.pending.includes(file)) {
        continue;
      }
      throw new Error(
        `migration ${migration.prefix} failed; SQL text and parameter values redacted`,
        { cause: error },
      );
    }
  }
  const finalRows = await batchExecutor.query(readAppliedMigrationsSql(), []);
  validateAppliedMigrations(manifest, finalRows, { requireMetadata: true });
  return planMigrationExecution({
    ...input,
    manifest,
    appliedRows: finalRows,
    apply: true,
  });
}

export function createMigrationTablesSql() {
  return bootstrapMigrationStatements().join(";\n");
}

export function bootstrapMigrationStatements() {
  return [
    "create schema if not exists aster_cc",
    "create table if not exists aster_cc.schema_migrations (version integer not null primary key, file_name varchar(256) not null, sha256 varchar(64) not null, manifest_sha256 varchar(64) not null, applied_at_utc timestamp not null default getdate())",
    "create table if not exists aster_cc.schema_migration_lock (lock_name varchar(64) not null primary key)",
    "insert into aster_cc.schema_migration_lock (lock_name) select 'redshift_migrations' where not exists (select 1 from aster_cc.schema_migration_lock where lock_name = 'redshift_migrations')",
  ];
}

export function readAppliedMigrationsSql() {
  return "select version, file_name, sha256, manifest_sha256 from aster_cc.schema_migrations order by version";
}

export function lockSql() {
  return "lock table aster_cc.schema_migration_lock";
}

export function insertAppliedMigrationSql(metadata) {
  return [
    "insert into aster_cc.schema_migrations (version, file_name, sha256, manifest_sha256) values (",
    literalInteger(metadata.version),
    ", ",
    literalFilename(metadata.fileName),
    ", ",
    literalHex(metadata.sha256, "migration sha256"),
    ", ",
    literalHex(metadata.manifestSha256, "manifest sha256"),
    ")",
  ].join("");
}

function validateExpectedTarget(input) {
  const target = {
    stage: required(input.stage, "stage"),
    account: required(input.account, "account"),
    region: required(input.region, "region"),
    database: required(input.database, "database"),
  };
  if (target.stage !== "nonprod" && target.stage !== "prod") {
    throw new Error("stage must be nonprod or prod");
  }
  if (target.account !== expectedAccount) {
    throw new Error(`account must be ${expectedAccount}`);
  }
  if (target.region !== expectedRegion) {
    throw new Error(`region must be ${expectedRegion}`);
  }
  if (!/^[A-Za-z][A-Za-z0-9_$]{0,126}$/.test(target.database)) {
    throw new Error("database must be a concrete Redshift database name");
  }
  return target;
}

export function parseCompleteRedshiftSecretArn(secretArn) {
  const value = required(secretArn, "redshift secret ARN");
  const match =
    /^arn:aws:secretsmanager:([a-z]{2}-[a-z]+-\d):(\d{12}):secret:([A-Za-z0-9/_+=.@-]+)-([A-Za-z0-9]{6})$/.exec(
      value,
    );
  if (!match || match[3] === "") {
    throw new Error("complete Redshift secret ARN is required");
  }
  return {
    arn: value,
    region: match[1],
    account: match[2],
    name: `${match[3]}-${match[4]}`,
  };
}

export async function validateMigrationApplyAuthority(input) {
  const target = validateExpectedTarget(input.expected ?? {});
  const secret = parseCompleteRedshiftSecretArn(input.secretArn);
  if (secret.account !== target.account) {
    throw new Error("Redshift secret account must match target account");
  }
  if (secret.region !== target.region) {
    throw new Error("Redshift secret region must match target region");
  }

  const identity = await resolveCallerIdentity(input, target.region);
  const account = required(identity?.Account, "caller account");
  const arn = required(identity?.Arn, "caller ARN");
  if (account !== expectedAccount) {
    throw new Error(`caller account must be ${expectedAccount}`);
  }
  if (isRootCallerArn(arn)) {
    throw new Error("root caller is forbidden for Redshift migration apply");
  }
  return {
    account,
    arn,
    target,
    secret,
  };
}

function assertCarriedMigrationApplyAuthority(input, authority) {
  const target = validateExpectedTarget(input.expected ?? {});
  const secret = parseCompleteRedshiftSecretArn(input.secretArn);
  if (authority.account !== target.account) {
    throw new Error("carried caller account must match target account");
  }
  if (authority.target?.stage !== target.stage) {
    throw new Error("carried authority stage must match target stage");
  }
  if (authority.target?.region !== target.region) {
    throw new Error("carried authority region must match target region");
  }
  if (authority.target?.database !== target.database) {
    throw new Error("carried authority database must match target database");
  }
  if (authority.secret?.arn !== secret.arn) {
    throw new Error("carried authority secret must match Redshift secret ARN");
  }
  if (authority.secret?.account !== target.account) {
    throw new Error("Redshift secret account must match target account");
  }
  if (authority.secret?.region !== target.region) {
    throw new Error("Redshift secret region must match target region");
  }
  if (isRootCallerArn(required(authority.arn, "caller ARN"))) {
    throw new Error("root caller is forbidden for Redshift migration apply");
  }
}

async function resolveCallerIdentity(input, region) {
  if (input.identityProvider) {
    try {
      return await input.identityProvider();
    } catch {
      throw new Error("caller identity unavailable; aborting before writes");
    }
  }

  try {
    const stsModule = input.stsModule
      ? input.stsModule
      : await (input.stsModuleLoader ?? defaultStsModuleLoader)();
    const client =
      input.stsClient ??
      new stsModule.STSClient({ region: input.region ?? region });
    const command = new stsModule.GetCallerIdentityCommand({});
    if (input.getCallerIdentity) {
      return await input.getCallerIdentity({ client, command, stsModule });
    }
    return await client.send(command);
  } catch {
    throw new Error("caller identity unavailable; aborting before writes");
  }
}

async function defaultStsModuleLoader() {
  return import("@aws-sdk/client-sts");
}

function isRootCallerArn(arn) {
  return /^arn:aws:iam::\d{12}:root$/.test(arn);
}

function assertForwardOnlySql(file, sql) {
  if (/_down\.sql$/i.test(file) || /\bdown\s+migration\b/i.test(sql)) {
    throw new Error(`${file} must not be a down migration`);
  }
  const executableSql = maskNonExecutableSql(sql);
  if (transactionPattern.test(executableSql)) {
    throw new Error(`${file} must not contain transaction control statements`);
  }
  if (destructivePattern.test(executableSql)) {
    throw new Error(`${file} contains destructive SQL`);
  }
}

export function maskNonExecutableSql(sql) {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === "'") {
      const end = consumeSingleQuoted(sql, index);
      output += " ".repeat(end - index);
      index = end;
      continue;
    }
    if (char === '"') {
      const end = consumeDoubleQuoted(sql, index);
      output += " ".repeat(end - index);
      index = end;
      continue;
    }
    if (char === "-" && next === "-") {
      const end = consumeLineComment(sql, index);
      output += " ".repeat(end - index);
      index = end;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = consumeBlockComment(sql, index);
      output += " ".repeat(end - index);
      index = end;
      continue;
    }
    if (char === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(
        sql.slice(index),
      )?.[0];
      if (tag) {
        const end = sql.indexOf(tag, index + tag.length);
        if (end === -1) {
          throw new Error("SQL contains an unterminated dollar quote");
        }
        const after = end + tag.length;
        output += " ".repeat(after - index);
        index = after;
        continue;
      }
    }
    output += char;
    index += 1;
  }
  return output;
}

export function splitSqlStatements(sql, file = "SQL") {
  const statements = [];
  let index = 0;
  let start = 0;
  let sawDelimiter = false;
  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === "'") {
      index = consumeSingleQuoted(sql, index);
      continue;
    }
    if (char === '"') {
      index = consumeDoubleQuoted(sql, index);
      continue;
    }
    if (char === "-" && next === "-") {
      index = consumeLineComment(sql, index);
      continue;
    }
    if (char === "/" && next === "*") {
      index = consumeBlockComment(sql, index);
      continue;
    }
    if (char === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(
        sql.slice(index),
      )?.[0];
      if (tag) {
        const end = sql.indexOf(tag, index + tag.length);
        if (end === -1) {
          throw new Error(`${file} contains an unterminated dollar quote`);
        }
        index = end + tag.length;
        continue;
      }
    }
    if (char === ";") {
      sawDelimiter = true;
      pushExecutableStatement(statements, sql.slice(start, index), file);
      start = index + 1;
    }
    index += 1;
  }
  const tail = sql.slice(start);
  if (maskNonExecutableSql(tail).trim() !== "") {
    pushExecutableStatement(statements, tail, file);
  } else if (!sawDelimiter && statements.length === 0) {
    throw new Error(`${file} must contain at least one executable statement`);
  }
  if (statements.length === 0) {
    throw new Error(`${file} must contain at least one executable statement`);
  }
  if (statements.length > redshiftBatchExecuteStatementMaxSqls - 2) {
    throw new Error(
      `${file} exceeds Redshift BatchExecuteStatement maximum SQL entries`,
    );
  }
  return statements;
}

function pushExecutableStatement(statements, text, file) {
  if (maskNonExecutableSql(text).trim() === "") {
    if (text.trim() === "") {
      throw new Error(`${file} contains an empty SQL statement`);
    }
    return;
  }
  statements.push(text.trim());
}

function consumeSingleQuoted(sql, start) {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === "'" && sql[index + 1] === "'") {
      index += 2;
      continue;
    }
    if (sql[index] === "'") {
      return index + 1;
    }
    index += 1;
  }
  throw new Error("SQL contains an unterminated string literal");
}

function consumeDoubleQuoted(sql, start) {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === '"' && sql[index + 1] === '"') {
      index += 2;
      continue;
    }
    if (sql[index] === '"') {
      return index + 1;
    }
    index += 1;
  }
  throw new Error("SQL contains an unterminated quoted identifier");
}

function consumeLineComment(sql, start) {
  const end = sql.indexOf("\n", start + 2);
  return end === -1 ? sql.length : end;
}

function consumeBlockComment(sql, start) {
  const end = sql.indexOf("*/", start + 2);
  if (end === -1) {
    throw new Error("SQL contains an unterminated block comment");
  }
  return end + 2;
}

export class RedshiftDataApiBatchTransactionExecutor {
  constructor(input) {
    this.input = input;
  }

  async query(text, parameters = [], options = {}) {
    if (parameters.length > 0) {
      throw new Error("Redshift gate query interpolation is forbidden");
    }
    const command = new this.input.commands.ExecuteStatementCommand({
      ...redshiftTarget(this.input.config),
      Sql: text,
    });
    const result = await this.input.client.send(command, {
      abortSignal: options.abortSignal,
    });
    const id = result?.Id;
    if (!id) {
      throw new Error("Redshift Data API did not return a statement ID");
    }
    await this.poll(id, options.abortSignal);
    return this.collectResults(id, options.abortSignal);
  }

  async executeTransactionBatch(sqls, options = {}) {
    if (!Array.isArray(sqls) || sqls.length === 0) {
      throw new Error("transaction batch requires SQL statements");
    }
    if (sqls.length > redshiftBatchExecuteStatementMaxSqls) {
      throw new Error(
        "transaction batch exceeds Redshift BatchExecuteStatement maximum SQL entries",
      );
    }
    const command = new this.input.commands.BatchExecuteStatementCommand({
      ...redshiftTarget(this.input.config),
      Sqls: sqls,
      StatementName: safeStatementName(options.label ?? "migration"),
    });
    const result = await this.input.client.send(command, {
      abortSignal: options.abortSignal,
    });
    const id = result?.Id;
    if (!id) {
      throw new Error("Redshift Data API did not return a batch statement ID");
    }
    try {
      await this.poll(id, options.abortSignal);
    } catch (error) {
      await this.tryCancel(id);
      throw error;
    }
  }

  async poll(id, signal) {
    const startedAt = Date.now();
    let delayMs = this.input.config.initialBackoffMs ?? 100;
    const timeoutMs = this.input.config.pollTimeoutMs ?? 15000;
    while (Date.now() - startedAt <= timeoutMs) {
      if (signal?.aborted) {
        throw new Error("Redshift Data API statement aborted");
      }
      const description = await this.input.client.send(
        new this.input.commands.DescribeStatementCommand({ Id: id }),
        { abortSignal: signal },
      );
      if (description?.Status === "FINISHED") {
        return;
      }
      if (
        description?.Status === "FAILED" ||
        description?.Status === "ABORTED"
      ) {
        throw new Error("Redshift Data API batch reached terminal error");
      }
      if (
        description?.Status !== "SUBMITTED" &&
        description?.Status !== "PICKED" &&
        description?.Status !== "STARTED"
      ) {
        throw new Error("Redshift Data API batch returned unknown status");
      }
      await (this.input.sleep ?? sleep)(delayMs, signal);
      delayMs = Math.min(delayMs * 2, this.input.config.maxBackoffMs ?? 1000);
    }
    throw new Error("Redshift Data API batch timed out");
  }

  async collectResults(id, signal) {
    const rows = [];
    let nextToken;
    do {
      const page = await this.input.client.send(
        new this.input.commands.GetStatementResultCommand({
          Id: id,
          ...(nextToken ? { NextToken: nextToken } : {}),
        }),
        { abortSignal: signal },
      );
      const columns = (page?.ColumnMetadata ?? []).map((column, index) =>
        column.name && column.name.trim() !== ""
          ? column.name
          : `column_${index}`,
      );
      for (const record of page?.Records ?? []) {
        rows.push(recordToObject(columns, record));
      }
      nextToken = page?.NextToken;
    } while (nextToken);
    return rows;
  }

  async tryCancel(id) {
    try {
      await this.input.client.send(
        new this.input.commands.CancelStatementCommand({ Id: id }),
      );
    } catch {
      return;
    }
  }
}

function literalInteger(value) {
  if (!Number.isInteger(value) || value < 1 || value > 999999) {
    throw new Error("migration version must be an internal integer");
  }
  return String(value);
}

function literalFilename(value) {
  if (!safeMigrationFilenamePattern.test(String(value))) {
    throw new Error("migration filename must be internally generated");
  }
  return `'${value}'`;
}

function literalHex(value, label) {
  if (!hexPattern.test(String(value))) {
    throw new Error(`${label} must be an internal sha256 hex value`);
  }
  return `'${value}'`;
}

function safeStatementName(label) {
  return `aster-${String(label)
    .replace(/[^A-Za-z0-9_.-]/g, "-")
    .slice(0, 48)}`;
}

function redshiftTarget(config) {
  return {
    Database: config.database,
    SecretArn: config.secretArn,
    ...(config.serverlessWorkgroupName
      ? { WorkgroupName: config.serverlessWorkgroupName }
      : { ClusterIdentifier: config.clusterIdentifier }),
  };
}

function recordToObject(columns, record) {
  return Object.fromEntries(
    columns.map((column, index) => [column, redshiftCellValue(record[index])]),
  );
}

function redshiftCellValue(cell) {
  if (!cell || cell.isNull === true) {
    return null;
  }
  for (const key of [
    "stringValue",
    "longValue",
    "doubleValue",
    "booleanValue",
  ]) {
    if (key in cell) {
      return cell[key];
    }
  }
  return undefined;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        reject(new Error("Redshift Data API statement aborted"));
      },
      { once: true },
    );
  });
}

function required(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256Json(value) {
  return sha256(JSON.stringify(sortJson(value)));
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
  await runRedshiftMigrationGate(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: (text) => process.stdout.write(text),
  });
}

export async function runRedshiftMigrationGate(argv, dependencies = {}) {
  const args = parseArgs(argv);
  const cwd = dependencies.cwd ?? process.cwd();
  const input = {
    root: cwd,
    migrationsDir: args.migrationsDir,
    expected: {
      stage: args.stage,
      account: args.account,
      region: args.region,
      database: args.database,
    },
  };
  if (args.apply) {
    const validatedAuthority = await validateMigrationApplyAuthority({
      expected: input.expected,
      secretArn: args.secretArn,
      ...dependencies,
    });
    const executor = await createRuntimeRedshiftExecutor(args, {
      ...dependencies,
      validatedAuthority,
    });
    const plan = await executeMigrationPlan({
      ...input,
      apply: true,
      secretArn: args.secretArn,
      executor,
      validatedAuthority,
    });
    dependencies.stdout?.(`${JSON.stringify({ plan }, null, 2)}\n`);
    return;
  }
  const manifest = await preflightMigrationDirectory(input);
  const plan = await planMigrationExecution({ manifest, appliedRows: [] });
  dependencies.stdout?.(`${JSON.stringify({ manifest, plan }, null, 2)}\n`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--apply") {
      args.apply = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${token}`);
    }
    args[token.slice(2)] = argv[index + 1];
    index += 1;
  }
  if (args.apply !== true) {
    args.apply = false;
  }
  return args;
}

export async function createRuntimeRedshiftExecutor(args, dependencies = {}) {
  for (const key of ["mode", "database", "secretArn", "region"]) {
    if (!args[key]) {
      throw new Error(`--${key} is required with --apply`);
    }
  }
  const authorityInput = {
    expected: {
      stage: args.stage,
      account: args.account,
      region: args.region,
      database: args.database,
    },
    secretArn: args.secretArn,
  };
  if (dependencies.validatedAuthority) {
    assertCarriedMigrationApplyAuthority(
      authorityInput,
      dependencies.validatedAuthority,
    );
  } else {
    await validateMigrationApplyAuthority({
      ...authorityInput,
      ...dependencies,
    });
  }
  const redshiftModule = await (
    dependencies.redshiftModuleLoader ?? defaultRedshiftModuleLoader
  )();
  const config = {
    region: args.region,
    database: args.database,
    secretArn: args.secretArn,
    pollTimeoutMs: Number.parseInt(args.pollTimeoutMs ?? "15000", 10),
    initialBackoffMs: 100,
    maxBackoffMs: 1000,
    ...(args.mode === "serverless"
      ? {
          serverlessWorkgroupName: requiredArg(
            args.workgroupName,
            "workgroupName",
          ),
        }
      : {
          clusterIdentifier: requiredArg(
            args.clusterIdentifier,
            "clusterIdentifier",
          ),
        }),
  };
  return new RedshiftDataApiBatchTransactionExecutor({
    client:
      dependencies.redshiftClient ??
      new redshiftModule.RedshiftDataClient({ region: args.region }),
    commands: redshiftModule,
    config,
  });
}

async function defaultRedshiftModuleLoader() {
  return import("@aws-sdk/client-redshift-data");
}

function requiredArg(value, label) {
  if (!value) {
    throw new Error(`--${label} is required`);
  }
  return value;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
