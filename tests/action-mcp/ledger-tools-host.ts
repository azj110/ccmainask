/**
 * The real Action tools in the test host (lane am-eval-port): each of the ten ledger tools runs through
 * dispatch.ts `callLedgerTool`, exactly as the connector runs it (role check, argument check, ScopeCheck,
 * handler), on a synthetic `ledgerFixture`. The host lists the tool's own schema and fails closed for a
 * caller with no units; every other refusal comes from the real dispatch.
 */
import type { ScopeCheck } from "../../apps/api/src/action/contracts.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import { LEDGER_TOOLS } from "../../apps/api/src/action/tools/defs.js";
import { callLedgerTool } from "../../apps/api/src/action/tools/dispatch.js";
import type { ToolsDeps } from "../../apps/api/src/action/tools/deps.js";
import {
  ToolHost,
  ToolScoped,
  type HostTool,
  type ToolContext,
} from "./host.js";
import { ledgerFixture, type LedgerFixture } from "./ledger-fixture.js";

type Def = (typeof LEDGER_TOOLS)[number];

/** One real tool as a host tool: the host lists and parses, the real dispatch decides. */
export function ledgerHostTool(
  def: Def,
  deps: (ctx: ToolContext) => ToolsDeps,
  scopeCheck: ScopeCheck = checkScope,
): HostTool<never> {
  return {
    name: def.name,
    description: def.description,
    input: def.input,
    kind: def.kind,
    scope: "tool",
    async handler(ctx, args) {
      const { result, scope } = await callLedgerTool(
        def.name,
        args,
        ctx.principal,
        deps(ctx),
        scopeCheck,
      );
      return new ToolScoped(result, scope);
    },
  };
}

/** Registers all ten real tools on `host`, on the given fixture. */
export function registerLedgerTools(
  host: ToolHost,
  fixture: LedgerFixture,
): ToolHost {
  for (const def of LEDGER_TOOLS)
    host.register(ledgerHostTool(def, () => fixture));
  return host;
}

const FIXTURE = "ledgerFixture";

/**
 * A host with the ten real tools on a fresh synthetic ledger whose clock is the host's clock (so
 * `advanceClock` expires tokens) and whose unit-day status is the real feed gate on the synthetic data.
 */
export function newLedgerHost(options: { now?: string } = {}): ToolHost {
  const host = new ToolHost({
    ...(options.now ? { now: options.now } : {}),
    scopeCheck: checkScope,
  });
  const f = ledgerFixture(options.now, { clock: host.now, data: host.data });
  host.state[FIXTURE] = f;
  return registerLedgerTools(host, f);
}

/** The ledger fixture behind a host from `newLedgerHost`. */
export function fixtureOf(host: ToolHost): LedgerFixture {
  const f = host.state[FIXTURE] as LedgerFixture | undefined;
  if (!f) throw new Error("host was not made by newLedgerHost");
  return f;
}
