/**
 * Prints the evaluator's pass rate per role and compares it with the last release's baseline.
 *
 *   npx tsx tests/action-mcp/evaluator/cli.ts            # scripted client (default)
 *   ACTION_MCP_EVAL_CLIENT=claude npx tsx …/cli.ts       # real Claude: off until the Team plan exists
 *
 * Exits 1 if the pass rate drops below `baseline.json` or a case fails.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { newEvalHost } from "./host-setup.js";
import { CASES } from "./cases.js";
import { clientFromEnv } from "./clients.js";
import { formatReport, runEvaluation } from "./run.js";

const baseline = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./baseline.json", import.meta.url)),
    "utf8",
  ),
) as { passRate: number };

const report = await runEvaluation(
  newEvalHost(),
  CASES,
  clientFromEnv(process.env),
);
console.log(formatReport(report));
console.log(
  `\nBaseline (last release) ${(baseline.passRate * 100).toFixed(1)}%: ${
    report.passRate >= baseline.passRate ? "not dropped" : "DROPPED"
  }`,
);
process.exitCode =
  report.passRate >= baseline.passRate && report.failed === 0 ? 0 : 1;
