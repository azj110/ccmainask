import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createRuntimeRedshiftExecutor,
  executeMigrationPlan,
  maskNonExecutableSql,
  parseCompleteRedshiftSecretArn,
  planMigrationExecution,
  preflightMigrationDirectory,
  RedshiftDataApiBatchTransactionExecutor,
  redshiftBatchExecuteStatementMaxSqls,
  runRedshiftMigrationGate,
  splitSqlStatements,
  validateAppliedMigrations,
  validateMigrationApplyAuthority,
} from "./redshift-migration-gate.mjs";
import {
  assertBootstrapPayloadSize,
  generateBootstrapPayload,
  payloadMetadata,
  writePayloadToUserPath,
} from "./bootstrap-payload.mjs";
import {
  buildReleaseEvidence,
  decideGeneratedLocalExitCode,
  resolveExecutable,
  runSyncCommand,
  validateGeneratedLocalEvidence,
  validateReleaseEvidence,
} from "./release-artifact-gate.mjs";
import {
  createRollbackDryRunPlan,
  writeRollbackDryRunPlan,
} from "./rollback-gate.mjs";
import { validatePipelineContext } from "./pipeline-context-gate.mjs";
import { scanGitHistoryPatchContent } from "../security/history-secret-scan.mjs";

const expected = {
  stage: "nonprod",
  account: "417675911859",
  region: "ap-south-1",
  database: "astercc",
};
const redshiftSecretArn =
  "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf";
const sha = "a".repeat(64);
const digest = `sha256:${sha}`;

