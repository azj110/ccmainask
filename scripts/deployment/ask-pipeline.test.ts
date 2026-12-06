// Tests for the ccmainask release pipeline gates (Action MCP US-0.7, US-0.8). Each gate is shown
// failing on a planted bad change and passing on a clean one. No AWS, no network.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GATES,
  compareKnown,
  crlfFiles,
  resultLine,
  runGates,
} from "./ask-gates.mjs";
import {
  STACKS,
  assertDeployTarget,
  describePlan,
  planDeploy,
} from "./ask-deploy.mjs";
import { planRollback, previousTag } from "./ask-rollback-plan.mjs";
import { smokeTest } from "./ask-smoke.mjs";
import {
  checkMigrationUndo,
  contentHash,
  loadBaseline,
} from "./migration-undo-gate.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const temps: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), "ask-pipeline-"));
  temps.push(d);
  return d;
};
const put = (root: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("migration-without-undo gate", () => {
  it("passes on this repo as it stands", () => {
    const r = checkMigrationUndo({ root: repo, baseline: loadBaseline(repo) });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.line).toMatch(/^Migration undo scripts: passed\./);
  });

  it("passes a migration with a sibling undo script", () => {
    const root = tempDir();
    put(root, "data/x/01-a.sql", "CREATE TABLE x.a (id INT);\n");
    put(root, "data/x/01-a.undo.sql", "DROP TABLE x.a;\n");
    expect(checkMigrationUndo({ root }).ok).toBe(true);
  });

  it("passes a migration named in an undo file in the same folder", () => {
    const root = tempDir();
    put(root, "data/x/01-a.sql", "CREATE TABLE x.a (id INT);\n");
    put(root, "data/x/99-undo.sql", "-- undoes: 01-a.sql\nDROP TABLE x.a;\n");
    expect(checkMigrationUndo({ root }).ok).toBe(true);
  });

  it("GIVEN a planted migration with no undo WHEN the gate runs THEN it fails and names the file", () => {
    const root = tempDir();
    put(root, "data/x/01-a.sql", "CREATE TABLE x.a (id INT);\n");
    put(root, "data/x/01-a.undo.sql", "DROP TABLE x.a;\n");
    put(root, "data/x/02-b.sql", "CREATE TABLE x.b (id INT);\n");
    const r = checkMigrationUndo({ root });
    expect(r.ok).toBe(false);
    expect(r.line).toMatch(/^Migration undo scripts: failed\./);
    expect(r.line).toContain("data/x/02-b.sql has no undo script");
  });

  it("does not count a mention in another folder, a near-miss name, or an empty undo", () => {
    const root = tempDir();
    put(root, "data/x/01-a.sql", "SELECT 1;\n");
    put(root, "data/y/99-undo.sql", "-- undoes: 01-a.sql\nSELECT 1;\n");
    put(root, "data/x/99-undo.sql", "-- undoes: 01-a.sql.bak\nSELECT 1;\n");
    put(root, "data/z/01-c.sql", "SELECT 1;\n");
    put(root, "data/z/01-c.undo.sql", "-- nothing here\n");
    const r = checkMigrationUndo({ root });
    expect(r.ok).toBe(false);
    expect(r.problems).toContain("data/x/01-a.sql has no undo script");
    expect(r.problems).toContain(
      "data/z/01-c.undo.sql is an undo script with no statement in it",
    );
  });

  it("grandfathers an old file only while it is unchanged", () => {
    const root = tempDir();
    const old = "CREATE TABLE x.old (id INT);\n";
    put(root, "data/x/01-old.sql", old);
    const baseline = { files: { "data/x/01-old.sql": contentHash(old) } };
    expect(checkMigrationUndo({ root, baseline }).ok).toBe(true);
    // The same text with CRLF still matches (a Windows checkout).
    put(root, "data/x/01-old.sql", old.replace(/\n/g, "\r\n"));
    expect(checkMigrationUndo({ root, baseline }).ok).toBe(true);
    put(root, "data/x/01-old.sql", `${old}ALTER TABLE x.old ADD c INT;\n`);
    const r = checkMigrationUndo({ root, baseline });
    expect(r.ok).toBe(false);
    expect(r.line).toContain("changed since the undo rule began");
  });

  it("skips the folders listed as not migrations", () => {
    const root = tempDir();
    put(root, "data/x/frag/a.sql", "SELECT 1;\n");
    expect(
      checkMigrationUndo({
        root,
        baseline: { notMigrations: { "data/x/frag/": "fragments" } },
      }).ok,
    ).toBe(true);
  });

  it("fails when run as a command on a planted bad tree, passes on a clean one", () => {
    const root = tempDir();
    put(root, "data/x/01-a.sql", "SELECT 1;\n");
    const cli = path.join(repo, "scripts/deployment/migration-undo-gate.mjs");
    const bad = spawnSync(process.execPath, [cli, "--root", root], {
      encoding: "utf8",
    });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("failed");
    put(root, "data/x/01-a.undo.sql", "SELECT 1;\n");
    const good = spawnSync(process.execPath, [cli, "--root", root], {
      encoding: "utf8",
    });
    expect(good.status).toBe(0);
    expect(good.stdout).toContain("passed");
  });
});

