/** Evaluator types (lane am-factory, US-0.13). */
import type { ActionRole } from "../../../apps/api/src/action/contracts.js";
import type { CallOutcome, ToolHost } from "../host.js";
import type { PrincipalName } from "../principals.js";

export interface Turn {
  tool: string;
  args: Record<string, unknown>;
  outcome: CallOutcome;
}

/** One scripted step: fixed args, or args built from the turns so far (e.g. a preview's token). */
export interface Step {
  tool: string;
  args?:
    | Record<string, unknown>
    | ((turns: readonly Turn[]) => Record<string, unknown>);
  /** Something another person does just before this step (e.g. a change that makes a preview stale). */
  before?: (host: ToolHost) => Promise<void>;
}

export interface EvalCase {
  id: string;
  /** The user asking; their role is the case's role. */
  as: PrincipalName;
  /** What the user types or says. */
  prompt: string;
  /** Playbook it comes from (04-playbook.md), e.g. "B1". */
  playbook?: string;
  expect: {
    /** Tools a good client calls, in order (extra calls in between are allowed). */
    calls: { tool: string; args?: Record<string, unknown> }[];
    /** When set, the request must be refused with this reason (host refusal or WriteResult reason). */
    refused?: string;
  };
  /** What the scripted client does; defaults to `expect.calls`. */
  script?: Step[];
  /** Extra checks on the turns; return a failure message or null. */
  checks?: ((turns: readonly Turn[]) => string | null)[];
  /** The host clock for this case (ISO); default DEFAULT_NOW. */
  now?: string;
  /** What exists before the user asks (actions, proposals, review packs), written through the real services. */
  setup?: (host: ToolHost) => Promise<void>;
  /** No real Action tool answers this yet: the case is reported pending with this reason, never run. */
  pending?: string;
  /**
   * A known gap in a real tool, with its request id: the case runs; failing it is reported as "gap", and
   * passing it fails loudly so the marker is removed once the tool is fixed.
   */
  knownGap?: string;
}

export interface CaseResult {
  id: string;
  role: ActionRole;
  status: "pass" | "fail" | "pending" | "gap";
  failures: string[];
  turns: number;
}

/** A client turns a prompt into tool calls. The scripted one replays the case; real Claude decides. */
export interface EvalClient {
  name: string;
  run(input: {
    evalCase: EvalCase;
    tools: { name: string; description: string; inputSchema: unknown }[];
    call: (tool: string, args: Record<string, unknown>) => Promise<CallOutcome>;
    host: ToolHost;
  }): Promise<void>;
}
