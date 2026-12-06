import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ToolHost } from "../host.js";
import { referenceTools } from "../reference-tools.js";
import { CASES } from "./cases.js";
import { claudeClient, clientFromEnv, scriptedClient } from "./clients.js";
import { newEvalHost } from "./host-setup.js";
import { formatReport, runEvaluation } from "./run.js";

const baseline = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./baseline.json", import.meta.url)),
    "utf8",
  ),
) as { passRate: number };

describe("Action MCP evaluator", () => {
  it("has about 40 cases across every role, with unique IDs", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    const roles = new Set(CASES.map((c) => c.as));
    expect(roles.size).toBeGreaterThanOrEqual(10);
  });

  it("runs in-process with the scripted client, prints the pass rate and does not drop from the baseline", async () => {
    const report = await runEvaluation(newEvalHost(), CASES, scriptedClient);
    console.log(formatReport(report));
    expect(report.failed, formatReport(report)).toBe(0);
    expect(report.passRate).toBeGreaterThanOrEqual(baseline.passRate);
    expect(report.passed).toBeGreaterThanOrEqual(40);
    expect(report.pending).toBe(
      CASES.filter((c) =>
        c.expect.calls.some((x) => !newEvalHost().has(x.tool)),
      ).length,
    );
  });

  it("catches a wrong answer: a stand-in that flags the wrong specialty lowers the pass rate", async () => {
    const host = new ToolHost();
    for (const tool of referenceTools())
      host.register(
        tool.name === "specialty_compare"
          ? {
              ...tool,
              handler: () => ({
                rows: [
                  {
                    unitKey: "syn-north",
                    specialty: "Cardiology",
                    leaking: true,
                  },
                ],
              }),
            }
          : tool,
      );
    const report = await runEvaluation(host, CASES, scriptedClient);
    expect(report.failed).toBeGreaterThan(0);
    expect(report.passRate).toBeLessThan(baseline.passRate);
    expect(report.results.find((r) => r.id === "ceo-05-leak")?.status).toBe(
      "fail",
    );
  });

  it("catches a scope leak: a stand-in that ignores scope fails the scope check", async () => {
    const host = new ToolHost();
    for (const tool of referenceTools())
      host.register(
        tool.name === "my_units"
          ? {
              ...tool,
              handler: (ctx) => ({
                units: ctx.data.units.map((u) => ({ unitKey: u.unitKey })),
              }),
            }
          : tool,
      );
    const report = await runEvaluation(host, CASES, scriptedClient);
    const r = report.results.find((x) => x.id === "uhn-01-units");
    expect(r?.status).toBe("fail");
    expect(r?.failures.join(" ")).toMatch(/outside scope/);
  });

  it("keeps real Claude off: it is not the default and refuses to run", async () => {
    expect(clientFromEnv({}).name).toBe("scripted");
    expect(clientFromEnv({ ACTION_MCP_EVAL_CLIENT: "claude" }).name).toBe(
      "claude",
    );
    const report = await runEvaluation(
      newEvalHost(),
      CASES.slice(0, 1),
      claudeClient,
    );
    expect(report.results[0]!.failures[0]).toMatch(
      /Real-Claude evaluation is off/,
    );
  });
});