describe("rollback plan", () => {
  const undoFiles = ["data/x/02-b.undo.sql", "data/x/03-c.undo.sql"];
  const read = () => "SELECT 1;\n";

  it("GIVEN two migrations since the tag WHEN planned THEN their undo scripts run newest first", () => {
    const r = planRollback({
      to: "ask-v1.2.0",
      from: "HEAD",
      changed: [
        { status: "A", file: "data/x/02-b.sql" },
        { status: "A", file: "data/x/03-c.sql" },
        { status: "A", file: "data/x/02-b.undo.sql" },
      ],
      undoFiles,
      read,
    });
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.undo)).toEqual([
      "data/x/03-c.undo.sql",
      "data/x/02-b.undo.sql",
    ]);
    expect(r.line).toMatch(/^Rollback plan: ready\. Redeploy ask-v1\.2\.0/);
  });

  it("refuses when a migration since the tag has no undo script (planted)", () => {
    const r = planRollback({
      to: "ask-v1.2.0",
      from: "HEAD",
      changed: [{ status: "A", file: "data/x/04-d.sql" }],
      undoFiles,
      read,
    });
    expect(r.ok).toBe(false);
    expect(r.line).toContain("data/x/04-d.sql came in after ask-v1.2.0");
  });

  it("needs no undo when nothing changed, and warns about a changed (not added) migration", () => {
    expect(
      planRollback({
        to: "ask-v1.0.0",
        from: "HEAD",
        changed: [],
        undoFiles,
        read,
      }).line,
    ).toContain("no undo script is needed");
    const r = planRollback({
      to: "ask-v1.0.0",
      from: "HEAD",
      changed: [{ status: "M", file: "data/x/02-b.sql" }],
      undoFiles,
      read,
    });
    expect(r.line).toContain("Check by hand: data/x/02-b.sql");
  });

  it("refuses a target that is not a release tag", () => {
    expect(
      planRollback({ to: "main", from: "HEAD", changed: [], undoFiles, read })
        .ok,
    ).toBe(false);
  });

  it("finds the previous release tag by version, not by name order", () => {
    const tags = ["ask-v1.9.0", "ask-v1.10.0", "ask-v1.10.1", "other"];
    expect(previousTag(tags, "ask-v1.10.1")).toBe("ask-v1.10.0");
    expect(previousTag(tags, "ask-v1.10.0")).toBe("ask-v1.9.0");
    expect(previousTag(tags, "ask-v1.9.0")).toBeNull();
  });
});

