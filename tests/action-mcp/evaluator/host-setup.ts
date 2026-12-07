/**
 * The host the evaluator runs against: the ten real Action tools (apps/api/src/action/tools/defs.ts) through
 * dispatch.ts `callLedgerTool`, on a fresh synthetic ledger per case. Lanes that add Action tools register
 * them in `newLedgerHost` (ledger-tools-host.ts).
 */
import type { ToolHost } from "../host.js";
import { newLedgerHost } from "../ledger-tools-host.js";

export function newEvalHost(options: { now?: string } = {}): ToolHost {
  return newLedgerHost(options);
}
