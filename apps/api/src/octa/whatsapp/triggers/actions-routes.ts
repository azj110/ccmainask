import type express from "express";
import type { WaTools } from "../tools.js";

/**
 * Lane trg-actions (docs/whatsapp/lanes/trg-actions.md): Recipient resolution, WhatsApp and email sends, report attachments, limits (cooldown, re-arm, quiet hours, daily cap, digest), escalation, firing log. Installs trgHooks.actions.
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */
export function actionsRoutes(router: express.Router, tools: WaTools): void {
  void router;
  void tools;
}
