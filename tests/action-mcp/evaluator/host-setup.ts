/**
 * The host the evaluator runs against. Lanes add their real tools here as they merge (one line each,
 * inside a marked block); a real tool replaces the reference stand-in of the same name.
 */
import { ToolHost } from "../host.js";
import { registerReferenceTools } from "../reference-tools.js";

export function newEvalHost(): ToolHost {
  const host = new ToolHost();
  // --- real tools from merged lanes go here, e.g. registerLedgerTools(host); ---
  return registerReferenceTools(host);
}
