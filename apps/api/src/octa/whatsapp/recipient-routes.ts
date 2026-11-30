import type express from "express";
import type { WaTools } from "./tools.js";

/**
 * Routes for recipients, consent, My WhatsApp (on `tools.me`, any signed-in user, own record only), test send and the delivery log (W3.1–W3.6). Lane wa-recipients owns this file and fills it. Every route on `router` is
 * already behind the gate in routes.ts; `tools.caller(res)` says who passed it.
 */
export function recipientRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
