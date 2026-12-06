#!/usr/bin/env node
/**
 * Migration-without-undo gate (Action MCP, US-0.8). Every SQL migration ships with its undo script,
 * so a rollback can reverse it.
 *
 * A migration is any .sql file under the roots below that is not itself an undo script and not on
 * the "notMigrations" list. It passes when either:
 *   - a sibling undo file exists: <name>.undo.sql or <name>-undo.sql, or
 *   - an undo file in the same folder (a .sql file whose name contains "undo") names it by its exact
 *     file name in a comment line, e.g. "-- undoes: 04-feed-status.sql".
 * Files that existed before this gate are grandfathered in migration-undo-baseline.json, pinned by
 * sha256: change one and it needs an undo like any new file.
 *
 *   node scripts/deployment/migration-undo-gate.mjs [--root <repo>] [--json]
 *
 * Reads files only. No database, no AWS.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATION_ROOTS = ["data", "infra/redshift/ask-prod"];
export const BASELINE_FILE = "scripts/deployment/migration-undo-baseline.json";

const undoName = /(^|[-_.])undo([-_.]|\.sql$)/i;

/** sha256 of the text with CRLF turned into LF, so a Windows checkout hashes the same. */
export function contentHash(text) {
  return createHash("sha256")
    .update(String(text).replace(/\r\n/g, "\n"))
    .digest("hex");
}

function walk(root, dir, out) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      walk(root, full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".sql")) {
      out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  return out;
}

export function isUndoFile(file) {
  return undoName.test(path.posix.basename(file));
}

function hasStatement(sql) {
  return sql
    .split("\n")
    .map((l) => l.trim())
    .some((l) => l !== "" && !l.startsWith("--"));
}

/**
 * @param {{ root: string, baseline?: { files?: Record<string,string>, notMigrations?: Record<string,string> } }} input
 */
export function checkMigrationUndo(input) {
  const root = input.root;
  const baseline = input.baseline ?? {};
  const grandfathered = baseline.files ?? {};
  const notMigrations = Object.keys(baseline.notMigrations ?? {});
  const files = listSqlFiles(root);
  const read = (f) => readFileSync(path.join(root, f), "utf8");

  const problems = [];
  const undoFiles = files.filter(isUndoFile);
  for (const u of undoFiles)
    if (!hasStatement(read(u)))
      problems.push(`${u} is an undo script with no statement in it`);

  const migrations = files.filter(
    (f) => !isUndoFile(f) && !notMigrations.some((p) => f.startsWith(p)),
  );
  let covered = 0;
  let onBaseline = 0;
  for (const m of migrations) {
    if (undoScriptFor(m, undoFiles, read)) {
      covered += 1;
      continue;
    }
    const pinned = grandfathered[m];
    if (pinned && pinned === contentHash(read(m))) {
      onBaseline += 1;
      continue;
    }
    problems.push(
      pinned
        ? `${m} changed since the undo rule began and still has no undo script`
        : `${m} has no undo script`,
    );
  }
  for (const f of Object.keys(grandfathered))
    if (!files.includes(f))
      problems.push(
        `${f} is on the grandfather list but no longer exists: remove it from ${BASELINE_FILE}`,
      );

  const ok = problems.length === 0;
  const line = ok
    ? `Migration undo scripts: passed. ${migrations.length} SQL migrations checked: ${covered} have an undo script, ${onBaseline} older unchanged files are on the grandfather list. No new migration is missing its undo.`
    : `Migration undo scripts: failed. ${problems.join("; ")}. Add <name>.undo.sql beside the migration, or name the file in an undo script in the same folder.`;
  return {
    ok,
    line,
    problems,
    migrations: migrations.length,
    covered,
    onBaseline,
  };
}

/**
 * The undo script that reverses a migration, or null. A sibling <name>.undo.sql / <name>-undo.sql,
 * else an undo file in the same folder that names the migration in a comment line.
 */
export function undoScriptFor(migration, undoFiles, read) {
  const dir = path.posix.dirname(migration);
  const base = path.posix.basename(migration, ".sql");
  const name = path.posix.basename(migration);
  const sibling = [`${dir}/${base}.undo.sql`, `${dir}/${base}-undo.sql`].find(
    (s) => undoFiles.includes(s),
  );
  if (sibling) return sibling;
  const mention = new RegExp(
    `(^|[^A-Za-z0-9_.-])${escape(name)}(?=$|[\\s,;:)]|\\.(\\s|$))`,
  );
  return (
    undoFiles
      .filter((u) => path.posix.dirname(u) === dir)
      .find((u) =>
        read(u)
          .split("\n")
          .some((line) => line.trim().startsWith("--") && mention.test(line)),
      ) ?? null
  );
}

/** Every .sql file under the migration roots, repo-relative with forward slashes. */
export function listSqlFiles(root) {
  return MIGRATION_ROOTS.flatMap((r) =>
    walk(root, path.join(root, r), []),
  ).sort();
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function loadBaseline(root) {
  const file = path.join(root, BASELINE_FILE);
  if (!existsSync(file) || !statSync(file).isFile()) return {};
  return JSON.parse(readFileSync(file, "utf8"));
}

function main() {
  const argv = process.argv.slice(2);
  const rootFlag = argv.indexOf("--root");
  const root = path.resolve(
    rootFlag >= 0
      ? argv[rootFlag + 1]
      : path.join(import.meta.dirname, "../.."),
  );
  const result = checkMigrationUndo({ root, baseline: loadBaseline(root) });
  process.stdout.write(
    argv.includes("--json")
      ? `${JSON.stringify(result, null, 2)}\n`
      : `${result.line}\n`,
  );
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
