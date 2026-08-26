import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const TEXT_EXTENSIONS = new Set([
  "",
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".ts",
  ".tsx",
  ".yml",
  ".yaml",
]);
const SKIP_SEGMENTS = new Set([
  ".git",
  ".npm-cache",
  "coverage",
  "dist",
  "dist-ts",
  "node_modules",
  "playwright-report",
  "test-results",
]);

function runGitCheck(args) {
  try {
    execFileSync("git", args, { cwd: REPO_ROOT, stdio: "inherit" });
  } catch (error) {
    process.exit(error.status ?? 1);
  }
}

function listWorkspaceFiles() {
  const output = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  ).trim();

  if (!output) {
    return [];
  }

  return output
    .split(/\r?\n/)
    .map((relativePath) => join(REPO_ROOT, relativePath))
    .filter((filePath) => {
      if (
        filePath
          .split(/[\\/]+/u)
          .some((segment) => SKIP_SEGMENTS.has(segment.toLowerCase()))
      ) {
        return false;
      }

      return TEXT_EXTENSIONS.has(extname(filePath).toLowerCase());
    });
}

const issues = [];

runGitCheck(["diff", "--check"]);
runGitCheck(["diff", "--check", "--cached"]);

for (const filePath of listWorkspaceFiles()) {
  const stats = getExistingStats(filePath);
  if (!stats) {
    continue;
  }

  if (!stats.isFile()) {
    continue;
  }

  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (/\s$/u.test(line)) {
      issues.push(`${filePath}:${index + 1}: trailing whitespace`);
    }
    if (/^(<<<<<<<|=======|>>>>>>>)/u.test(line)) {
      issues.push(`${filePath}:${index + 1}: unresolved merge marker`);
    }
  }
}

if (issues.length > 0) {
  for (const issue of issues) {
    console.error(issue);
  }

  process.exit(1);
}

console.log(
  "diff checks passed: git diff --check clean and no text-file whitespace issues",
);

function getExistingStats(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    return lstatSync(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}
