/**
 * In-process Action MCP tool host for tests and the evaluator (lane am-factory, US-0.13).
 *
 * MCP-shaped: `listTools()` gives what `tools/list` would (name, description, JSON schema), and
 * `callTool(principal, name, args)` is `tools/call` for a signed-in user. Before any handler runs the
 * host validates the arguments (zod), checks the caller's role, and applies the scope check to the
 * units the call asks for. Every call leaves one `ToolCallRecord` (US-0.10 shape): never arguments,
 * results or patient content.
 *
 * Lanes register their real tools here (see `.claude/skills/am-add-tool/SKILL.md`). Until they exist,
 * `reference-tools.ts` registers stand-ins over the synthetic data.
 */
import { z } from "zod";
import type {
  ActionRole,
  Principal,
  ScopeCheck,
  ToolCallRecord,
} from "../../apps/api/src/action/contracts.js";
import {
  synthetic,
  type SyntheticData,
} from "../../scripts/action-mcp/synthetic.js";

/**
 * Proposed budget for the Action MCP tools' definitions (bytes of the `tools/list` JSON). The existing
 * connector keeps its own list under 12,000 (talk-connector.test.ts); this is the Action share.
 * Integrator to confirm (.factory/decisions.md).
 */
export const ACTION_TOOL_BUDGET_BYTES = 8000;
/** No single tool definition may exceed this. */
export const PER_TOOL_BUDGET_BYTES = 1500;

/** The fixed "now" for tests: 10:00 IST on the day after the synthetic window ends. */
export const DEFAULT_NOW = "2026-12-01T04:30:00.000Z";

export type HostRefusal =
  | "out_of_scope"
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
  handler: (ctx: ToolContext, args: A) => unknown | Promise<unknown>;
}

/**
 * A real tool as a lane writes it in `apps/api/src/action/**`: the host's shape, but the handler takes its
 * real dependencies (reader, store, clock) first, so it never imports test code.
 */
export interface ToolDefinition<A, D> {
  name: string;
  description: string;
  input: z.ZodType<A>;
  roles?: readonly ActionRole[];
  units?: (args: A) => readonly string[] | "all";
  kind: "read" | "write";
  handler: (
    deps: D,
    ctx: { principal: Principal; units: readonly string[]; now: () => Date },
    args: A,
  ) => unknown | Promise<unknown>;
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
      reason?: string,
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
    const requested = (tool.units ?? defaultUnits)(args);
    const scope = this.scopeCheck(principal, requested);
    if (!scope.ok)
      return refuse(
        "out_of_scope",
        "That unit is outside your units.",
        scope.allowed,
      );
    try {
      const result = await tool.handler(
        {
          principal,
          units: scope.unitKeys,
          data: this.data,
          now: this.now,
          state: this.state,
        },
        args,
      );
      record("ok", scope.unitKeys);
      return { ok: true, result };
    } catch (error) {
      // Reason code only: an error message may carry data.
      record("error", scope.unitKeys, "handler_error");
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
