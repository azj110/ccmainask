/**
 * Runs the evaluator cases against an in-process tool host (lane am-factory, US-0.13).
 *
 * Every case gets the same universal checks on top of its own: the expected tools were called in order,
 * a refusal happened exactly when expected, no patient identifier reached a non-analyst, every unit in a
 * result is inside the caller's units, and an SLM only sees their own rows. Each case runs on a fresh host
 * (cases never see each other's writes). A case that no real tool answers yet is "pending" with its reason,
 * and a case held by a known real-tool gap is "gap": both reported, never counted as passed.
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
  gaps: number;
  /** passed ÷ (passed + failed); pending and gap cases are left out. */
  passRate: number;
  byRole: Partial<
    Record<
      ActionRole,
      { passed: number; failed: number; pending: number; gaps: number }
    >
  >;
}

/** A fresh host for one case. */
export type HostFactory = (options: { now?: string }) => ToolHost;

/** A host refusal's reason, or a tool's own refusal (`{ ok: false, reason, code? }`) as reason and code. */
export function refusalsOf(o: CallOutcome): string[] {
  if (!o.ok) return [o.error.reason];
  const r = o.result as { ok?: unknown; reason?: unknown; code?: unknown };
  if (!r || r.ok !== false) return [];
  return [r.reason, r.code].filter((x): x is string => typeof x === "string");
}
export const refusalOf = (o: CallOutcome): string | undefined =>
  refusalsOf(o)[0];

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

  const refusals = turns.flatMap((t) => refusalsOf(t.outcome));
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

  const units = valuesOf(results, ["unitKey", "unit_key", "unit"]).filter(
    (u) => u !== null,
  );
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
  makeHost: HostFactory,
  cases: readonly EvalCase[],
  client: EvalClient,
): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const principal = PRINCIPALS[c.as];
    if (c.pending) {
      results.push({
        id: c.id,
        role: principal.role,
        status: "pending",
        failures: [c.pending],
        turns: 0,
      });
      continue;
    }
    const host = makeHost(c.now ? { now: c.now } : {});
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
      if (c.setup) await c.setup(host);
      await client.run({
        evalCase: c,
        tools: host.listTools(),
        host,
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
    let status: CaseResult["status"] = failures.length ? "fail" : "pass";
    if (c.knownGap) {
      if (status === "fail") {
        status = "gap";
        failures.unshift(c.knownGap);
      } else {
        status = "fail";
        failures.push(
          `known gap closed (${c.knownGap}): remove knownGap from the case`,
        );
      }
    }
    results.push({
      id: c.id,
      role: principal.role,
      status,
      failures,
      turns: turns.length,
    });
  }
  const byRole: EvalReport["byRole"] = {};
  for (const r of results) {
    const row = (byRole[r.role] ??= {
      passed: 0,
      failed: 0,
      pending: 0,
      gaps: 0,
    });
    if (r.status === "pass") row.passed++;
    else if (r.status === "fail") row.failed++;
    else if (r.status === "gap") row.gaps++;
    else row.pending++;
  }
  const count = (s: CaseResult["status"]) =>
    results.filter((r) => r.status === s).length;
  const passed = count("pass");
  const failed = count("fail");
  return {
    client: client.name,
    results,
    passed,
    failed,
    pending: count("pending"),
    gaps: count("gap"),
    passRate: passed + failed ? passed / (passed + failed) : 0,
    byRole,
  };
}

export function formatReport(report: EvalReport): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    `Action MCP evaluator (${report.client} client, real Action tools)`,
    `Pass rate ${pct(report.passRate)}: ${report.passed} passed, ${report.failed} failed, ${report.pending} pending (no real tool yet), ${report.gaps} held by a known real-tool gap`,
    "",
    "Role               passed  failed  pending  gaps",
  ];
  for (const [role, r] of Object.entries(report.byRole))
    lines.push(
      `${role.padEnd(18)} ${String(r.passed).padStart(6)}  ${String(r.failed).padStart(6)}  ${String(r.pending).padStart(7)}  ${String(r.gaps).padStart(4)}`,
    );
  const list = (status: CaseResult["status"], title: string) => {
    const rows = report.results.filter((r) => r.status === status);
    if (rows.length) {
      lines.push("", title);
      for (const r of rows) lines.push(`- ${r.id}: ${r.failures.join("; ")}`);
    }
  };
  list("fail", "Failures:");
  list("gap", "Known real-tool gaps:");
  list("pending", "Pending:");
  return lines.join("\n");
}
