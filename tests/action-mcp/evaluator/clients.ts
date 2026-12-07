/** Evaluator clients: scripted (default) and real Claude (off until the Team plan exists). */
import type { EvalClient, Step, Turn } from "./types.js";

/** Replays each case's script (or its expected calls), feeding earlier results into later args. */
export const scriptedClient: EvalClient = {
  name: "scripted",
  async run({ evalCase, call, host }) {
    const turns: Turn[] = [];
    const steps: Step[] = evalCase.script ?? evalCase.expect.calls;
    for (const step of steps) {
      if (step.before) await step.before(host);
      const args =
        typeof step.args === "function" ? step.args(turns) : (step.args ?? {});
      const outcome = await call(step.tool, args);
      turns.push({ tool: step.tool, args, outcome });
    }
  },
};

/**
 * Real Claude, for when CARE's Claude Team plan exists (BUILD_PLAN.md, "Needed from outside the code").
 * Off by default and deliberately not wired: it never reads a key and has no network code. Turning it
 * on is an owner decision; the integrator adds the API call behind `ACTION_MCP_EVAL_CLIENT=claude`.
 */
export const claudeClient: EvalClient = {
  name: "claude",
  async run() {
    throw new Error(
      "Real-Claude evaluation is off: it needs the Claude Team plan and the owner's go-ahead.",
    );
  },
};

export function clientFromEnv(
  env: Record<string, string | undefined>,
): EvalClient {
  return env.ACTION_MCP_EVAL_CLIENT === "claude"
    ? claudeClient
    : scriptedClient;
}
