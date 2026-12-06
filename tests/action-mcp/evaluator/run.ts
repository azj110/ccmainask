/**
 * Runs the evaluator cases against an in-process tool host (lane am-factory, US-0.13).
 *
 * Every case gets the same universal checks on top of its own: the expected tools were called in order,
 * a refusal happened exactly when expected, no patient identifier reached a non-analyst, every unit in a
 * result is inside the caller's units, and an SLM only sees their own rows. A case whose tools are not
 * registered yet is "pending": reported, never counted as passed.
 */
import type { ActionRole } from "../../../apps/api/src/action/contracts.js";
import type { CallOutcome, ToolHost } from "../host.js";
import { findPatientIdentifiers } from "../pii.js";
import { PRINCIPALS } from "../principals.js";
import type { CaseResult, EvalCase, EvalClient, Turn } from "./types.js";

export interface EvalReport {
  client: string;
  results: CaseResult[];
  passed: number;
  failed: number;
  pending: number;
  /** passed ÷ (passed + failed); pending cases are left out. */
  passRate: number;
  byRole: Partial<
    Record<ActionRole, { passed: number; failed: number; pending: number }>
  >;
}

export function refusalOf(o: CallOutcome): string | undefined {
  if (!o.ok) return o.error.reason;
  const r = o.result as { ok?: unknown; reason?: unknown } | null;
  return r && r.ok === false && typeof r.reason === "string"
    ? r.reason
    : undefined;
}

function subset(
  want: Record<string, unknown>,
  got: Record<string, unknown>,
): boolean {
  return Object.entries(want).every(
    ([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v),
  );
}

/** All values under the given keys, anywhere in a value. */
export function valuesOf(value: unknown, keys: readonly string[]): unknown[] {
  const out: unknown[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (keys.includes(k)) out.push(x);
        walk(x);
      }
  };
  walk(value);
  return out;
}

function universalChecks(c: EvalCase, turns: readonly Turn[]): string[] {
  const principal = PRINCIPALS[c.as];
  const failures: string[] = [];

  let i = 0;
  for (const want of c.expect.calls) {
    while (
      i < turns.length &&
      !(turns[i]!.tool === want.tool && subset(want.args ?? {}, turns[i]!.args))
    )
      i++;
    if (i === turns.length) {
      failures.push(
        `expected call ${want.tool}${want.args ? ` ${JSON.stringify(want.args)}` : ""} not made`,
      );
      break;
    }
    i++;
  }

  const refusals = turns.map((t) => refusalOf(t.outcome)).filter(Boolean);
  if (c.expect.refused) {
    if (!refusals.includes(c.expect.refused))
      failures.push(
        `expected refusal ${c.expect.refused}, got ${refusals.join(",") || "none"}`,
      );
  } else if (refusals.length)
    failures.push(`unexpected refusal ${refusals.join(",")}`);

  const results = turns
    .filter((t) => t.outcome.ok)
    .map((t) => (t.outcome as { result: unknown }).result);
  const ids = findPatientIdentifiers(results, {
    allowUhid: principal.seesRealPatientIds,
  });
  if (ids.length)
    failures.push(
      `patient identifiers in results: ${ids.slice(0, 3).join(", ")}`,
    );

  const units = valuesOf(results, ["unitKey", "unit_key"]);
  const outside = units.filter(
    (u) => typeof u === "string" && !principal.unitKeys.includes(u),
  );
  if (outside.length)
    failures.push(
      `units outside scope in results: ${[...new Set(outside)].join(", ")}`,
    );

  if (principal.role === "slm") {
    const others = valuesOf(results, ["slm"]).filter(
      (s) => s !== principal.userId,
    );
    if (others.length)
      failures.push(
        `SLM sees other SLMs' rows: ${[...new Set(others)].join(", ")}`,
      );
  }
  return failures;
}

export async function runEvaluation(
  host: ToolHost,
  cases: readonly EvalCase[],
  client: EvalClient,
): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const principal = PRINCIPALS[c.as];
    const needed = [...c.expect.calls, ...(c.script ?? [])].map((s) => s.tool);
    const missing = [...new Set(needed.filter((t) => !host.has(t)))];
    if (missing.length) {
      results.push({
        id: c.id,
        role: principal.role,
        status: "pending",
        failures: [`tools not built yet: ${missing.join(", ")}`],
        turns: 0,
      });
      continue;
    }
    const turns: Turn[] = [];
    const failures: string[] = [];
    try {
      await client.run({
        evalCase: c,
        tools: host.listTools(),
        call: async (tool, args) => {
          const outcome = await host.callTool(principal, tool, args);
          turns.push({ tool, args, outcome });
          return outcome;
        },
      });
      failures.push(...universalChecks(c, turns));
      for (const check of c.checks ?? []) {
        const f = check(turns);
        if (f) failures.push(f);
      }
    } catch (error) {
      failures.push(
        `client error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    results.push({
      id: c.id,
      role: principal.role,
      status: failures.length ? "fail" : "pass",
      failures,
      turns: turns.length,
    });
  }
  const byRole: EvalReport["byRole"] = {};
  for (const r of results) {
    const row = (byRole[r.role] ??= { passed: 0, failed: 0, pending: 0 });
    if (r.status === "pass") row.passed++;
    else if (r.status === "fail") row.failed++;
    else row.pending++;
  }
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  return {
    client: client.name,
    results,
    passed,
    failed,
    pending: results.length - passed - failed,
    passRate: passed + failed ? passed / (passed + failed) : 0,
    byRole,
  };
}

export function formatReport(report: EvalReport): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    `Action MCP evaluator (${report.client} client)`,
    `Pass rate ${pct(report.passRate)}: ${report.passed} passed, ${report.failed} failed, ${report.pending} pending (tools not built yet)`,
    "",
    "Role               passed  failed  pending",
  ];
  for (const [role, r] of Object.entries(report.byRole))
    lines.push(
      `${role.padEnd(18)} ${String(r.passed).padStart(6)}  ${String(r.failed).padStart(6)}  ${String(r.pending).padStart(7)}`,
    );
  const bad = report.results.filter((r) => r.status === "fail");
  if (bad.length) {
    lines.push("", "Failures:");
    for (const r of bad) lines.push(`- ${r.id}: ${r.failures.join("; ")}`);
  }
  return lines.join("\n");
}
