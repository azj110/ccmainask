import express from "express";
import { z } from "zod";
import { deps } from "../platform/store.js";
import { connectorRoutes } from "./connector-routes.js";
import { versionSk, WA_KEYS } from "./keys.js";
import { recipientRoutes } from "./recipient-routes.js";
import { templateRoutes } from "./template-routes.js";
import type { WaCaller, WaTools } from "./tools.js";
import { triggerRoutes } from "./triggers/index.js";
import { webhook } from "./webhook.js";

export const WA_BASE = "/api/octa/whatsapp";

/** The platform's session → CSRF → profile → capability check (platform-routes.ts `who`). */
type Who = (
  req: express.Request,
  res: express.Response,
  need: { mutation?: boolean; admin?: boolean; page?: string },
) => Promise<WaCaller | null>;

const switchBody = z
  .object({
    value: z.object({ enabled: z.boolean() }).strict(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

/**
 * Mounts everything under /api/octa/whatsapp (PRD W0.1):
 * - `/webhook` is Meta's: no session, no CSRF; it proves itself by signature (wa-connector).
 * - `/me` and below: any signed-in user, for their own record only (wa-recipients).
 * - everything else: admins with Settings, behind one gate, so no lane can forget the check.
 */
export function mountWhatsApp(
  app: express.Express,
  tools: Omit<WaTools, "caller" | "me"> & { who: Who },
): void {
  const { ctx, who } = tools;
  app.get(`${WA_BASE}/webhook`, ctx.guarded(webhook.verify));
  app.post(
    `${WA_BASE}/webhook`,
    // Meta signs the exact bytes, so this route alone keeps the raw body.
    // Same cap as the REST Lambda's own body limit.
    express.raw({ type: () => true, limit: "16kb" }),
    ctx.guarded(webhook.receive),
  );

  // The check runs in its own guarded work, and the route is called only after that work has
  // ended: a guard's end cancels its request work, so a route called from inside it would find
  // every later await already cancelled ("deadline exceeded", 503) on the deployed Lambda.
  const gate =
    (admin: boolean): express.RequestHandler =>
    async (req, res, next) => {
      let caller: WaCaller | null = null;
      await ctx.guarded(async (rq, rs) => {
        caller = await who(rq, rs, {
          mutation: rq.method !== "GET" && rq.method !== "HEAD",
          ...(admin ? { admin: true, page: "settings" } : {}),
        });
      })(req, res, () => undefined);
      if (!caller || res.headersSent) return;
      res.locals.waCaller = caller;
      next();
    };

  // A signed-in user's own record, on a router of its own, so no admin route is ever under it.
  const me = express.Router();
  app.use(`${WA_BASE}/me`, gate(false), me);
  app.use(
    `${WA_BASE}/me`,
    (_req: express.Request, res: express.Response) =>
      void res.status(404).json({ error: "not_found" }),
  );

  // Everything else: admins only.
  app.use(WA_BASE, gate(true));

  const router = express.Router();
  const laneTools: WaTools = {
    ctx,
    me,
    body: tools.body,
    parse: tools.parse,
    auditWrite: tools.auditWrite,
    caller: (res) => res.locals.waCaller as WaCaller,
  };

  // W0.2 master switch.
  router.get(
    "/switch",
    ctx.guarded(async (_req, res) => {
      const current = await deps.db.get(
        deps.tables.config,
        WA_KEYS.switch,
        "CURRENT",
      );
      res.json({
        value: {
          enabled: (current?.value as { enabled?: unknown })?.enabled === true,
        },
        version: Number(current?.version ?? 0),
      });
    }),
  );
  router.put(
    "/switch",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(switchBody, req.body, res);
      if (!input) return;
      const { userId } = laneTools.caller(res);
      const prev = await deps.db.get(
        deps.tables.config,
        WA_KEYS.switch,
        "CURRENT",
      );
      const version = input.expectedVersion + 1;
      const record = {
        value: input.value,
        version,
        updatedBy: userId,
        updatedAt: deps.now().toISOString(),
      };
      const ok = await deps.db.transact([
        tools.auditWrite({
          actor: userId,
          action: "whatsapp.switch",
          detail: {
            version,
            before: (prev?.value as { enabled?: unknown })?.enabled === true,
            after: input.value.enabled,
          },
        }),
        {
          table: deps.tables.config,
          item: { pk: WA_KEYS.switch, sk: "CURRENT", ...record },
          ifVersion: input.expectedVersion,
        },
        {
          table: deps.tables.config,
          item: { pk: WA_KEYS.switch, sk: versionSk(version), ...record },
          ifNew: true,
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.json({ value: input.value, version });
    }),
  );

  connectorRoutes(router, laneTools);
  templateRoutes(router, laneTools);
  recipientRoutes(router, laneTools);
  // Phase 2: triggers, firing log, groups and limits (admin) and in-app alerts (tools.me).
  triggerRoutes(router, laneTools);
  app.use(WA_BASE, router);
}
