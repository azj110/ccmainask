import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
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
const TEXT_EXTENSIONS = new Set([
  "",
  ".css",
  ".csv",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yml",
  ".yaml",
]);

export const SECRET_RULES = [
  {
    ruleId: "private-key-block",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    ruleId: "aws-access-key-like",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    ruleId: "credential-assignment-like",
    pattern:
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|secret)\b\s*[:=]\s*["'][^"'\r\n]{8,}["']/gi,
  },
];

function shouldSkipPath(path) {
  return path
    .split(/[\\/]+/u)
    .some((segment) => SKIP_SEGMENTS.has(segment.toLowerCase()));
}

function collectFiles(path, out) {
  const resolvedPath = resolve(path);
  if (shouldSkipPath(resolvedPath)) {
    return;
  }

  const stats = statSync(resolvedPath);
  if (stats.isDirectory()) {
    for (const entry of readdirSync(resolvedPath)) {
      collectFiles(join(resolvedPath, entry), out);
    }
    return;
  }

  if (TEXT_EXTENSIONS.has(extname(resolvedPath).toLowerCase())) {
    out.push(resolvedPath);
  }
}

function lineNumberAt(content, index) {
  return content.slice(0, index).split(/\r?\n/).length;
}

export function scanPaths(paths) {
  const files = [];
  for (const path of paths) {
    collectFiles(path, files);
  }

  const findings = [];
  for (const filePath of [...new Set(files)].sort()) {
    const content = readFileSync(filePath, "utf8");
    for (const rule of SECRET_RULES) {
      rule.pattern.lastIndex = 0;
      const match = rule.pattern.exec(content);
      if (!match) {
        continue;
      }

      findings.push({
        filePath,
        line: lineNumberAt(content, match.index),
        ruleId: rule.ruleId,
      });
    }
  }

  return findings;
}

export function scanWorkspace() {
  return scanPaths([REPO_ROOT]);
}
