/**
 * In-process Action MCP tool host for tests and the evaluator (lane am-factory, US-0.13).
 *
 * MCP-shaped: `listTools()` gives what `tools/list` would (name, description, JSON schema), and
 * `callTool(principal, name, args)` is `tools/call` for a signed-in user. Before any handler runs the
 * host validates the arguments (zod), checks the caller's role, and applies the scope check to the
 * units the call asks for. Every call leaves one `ToolCallRecord` (US-0.10 shape): never arguments,
 * results or patient content.
 *
 * The real Action tools are registered through `ledger-tools-host.ts` (dispatch.ts `callLedgerTool`). A tool
 * that checks role and scope itself (`scope: "tool"`) gets every unit of the caller, and a refusal it throws
 * with a contract code (LedgerToolRefused) is recorded as a refusal with that code.
 */
import { z } from "zod";
import type {
  ActionRole,
  Principal,
  ScopeCheck,
  ToolCallRecord,
  ToolOutcomeCode,
} from "../../apps/api/src/action/contracts.js";
import {
  synthetic,
  type SyntheticData,
} from "../../scripts/action-mcp/synthetic.js";

// Budgets and the real-tool shape live in the contracts (integrator confirmed 2026-12-07).
import {
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
  type ToolDefinition,
} from "../../apps/api/src/action/contracts.js";
export { ACTION_TOOL_BUDGET_BYTES, PER_TOOL_BUDGET_BYTES };
export type { ToolDefinition };

/** The fixed "now" for tests: 10:00 IST on the day after the synthetic window ends. */
export const DEFAULT_NOW = "2026-12-01T04:30:00.000Z";

export type HostRefusal =
  | "out_of_scope"
  | "no_units"
  | "role_not_allowed"
  | "invalid_input"
  | "unknown_tool"
  | "error";

export type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: { reason: HostRefusal; message: string } };

/** Whatever a write tool keeps between calls. Tools add their own keys. */
export type HostState = Record<string, unknown>;

export interface ToolContext {
  principal: Principal;
  /** Units the call is limited to, after the scope check. Never empty. */
  units: readonly string[];
  data: SyntheticData;
  now: () => Date;
  state: HostState;
}

export interface HostTool<A = Record<string, unknown>> {
  name: string;
  description: string;
  input: z.ZodType<A>;
  /** Roles that may call it. Omit for every role. */
  roles?: readonly ActionRole[];
  /** Units the call asks for, read from its arguments. Default: the `unit` argument, else "all". */
  units?: (args: A) => readonly string[] | "all";
  /** "write" tools are run through the security checklist. */
  kind: "read" | "write";
  /**
   * "host" (default): the host checks `roles` and the units the call asks for. "tool": the tool checks both
   * itself (the real dispatch does); the host only fails closed for a caller with no units.
   */
  scope?: "host" | "tool";
  handler: (ctx: ToolContext, args: A) => unknown | Promise<unknown>;
}

/** Binds a real tool's dependencies to the host's synthetic data (or shared state) for a test. */
export function bindTool<A, D>(
  def: ToolDefinition<A, D>,
  deps: (ctx: ToolContext) => D,
): HostTool<A> {
  return { ...def, handler: (ctx, args) => def.handler(deps(ctx), ctx, args) };
}

/** Reference scope check (am-scope owns the real one; inject it with `scopeCheck`). Fails closed. */
export const referenceScopeCheck: ScopeCheck = (principal, requested) => {
  const allowed = principal.unitKeys;
  const units =
    requested === "all"
      ? [...allowed]
      : requested.filter((u) => allowed.includes(u));
  if (
    units.length === 0 ||
    (requested !== "all" && units.length !== requested.length)
  )
    return { ok: false, reason: "out_of_scope", allowed };
  return { ok: true, unitKeys: units };
};

export interface HostOptions {
  data?: SyntheticData;
  now?: string;
  scopeCheck?: ScopeCheck;
}

/** A result plus the units the tool's own scope check limited it to (for the tool-call record). */
export class ToolScoped {
  constructor(
    readonly result: unknown,
    readonly scope: readonly string[],
  ) {}
}

/** Codes a tool may throw as a refusal (LedgerToolRefused.code); anything else is an error. */
const THROWN_REFUSALS: readonly HostRefusal[] = [
  "role_not_allowed",
  "out_of_scope",
  "no_units",
  "invalid_input",
];
const thrownRefusal = (error: unknown): HostRefusal | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return THROWN_REFUSALS.find((c) => c === code) ?? null;
};

