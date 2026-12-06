#!/usr/bin/env node
/**
 * The ccmainask release gates (Action MCP, US-0.7). One runner for every change, the UAT deploy and
 * the production release. Each gate prints one plain-language line; on GitHub the lines also go to
 * the run page (GITHUB_STEP_SUMMARY). Any failed gate fails the run, which blocks the deploy.
 *
 *   node scripts/deployment/ask-gates.mjs [--base <git ref>] [--only id,id] [--list]
 *
 * --base is what "changed files" are measured against (default: the merge base with
 * origin/feature/ask-poc, else HEAD~1). A gate whose test suite does not exist yet reports
 * "not built yet": that is never counted as passed, and it does not fail the run.
 * No AWS, no network beyond what the test suites already do.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bin = {
  eslint: "node_modules/eslint/bin/eslint.js",
  tsc: "node_modules/typescript/bin/tsc",
  vitest: "node_modules/vitest/vitest.mjs",
  prettier: "node_modules/prettier/bin/prettier.cjs",
  cdk: "node_modules/aws-cdk/bin/cdk",
};
const node = (rel, ...args) => [process.execPath, rel, ...args];
const DUMMY_SHA = "0".repeat(64);
/** Placeholder context: synth proves the template builds; it is never deployed. */
const synthContext = [
  "-c",
  "account=111111111111",
  "-c",
  "artifactBucket=ask-synth-check",
  "-c",
  "artifactKey=releases/synth-check.zip",
  "-c",
  `artifactSha256=${DUMMY_SHA}`,
  "-c",
  "admissionVersion=1",
  "-c",
  "connectorCluster=synth-check",
  "-c",
  "connectorDatabase=synth_check",
];

/** Files prettier and the line-ending check look at. */
export const TEXT_FILE = /\.(c?m?[jt]sx?|json|ya?ml|md|css|html|sql|sh)$/i;

/**
 * @typedef {{ id: string, label: string, pass: string, fail: string,
 *   argv?: (ctx: GateContext) => string[] | null, cwd?: string,
 *   check?: (ctx: GateContext) => { ok: boolean, detail?: string },
 *   interpret?: (ctx: GateContext, status: number) => { ok: boolean, detail?: string },
 *   present?: (ctx: GateContext) => boolean, absent?: string }} Gate
 * @typedef {{ root: string, changed: string[], outDir: string, known?: Record<string, string[]> }} GateContext
 */