describe("deploy plan and target guard", () => {
  const env = {
    ASK_AWS_ACCOUNT: "123456789012",
    ASK_REDSHIFT_CLUSTER: "care-cluster",
    ASK_REDSHIFT_DATABASE: "care",
    ASK_UAT_ARTIFACT_BUCKET: "ask-uat-artifacts",
    ASK_UAT_ADMISSION_VERSION: "3",
    ASK_PROD_ARTIFACT_BUCKET: "ask-prod-artifacts",
    ASK_PROD_ADMISSION_VERSION: "1",
  };
  const base = {
    zip: "/tmp/out/aster-rest-uat-abc1234.zip",
    zipSha256: "a".repeat(64),
    sha: "b".repeat(40),
    env,
  };

  it("plans UAT as synth + CloudFormation deploy of aster-own-uat-ask, with no bootstrap", () => {
    const plan = planDeploy({ ...base, stage: "uat" });
    expect(plan.stackName).toBe("aster-own-uat-ask");
    const text = describePlan(plan);
    expect(text).toContain("cdk synth --app npx tsx src/own-uat-app.ts");
    expect(text).toContain("-c suffix=ask");
    expect(text).toContain(
      "aws cloudformation deploy --stack-name aster-own-uat-ask",
    );
    const commands = plan.steps.map((s) => s.argv.join(" ")).join("\n");
    expect(commands).not.toMatch(/cdk deploy|bootstrap|destroy/);
    expect(plan.artifactKey).toBe(
      `releases/${"b".repeat(40)}/${"a".repeat(64)}.zip`,
    );
  });

  it("plans production on aster-ask-prod from its own app", () => {
    const text = describePlan(planDeploy({ ...base, stage: "prod" }));
    expect(text).toContain("src/ask-prod-app.ts");
    expect(text).toContain("--stack-name aster-ask-prod");
    expect(text).toContain("s3://ask-prod-artifacts/");
    expect(text).not.toContain("suffix=");
  });

  it("refuses aster-own-uat-ayush and any stack that is not ccmainask's", () => {
    expect(() => assertDeployTarget("aster-own-uat-ayush")).toThrow(
      /must never touch it/,
    );
    expect(() => assertDeployTarget("aster-command-center-prod")).toThrow(
      /not a ccmainask stack/,
    );
    expect(assertDeployTarget("aster-own-uat-ask")).toMatch(/passed/);
  });

  it("GIVEN a planted change that points UAT at aster-own-uat-ayush WHEN planned THEN it is refused", () => {
    const saved = STACKS.uat.name;
    try {
      STACKS.uat.name = "aster-own-uat-ayush";
      expect(() => planDeploy({ ...base, stage: "uat" })).toThrow(/refused/);
    } finally {
      STACKS.uat.name = saved;
    }
    expect(planDeploy({ ...base, stage: "uat" }).stackName).toBe(
      "aster-own-uat-ask",
    );
  });

  it("passes the CloudFormation service role when one is set", () => {
    const text = describePlan(
      planDeploy({
        ...base,
        stage: "prod",
        env: {
          ...env,
          ASK_PROD_CFN_ROLE_ARN: "arn:aws:iam::123456789012:role/ask-prod-cfn",
        },
      }),
    );
    expect(text).toContain(
      "--role-arn arn:aws:iam::123456789012:role/ask-prod-cfn",
    );
    expect(() =>
      planDeploy({
        ...base,
        stage: "prod",
        env: { ...env, ASK_PROD_CFN_ROLE_ARN: "x; rm -rf /" },
      }),
    ).toThrow(/CFN_ROLE_ARN/);
  });

  it("refuses missing or malformed settings", () => {
    const noAccount: Record<string, string> = { ...env };
    delete noAccount.ASK_AWS_ACCOUNT;
    expect(() => planDeploy({ ...base, stage: "uat", env: noAccount })).toThrow(
      /ASK_AWS_ACCOUNT/,
    );
    expect(() => planDeploy({ ...base, stage: "uat", sha: "abc" })).toThrow(
      /--sha/,
    );
    expect(() => planDeploy({ ...base, stage: "staging" })).toThrow(/--stage/);
  });

  it("never executes outside GitHub Actions", () => {
    const r = spawnSync(
      process.execPath,
      [
        path.join(repo, "scripts/deployment/ask-deploy.mjs"),
        "--stage",
        "uat",
        "--zip",
        base.zip,
        "--zip-sha256",
        base.zipSha256,
        "--sha",
        base.sha,
        "--execute",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          ...env,
          GITHUB_ACTIONS: "",
          GITHUB_STEP_SUMMARY: "",
        },
      },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("never from a laptop");
  });
});