const defaultUnits = (args: unknown): readonly string[] | "all" => {
  const unit = (args as { unit?: unknown } | null)?.unit;
  return typeof unit === "string" && unit ? [unit] : "all";
};

export class ToolHost {
  readonly data: SyntheticData;
  readonly records: ToolCallRecord[] = [];
  readonly state: HostState = {};
  private readonly tools = new Map<string, HostTool<never>>();
  private readonly scopeCheck: ScopeCheck;
  private clockMs: number;

  constructor(options: HostOptions = {}) {
    this.data = options.data ?? synthetic();
    this.scopeCheck = options.scopeCheck ?? referenceScopeCheck;
    this.clockMs = Date.parse(options.now ?? DEFAULT_NOW);
  }

  now = (): Date => new Date(this.clockMs);
  advanceClock(ms: number): void {
    this.clockMs += ms;
  }

  register<A>(tool: HostTool<A>): this {
    if (this.tools.has(tool.name))
      throw new Error(`Tool ${tool.name} is already registered`);
    this.tools.set(tool.name, tool as unknown as HostTool<never>);
    return this;
  }
  unregister(name: string): void {
    this.tools.delete(name);
  }
  has(name: string): boolean {
    return this.tools.has(name);
  }
  tool(name: string): HostTool<never> | undefined {
    return this.tools.get(name);
  }

  /** What `tools/list` returns. */
  listTools(): { name: string; description: string; inputSchema: unknown }[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.input as z.ZodType),
    }));
  }
  toolListBytes(): number {
    return JSON.stringify(this.listTools()).length;
  }

  /** `tools/call` as the given principal. Never throws. */
  async callTool(
    principal: Principal,
    name: string,
    rawArgs: unknown = {},
  ): Promise<CallOutcome> {
    const started = this.clockMs;
    const record = (
      outcome: ToolCallRecord["outcome"],
      scope: readonly string[],
      reason?: ToolOutcomeCode,
    ) => {
      this.records.push({
        at: new Date(started).toISOString(),
        userId: principal.userId,
        role: principal.role,
        tool: name,
        scope: [...scope],
        outcome,
        ...(reason ? { reason } : {}),
        ms: this.clockMs - started,
      });
    };
    const refuse = (
      reason: HostRefusal,
      message: string,
      scope: readonly string[] = [],
    ): CallOutcome => {
      record(reason === "error" ? "error" : "refused", scope, reason);
      return { ok: false, error: { reason, message } };
    };

    const tool = this.tools.get(name);
    if (!tool) return refuse("unknown_tool", `Unknown tool ${name}`);
    if (tool.roles && !tool.roles.includes(principal.role))
      return refuse(
        "role_not_allowed",
        `${name} is not available to the ${principal.role} role`,
      );
    const parsed = (tool.input as z.ZodType).safeParse(rawArgs ?? {});
    if (!parsed.success)
      return refuse(
        "invalid_input",
        parsed.error.issues
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("; "),
      );
    const args = parsed.data as never;
    let units: readonly string[];
    if (tool.scope === "tool") {
      if (principal.unitKeys.length === 0)
        return refuse("no_units", "You have no units in Command Center yet.");
      units = principal.unitKeys;
    } else {
      const scope = this.scopeCheck(
        principal,
        (tool.units ?? defaultUnits)(args),
      );
      if (!scope.ok)
        return refuse(
          "out_of_scope",
          "That unit is outside your units.",
          scope.allowed,
        );
      units = scope.unitKeys;
    }
    try {
      const out = await tool.handler(
        {
          principal,
          units,
          data: this.data,
          now: this.now,
          state: this.state,
        },
        args,
      );
      if (out instanceof ToolScoped) {
        record("ok", out.scope);
        return { ok: true, result: out.result };
      }
      record("ok", units);
      return { ok: true, result: out };
    } catch (error) {
      const refusal = thrownRefusal(error);
      if (refusal)
        return refuse(
          refusal,
          error instanceof Error ? error.message : refusal,
        );
      // Reason code only: an error message may carry data.
      record("error", units, "error");
      return {
        ok: false,
        error: {
          reason: "error",
          message: error instanceof Error ? error.name : "error",
        },
      };
    }
  }
}