/** @type {Gate[]} */
export const GATES = [
  {
    id: "lint",
    label: "Lint",
    argv: (ctx) =>
      node(
        bin.eslint,
        ".",
        "-f",
        "json",
        "-o",
        path.join(ctx.outDir, "eslint.json"),
      ),
    interpret: (ctx) =>
      compareKnown(
        ctx,
        "lint",
        lintProblems(ctx.root, path.join(ctx.outDir, "eslint.json")),
      ),
    pass: "no new problems the linter knows about.",
    fail: "the linter found new problems:",
  },
  {
    id: "typecheck",
    label: "Type check",
    argv: () => node(bin.tsc, "-b"),
    pass: "the code's types are consistent.",
    fail: "the code has type errors; the log names each file and line.",
  },
  {
    id: "unit",
    label: "Unit and contract tests",
    argv: (ctx) =>
      node(
        bin.vitest,
        "run",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${path.join(ctx.outDir, "vitest.json")}`,
      ),
    interpret: (ctx) =>
      compareKnown(
        ctx,
        "tests",
        failedTests(ctx.root, path.join(ctx.outDir, "vitest.json")),
      ),
    pass: "every unit and contract test passed, apart from the known pre-existing failures.",
    fail: "new unit or contract test failures:",
  },
  {
    id: "tool-size",
    label: "Tool definitions size",
    argv: () => node(bin.vitest, "run", "apps/api/test/talk-connector.test.ts"),
    pass: "the connector's tools still fit the size budget, and its tests pass.",
    fail: "the connector's tool definitions grew past the budget or its tests failed.",
  },
  {
    id: "scope",
    label: "Scope tests",
    present: (ctx) => hasScript(ctx.root, "test:action-mcp"),
    argv: () => ["npm", "run", "test:action-mcp"],
    pass: "every Action MCP test, including unit scope, passed on synthetic data.",
    fail: "an Action MCP or scope test failed: someone may see a unit they should not.",
    absent:
      "not built yet (npm run test:action-mcp arrives with lane am-factory); not counted as passed.",
  },
  {
    id: "infra",
    label: "Infrastructure tests",
    argv: () => ["npm", "run", "test:infra"],
    pass: "the UAT and production stack checks passed.",
    fail: "a stack check failed; the stacks may not deploy as intended.",
  },
  {
    id: "synth-uat",
    label: "UAT template",
    cwd: "infra/cdk",
    argv: (ctx) =>
      node(
        path.join(ctx.root, bin.cdk),
        "synth",
        "--app",
        "npx tsx src/own-uat-app.ts",
        "-o",
        path.join(ctx.outDir, "uat"),
        "-q",
        "-c",
        "suffix=ask",
        ...synthContext,
      ),
    pass: "the UAT stack (aster-own-uat-ask) builds.",
    fail: "the UAT stack does not build; it cannot be deployed.",
  },
  {
    id: "synth-prod",
    label: "Production template",
    cwd: "infra/cdk",
    argv: (ctx) =>
      node(
        path.join(ctx.root, bin.cdk),
        "synth",
        "--app",
        "npx tsx src/ask-prod-app.ts",
        "-o",
        path.join(ctx.outDir, "prod"),
        "-q",
        ...synthContext,
      ),
    pass: "the production stack (aster-ask-prod) builds.",
    fail: "the production stack does not build; it cannot be deployed.",
  },
  {
    id: "migrations",
    label: "Migration undo scripts",
    argv: () => node("scripts/deployment/migration-undo-gate.mjs"),
    pass: "every new SQL migration has its undo script.",
    fail: "a SQL migration has no undo script, so it could not be rolled back.",
  },
  {
    id: "format",
    label: "Formatting",
    argv: (ctx) => {
      const files = ctx.changed.filter((f) => TEXT_FILE.test(f));
      return files.length
        ? node(bin.prettier, "--check", "--ignore-unknown", ...files)
        : null;
    },
    pass: "every changed file is formatted.",
    fail: "a changed file is not formatted; run prettier --write on the files named.",
  },
  {
    id: "line-endings",
    label: "Line endings",
    check: (ctx) => {
      const bad = crlfFiles(ctx.root, ctx.changed);
      return bad.length ? { ok: false, detail: bad.join(", ") } : { ok: true };
    },
    pass: "every changed text file uses LF line endings.",
    fail: "these changed files have Windows (CRLF) line endings:",
  },
];

/** Pre-existing failures on feature/ask-poc, so the gates can block new ones from day one. */
export const KNOWN_FAILURES_FILE = "scripts/deployment/known-failures.json";

export function loadKnown(root) {
  try {
    return JSON.parse(
      readFileSync(path.join(root, KNOWN_FAILURES_FILE), "utf8"),
    );
  } catch {
    return {};
  }
}

/** ESLint JSON report → "file | rule | message" keys (no line numbers, which move). */
export function lintProblems(root, reportFile) {
  if (!existsSync(reportFile)) return null;
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  return report.flatMap((f) =>
    f.messages
      .filter((m) => m.severity === 2)
      .map(
        (m) =>
          `${path.relative(root, f.filePath).split(path.sep).join("/")} | ${m.ruleId ?? "parse"} | ${m.message}`,
      ),
  );
}

/** Vitest JSON report → "file > full test name" keys for failed tests (a file that fails to load counts too). */
export function failedTests(root, reportFile) {
  if (!existsSync(reportFile)) return null;
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  return report.testResults.flatMap((file) => {
    const rel = path.relative(root, file.name).split(path.sep).join("/");
    const failed = file.assertionResults
      .filter((a) => a.status === "failed")
      .map((a) => `${rel} > ${a.fullName}`);
    return failed.length || file.status !== "failed"
      ? failed
      : [`${rel} > (file failed to run)`];
  });
}

/**
 * New = found and not on the known list. A missing report (the tool crashed) is a failure.
 * Known entries that no longer fail are reported so someone can drop them from the list.
 */
export function compareKnown(ctx, kind, found) {
  if (found === null)
    return {
      ok: false,
      detail: "the tool did not produce its report; see the log.",
    };
  const known = new Set((ctx.known ?? loadKnown(ctx.root))[kind] ?? []);
  const fresh = [...new Set(found.filter((k) => !known.has(k)))];
  const seen = new Set(found);
  const fixed = [...known].filter((k) => !seen.has(k));
  const knownNote = known.size
    ? ` (${known.size - fixed.length} known pre-existing still there${fixed.length ? `, ${fixed.length} fixed: remove from ${KNOWN_FAILURES_FILE}` : ""})`
    : "";
  return fresh.length
    ? {
        ok: false,
        detail: `${fresh.slice(0, 10).join("; ")}${fresh.length > 10 ? `; and ${fresh.length - 10} more` : ""}${knownNote}.`,
      }
    : { ok: true, detail: knownNote ? `${knownNote.trim()}.` : undefined };
}

function hasScript(root, name) {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8"),
    );
    return typeof pkg.scripts?.[name] === "string";
  } catch {
    return false;
  }
}

/** Changed text files (except .bat/.cmd, which .gitattributes keeps CRLF) that contain CRLF. */
export function crlfFiles(
  root,
  files,
  read = (f) => readFileSync(path.join(root, f)),
) {
  return files.filter((f) => {
    if (!TEXT_FILE.test(f) || /\.(bat|cmd)$/i.test(f)) return false;
    try {
      return read(f).includes("\r\n");
    } catch {
      return false;
    }
  });
}

/** One plain-language line for a gate's outcome. */
export function resultLine(gate, outcome, detail) {
  if (outcome === "passed")
    return `${gate.label}: passed. ${capital(gate.pass)}${detail ? ` ${detail}` : ""}`;
  if (outcome === "not-built") return `${gate.label}: ${gate.absent}`;
  if (outcome === "nothing-to-check")
    return `${gate.label}: passed. No changed file to check.`;
  return `${gate.label}: failed. ${capital(gate.fail)}${detail ? ` ${detail}` : ""}`;
}

function capital(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Runs the gates in order; a failure does not stop the later ones, so one run names every problem.
 * @param {Gate[]} gates
 * @param {GateContext & { exec: (argv: string[], cwd: string) => number, write?: (line: string) => void }} ctx
 */
export function runGates(gates, ctx) {
  const write = ctx.write ?? (() => {});
  const results = [];
  for (const gate of gates) {
    let outcome;
    let detail;
    if (gate.present && !gate.present(ctx)) outcome = "not-built";
    else if (gate.check) {
      const r = gate.check(ctx);
      outcome = r.ok ? "passed" : "failed";
      detail = r.detail;
    } else {
      const argv = gate.argv?.(ctx);
      if (!argv) outcome = "nothing-to-check";
      else {
        const status = ctx.exec(argv, path.join(ctx.root, gate.cwd ?? "."));
        if (gate.interpret) {
          const r = gate.interpret(ctx, status);
          outcome = r.ok ? "passed" : "failed";
          detail = r.detail;
        } else outcome = status === 0 ? "passed" : "failed";
      }
    }
    const line = resultLine(gate, outcome, detail);
    results.push({ id: gate.id, outcome, line });
    write(line);
  }
  const failed = results.filter((r) => r.outcome === "failed");
  const notBuilt = results.filter((r) => r.outcome === "not-built");
  const summary = failed.length
    ? `Release gates: failed. ${failed.length} of ${results.length} gates failed (${failed.map((r) => r.id).join(", ")}); nothing is deployed until they pass.`
    : `Release gates: passed. ${results.length - notBuilt.length} of ${results.length} gates passed${notBuilt.length ? `, ${notBuilt.length} not built yet (${notBuilt.map((r) => r.id).join(", ")})` : ""}.`;
  write(summary);
  return { ok: failed.length === 0, results, summary };
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Files changed since the merge base with `base`, including uncommitted and untracked ones. */
export function changedFiles(root, base) {
  // A given base that git cannot resolve (e.g. all zeros on a first push) falls back to the defaults.
  const candidates = [
    ...(base && !/^0+$/.test(base) ? [base] : []),
    "origin/feature/ask-poc",
    "feature/ask-poc",
    "HEAD~1",
  ];
  let mergeBase = null;
  for (const ref of candidates) {
    mergeBase = git(root, ["merge-base", ref, "HEAD"]);
    if (mergeBase) break;
  }
  const tracked = mergeBase
    ? git(root, ["diff", "--name-only", "--diff-filter=ACMR", mergeBase])
    : git(root, ["ls-files"]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]);
  return [
    ...new Set(
      [tracked, untracked]
        .filter(Boolean)
        .flatMap((s) => s.split("\n"))
        .filter((f) => f && existsSync(path.join(root, f))),
    ),
  ].sort();
}

function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--list")) {
    for (const g of GATES) process.stdout.write(`${g.id}\t${g.label}\n`);
    return;
  }
  const only = get("--only")?.split(",");
  const root = path.resolve(import.meta.dirname, "../..");
  const outDir = mkdtempSync(path.join(tmpdir(), "ask-gates-"));
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) appendFileSync(summaryFile, "### Release gates\n\n");
  try {
    const result = runGates(
      only ? GATES.filter((g) => only.includes(g.id)) : GATES,
      {
        root,
        outDir,
        changed: changedFiles(root, get("--base")),
        exec: (cmd, cwd) =>
          spawnSync(cmd[0], cmd.slice(1), {
            cwd,
            stdio: "inherit",
            // npm is npm.cmd on Windows, which Node runs only through a shell.
            shell: process.platform === "win32" && cmd[0] === "npm",
          }).status ?? 1,
        write: (line) => {
          process.stdout.write(`\n>> ${line}\n`);
          if (summaryFile) appendFileSync(summaryFile, `- ${line}\n`);
        },
      },
    );
    if (!result.ok) process.exitCode = 1;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
