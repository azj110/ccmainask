import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const policy = JSON.parse(
  readFileSync(
    new URL("./dependency-audit-exception.json", import.meta.url),
    "utf8",
  ),
);
const zero = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };

function report(result) {
  assert(!result.error && !result.signal, "audit process failed");
  assert(
    result.status === 0 || result.status === 1,
    "unexpected audit exit code",
  );
  // Disable npm update notices in the runner; any remaining diagnostic fails closed.
  assert.equal(result.stderr, "", "audit emitted a diagnostic");
  const parsed = JSON.parse(result.stdout);
  assert(
    parsed &&
      parsed.auditReportVersion === 2 &&
      !Object.hasOwn(parsed, "error"),
    "invalid audit report",
  );
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ["auditReportVersion", "metadata", "vulnerabilities"],
    "unknown audit envelope",
  );
  assert(
    parsed.vulnerabilities &&
      typeof parsed.vulnerabilities === "object" &&
      !Array.isArray(parsed.vulnerabilities),
    "invalid vulnerabilities",
  );
  assert(
    parsed.metadata &&
      parsed.metadata.dependencies &&
      typeof parsed.metadata.dependencies === "object" &&
      !Array.isArray(parsed.metadata.dependencies),
    "invalid dependency metadata",
  );
  for (const field of [
    "prod",
    "dev",
    "optional",
    "peer",
    "peerOptional",
    "total",
  ]) {
    assert(
      Number.isSafeInteger(parsed.metadata.dependencies[field]) &&
        parsed.metadata.dependencies[field] >= 0,
      "invalid dependency count",
    );
  }
  const count = Object.keys(parsed.vulnerabilities).length;
  assert.equal(result.status, count ? 1 : 0, "audit exit/findings mismatch");
  const expected = count ? { ...zero, moderate: 2, total: 2 } : zero;
  assert.deepEqual(
    parsed.metadata.vulnerabilities,
    expected,
    "unexpected vulnerability totals",
  );
  return parsed.vulnerabilities;
}

export function evaluateAudit({
  full,
  runtime,
  lockSha256,
  installed,
  now = new Date(),
}) {
  const all = report(full);
  assert.deepEqual(
    report(runtime),
    {},
    "API-runtime findings are never excepted",
  );
  assert.equal(
    lockSha256,
    policy.lockSha256,
    "package-lock changed; review required",
  );
  assert.deepEqual(
    installed,
    policy.installed,
    "installed build-tool versions/paths changed",
  );
  if (Object.keys(all).length === 0)
    return "PASS: full and API-runtime audits have zero findings";
  assert(
    Number.isFinite(now.getTime()) &&
      now.getTime() < Date.parse(policy.expiresAt),
    "EXCEPTION expired or invalid clock",
  );
  assert.deepEqual(
    all,
    policy.vulnerabilities,
    "finding differs from the sole approved exception",
  );
  return `EXCEPTION ${policy.advisory}: CDK build-tool finding remains (2 moderate nodes); expires ${policy.expiresAt}; API-runtime audit: zero findings. NOT vulnerability-free.`;
}

export function runAudits(run = spawnSync, emit = console.log) {
  const results = {};
  for (const [scope, args] of [
    ["full", ["--include=dev", "--include=optional", "--include=peer"]],
    [
      "runtime",
      [
        "--workspace=apps/api",
        "--include-workspace-root=false",
        "--omit=dev",
        "--include=optional",
        "--include=peer",
      ],
    ],
  ]) {
    const command = process.env.npm_execpath ? process.execPath : "npm";
    const prefix = process.env.npm_execpath ? [process.env.npm_execpath] : [];
    const result = run(command, [...prefix, "audit", "--json", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        npm_config_update_notifier: "false",
        npm_config_audit_level: "low",
      },
    });
    emit(
      `=== RAW npm audit ${scope}: exit=${result.status} signal=${result.signal} ===`,
    );
    emit(result.stdout ?? "");
    if (result.stderr) emit(result.stderr);
    if (result.error) emit(String(result.error));
    results[scope] = result;
  }
  return results;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    // Print BOTH raw reports before policy validation, including on failure.
    const audits = runAudits();
    const lockSha256 = createHash("sha256")
      .update(readFileSync(new URL("../../package-lock.json", import.meta.url)))
      .digest("hex");
    const installed = Object.fromEntries(
      Object.keys(policy.installed).map((path) => [
        path,
        JSON.parse(readFileSync(`${root}${path}/package.json`, "utf8")).version,
      ]),
    );
    console.log(evaluateAudit({ ...audits, lockSha256, installed }));
  } catch (error) {
    console.error(`BLOCKED dependency audit: ${error.message}`);
    process.exitCode = 1;
  }
}
