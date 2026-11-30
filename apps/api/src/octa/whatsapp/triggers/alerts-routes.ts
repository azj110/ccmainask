import type express from "express";
import type { WaTools } from "../tools.js";

/**
 * Lane trg-alerts (docs/whatsapp/lanes/trg-alerts.md): In-app alerts: store, list for the caller's units, acknowledge with reason, resolve. Installs trgHooks.alerts.
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */
export function alertsRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
