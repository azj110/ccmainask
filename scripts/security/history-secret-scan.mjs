#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SECRET_RULES } from "./secret-scan.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export function scanGitHistoryPatchContent(input = {}) {
  const root = input.root ?? REPO_ROOT;
  const patch =
    input.patch ??
    runGitLogPatch(root, input.gitArgs ?? ["log", "-p", "--all", "--no-color"]);
  const findings = [];
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    let match;
    while ((match = rule.pattern.exec(patch)) !== null) {
      if (rule.allowlisted?.(match)) {
        continue;
      }
      findings.push({ ruleId: rule.ruleId });
    }
  }
  const countsByRule = Object.fromEntries(
    [...new Set(findings.map((finding) => finding.ruleId))]
      .sort()
      .map((ruleId) => [
        ruleId,
        findings.filter((finding) => finding.ruleId === ruleId).length,
      ]),
  );
  return {
    schemaVersion: "aster-git-history-secret-scan/v1",
    status: findings.length === 0 ? "passed" : "failed",
    findingCount: findings.length,
    countsByRule,
    sha256: sha256Json({
      findingCount: findings.length,
      countsByRule,
    }),
  };
}

function runGitLogPatch(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error("git history patch scan failed");
  }
  return result.stdout ?? "";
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
  const report = scanGitHistoryPatchContent({ root: process.cwd() });
  process.stdout.write(`${JSON.stringify(report, null, args.json ? 2 : 0)}\n`);
  if (report.findingCount > 0) {
    process.exitCode = 1;
  }
}

function parseArgs(argv) {
  const args = {};
  for (const token of argv) {
    if (token === "--json") {
      args.json = true;
      continue;
    }
    throw new Error(`unexpected argument ${token}`);
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