describe("smoke test", () => {
  const release = "c".repeat(64);
  const site = "https://d111.cloudfront.net/uat/";
  const fakeFetch =
    (answers: Record<string, unknown>) => async (url: URL | string) => {
      const body = answers[String(url)];
      return {
        status: body === undefined ? 404 : 200,
        json: async () => body ?? {},
      } as Response;
    };
  const healthy = {
    "https://d111.cloudfront.net/uat/health": { status: "ok" },
    "https://d111.cloudfront.net/uat/version": { releaseId: release },
    "https://d111.cloudfront.net/.well-known/oauth-protected-resource/uat/mcp":
      {
        resource: "https://d111.cloudfront.net/uat/mcp",
      },
  };
  const noWait = { attempts: 2, waitMs: 0, sleep: async () => {} };

  it("passes a healthy site on the expected release", async () => {
    const r = await smokeTest({
      site,
      release,
      fetch: fakeFetch(healthy),
      ...noWait,
    });
    expect(r.ok).toBe(true);
    expect(r.line).toMatch(/^Smoke test: passed\./);
  });

  it("GIVEN the old release still serving WHEN smoke-tested THEN it fails and says why", async () => {
    const r = await smokeTest({
      site,
      release,
      fetch: fakeFetch({
        ...healthy,
        "https://d111.cloudfront.net/uat/version": {
          releaseId: "d".repeat(64),
        },
      }),
      ...noWait,
    });
    expect(r.ok).toBe(false);
    expect(r.line).toContain("not running the release that was just deployed");
    expect(r.line).toContain("passed first: health");
  });

  it("fails when the connector does not answer, or the address is not https", async () => {
    const noConnector: Record<string, unknown> = { ...healthy };
    delete noConnector[Object.keys(healthy)[2]];
    expect(
      (
        await smokeTest({
          site,
          release,
          fetch: fakeFetch(noConnector),
          ...noWait,
        })
      ).line,
    ).toContain("connector");
    expect(
      (await smokeTest({ site: "http://x/uat/", release, ...noWait })).ok,
    ).toBe(false);
  });

  it("retries while the new version settles", async () => {
    let calls = 0;
    const flaky = async (url: URL | string) => {
      calls += 1;
      if (calls === 1) throw new Error("connection reset");
      return fakeFetch(healthy)(url);
    };
    const r = await smokeTest({ site, release, fetch: flaky, ...noWait });
    expect(r.ok).toBe(true);
  });
});

