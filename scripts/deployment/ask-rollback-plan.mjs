#!/usr/bin/env node
/**
 * Rollback plan for a ccmainask production release (Action MCP, US-0.8).
 *
 * A rollback redeploys the previous release tag (the ask-rollback workflow does that) and reverses,
 * newest first, every migration that came in after that tag, with each migration's undo script.
 * This script works out that list from git and refuses when a migration has no undo script.
 * It never runs SQL: applying an undo needs a Redshift snapshot and the owner's go-ahead.
 *
 *   node scripts/deployment/ask-rollback-plan.mjs --to <ask-vX.Y.Z> [--from <ref, default HEAD>]
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MIGRATION_ROOTS,
  isUndoFile,
  listSqlFiles,
  loadBaseline,
  undoScriptFor,
} from "./migration-undo-gate.mjs";

export const RELEASE_TAG = /^ask-v(\d+)\.(\d+)\.(\d+)$/;

/**
 * @param {{ to: string, from: string, changed: { status: string, file: string }[],
 *           undoFiles: string[], read: (f: string) => string, notMigrations?: string[] }} input
 *   changed: `git diff --name-status <to> <from>` over the migration roots.
 */
export function planRollback(input) {
  if (!RELEASE_TAG.test(input.to))
    return refuse(`${input.to} is not a release tag (ask-vX.Y.Z)`);
  const skip = input.notMigrations ?? [];
  const migrations = input.changed.filter(
    (c) =>
      c.file.endsWith(".sql") &&
      !isUndoFile(c.file) &&
      !skip.some((p) => c.file.startsWith(p)),
  );
  const steps = [];
  const missing = [];
  // Newest first: files sort by their number prefix, so reverse the sorted list.
  for (const m of [...migrations].sort((a, b) =>
    b.file.localeCompare(a.file),
  )) {
    if (m.status.startsWith("D")) continue; // removed since the tag: nothing to reverse
    const undo = undoScriptFor(m.file, input.undoFiles, input.read);
    if (!undo) missing.push(m.file);
    else
      steps.push({
        migration: m.file,
        undo,
        changed: !m.status.startsWith("A"),
      });
  }
  if (missing.length)
    return refuse(
      `${missing.join(", ")} came in after ${input.to} and has no undo script, so it cannot be reversed`,
    );
  const modified = steps.filter((s) => s.changed).map((s) => s.migration);
  const line = steps.length
    ? `Rollback plan: ready. Redeploy ${input.to}, then run ${steps.length} undo script(s) newest first: ${steps.map((s) => s.undo).join(", ")}.${modified.length ? ` Check by hand: ${modified.join(", ")} changed rather than added, so its undo may remove more than the change.` : ""}`
    : `Rollback plan: ready. Redeploy ${input.to}; no migration came in after it, so no undo script is needed.`;
  return { ok: true, line, steps };

  function refuse(why) {
    return {
      ok: false,
      line: `Rollback plan: refused. ${why}. Write the undo script, or roll forward with a fix instead.`,
      steps: [],
    };
  }
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

/** The newest release tag that is an ancestor of `from` and is not `from` itself. */
export function previousTag(tags, current) {
  const parse = (t) => RELEASE_TAG.exec(t)?.slice(1).map(Number);
  const valid = tags.filter((t) => RELEASE_TAG.test(t) && t !== current);
  const cur = current && parse(current);
  const older = cur ? valid.filter((t) => cmp(parse(t), cur) < 0) : valid;
  return older.sort((a, b) => cmp(parse(b), parse(a)))[0] ?? null;
}

function cmp(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = path.resolve(import.meta.dirname, "../..");
  const from = get("--from") ?? "HEAD";
  let to = get("--to");
  if (!to) {
    const tags = git(root, ["tag", "--list", "ask-v*", "--merged", from])
      .split("\n")
      .filter(Boolean);
    const current = git(root, ["tag", "--points-at", from])
      .split("\n")
      .find((t) => RELEASE_TAG.test(t));
    to = previousTag(tags, current) ?? "";
  }
  if (!RELEASE_TAG.test(to)) {
    process.stdout.write(
      "Rollback plan: refused. No previous release tag (ask-vX.Y.Z) was found or given.\n",
    );
    process.exitCode = 1;
    return;
  }
  const changed = git(root, [
    "diff",
    "--name-status",
    "--no-renames",
    to,
    from,
    "--",
    ...MIGRATION_ROOTS,
  ])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [status, file] = l.split("\t");
      return { status, file };
    });
  const undoFiles = listSqlFiles(root).filter(isUndoFile);
  const result = planRollback({
    to,
    from,
    changed,
    undoFiles,
    read: (f) => readFileSync(path.join(root, f), "utf8"),
    notMigrations: Object.keys(loadBaseline(root).notMigrations ?? {}),
  });
  process.stdout.write(`${result.line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${result.line}\n`);
  if (process.env.GITHUB_OUTPUT && result.ok)
    appendFileSync(process.env.GITHUB_OUTPUT, `to_tag=${to}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
