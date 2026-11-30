import type express from "express";
import type { z } from "zod";
import type { OctaContext, OctaPrincipal } from "../context.js";
import type { OctaProfile } from "../platform-routes.js";
import type { Put } from "../platform/store.js";

/** Who is asking, once the gate in routes.ts has let them through. */
export type WaCaller = {
  principal: OctaPrincipal;
  profile: OctaProfile;
  userId: string;
};

/**
 * What each WhatsApp router gets from routes.ts. Every route on the router passed to a lane is
 * behind the admin gate; `caller(res)` returns who passed it.
 */
export type WaTools = {
  ctx: OctaContext;
  /**
   * Routes for a signed-in user's own record, mounted at /api/octa/whatsapp/me behind the
   * signed-in gate only. Never put an admin route here.
   */
  me: express.Router;
  /** JSON body parser with the platform's 400 on bad JSON. */
  body: (express.RequestHandler | express.ErrorRequestHandler)[];
  caller: (res: express.Response) => WaCaller;
  /** Validates or writes 400 and returns null. */
  parse: <T>(
    schema: z.ZodType<T>,
    value: unknown,
    res: express.Response,
  ) => T | null;
  /** An audit row to put in the same transaction as the write it records. */
  auditWrite: (event: {
    actor: string;
    action: string;
    detail: Record<string, unknown>;
  }) => Put;
};
