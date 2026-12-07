/**
 * A ledger tool refusal (lane am-ledger-tools). Its own module so talk/scope-guard.ts can classify it
 * without importing the tools (which read through the connector's data modules).
 */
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
