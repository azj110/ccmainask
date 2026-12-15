/**
 * Unit scope on every connector tool (lane am-scope, US-0.1, US-0.3). Runs on the server before a
 * tool reads anything: a tool given no unit gets the caller's units; a tool given a unit or cluster
 * outside them is refused with the list of units allowed; a caller with no units reads nothing.
 * Open SQL is limited separately, inside the query itself (scope-sql.ts).
 */
import { checkScope } from "../action/scope.js";
import type { Principal, ToolOutcomeCode } from "../action/contracts.js";
import type { Classified } from "../action/tool-record.js";
import {
  CLUSTERS,
  UNIT_BY_KEY,
  UNIT_GROUP_BY_KEY,
  UNITS,
} from "../octa/units.js";
import { SessionExpired, ToolInputError } from "./tools.js";
import { LedgerToolRefused } from "../action/tools/refused.js"; // am-ledger-tools

export class ScopeRefused extends ToolInputError {
  constructor(
    readonly code: "out_of_scope" | "no_units" | "sql_refused",
    message: string,
  ) {
    super(message);
  }
}

/** Tools that take a list of units (`units`). */
export const UNITS_TOOLS = new Set([
  "kpi_summary",
  "op_to_ip",
  "volume_trend",
  "pipeline",
  "specialty_compare",
  "slm_performance",
  "data_status", // am-feedgate tool, scoped here (integrator)
]);
/** Tools that take one unit (`unit`). */
export const ONE_UNIT_TOOLS = new Set([
  "doctor_impact",
  "doctor_trend",
  "lead_detail",
]);
/** Dashboard tools: they read through the dashboard's own routes, which apply the same units. */
export const DASHBOARD_TOOLS = new Set(["get_kpis", "compare_units"]);
/** Open SQL and its ticket: limited inside the query, after the warehouse check (connector-data). */
export const SQL_TOOLS = new Set(["query_data", "get_result"]);
/** Every tool that reads unit data. Anything else (context, notes, rules, define) reads none. */
export const DATA_TOOLS_SCOPED = new Set([
  ...UNITS_TOOLS,
  ...ONE_UNIT_TOOLS,
  ...DASHBOARD_TOOLS,
  ...SQL_TOOLS,
]);

const label = (k: string) => `${UNIT_BY_KEY.get(k)?.label ?? k} (${k})`;
export const NO_UNITS =
  "Your account has no units, so there is no data to show. An admin can add your units under Settings, People.";
export const refusal = (allowed: readonly string[], asked: string[]) =>
  allowed.length
    ? `Not in your units: ${asked.map(label).join(", ")}. You may see: ${allowed.map(label).join(", ")}.`
    : NO_UNITS;

/** Unit keys a tool argument names: unit keys, cluster keys or "all" (= the caller's units). */
function named(raw: unknown): string[] | "all" {
  const list = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(
    String,
  );
  if (!list.length || list.includes("all")) {
    if (list.length > 1 && list.some((x) => x !== "all"))
      return expand(list.filter((x) => x !== "all"));
    return "all";
  }
  return expand(list);
}
function expand(list: string[]): string[] {
  const keys = new Set<string>();
  for (const x of list) {
    if (CLUSTERS.some((c) => c.key === x))
      UNITS.filter((u) => u.cluster === x).forEach((u) => keys.add(u.key));
    else if (UNIT_GROUP_BY_KEY.has(x))
      UNIT_GROUP_BY_KEY.get(x)!.members.forEach((m) => keys.add(m.key));
    else if (UNIT_BY_KEY.has(x)) keys.add(x);
    else throw new ToolInputError(`Unknown unit ${x}.`);
  }
  return [...keys];
}

function limit(principal: Principal | null, requested: string[] | "all") {
  if (!principal?.unitKeys.length) throw new ScopeRefused("no_units", NO_UNITS);
  const r = checkScope(principal, requested);
  if (!r.ok)
    throw new ScopeRefused(
      "out_of_scope",
      refusal(
        r.allowed,
        requested === "all"
          ? []
          : requested.filter((k) => !r.allowed.includes(k)),
      ),
    );
  return r.unitKeys;
}

/**
 * Checks one tool call against the caller's units. Returns the arguments to run with (units
 * replaced by the allowed keys) and the units the call is limited to. Throws ScopeRefused.
 */
export function scopeToolCall(
  name: string,
  rawArgs: unknown,
  principal: Principal | null,
): { args: Record<string, unknown>; scope: readonly string[] } {
  const args = {
    ...((rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? rawArgs
      : {}) as Record<string, unknown>),
  };
  if (!DATA_TOOLS_SCOPED.has(name)) return { args, scope: [] };
  if (SQL_TOOLS.has(name))
    // Refused inside the tool once the warehouse is known to be there (no data, no SQL run).
    return { args, scope: principal?.unitKeys ?? [] };
  if (UNITS_TOOLS.has(name)) {
    const units = limit(principal, named(args.units));
    return { args: { ...args, units: [...units] }, scope: units };
  }
  if (ONE_UNIT_TOOLS.has(name) || name === "get_kpis") {
    const raw = args.unit;
    if (raw === undefined || raw === null || raw === "") {
      const mine = limit(principal, "all");
      if (name === "get_kpis") return { args, scope: mine }; // pooled over the caller's units
      if (mine.length === 1)
        return { args: { ...args, unit: mine[0] }, scope: mine };
      throw new ToolInputError(
        `Give a unit: one of ${mine.map(label).join(", ")}.`,
      );
    }
    if (typeof raw !== "string") throw new ToolInputError("unit must be text");
    if (!UNIT_BY_KEY.has(raw)) throw new ToolInputError(`Unknown unit ${raw}.`);
    const units = limit(principal, [raw]);
    return { args, scope: units };
  }
  // compare_units: every unit the caller may see, as the dashboard lists them.
  return { args, scope: limit(principal, "all") };
}

/** Outcome and reason code for the tool-call record; never the message itself. */
/**
 * Integrator (am-eval-port R-4): the outcome code of an Action tool answer that is a refusal ({ ok: false }),
 * or null when the call did its work. Previews and reads that succeed carry no `ok: false`.
 */
export function ledgerRefusalCode(result: unknown): ToolOutcomeCode | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { ok?: unknown; reason?: unknown; code?: unknown };
  if (r.ok !== false) return null;
  if (r.code === "role_not_allowed") return "role_not_allowed";
  switch (r.reason) {
    case "token_expired":
    case "token_mismatch":
      return "token_refused";
    case "out_of_scope":
    case "not_actionable_day":
    case "conflict":
    case "not_found":
    case "invalid_transition":
      return r.reason as ToolOutcomeCode;
    default:
      return r.code === "invalid_input" ? "invalid_input" : "refused";
  }
}

export function classifyToolError(e: unknown): Classified {
  if (e instanceof ScopeRefused) return { outcome: "refused", reason: e.code };
  // --- am-ledger-tools --- Action tool refusals, each under its own code
  if (e instanceof LedgerToolRefused)
    return e.code === "invalid_input"
      ? { outcome: "error", reason: "invalid_input" }
      : {
          outcome: "refused",
          reason: e.code,
        };
  // --- end am-ledger-tools ---
  if (e instanceof SessionExpired)
    return { outcome: "error", reason: "session_expired" };
  if (e instanceof ToolInputError)
    return { outcome: "error", reason: "invalid_input" };
  return { outcome: "error", reason: "error" };
}
