/**
 * The demo leak test, run by the owner before any demo deploy:
 *
 *   CC_DEMO_MODE=1 CC_DEMO_UNITS=... CC_DEMO_CLUSTERS=... CC_DEMO_GROUP_NAME=... \
 *     npx tsx scripts/demo/leak-test.ts --names <real-names.json> --snapshot <snapshot.json> --out <report.json>
 *
 * --names     the real-name list (group, brands, units, unitKeys, cities, doctors, slms). It must sit
 *             outside this repository, so it can never be committed.
 * --snapshot  the cc_demo export (data/cc_demo/README.md says how to make it).
 * --out       where the report goes (the demo stack's synth needs it). It holds check results and
 *             where each finding is, never a name.
 *
 * Exit 0 when all seven checks pass, 1 when any fails, 2 on bad input. This script reads files
 * only; it connects to nothing.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export type CliIo = {
  env: NodeJS.ProcessEnv;
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  log: (line: string) => void;
  repoRoot: string;
};

export class CliInputError extends Error {}

function arg(argv: string[], name: string): string {
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  if (!v || v.startsWith("--"))
    throw new CliInputError(`--${name} <file> is required`);
  return v;
}

/** True when the path is inside the repository (so a file there could be committed). */
export function insideRepo(path: string, repoRoot: string): boolean {
  const rel = relative(resolve(repoRoot), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export async function leakTestCli(argv: string[], io: CliIo): Promise<number> {
  try {
    const namesPath = arg(argv, "names");
    const snapshotPath = arg(argv, "snapshot");
    const outPath = arg(argv, "out");
    if (insideRepo(namesPath, io.repoRoot))
      throw new CliInputError(
        "the real-name list must sit outside the repository, so it can never be committed",
      );
    if (io.env.CC_DEMO_MODE !== "1")
      throw new CliInputError(
        "set CC_DEMO_MODE=1 and the CC_DEMO_* catalogue first",
      );

    const install = await import("../../apps/api/src/demo/install.js");
    const cfg = install.installDemoCatalogue(io.env);
    if (!cfg) throw new CliInputError("the demo catalogue did not install");
    const { demoTalk } = await import("../../apps/api/src/demo/talk.js");
    const { parseRealNames } = await import("../../apps/api/src/demo/leak.js");
    const { leakTestSnapshot } = await import(
      "../../apps/api/src/demo/snapshot.js"
    );

    const names = parseRealNames(io.read(namesPath));
    let snapshot;
    try {
      snapshot = JSON.parse(io.read(snapshotPath));
    } catch {
      throw new CliInputError("the snapshot is not JSON");
    }
    const report = await leakTestSnapshot(snapshot, cfg, demoTalk(cfg), names);
    io.write(outPath, `${JSON.stringify(report, null, 2)}\n`);
    for (const c of report.checks)
      io.log(
        `${c.ok ? "PASS" : "FAIL"} ${c.id}${c.detail ? ` (${c.detail})` : ""}`,
      );
    for (const f of report.findings)
      io.log(`  ${f.check}: ${f.where} [${f.kind}]`);
    io.log(
      report.ok
        ? "leak test passed"
        : "leak test FAILED: the demo cannot deploy",
    );
    return report.ok ? 0 : 1;
  } catch (e) {
    const err = e as Error;
    if (
      err instanceof CliInputError ||
      err.constructor.name === "LeakInputError"
    ) {
      io.log(`leak test: ${err.message}`);
      return 2;
    }
    throw e;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const code = await leakTestCli(process.argv.slice(2), {
    env: process.env,
    read: (p) => readFileSync(p, "utf8"),
    write: (p, t) => writeFileSync(p, t),
    log: (l) => console.log(l),
    repoRoot: fileURLToPath(new URL("../..", import.meta.url)),
  });
  process.exit(code);
}
