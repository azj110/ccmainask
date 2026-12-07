/**
 * One ledger tool call (lane am-ledger-tools), as the connector and the test hosts run it: role check,
 * argument check, ScopeCheck on the units the call names, then the handler. Refusals throw
 * LedgerToolRefused so the tool-call record files them under "refused" with their code.
 */
import type { Principal, ScopeCheck } from "../contracts.js";
import type { ToolsDeps } from "./deps.js";
import { LEDGER_TOOLS } from "./defs.js";
import { ToolInputError } from "../../talk/tools.js";

/** A ToolInputError, so the connector shows its message to Claude. */
export class LedgerToolRefused extends ToolInputError {
  constructor(
    readonly code:
      | "role_not_allowed"
      | "out_of_scope"
      | "no_units"
      | "invalid_input",
    message: string,
  ) {
    super(message);
  }
}

export async function callLedgerTool(
  name: string,
  rawArgs: unknown,
  principal: Principal | null,
  deps: ToolsDeps,
  scopeCheck: ScopeCheck,
): Promise<{ result: unknown; scope: readonly string[] }> {
  const def = LEDGER_TOOLS.find((t) => t.name === name);
  if (!def || !principal || (def.roles && !def.roles.includes(principal.role)))
    throw new LedgerToolRefused(
      "role_not_allowed",
      "This tool is not available to your role.",
    );
  const parsed = def.input.safeParse(rawArgs ?? {});
  if (!parsed.success)
    throw new LedgerToolRefused(
      "invalid_input",
      parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; "),
    );
  const args = parsed.data as never;
  const asked = def.units ? def.units(args) : "all";
  const s = scopeCheck(principal, asked);
  if (!s.ok)
    throw new LedgerToolRefused(
      s.reason === "no_units" ? "no_units" : "out_of_scope",
      s.reason === "no_units"
        ? "You have no units in Command Center yet."
        : "That is outside your units.",
    );
  const result = await def.handler(
    deps,
    { principal, units: s.unitKeys, now: deps.now },
    args,
  );
  return { result, scope: s.unitKeys };
}