describe("m8 Redshift migration gate", () => {
  it("builds a deterministic manifest and defaults to dry-run", async () => {
    const manifest = await preflightMigrationDirectory({ expected });
    expect(manifest.migrations.map((entry) => entry.prefix)).toEqual([
      "001",
      "002",
      "003",
      "004",
      "005",
      "006",
    ]);
    expect(manifest.manifestSha256).toMatch(/^[a-f0-9]{64}$/);

    const plan = await planMigrationExecution({ manifest, appliedRows: [] });
    expect(plan.mode).toBe("dry-run");
    expect(plan.pending).toHaveLength(6);
  });

  it("rejects non-contiguous, destructive, down, and transaction-controlled migrations", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "aster-migrations-"));
    try {
      await writeFile(
        path.join(temp, "001_init.sql"),
        "create table x(id int);",
      );
      await writeFile(path.join(temp, "003_drop.sql"), "drop table x;");
      await expect(
        preflightMigrationDirectory({ migrationsDir: temp, expected }),
      ).rejects.toThrow(/contiguous|destructive/);

      await rm(path.join(temp, "003_drop.sql"));
      await writeFile(
        path.join(temp, "002_down.sql"),
        "create table y(id int);",
      );
      await expect(
        preflightMigrationDirectory({ migrationsDir: temp, expected }),
      ).rejects.toThrow(/down migration/);

      await rm(path.join(temp, "002_down.sql"));
      await writeFile(
        path.join(temp, "002_next.sql"),
        "begin; create table y(id int);",
      );
      await expect(
        preflightMigrationDirectory({ migrationsDir: temp, expected }),
      ).rejects.toThrow(/transaction control/);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("detects applied checksum drift and unknown database versions", async () => {
    const manifest = await preflightMigrationDirectory({ expected });
    expect(() =>
      validateAppliedMigrations(manifest, [
        { version: 1, sha256: "b".repeat(64) },
      ]),
    ).toThrow(/checksum drift/);
    expect(() =>
      validateAppliedMigrations(manifest, [
        { version: 99, sha256: manifest.migrations[0].sha256 },
      ]),
    ).toThrow(/unknown applied/);
  });

  it("rejects applied migrations that are not an exact contiguous prefix", async () => {
    const manifest = await preflightMigrationDirectory({ expected });

    expect(() =>
      validateAppliedMigrations(manifest, [
        appliedRow(manifest, manifest.migrations[1]),
      ]),
    ).toThrow(/contiguous prefix/);

    expect(() =>
      validateAppliedMigrations(manifest, [
        appliedRow(manifest, manifest.migrations[0]),
        appliedRow(manifest, manifest.migrations[2]),
      ]),
    ).toThrow(/contiguous prefix/);
  });

  it("scans only executable SQL tokens and fails unterminated constructs", async () => {
    expect(maskNonExecutableSql("'drop table x'; select 1")).not.toMatch(
      /drop/,
    );
    expect(maskNonExecutableSql("'x'; drop table y")).toMatch(/drop table y/);
    expect(
      maskNonExecutableSql("-- drop table x\nselect $$ rollback $$ as note"),
    ).not.toMatch(/drop|rollback/);
    expect(() => maskNonExecutableSql("select 'unterminated")).toThrow(
      /unterminated string/,
    );
    expect(() => maskNonExecutableSql("/* drop table x")).toThrow(
      /unterminated block/,
    );
    expect(() => maskNonExecutableSql("select $tag$ drop")).toThrow(
      /unterminated dollar/,
    );
  });

  it("splits migration SQL into executable statements using SQL lexer boundaries", () => {
    const sql = [
      "-- setup comment",
      "create table t(note varchar(64) default ';');",
      "create view v as select $$ ; $$ as note;",
      "/* comment ; */ select 1",
    ].join("\n");
    expect(splitSqlStatements(sql, "001_init.sql")).toEqual([
      "-- setup comment\ncreate table t(note varchar(64) default ';')",
      "create view v as select $$ ; $$ as note",
      "/* comment ; */ select 1",
    ]);
    expect(() => splitSqlStatements("select 1;;", "001_empty.sql")).toThrow(
      /empty SQL statement/,
    );
    expect(() =>
      splitSqlStatements("select $tag$unterminated", "001_bad.sql"),
    ).toThrow(/unterminated dollar/);
    expect(() =>
      splitSqlStatements("-- only comment", "001_empty.sql"),
    ).toThrow(/executable statement/);
  });

  it("applies migrations through transactional Data API batches without explicit begin or commit", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "aster-migration-apply-"));
    try {
      await writeFile(
        path.join(temp, "001_init.sql"),
        "create table t(id int);",
      );
      const executor = new RecordingBatchExecutor([]);
      await executeMigrationPlan({
        apply: true,
        migrationsDir: temp,
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: validOperatorIdentity,
        batchExecutor: executor,
      });
      expect(executor.batches).toHaveLength(2);
      expect(executor.batches[1][0]).toMatch(/lock table/);
      expect(executor.batches[1][1]).toBe("create table t(id int)");
      expect(executor.batches[1][2]).toMatch(/001_init\.sql/);
      expect(JSON.stringify(executor.batches)).not.toMatch(
        /\bbegin\b|\bcommit\b/i,
      );
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("treats duplicate insert races as safe only when final DB rows contain the expected checksum", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "aster-migration-race-"));
    try {
      await writeFile(
        path.join(temp, "001_init.sql"),
        "create table t(id int);",
      );
      const manifest = await preflightMigrationDirectory({
        migrationsDir: temp,
        expected,
      });
      const executor = new RecordingBatchExecutor([
        [],
        [],
        [appliedRow(manifest, manifest.migrations[0])],
        [appliedRow(manifest, manifest.migrations[0])],
      ]);
      executor.failBatchLabels.add("migration 001");
      const plan = await executeMigrationPlan({
        apply: true,
        migrationsDir: temp,
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: validOperatorIdentity,
        batchExecutor: executor,
      });
      expect(plan.pending).toEqual([]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("uses BatchExecuteStatementCommand without ExecutionMode because transaction is the API default", async () => {
    const client = new RecordingRedshiftClient([
      { Id: "batch-1" },
      { Status: "FINISHED" },
    ]);
    const executor = new RedshiftDataApiBatchTransactionExecutor({
      client,
      commands: plainRedshiftCommands(),
      config: {
        database: "astercc",
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
        serverlessWorkgroupName: "wg-prod",
        pollTimeoutMs: 1000,
        initialBackoffMs: 1,
        maxBackoffMs: 1,
      },
    });

    await executor.executeTransactionBatch([
      "lock table aster_cc.schema_migration_lock",
    ]);

    expect(client.commandNames).toEqual([
      "BatchExecuteStatementCommand",
      "DescribeStatementCommand",
    ]);
    expect(client.inputs[0]).toMatchObject({
      Database: "astercc",
      Sqls: ["lock table aster_cc.schema_migration_lock"],
      WorkgroupName: "wg-prod",
    });
    expect(client.inputs[0]).not.toHaveProperty("ExecutionMode");
  });

  it("enforces Redshift BatchExecuteStatement maximum SQL entries", async () => {
    const client = new RecordingRedshiftClient([]);
    const executor = new RedshiftDataApiBatchTransactionExecutor({
      client,
      commands: plainRedshiftCommands(),
      config: {
        database: "astercc",
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift-AbCdEf",
        serverlessWorkgroupName: "wg-prod",
      },
    });
    await expect(
      executor.executeTransactionBatch(
        Array.from(
          { length: redshiftBatchExecuteStatementMaxSqls + 1 },
          (_, index) => `select ${index}`,
        ),
      ),
    ).rejects.toThrow(/maximum SQL entries/);
  });

  it("validates final applied migration metadata against the manifest", async () => {
    const manifest = await preflightMigrationDirectory({ expected });
    expect(() =>
      validateAppliedMigrations(
        manifest,
        [
          {
            version: 1,
            file_name: "001_wrong.sql",
            sha256: manifest.migrations[0].sha256,
            manifest_sha256: manifest.manifestSha256,
          },
        ],
        { requireMetadata: true },
      ),
    ).toThrow(/file name drift/);
    expect(() =>
      validateAppliedMigrations(
        manifest,
        [
          {
            version: 1,
            file_name: manifest.migrations[0].file,
            sha256: manifest.migrations[0].sha256,
            manifest_sha256: "b".repeat(64),
          },
        ],
        { requireMetadata: true },
      ),
    ).toThrow(/manifest drift/);
  });

  it("requires authoritative non-root STS caller identity before apply writes", async () => {
    await expectApplyBlockedBeforeSql(
      {
        identityProvider: async () => ({
          Account: "000000000000",
          Arn: "arn:aws:sts::000000000000:assumed-role/operator/session",
        }),
      },
      /caller account/,
    );
    await expectApplyBlockedBeforeSql(
      {
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:417675911859:secret:redshift",
      },
      /complete Redshift secret ARN/,
    );
    await expectApplyBlockedBeforeSql(
      {
        secretArn:
          "arn:aws:secretsmanager:ap-south-1:000000000000:secret:redshift-AbCdEf",
      },
      /secret account/,
    );
    await expectApplyBlockedBeforeSql(
      {
        secretArn:
          "arn:aws:secretsmanager:us-east-1:417675911859:secret:redshift-AbCdEf",
      },
      /secret region/,
    );
    await expectApplyBlockedBeforeSql(
      {
        identityProvider: async () => ({
          Account: "417675911859",
          Arn: "arn:aws:iam::417675911859:root",
        }),
      },
      /root caller/,
    );
    await expectApplyBlockedBeforeSql(
      {
        identityProvider: async () => {
          throw new Error("metadata unavailable");
        },
      },
      /caller identity unavailable/,
    );
  });

  it("validates apply authority before loading the Redshift executor", async () => {
    let redshiftLoaded = false;
    await expect(
      createRuntimeRedshiftExecutor(
        {
          ...expected,
          apply: true,
          mode: "serverless",
          secretArn: redshiftSecretArn,
          workgroupName: "wg-prod",
        },
        {
          identityProvider: async () => ({
            Account: "000000000000",
            Arn: "arn:aws:sts::000000000000:assumed-role/operator/session",
          }),
          redshiftModuleLoader: async () => {
            redshiftLoaded = true;
            return plainRedshiftCommands();
          },
        },
      ),
    ).rejects.toThrow(/caller account/);
    expect(redshiftLoaded).toBe(false);
  });

  it("runs the exported apply CLI orchestration with one carried authority validation", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "aster-migration-cli-"));
    try {
      await writeFile(
        path.join(temp, "001_init.sql"),
        "create table t(id int);",
      );
      const client = new RecordingRedshiftClient([
        { Id: "bootstrap" },
        { Status: "FINISHED" },
        { Id: "read-1" },
        { Status: "FINISHED" },
        { ColumnMetadata: [] },
        { Id: "read-2" },
        { Status: "FINISHED" },
        { ColumnMetadata: [] },
        { Id: "migration-1" },
        { Status: "FINISHED" },
        { Id: "read-3" },
        { Status: "FINISHED" },
        { ColumnMetadata: [] },
      ]);
      let identityCalls = 0;
      const stdout = [];

      await runRedshiftMigrationGate(
        [
          "--apply",
          "--stage",
          "nonprod",
          "--account",
          "417675911859",
          "--region",
          "ap-south-1",
          "--database",
          "astercc",
          "--mode",
          "serverless",
          "--secretArn",
          redshiftSecretArn,
          "--workgroupName",
          "wg-prod",
          "--migrationsDir",
          temp,
        ],
        {
          cwd: process.cwd(),
          stdout: (text) => stdout.push(text),
          identityProvider: async () => {
            identityCalls += 1;
            return validOperatorIdentity();
          },
          redshiftClient: client,
          redshiftModuleLoader: async () => plainRedshiftCommands(),
        },
      );

      expect(identityCalls).toBe(1);
      expect(client.commandNames).toContain("BatchExecuteStatementCommand");
      expect(JSON.parse(stdout.join("")).plan).toMatchObject({
        mode: "apply",
        pending: ["001_init.sql"],
      });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("parses only complete documented Secrets Manager secret ARNs", () => {
    expect(
      parseCompleteRedshiftSecretArn(
        "arn:aws:secretsmanager:ap-south-1:417675911859:secret:prod/redshift_user+=.@-AbC123",
      ),
    ).toMatchObject({
      region: "ap-south-1",
      account: "417675911859",
      name: "prod/redshift_user+=.@-AbC123",
    });

    for (const secretArn of [
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:prod redshift-AbC123",
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:prod:redshift-AbC123",
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:prod*-AbC123",
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:prod-redshift",
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:-AbC12",
      "arn:aws:secretsmanager:ap-south-1:417675911859:secret:-AbC123",
    ]) {
      expect(() => parseCompleteRedshiftSecretArn(secretArn)).toThrow(
        /complete Redshift secret ARN/,
      );
    }
  });

  it("allows correct non-root apply identity only through mocked dependencies", async () => {
    await expect(
      validateMigrationApplyAuthority({
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: validOperatorIdentity,
      }),
    ).resolves.toMatchObject({
      account: "417675911859",
      arn: "arn:aws:sts::417675911859:assumed-role/operator/session",
    });
    await expect(
      validateMigrationApplyAuthority({
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: async () => ({
          Account: "417675911859",
          Arn: "arn:aws:iam::417675911859:user/deployment.operator",
        }),
      }),
    ).resolves.toMatchObject({
      account: "417675911859",
      arn: "arn:aws:iam::417675911859:user/deployment.operator",
    });
    await expect(
      validateMigrationApplyAuthority({
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: async () => ({
          Account: "417675911859",
          Arn: "arn:aws:sts::417675911859:federated-user/deployment.operator",
        }),
      }),
    ).resolves.toMatchObject({
      account: "417675911859",
      arn: "arn:aws:sts::417675911859:federated-user/deployment.operator",
    });

    const temp = await mkdtemp(path.join(tmpdir(), "aster-migration-auth-"));
    try {
      await writeFile(
        path.join(temp, "001_init.sql"),
        "create table t(id int);",
      );
      const executor = new RecordingBatchExecutor([]);
      const plan = await executeMigrationPlan({
        apply: true,
        migrationsDir: temp,
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: validOperatorIdentity,
        batchExecutor: executor,
      });
      expect(plan.mode).toBe("apply");
      expect(executor.batches).toHaveLength(2);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});

describe("m8 DynamoDB bootstrap payload gate", () => {
  it("generates validated transactional DynamoDB records and prints metadata by default", () => {
    const payload = generateBootstrapPayload(validBootstrapInput());
    expect(payload.metadata).toMatchObject({
      userCount: 1,
      authRecordCount: 2,
      governanceConfigCount: 2,
      containsPlaintextPassword: false,
      containsRecipientAddress: false,
      transactionalApplicationRequired: true,
      unprocessedItemRetryRequired: false,
    });
    expect(payload.transactWritePayload.TransactItems).toHaveLength(4);
    expect(payload).not.toHaveProperty("batchWritePayloadChunks");
    expect(payloadMetadata(payload)).not.toHaveProperty("transactWritePayload");
  });

  it("emits canonical credential and principal auth records without legacy lookup fields", () => {
    const payload = generateBootstrapPayload(validBootstrapInput());
    const authItems = payload.transactWritePayload.TransactItems.filter(
      (entry) => entry.Put.TableName === "AuthTable",
    ).map((entry) => entry.Put.Item);

    expect(authItems).toHaveLength(2);
    expect(authItems).toEqual([
      {
        pk: "USER#USERNAME#unit.operator",
        sk: "CREDENTIAL",
        entityType: "user_credential",
        username: "unit.operator",
        passwordHash: validBootstrapInput().users[0].passwordHash,
        principal: validBootstrapInput().users[0].principal,
      },
      {
        pk: "USER#ID#user-unit",
        sk: "PRINCIPAL",
        entityType: "user_principal",
        principal: validBootstrapInput().users[0].principal,
      },
    ]);

    const principalItem = authItems[1];
    expect(principalItem).not.toHaveProperty("passwordHash");
    expect(principalItem).not.toHaveProperty("credential");
    expect(principalItem).not.toHaveProperty("username");
    expect(principalItem).not.toHaveProperty("gsi1pk");
    expect(principalItem).not.toHaveProperty("gsi1sk");
    expect(Object.keys(principalItem).sort()).toEqual([
      "entityType",
      "pk",
      "principal",
      "sk",
    ]);
  });

  it("rejects plaintext passwords, recipient addresses, and repo output paths", async () => {
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        users: [{ [["pass", "word"].join("")]: "plaintext" }],
      }),
    ).toThrow(/password/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        governanceConfig: {
          exports: [
            {
              ...validBootstrapInput().governanceConfig.exports[0],
              recipientGroupId: "ops@example.com",
            },
          ],
          actionEmails: [],
        },
      }),
    ).toThrow(/recipient addresses/);
    await expect(
      writePayloadToUserPath(
        generateBootstrapPayload(validBootstrapInput()),
        path.join(process.cwd(), "bootstrap.json"),
      ),
    ).rejects.toThrow(/Git worktree/);
  });

  it("rejects duplicate bootstrap identities, duplicate config contracts, weak dates, and non-boolean phiExport", () => {
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        users: [
          validBootstrapInput().users[0],
          { ...validBootstrapInput().users[0], username: "unit.operator" },
        ],
      }),
    ).toThrow(/canonical usernames/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        users: [
          {
            ...validBootstrapInput().users[0],
            principal: {
              ...validBootstrapInput().users[0].principal,
              scope: {
                ...validBootstrapInput().users[0].principal.scope,
                phiExport: "false",
              },
            },
          },
        ],
      }),
    ).toThrow(/phiExport/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        users: [
          {
            ...validBootstrapInput().users[0],
            principal: {
              ...validBootstrapInput().users[0].principal,
              userId: "bad user id",
            },
          },
        ],
      }),
    ).toThrow(/principal.userId/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        users: [
          validBootstrapInput().users[0],
          {
            ...validBootstrapInput().users[0],
            username: "other.operator",
          },
        ],
      }),
    ).toThrow(/userIds/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        governanceConfig: {
          exports: [
            validBootstrapInput().governanceConfig.exports[0],
            validBootstrapInput().governanceConfig.exports[0],
          ],
          actionEmails: [],
        },
      }),
    ).toThrow(/config keys/);
    expect(() =>
      generateBootstrapPayload({
        ...validBootstrapInput(),
        governanceConfig: {
          exports: [
            {
              ...validBootstrapInput().governanceConfig.exports[0],
              effectiveUntil: "2026-08-26T00:00:00.000Z",
            },
          ],
          actionEmails: [],
        },
      }),
    ).toThrow(/effectiveUntil/);
  });

  it("writes full payload only to an explicit absolute user path", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "aster-bootstrap-"));
    try {
      const out = path.join(temp, "bootstrap.json");
      await writePayloadToUserPath(
        generateBootstrapPayload(validBootstrapInput()),
        out,
      );
      expect(JSON.parse(await readFile(out, "utf8")).schemaVersion).toBe(
        "aster-dynamodb-bootstrap/v1",
      );
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("rejects 101 small valid Put actions before DynamoDB limits are reached", () => {
    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: smallValidPutActions(101),
      }),
    ).toThrow(/100/);
  });

  it("rejects caller-provided invalid payloads before creating output paths", async () => {
    const cases = [
      {
        name: "malformed",
        payload: { TransactItems: [{ Put: { TableName: "AuthTable" } }] },
        message: /Put\.Item/,
      },
      {
        name: "oversized",
        payload: {
          TransactItems: [
            {
              Put: {
                TableName: "AuthTable",
                Item: {
                  pk: "USER#ID#oversized-write",
                  sk: "PRINCIPAL",
                  entityType: "user_principal",
                  padding: "x".repeat(360 * 1024),
                },
              },
            },
          ],
        },
        message: /350 KiB/,
      },
      {
        name: "too-many-actions",
        payload: { TransactItems: smallValidPutActions(101) },
        message: /100/,
      },
    ];

    for (const testCase of cases) {
      const temp = await mkdtemp(path.join(tmpdir(), "aster-bootstrap-"));
      try {
        const parent = path.join(temp, testCase.name);
        const out = path.join(parent, "bootstrap.json");
        await expect(
          writePayloadToUserPath(testCase.payload, out),
        ).rejects.toThrow(testCase.message);
        expect(await pathExists(parent)).toBe(false);
        expect(await pathExists(out)).toBe(false);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
  });

  it("rejects oversized single principal and governance config items below DynamoDB hard limits", () => {
    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: [
          {
            Put: {
              TableName: "AuthTable",
              Item: {
                pk: "USER#ID#oversized",
                sk: "PRINCIPAL",
                entityType: "user_principal",
                principal: {
                  userId: "oversized",
                  displayName: "Oversized Principal",
                  secretProbe: "principal-size-secret",
                  scope: { reportIds: ["x".repeat(360 * 1024)] },
                },
              },
            },
          },
        ],
      }),
    ).toThrow(/bootstrap payload item 1 exceeds 350 KiB/);

    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: [
          {
            Put: {
              TableName: "GovernanceConfigTable",
              Item: {
                pk: "CONFIG#EXPORT#oversized",
                sk: "APPROVED",
                entityType: "governance_export_config",
                providerTemplateId: "template.oversized",
                secretProbe: "governance-config-size-secret",
                policy: "x".repeat(360 * 1024),
              },
            },
          },
        ],
      }),
    ).toThrow(/bootstrap payload item 1 exceeds 350 KiB/);
  });

  it("rejects aggregate oversized bootstrap transactions under the 100 action limit", () => {
    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: Array.from({ length: 20 }, (_, index) => ({
          Put: {
            TableName: "GovernanceConfigTable",
            Item: {
              pk: `CONFIG#EXPORT#${index}`,
              sk: "APPROVED",
              entityType: "governance_export_config",
              policy: "x".repeat(190 * 1024),
            },
          },
        })),
      }),
    ).toThrow(/bootstrap transaction payload exceeds 3.5 MiB/);
  });

  it("allows near-normal bootstrap payloads below the offline size guard", () => {
    expect(() =>
      assertBootstrapPayloadSize(
        generateBootstrapPayload(validBootstrapInput()),
      ),
    ).not.toThrow();
  });

  it("keeps malformed bootstrap transaction entries rejected", () => {
    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: [{ Put: { TableName: "AuthTable" } }],
      }),
    ).toThrow(/Put\.Item/);
  });

  it("keeps bootstrap size preflight errors free of payload values", () => {
    const secretProbe = "SHOULD_NOT_LEAK_BOOTSTRAP_SIZE_SECRET";
    expect(() =>
      assertBootstrapPayloadSize({
        TransactItems: [
          {
            Put: {
              TableName: "AuthTable",
              Item: {
                pk: "USER#ID#secret-safe",
                sk: "PRINCIPAL",
                entityType: "user_principal",
                secretProbe,
                padding: "x".repeat(360 * 1024),
              },
            },
          },
        ],
      }),
    ).toThrow(/bootstrap payload item 1 exceeds 350 KiB/);
    try {
      assertBootstrapPayloadSize({
        TransactItems: [
          {
            Put: {
              TableName: "AuthTable",
              Item: {
                pk: "USER#ID#secret-safe",
                sk: "PRINCIPAL",
                entityType: "user_principal",
                secretProbe,
                padding: "x".repeat(360 * 1024),
              },
            },
          },
        ],
      });
    } catch (error) {
      expect(String(error)).not.toContain(secretProbe);
    }
  });
});

