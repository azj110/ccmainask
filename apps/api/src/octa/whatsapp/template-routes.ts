import type express from "express";
import type { WaTools } from "./tools.js";

/**
 * Routes for the template builder and its approvals (W2.1–W2.7). Lane wa-templates owns this file and fills it. Every route on `router` is
 * already behind the gate in routes.ts; `tools.caller(res)` says who passed it.
 */
export function templateRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