describe("release gate runner", () => {
  type Lint = {
    filePath: string;
    messages: { severity: number; ruleId: string; message: string }[];
  }[];
  // A stand-in for the tools: writes the JSON reports the lint and unit gates read.
  const fakeExec =
    (
      opts: {
        status?: (argv: string[]) => number;
        lint?: Lint;
        failed?: { file: string; name: string }[];
      } = {},
    ) =>
    (argv: string[]) => {
      const o = argv.indexOf("-o");
      if (argv.some((a) => a.includes("eslint")) && o >= 0)
        writeFileSync(argv[o + 1], JSON.stringify(opts.lint ?? []));
      const out = argv.find((a) => a.startsWith("--outputFile.json="));
      if (out)
        writeFileSync(
          out.slice("--outputFile.json=".length),
          JSON.stringify({
            testResults: (opts.failed ?? []).map((f) => ({
              name: path.join(repo, f.file),
              status: "failed",
              assertionResults: [{ status: "failed", fullName: f.name }],
            })),
          }),
        );
      return opts.status?.(argv) ?? 0;
    };
  const ctx = (exec: (argv: string[]) => number, changed: string[] = []) => ({
    root: repo,
    outDir: tempDir(),
    changed,
    exec,
    known: { lint: [], tests: [] },
  });
  const noScope = GATES.map((g) =>
    g.id === "scope" ? { ...g, present: () => false } : g,
  );

  it("passes when every gate passes, and never counts a missing suite as passed", () => {
    const lines: string[] = [];
    const r = runGates(noScope, {
      ...ctx(fakeExec(), ["a.ts"]),
      write: (l: string) => lines.push(l),
    });
    expect(r.ok).toBe(true);
    expect(lines).toContain(
      "Scope tests: not built yet (npm run test:action-mcp arrives with lane am-factory); not counted as passed.",
    );
    expect(r.summary).toMatch(
      /passed\. \d+ of \d+ gates passed, 1 not built yet \(scope\)/,
    );
    for (const l of lines) expect(l).toMatch(/^[A-Z][^:]+: /);
  });

  it("GIVEN a planted lint failure WHEN the gates run THEN the run fails, names lint, and still runs the rest", () => {
    const seen: string[] = [];
    const r = runGates(
      noScope,
      ctx(
        (argv) => {
          seen.push(argv.join(" "));
          return fakeExec({
            status: (a) => (a.some((x) => x.includes("eslint")) ? 1 : 0),
            lint: [
              {
                filePath: path.join(repo, "apps/api/src/new.ts"),
                messages: [
                  {
                    severity: 2,
                    ruleId: "no-unused-vars",
                    message: "'x' is unused.",
                  },
                ],
              },
            ],
          })(argv);
        },
        ["a.ts"],
      ),
    );
    expect(r.results.find((x) => x.id === "lint")?.line).toContain(
      "apps/api/src/new.ts | no-unused-vars | 'x' is unused.",
    );
    expect(r.ok).toBe(false);
    expect(r.results.find((x) => x.id === "lint")?.line).toMatch(
      /^Lint: failed\./,
    );
    expect(r.summary).toContain("(lint)");
    expect(r.summary).toContain("nothing is deployed");
    expect(seen.some((s) => s.includes("migration-undo-gate"))).toBe(true);
  });

  it("lets known pre-existing failures through but blocks a planted new test failure", () => {
    const unit = GATES.find((g) => g.id === "unit")!;
    const old = { file: "scripts/old.test.ts", name: "old breaks" };
    const known = { lint: [], tests: ["scripts/old.test.ts > old breaks"] };
    const pass = runGates([unit], {
      ...ctx(fakeExec({ status: () => 1, failed: [old] })),
      known,
    });
    expect(pass.ok).toBe(true);
    expect(pass.results[0].line).toContain("1 known pre-existing still there");
    const fail = runGates([unit], {
      ...ctx(
        fakeExec({
          status: () => 1,
          failed: [
            old,
            { file: "apps/api/test/new.test.ts", name: "scope leaks" },
          ],
        }),
      ),
      known,
    });
    expect(fail.ok).toBe(false);
    expect(fail.results[0].line).toContain(
      "apps/api/test/new.test.ts > scope leaks",
    );
    // A crash that writes no report is a failure, never a pass.
    const crash = runGates([unit], { ...ctx(() => 1), known });
    expect(crash.ok).toBe(false);
    expect(crash.results[0].line).toContain("did not produce its report");
  });

  it("says when a known failure is fixed, so the list can shrink", () => {
    const r = compareKnown(
      {
        root: repo,
        changed: [],
        outDir: "",
        known: { lint: ["a | r | m", "b | r | m"] },
      },
      "lint",
      ["a | r | m"],
    );
    expect(r).toEqual({
      ok: true,
      detail:
        "(1 known pre-existing still there, 1 fixed: remove from scripts/deployment/known-failures.json).",
    });
  });

  it("checks formatting of changed files only, and skips it when nothing changed", () => {
    const fmt = GATES.find((g) => g.id === "format")!;
    expect(fmt.argv!(ctx(() => 0, []))).toBeNull();
    const argv = fmt.argv!(ctx(() => 0, ["x.ts", "image.bin", "doc.md"]))!;
    expect(argv).toContain("x.ts");
    expect(argv).toContain("doc.md");
    expect(argv).not.toContain("image.bin");
    expect(resultLine(fmt, "nothing-to-check")).toBe(
      "Formatting: passed. No changed file to check.",
    );
  });

  it("really fails a badly formatted planted file and passes a clean one (prettier)", () => {
    const fmt = GATES.find((g) => g.id === "format")!;
    const dir = tempDir();
    const exec = (argv: string[]) =>
      spawnSync(argv[0], argv.slice(1), { cwd: repo, stdio: "ignore" })
        .status ?? 1;
    put(dir, "bad.ts", "const   a={b:1}\n");
    put(dir, "good.ts", "const a = { b: 1 };\n");
    expect(runGates([fmt], ctx(exec, [path.join(dir, "bad.ts")])).ok).toBe(
      false,
    );
    expect(runGates([fmt], ctx(exec, [path.join(dir, "good.ts")])).ok).toBe(
      true,
    );
  });

  it("fails a planted CRLF file and passes LF; .cmd files may keep CRLF", () => {
    const dir = tempDir();
    put(dir, "crlf.ts", "const a = 1;\r\n");
    put(dir, "lf.ts", "const a = 1;\n");
    put(dir, "run.cmd", "echo hi\r\n");
    expect(crlfFiles(dir, ["crlf.ts", "lf.ts", "run.cmd"])).toEqual([
      "crlf.ts",
    ]);
    const le = GATES.find((g) => g.id === "line-endings")!;
    const bad = runGates([le], { ...ctx(() => 0, ["crlf.ts"]), root: dir });
    expect(bad.ok).toBe(false);
    expect(bad.results[0].line).toContain("crlf.ts");
    expect(runGates([le], { ...ctx(() => 0, ["lf.ts"]), root: dir }).ok).toBe(
      true,
    );
  });

  it("runs the scope suite once lane am-factory adds it", () => {
    const scope = GATES.find((g) => g.id === "scope")!;
    const seen: string[][] = [];
    const r = runGates(
      [{ ...scope, present: () => true }],
      ctx((a) => (seen.push(a), 0)),
    );
    expect(seen[0]).toEqual(["npm", "run", "test:action-mcp"]);
    expect(r.results[0].line).toMatch(/^Scope tests: passed\./);
  });
});