describe("m8 release and rollback gates", () => {
  it("keeps aggregate CI and hosted workflow running deployment gates, full checkout, Docker build, and history secret scans", async () => {
    const packageJson = JSON.parse(
      await readFile(path.join(process.cwd(), "package.json"), "utf8"),
    );
    const workflow = await readFile(
      path.join(process.cwd(), ".github", "workflows", "ci.yml"),
      "utf8",
    );

    expect(packageJson.scripts["test:gates"]).toContain(
      "scripts/deployment/m8-gates.test.ts",
    );
    expect(packageJson.scripts["test:gates"]).toContain("test:infra");
    expect(packageJson.scripts["build:docker"]).toBe(
      "docker build -f Dockerfile -t aster-command-center:ci .",
    );
    expect(packageJson.scripts.ci).toContain("npm run test:gates");
    expect(packageJson.scripts.ci).toContain("npm run build:docker");
    expect(packageJson.scripts.ci).toContain("npm run scan:history-secrets");
    expect(packageJson.scripts.ci).not.toContain("npm run ci");
    expect(workflow).toMatch(/actions\/checkout@v4\s+with:\s+fetch-depth: 0/);
    expect(workflow).toContain("npm run test:gates");
    expect(workflow).toContain("npm run build:docker");
    expect(workflow).toContain("npm run scan:history-secrets");
    expect(workflow).not.toContain("docker push");
  });

  it("resolves npm/npx to platform-specific executables", async () => {
    const npmExecPath = "C:/tools/npm/bin/npm-cli.js";
    const processExecPath = "C:/node/node.exe";
    expect(
      resolveExecutable("npm", {
        platform: "win32",
        processExecPath,
        env: { npm_execpath: npmExecPath },
      }),
    ).toEqual({
      executable: processExecPath,
      argsPrefix: [npmExecPath],
      displayName: "npm",
      status: "ready",
    });
    expect(
      resolveExecutable("npx", {
        platform: "win32",
        processExecPath,
        env: { npm_execpath: npmExecPath },
      }),
    ).toMatchObject({
      executable: processExecPath,
      displayName: "npx",
      status: "ready",
    });
    expect(resolveExecutable("npm", { platform: "linux" })).toEqual({
      executable: "npm",
      argsPrefix: [],
      displayName: "npm",
      status: "ready",
    });
    expect(resolveExecutable("npx", { platform: "darwin" })).toEqual({
      executable: "npx",
      argsPrefix: [],
      displayName: "npx",
      status: "ready",
    });
    expect(resolveExecutable("git", { platform: "win32" })).toEqual({
      executable: "git",
      argsPrefix: [],
      displayName: "git",
      status: "ready",
    });
    expect(
      resolveExecutable("npm", {
        platform: "win32",
        processExecPath,
        env: {},
      }),
    ).toMatchObject({
      executable: processExecPath,
      argsPrefix: [],
      displayName: "npm",
      status: "unavailable",
    });
    const npxResolution = resolveExecutable("npx", {
      platform: "win32",
      processExecPath,
      env: { npm_execpath: npmExecPath },
    });
    expect(path.win32.basename(npxResolution.argsPrefix?.[0] ?? "")).toBe(
      "npx-cli.js",
    );
    expect(path.win32.dirname(npxResolution.argsPrefix?.[0] ?? "")).toBe(
      path.win32.normalize(path.win32.dirname(npmExecPath)),
    );
    for (const invalidPath of ["tools/npm-cli.js", "C:/tools/other-cli.js"]) {
      for (const command of ["npm", "npx"]) {
        expect(
          resolveExecutable(command, {
            platform: "win32",
            processExecPath,
            env: { npm_execpath: invalidPath },
          }).status,
        ).toBe("unavailable");
      }
    }
    const unavailable = await runSyncCommand(["npx", "--version"], {
      platform: "win32",
      processExecPath,
      env: { npm_execpath: "C:/tools/other-cli.js" },
      spawnSync: () => {
        throw new Error("must not spawn");
      },
    });
    expect(unavailable).toMatchObject({
      status: 1,
      stderr: "npx command is unavailable",
    });
  });

  it("validates unsigned release evidence without faking signing", () => {
    const report = validateReleaseEvidence(validReleaseEvidence(), {
      commit: "b".repeat(40),
    });
    expect(report).toMatchObject({
      status: "validation_only_not_deploy_ready",
      signing: { status: "external_required" },
      imageDigest: digest,
    });
    expect(report.externalBlockers).toContain(
      "external_registry_digest_required",
    );
    expect(report.releaseEvidenceDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("generates local release evidence from injected shell-false command receipts without authorizing prod", async () => {
    const commands = [];
    const evidence = await buildReleaseEvidence(
      {
        root: process.cwd(),
        generate: true,
        commit: "b".repeat(40),
        cleanTree: true,
        migrationManifest: minimalMigrationManifest(),
        webBundleManifest: { manifestSha256: sha },
        productTruth: { manifestSha256: sha },
        webSource: { manifestSha256: sha },
        migrationTree: { manifestSha256: sha },
      },
      {
        git: async (command) =>
          command[0] === "npm" ? "11.5.0" : "b".repeat(40),
        nodeVersion: "24.3.0",
        runner: async (command, options) => {
          commands.push({ command, options });
          return { status: 0, stdout: "ok", stderr: "" };
        },
      },
    );
    expect(commands.every((entry) => entry.options.shell === false)).toBe(true);
    const dockerBuild = commands.find((entry) => entry.command[0] === "docker");
    expect(dockerBuild?.command[3]).toMatch(/^aster-command-center:\d+$/);
    expect(evidence.checks.dockerBuild.imageTag).toBe(dockerBuild?.command[3]);
    expect(evidence.checks.dockerBuild.imageTag).not.toBe(".");
    expect(commands.map((entry) => entry.command)).toContainEqual([
      "npm",
      "sbom",
      "--sbom-format",
      "cyclonedx",
    ]);
    expect(evidence.externalRegistryDigest.status).toBe(
      "external_registry_digest_required",
    );
    expect(evidence.productTruthSha).toBe(sha);
    expect(commands.map((entry) => entry.command.slice(0, 3))).toContainEqual([
      "node",
      "scripts/security/history-secret-scan.mjs",
      "--json",
    ]);
    expect(validateGeneratedLocalEvidence(evidence).status).toBe(
      "local_only_not_deploy_ready",
    );
    expect(validateGeneratedLocalEvidence(evidence).blockers).toContain(
      "docker_image_digest_required_for_deploy_ready",
    );
  });

  it("fails generated local command status with stable blockers for local environment and npm sbom defects", () => {
    const evidence = {
      ...validReleaseEvidence(),
      cleanTree: false,
      nodeVersion: "23.11.0",
      npmVersion: "10.9.0",
      checks: {
        ...validReleaseEvidence().checks,
        npmSbom: { status: "failed", sha256: "not-a-sha" },
      },
      sbom: { status: "failed", sha256: "not-a-sha" },
    };

    const report = validateGeneratedLocalEvidence(evidence);

    expect(report.localCommandStatus).toBe("failed");
    expect(report.blockers).toEqual(
      expect.arrayContaining([
        "clean_tree_required",
        "node_24_required",
        "npm_11_required",
        "npm_sbom_not_passed",
      ]),
    );
  });

  it("fails generated local command status unless npm sbom evidence passed with a valid digest", () => {
    for (const sbom of [
      undefined,
      {},
      { sha256: sha },
      { status: "failed", sha256: sha },
      { status: "skipped", sha256: sha },
      { status: "unknown", sha256: sha },
      { status: "passed", sha256: "not-a-sha" },
    ]) {
      const report = validateGeneratedLocalEvidence({
        ...validReleaseEvidence(),
        sbom,
      });

      expect(report.localCommandStatus).toBe("failed");
      expect(report.blockers).toContain("npm_sbom_not_passed");
    }
  });

  it("keeps successful generated local evidence local-only and not deploy-ready", () => {
    const report = validateGeneratedLocalEvidence(validReleaseEvidence());

    expect(report).toMatchObject({
      status: "local_only_not_deploy_ready",
      localCommandStatus: "passed",
    });
    expect(report.blockers).toEqual([
      "external_registry_digest_required",
      "external_signing_verification_required",
    ]);
  });

  it("runs local commands with a 128 MB spawn buffer and sanitized spawn error codes", async () => {
    const calls = [];
    const receipt = await runSyncCommand(["npm", "run", "ci"], {
      platform: "linux",
      spawnSync: (executable, args, options) => {
        calls.push({ executable, args, options });
        return {
          status: null,
          error: {
            code: "ENOBUFS",
            args: ["npm", "run", "ci"],
            output: ["large-output"],
          },
          stdout: "must-not-return",
          stderr: "must-not-return",
        };
      },
    });
    expect(calls[0].options).toMatchObject({
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      shell: false,
    });
    expect(receipt).toMatchObject({
      commandName: "npm",
      status: 1,
      errorCode: "ENOBUFS",
      stdout: "",
      stderr: "npm failed with error ENOBUFS",
    });
    expect(JSON.stringify(receipt)).not.toContain("large-output");
    expect(JSON.stringify(receipt)).not.toContain("run");

    const unknownReceipt = await runSyncCommand(["npm", "--version"], {
      platform: "linux",
      spawnSync: () => ({
        status: 123,
        error: { code: "LEAKY_VENDOR_CODE", output: ["secret"] },
        stdout: "secret",
        stderr: "secret",
      }),
    });
    expect(unknownReceipt).toMatchObject({
      status: 123,
      errorCode: "UNKNOWN",
      stdout: "",
      stderr: "npm failed with error UNKNOWN",
    });
    expect(JSON.stringify(unknownReceipt)).not.toContain("LEAKY_VENDOR_CODE");
    expect(JSON.stringify(unknownReceipt)).not.toContain("secret");
  });

  it("sets generate CLI success only from required local command status", () => {
    expect(decideGeneratedLocalExitCode({ localCommandStatus: "passed" })).toBe(
      0,
    );
    expect(decideGeneratedLocalExitCode({ localCommandStatus: "failed" })).toBe(
      1,
    );
  });

  it("reads cleanTree status from command runner receipt objects", async () => {
    const evidence = await buildReleaseEvidence(
      {
        root: process.cwd(),
        commit: "b".repeat(40),
        migrationManifest: minimalMigrationManifest(),
        webBundleManifest: { manifestSha256: sha },
        productTruth: { manifestSha256: sha },
        webSource: { manifestSha256: sha },
        migrationTree: { manifestSha256: sha },
      },
      {
        commandRunner: async (command) => {
          if (command[0] === "npm") {
            return { status: 0, stdout: "11.5.0", stderr: "" };
          }
          if (command[1] === "rev-parse") {
            return { status: 0, stdout: "b".repeat(40), stderr: "" };
          }
          if (command[1] === "status") {
            return { status: 0, stdout: "", stderr: "" };
          }
          throw new Error(`unexpected command ${command.join(" ")}`);
        },
        nodeVersion: "24.3.0",
        runner: async () => {
          return { status: 0, stdout: "ok", stderr: "" };
        },
      },
    );
    expect(evidence.cleanTree).toBe(true);
  });

  it("requires clean tree, exact commit evidence, native npm SBOM, and immutable digests", () => {
    expect(() =>
      validateReleaseEvidence({ ...validReleaseEvidence(), cleanTree: false }),
    ).toThrow(/clean Git tree/);
    expect(() =>
      validateReleaseEvidence({
        ...validReleaseEvidence(),
        dockerImageDigest: "latest",
      }),
    ).toThrow(/immutable image digest/);
    expect(() =>
      validateReleaseEvidence({
        ...validReleaseEvidence(),
        sbom: undefined,
      }),
    ).toThrow(/SBOM/);
    expect(() =>
      validateReleaseEvidence({
        ...validReleaseEvidence(),
        signing: { status: "signed" },
      }),
    ).toThrow(/fake signing/);
  });

  it("scans git history patch content without returning matched secret values", () => {
    const awsKey = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
    const passwordAssignment = [
      "pass",
      "word",
      " = ",
      JSON.stringify("not-a-real-secret-value"),
    ].join("");
    const privateKeyHeader = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
    const report = scanGitHistoryPatchContent({
      patch: [awsKey, passwordAssignment, privateKeyHeader].join("\n"),
    });
    expect(report.status).toBe("failed");
    expect(report.findingCount).toBe(3);
    expect(report.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(report)).not.toContain(awsKey);
    expect(JSON.stringify(report)).not.toContain("not-a-real-secret-value");
  });

  it("builds rollback dry-run plans and forbids irreversible migration rollback", () => {
    const ref = releaseRef({ version: 6 });
    const plan = createRollbackDryRunPlan({
      current: ref,
      previous: releaseRef({ version: 6, irreversible: false }),
      approval: "CAB-123",
    });
    expect(plan.mode).toBe("dry-run");
    expect(plan.current.target).toEqual(expected);
    expect(plan.previous.target).toEqual(expected);
    expect(() =>
      createRollbackDryRunPlan({
        current: releaseRef({ version: 6, irreversible: true }),
        previous: releaseRef({ version: 5, irreversible: false }),
        approval: "CAB-123",
      }),
    ).toThrow(/irreversible/);
    expect(() =>
      createRollbackDryRunPlan({
        current: ref,
        previous: releaseRef({ version: 6, irreversible: false }),
        approval: "x",
      }),
    ).toThrow(/approval/);
  });

  it("blocks rollback plans when normalized migration targets differ", () => {
    for (const key of ["stage", "account", "region", "database"]) {
      expect(() =>
        createRollbackDryRunPlan({
          current: releaseRef({ version: 6 }),
          previous: releaseRef({
            version: 6,
            target: {
              ...expected,
              [key]:
                key === "stage"
                  ? "prod"
                  : key === "account"
                    ? "000000000000"
                    : key === "region"
                      ? "us-east-1"
                      : "otherdb",
            },
          }),
          approval: "CAB-123",
        }),
      ).toThrow(new RegExp(`rollback target ${key}`));
    }
  });

  it("writes no rollback plan output when target validation fails", () => {
    const output = [];
    expect(() =>
      writeRollbackDryRunPlan(
        {
          current: releaseRef({ version: 6 }),
          previous: releaseRef({
            version: 6,
            target: { ...expected, database: "otherdb" },
          }),
          approval: "CAB-123",
        },
        (text) => output.push(text),
      ),
    ).toThrow(/rollback target database/);
    expect(output).toEqual([]);
  });

  it("requires prod rollback migration targets to stay on the authoritative account and region", () => {
    expect(() =>
      createRollbackDryRunPlan({
        current: releaseRef({
          version: 6,
          target: {
            ...expected,
            stage: "prod",
            account: "000000000000",
          },
        }),
        previous: releaseRef({
          version: 6,
          target: { ...expected, stage: "prod" },
        }),
        approval: "CAB-123",
      }),
    ).toThrow(/account must be 417675911859/);
    expect(() =>
      createRollbackDryRunPlan({
        current: releaseRef({
          version: 6,
          target: {
            ...expected,
            stage: "prod",
            region: "us-east-1",
          },
        }),
        previous: releaseRef({
          version: 6,
          target: { ...expected, stage: "prod" },
        }),
        approval: "CAB-123",
      }),
    ).toThrow(/region must be ap-south-1/);
  });
});

describe("m8 GitHub OIDC pipeline context gate", () => {
  it("defaults disabled and rejects wildcard or broad deploy context", () => {
    expect(validatePipelineContext({})).toMatchObject({
      enabled: false,
      ready: false,
    });
    expect(() =>
      validatePipelineContext({
        enabled: true,
        ownerRepo: "owner/*",
        branchRef: "refs/heads/main",
        oidcProviderArn:
          "arn:aws:iam::417675911859:oidc-provider/token.actions.githubusercontent.com",
      }),
    ).toThrow(/ownerRepo/);
    expect(() =>
      validatePipelineContext({
        enabled: true,
        ownerRepo: "owner/repo",
        branchRef: "refs/heads/*",
        oidcProviderArn:
          "arn:aws:iam::417675911859:oidc-provider/token.actions.githubusercontent.com",
      }),
    ).toThrow(/branchRef/);
    expect(() =>
      validatePipelineContext({
        enabled: true,
        ownerRepo: "owner/repo",
        branchRef: "refs/heads/main",
        oidcProviderArn:
          "arn:aws:iam::417675911859:oidc-provider/token.actions.githubusercontent.com",
        useAdministratorAccess: true,
      }),
    ).toThrow(/administrator/i);
    expect(
      validatePipelineContext({
        enabled: true,
        ownerRepo: "owner/repo",
        branchRef: "refs/heads/main",
        oidcProviderArn:
          "arn:aws:iam::417675911859:oidc-provider/token.actions.githubusercontent.com",
      }),
    ).toMatchObject({
      enabled: false,
      ready: false,
      identityValidated: true,
      validationState: "identity_validated_resources_unverified",
    });
    expect(
      validatePipelineContext({
        enabled: true,
        ownerRepo: "owner/repo",
        branchRef: "refs/heads/main",
        oidcProviderArn:
          "arn:aws:iam::417675911859:oidc-provider/token.actions.githubusercontent.com",
        deployRoleArn:
          "arn:aws:iam::417675911859:role/aster-command-center-github-deploy",
        workflowPath: ".github/workflows/deploy.yml",
        permissionScopes: ["cloudformation:ChangeSet", "docker:push"],
      }),
    ).toMatchObject({ enabled: false, ready: false });
  });
});

class RecordingBatchExecutor {
  constructor(rows) {
    this.rows = rows;
    this.batches = [];
    this.queryCount = 0;
    this.failBatchLabels = new Set();
  }

  async query() {
    this.queryCount += 1;
    return this.rows.shift() ?? [];
  }

  async executeTransactionBatch(sqls, options = {}) {
    this.batches.push(sqls);
    if (this.failBatchLabels.has(options.label)) {
      throw new Error("duplicate key");
    }
  }
}

async function expectApplyBlockedBeforeSql(overrides, message) {
  const temp = await mkdtemp(path.join(tmpdir(), "aster-migration-block-"));
  try {
    await writeFile(path.join(temp, "001_init.sql"), "create table t(id int);");
    const executor = new RecordingBatchExecutor([]);
    await expect(
      executeMigrationPlan({
        apply: true,
        migrationsDir: temp,
        expected,
        secretArn: redshiftSecretArn,
        identityProvider: validOperatorIdentity,
        batchExecutor: executor,
        ...overrides,
      }),
    ).rejects.toThrow(message);
    expect(executor.batches).toEqual([]);
    expect(executor.queryCount).toBe(0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function validOperatorIdentity() {
  return {
    Account: "417675911859",
    Arn: "arn:aws:sts::417675911859:assumed-role/operator/session",
  };
}

class RecordingRedshiftClient {
  constructor(responses) {
    this.responses = responses;
    this.inputs = [];
    this.commandNames = [];
  }

  async send(command) {
    this.inputs.push(command.input);
    this.commandNames.push(command.name);
    return this.responses.shift() ?? {};
  }
}

function plainRedshiftCommands() {
  const command = (name) =>
    class {
      constructor(input) {
        this.input = input;
        this.name = name;
      }
    };
  return {
    BatchExecuteStatementCommand: command("BatchExecuteStatementCommand"),
    CancelStatementCommand: command("CancelStatementCommand"),
    DescribeStatementCommand: command("DescribeStatementCommand"),
    ExecuteStatementCommand: command("ExecuteStatementCommand"),
    GetStatementResultCommand: command("GetStatementResultCommand"),
  };
}

function validBootstrapInput() {
  return {
    stage: "nonprod",
    authTableName: "AuthTable",
    governanceConfigTableName: "GovernanceConfigTable",
    users: [
      {
        username: "Unit.Operator",
        passwordHash:
          "scrypt:v1:16384:8:1:u1RTNAQcy1MvjAWgAZ70Lw:9f2JgmTFOG9__Xz-0uIas0YoVR9WwFnv-bJRas_iYRApURa5HW2rzEOXUL_qUC4lNEqwROCYWNmGjhbUnqH6cQ",
        principal: {
          userId: "user-unit",
          displayName: "Unit Operator",
          roleId: "unit_operator",
          permissions: [
            "dashboard.read",
            "report.read",
            "export.run",
            "action.send",
          ],
          scope: {
            authorizedUnits: [
              { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
            ],
            patientDetail: false,
            phiExport: false,
            reportIds: ["m2-command"],
            exportIds: ["m2-command"],
            actionIds: ["owner-email"],
            admin: false,
          },
        },
      },
    ],
    governanceConfig: {
      exports: [
        {
          scope: { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
          reportId: "m2-command",
          allowedFormats: ["xlsx"],
          containsPhi: false,
          enabled: true,
          effectiveFrom: "2026-08-27T00:00:00.000Z",
          effectiveUntil: null,
          providerTemplateId: "template.m2",
          recipientGroupId: "group.ops",
        },
      ],
      actionEmails: [
        {
          scope: { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
          actionId: "owner-email",
          containsPatientDetail: false,
          enabled: true,
          effectiveFrom: "2026-08-27T00:00:00.000Z",
          effectiveUntil: null,
          providerTemplateId: "template.owner",
          recipientGroupId: "group.owners",
        },
      ],
    },
  };
}

function smallValidPutActions(count) {
  return Array.from({ length: count }, (_, index) => ({
    Put: {
      TableName: "AuthTable",
      Item: {
        pk: `USER#ID#${index}`,
        sk: "PRINCIPAL",
        entityType: "user_principal",
      },
    },
  }));
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function validReleaseEvidence() {
  const passed = { status: "passed", sha256: sha };
  return {
    schemaVersion: "aster-release-evidence/v1",
    commit: "b".repeat(40),
    cleanTree: true,
    nodeVersion: "24.3.0",
    npmVersion: "11.5.0",
    checks: {
      npmCi: passed,
      fullCi: passed,
      infraTests: passed,
      dockerBuild: passed,
      secretScan: passed,
      historyScan: passed,
      npmAudit: passed,
    },
    dockerImageDigest: digest,
    webBundle: { manifestSha256: sha },
    webSource: { manifestSha256: sha },
    productTruth: { manifestSha256: sha },
    productTruthSha: sha,
    migrationTree: minimalTreeManifest(),
    migrationManifest: minimalMigrationManifest(),
    migrationManifestSha256: minimalMigrationManifest().manifestSha256,
    secretScan: { sha256: sha },
    historyScan: { sha256: sha },
    sbom: { status: "passed", sha256: sha },
    signing: { status: "external_required" },
  };
}

function releaseRef(overrides = {}) {
  const version = overrides.version ?? 6;
  const irreversible = overrides.irreversible ?? false;
  const migrationManifest = minimalMigrationManifest({
    version,
    irreversible,
    target: overrides.target,
  });
  const evidence = {
    ...validReleaseEvidence(),
    migrationManifest,
    migrationManifestSha256: migrationManifest.manifestSha256,
  };
  return {
    schemaVersion: "aster-cdk-release-evidence-manifest/v1",
    imageDigest: digest,
    webAssetManifestDigest: sha,
    migrationManifestDigest: migrationManifest.manifestSha256,
    releaseEvidenceDigest: sha256Json(evidence),
    evidence,
  };
}

function minimalMigrationManifest(overrides = {}) {
  const migration = {
    version: overrides.version ?? 6,
    prefix: String(overrides.version ?? 6).padStart(3, "0"),
    file: `${String(overrides.version ?? 6).padStart(3, "0")}_unit.sql`,
    sha256: sha,
    irreversible: overrides.irreversible ?? false,
  };
  const manifestContent = {
    schemaVersion: "aster-redshift-migration-manifest/v1",
    target: overrides.target ?? expected,
    migrations: [migration],
  };
  return {
    ...manifestContent,
    manifestSha256: sha256Json(manifestContent),
  };
}

function minimalTreeManifest() {
  const files = [{ file: "001_unit.sql", sha256: sha }];
  return {
    fileCount: files.length,
    files,
    manifestSha256: sha256Json(files),
  };
}

function appliedRow(manifest, migration) {
  return {
    version: migration.version,
    file_name: migration.file,
    sha256: migration.sha256,
    manifest_sha256: manifest.manifestSha256,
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
