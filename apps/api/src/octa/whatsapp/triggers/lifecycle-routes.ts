import type express from "express";
import type { WaTools } from "../tools.js";

/**
 * Lane trg-lifecycle (docs/whatsapp/lanes/trg-lifecycle.md): Trigger CRUD, validation (schema.ts), maker-checker, states, versions, list, Test now and Backtest endpoints, WhatsApp groups and limits settings. Installs trgHooks.triggers.
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */
export function lifecycleRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
