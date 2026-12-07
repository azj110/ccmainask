import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { HostTool, ToolHost } from "../host.js";
import { CASES } from "./cases.js";
import { claudeClient, clientFromEnv, scriptedClient } from "./clients.js";
import { newEvalHost } from "./host-setup.js";
import { formatReport, runEvaluation, type HostFactory } from "./run.js";

const baseline = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./baseline.json", import.meta.url)),
    "utf8",
  ),
) as { passRate: number };

/** The eval host with one real tool's answer replaced (to prove the evaluator notices). */
function withTool(
  name: string,
  wrap: (original: HostTool<never>["handler"]) => HostTool<never>["handler"],
): HostFactory {
  return (options) => {
    const host: ToolHost = newEvalHost(options);
    const tool = host.tool(name)!;
    host.unregister(name);
    host.register({ ...tool, handler: wrap(tool.handler) } as HostTool<never>);
    return host;
  };
}

describe("Action MCP evaluator", () => {
  it("keeps every am-factory case (48) plus the real-tool flows, across every role, with unique IDs", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(58);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    const roles = new Set(CASES.map((c) => c.as));
    expect(roles.size).toBeGreaterThanOrEqual(10);
    for (const c of CASES.filter((x) => x.pending))
      expect(c.pending, c.id).toMatch(/R-2/);
  });

  it("runs the real tools in-process with the scripted client and does not drop from the baseline", async () => {
    const report = await runEvaluation(newEvalHost, CASES, scriptedClient);
    console.log(formatReport(report));
    expect(report.failed, formatReport(report)).toBe(0);
    expect(report.passRate).toBeGreaterThanOrEqual(baseline.passRate);
    expect(report.passed).toBeGreaterThanOrEqual(29);
    expect(report.pending).toBe(CASES.filter((c) => c.pending).length);
    expect(report.gaps).toBe(CASES.filter((c) => c.knownGap).length);
  });

  it("catches a wrong answer: a review pack naming the wrong cause fails ro-04", async () => {
    const report = await runEvaluation(
      withTool("review_pack", (original) => async (ctx, args) => {
        const out = (await original(ctx, args)) as {
          result: { units: { causes?: { label: string }[] }[] };
        };
        for (const u of out.result.units) u.causes?.reverse();
        return out;
      }),
      CASES,
      scriptedClient,
    );
    expect(report.passRate).toBeLessThan(baseline.passRate);
    expect(
      report.results.find((r) => r.id === "ro-04-review-pack")?.status,
    ).toBe("fail");
  });

  it("catches a scope leak: a list that shows another unit fails the scope check", async () => {
    const report = await runEvaluation(
      withTool("list_actions", (original) => async (ctx, args) => {
        const out = (await original(ctx, args)) as {
          result: { actions?: { unit: string }[] };
        };
        out.result.actions?.push({ unit: "syn-south" });
        return out;
      }),
      CASES,
      scriptedClient,
    );
    const r = report.results.find((x) => x.id === "uhn-11-proposals");
    expect(r?.status).toBe("fail");
    expect(r?.failures.join(" ")).toMatch(/outside scope/);
  });

  it("holds known gaps and fails loudly once the gap is fixed", async () => {
    const gap = CASES.find((c) => c.id === "slm-02-raise-refused")!;
    const held = await runEvaluation(newEvalHost, [gap], scriptedClient);
    expect(held.results[0]!.status).toBe("gap");
    const fixed = await runEvaluation(
      withTool("raise_action", () => () => {
        throw Object.assign(new Error("not for slm"), {
          code: "role_not_allowed",
        });
      }),
      [gap],
      scriptedClient,
    );
    expect(fixed.results[0]!.status).toBe("fail");
    expect(fixed.results[0]!.failures.join(" ")).toMatch(/known gap closed/);
  });

  it("keeps real Claude off: it is not the default and refuses to run", async () => {
    expect(clientFromEnv({}).name).toBe("scripted");
    expect(clientFromEnv({ ACTION_MCP_EVAL_CLIENT: "claude" }).name).toBe(
      "claude",
    );
    const report = await runEvaluation(
      newEvalHost,
      CASES.slice(0, 1),
      claudeClient,
    );
    expect(report.results[0]!.failures[0]).toMatch(
      /Real-Claude evaluation is off/,
    );
  });
});