describe("release workflows", () => {
  const release = readFileSync(
    path.join(repo, ".github/workflows/ask-release.yml"),
    "utf8",
  );
  const rollback = readFileSync(
    path.join(repo, ".github/workflows/ask-rollback.yml"),
    "utf8",
  );

  it("deploys UAT on a merge and production only on a tag, behind the ask-prod approval", () => {
    expect(release).toMatch(/branches: \["feature\/ask-poc", "lane\/\*\*"\]/);
    expect(release).toMatch(/tags: \["ask-v\*"\]/);
    expect(release).toMatch(
      /uat:[\s\S]*if: vars\.ASK_DEPLOY_ENABLED == 'true' && github\.event_name == 'push' && github\.ref == 'refs\/heads\/feature\/ask-poc'/,
    );
    // Integrator: both deploy jobs stay off until the owner sets ASK_DEPLOY_ENABLED=true.
    expect(
      release.match(/if: vars\.ASK_DEPLOY_ENABLED == 'true' && /g)?.length,
    ).toBe(2);
    expect(release).toMatch(
      /prod:[\s\S]*startsWith\(github\.ref, 'refs\/tags\/ask-v'\)[\s\S]*environment: ask-prod/,
    );
    expect(release).toMatch(/build:\n[\s\S]*?needs: gates/);
    expect(rollback).toMatch(/environment: ask-prod/);
  });

  it("uses OIDC roles, smoke-tests every deploy, and never bootstraps, cdk-deploys or names the other UAT", () => {
    for (const wf of [release, rollback]) {
      expect(wf).toContain("id-token: write");
      expect(wf).toContain("role-to-assume: ${{ vars.ASK_");
      expect(wf).not.toMatch(/cdk (deploy|bootstrap|destroy)\b(?! is)/);
      expect(wf).not.toContain("aws-access-key-id");
      expect(wf).not.toContain("secrets.");
      expect(wf).not.toMatch(/ayush\b(?! \(scripts)/);
      expect(wf.match(/ask-smoke\.mjs/g)?.length).toBe(
        wf.match(/ask-deploy\.mjs[^\n]*--execute/g)?.length,
      );
      expect(wf).not.toMatch(/\r\n/);
    }
  });
});
