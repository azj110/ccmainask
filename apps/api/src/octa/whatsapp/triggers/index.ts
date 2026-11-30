import type express from "express";
import type { WaTools } from "../tools.js";
import { actionsRoutes } from "./actions-routes.js";
import { alertsRoutes } from "./alerts-routes.js";
import { engineRoutes } from "./engine-routes.js";
import { lifecycleRoutes } from "./lifecycle-routes.js";

/** Phase 2: every trigger route, mounted on the WhatsApp admin router by ../routes.ts. */
export function triggerRoutes(router: express.Router, tools: WaTools): void {
  lifecycleRoutes(router, tools);
  engineRoutes(router, tools);
  actionsRoutes(router, tools);
  alertsRoutes(router, tools);
}
