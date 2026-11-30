import type express from "express";
import type { WaTools } from "../tools.js";

/**
 * Lane trg-engine (docs/whatsapp/lanes/trg-engine.md): Figures by level and period, condition evaluation, persistence, min base, scheduler tick and data-refreshed runs, backtest, scope pickers. Installs trgHooks.engine.
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */
export function engineRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
