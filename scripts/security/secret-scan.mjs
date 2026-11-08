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
    redact() {
      return "<redacted>";
    },
  },
  {
    ruleId: "aws-access-key-like",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    redact() {
      return "<redacted>";
    },
  },
  {
    ruleId: "provider-token-like",
    pattern:
      /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{32,}|gh[pousr]_[A-Za-z0-9_]{32,}|xox[baprs]-[A-Za-z0-9-]{20,}|sk_live_[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{35})\b/g,
    redact() {
      return "<redacted>";
    },
  },
  {
    ruleId: "credential-assignment-like",
    pattern:
      /(^|[^\w.-])([A-Z][A-Z0-9_]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|SECRET[_-]?KEY|PRIVATE[_-]?KEY|PASSWORD|TOKEN|SECRET)[A-Z0-9_]*|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|token|secret)\s*[:=]\s*(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|([A-Za-z0-9_/+=:@-]{12,})(?=$|[\s#\r\n]))/gm,
    allowlisted(match) {
      return isAllowlistedSecretValue(match[3] ?? match[4] ?? match[5] ?? "");
    },
    redact(match) {
      return `${match[2]}=<redacted>`;
    },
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
      let match;
      while ((match = rule.pattern.exec(content)) !== null) {
        if (rule.allowlisted?.(match)) {
          continue;
        }
        findings.push({
          filePath,
          line: lineNumberAt(content, match.index),
          ruleId: rule.ruleId,
          redacted: rule.redact(match),
          index: match.index,
        });
      }
    }
  }

  return findings
    .sort(
      (left, right) =>
        left.filePath.localeCompare(right.filePath) ||
        left.index - right.index ||
        left.ruleId.localeCompare(right.ruleId),
    )
    .map((finding) => {
      delete finding.index;
      return finding;
    });
}

export function scanWorkspace() {
  return scanPaths([REPO_ROOT]);
}

function isAllowlistedSecretValue(value) {
  const normalized = value.trim().toLowerCase();
  return (
    isExplicitPlaceholderSecretValue(normalized) ||
    normalized.startsWith("arn:aws:secretsmanager:") ||
    deterministicFixtureValues.has(normalized)
  );
}

function isExplicitPlaceholderSecretValue(normalized) {
  return (
    normalized === "" ||
    explicitPlaceholderValues.has(normalized) ||
    explicitPlaceholderPatterns.some((pattern) => pattern.test(normalized))
  );
}

const explicitPlaceholderValues = new Set([
  "dummy",
  "dummy-secret",
  "example",
  "example-secret",
  "example-token",
  "fixturepassphrase",
  "placeholder",
  "placeholder-secret",
  "placeholder-test-material",
  "replace-with-your-key",
  "test passphrase",
  "test passphrase only",
  "too-short",
  "wrong passphrase",
  "your-key",
]);

const deterministicFixtureValues = new Set([
  "0123456789abcdef0123456789abcdef",
  // Fake values in apps/api/test: never real credentials.
  "synthetic-password",
  "synthetic-password-1",
  "logged-password",
  "wrong-password",
  "must-not-appear",
  "correct-horse-battery",
]);

const explicitPlaceholderPatterns = [
  /^<[^>\r\n]+>$/,
  /^\$\{[A-Z0-9_]+\}$/,
  /^\{\{[A-Z0-9_]+\}\}$/,
];
