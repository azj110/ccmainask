import type express from "express";
import type { WaTools } from "./tools.js";

/**
 * Routes for Connection settings, Test connection and the health panel (W1.1, W1.2, W1.5). Lane wa-connector owns this file and fills it. Every route on `router` is
 * already behind the gate in routes.ts; `tools.caller(res)` says who passed it.
 */
export function connectorRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
