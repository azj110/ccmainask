import { randomBytes } from "node:crypto";
import type express from "express";
import { z } from "zod";
import { deps, istDate, type Put } from "../../platform/store.js";
import { readUser } from "../consent.js";
import type { WaTools } from "../tools.js";
import {
  acknowledgeAlert,
  ALERT_ID,
  canSee,
  escalateAlert,
  getAlert,
  LIST_MAX,
  listAlerts,
  recordAlert,
  resolveAlert,
  viewerOf,
  type AuditWrite,
  type Change,
} from "./alerts.js";
import { trgHooks } from "./hooks.js";

/**
 * Lane trg-alerts (PRD-phase2 T5.6, docs/whatsapp/TRIGGERS-API.md "In-app alerts"): the store,
 * the caller's own alert list, acknowledge with a reason (which stops escalation: the actions lane
 * escalates only open alerts), and resolve. Every route is on `tools.me` (any signed-in user) and
 * shows only alerts for units the caller's profile already lets them see; an alert they cannot see
 * answers 404, so ids cannot be probed. `router` (admin) is not used by this lane.
 */

/** Until the routes mount, the platform's audit shape (append-only, partition per IST day). */
let auditWrite: AuditWrite = (event) => {
  const now = deps.now();
  const at = now.toISOString();
  return {
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istDate(now)}`,
      sk: `${at}#${randomBytes(12).toString("hex")}`,
      at,
      ...event,
    },
    ifNew: true,
  } satisfies Put;
};

// Installed when this file loads (routes.ts → triggers/index.ts imports it).
trgHooks.alerts = {
  record: (alert) => recordAlert(alert, auditWrite),
  get: getAlert,
  escalated: (alertId, step) => escalateAlert(alertId, step, auditWrite),
};

/** One line of plain text: no newlines, no control characters. */
const oneLine = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f\u2028\u2029]*$/);

const listQuery = z
  .object({
    status: z.enum(["open", "acknowledged", "resolved"]).optional(),
    unit: z
      .string()
      .regex(/^[a-z0-9_][a-z0-9_-]{0,63}$/)
      .optional(),
  })
  .strict();
const ackBody = z.object({ reason: oneLine(1, 300) }).strict();
const resolveBody = z.object({ note: oneLine(0, 300).optional() }).strict();
const alertIdParam = z.string().regex(ALERT_ID);

const clusterOf = async (userId: string) => {
  const key = (await readUser(userId))?.user.clusterKey;
  return typeof key === "string" ? key : undefined;
};

export function alertsRoutes(router: express.Router, tools: WaTools): void {
  void router;
  const { ctx, me } = tools;
  auditWrite = tools.auditWrite;
  const viewer = (res: express.Response) =>
    viewerOf(tools.caller(res), clusterOf);

  me.get(
    "/alerts",
    ctx.guarded(async (req, res) => {
      const q = tools.parse(listQuery, req.query, res);
      if (!q) return;
      const alerts = await listAlerts(await viewer(res), q);
      res.json({ alerts: alerts.slice(0, LIST_MAX) });
    }),
  );

  me.get(
    "/alerts/count",
    ctx.guarded(async (_req, res) => {
      const open = await listAlerts(await viewer(res), { status: "open" });
      res.json({ open: open.length });
    }),
  );

  /** The alert's id if the caller can see it; otherwise 404 is written and null returned. */
  const visible = async (req: express.Request, res: express.Response) => {
    const id = alertIdParam.safeParse(req.params.id);
    const alert = id.success ? await getAlert(id.data) : null;
    if (!alert || !canSee(await viewer(res), alert)) {
      res.status(404).json({ error: "not_found" });
      return null;
    }
    return alert.alertId;
  };
  const answer = (res: express.Response, out: Change) => {
    if (out.ok) return void res.json(out.alert);
    res
      .status(out.error === "not_found" ? 404 : 409)
      .json({ error: out.error });
  };

  me.post(
    "/alerts/:id/acknowledge",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(ackBody, req.body, res);
      if (!input) return;
      const id = await visible(req, res);
      if (!id) return;
      const { userId } = tools.caller(res);
      answer(
        res,
        await acknowledgeAlert(id, userId, input.reason, tools.auditWrite),
      );
    }),
  );

  me.post(
    "/alerts/:id/resolve",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(resolveBody, req.body ?? {}, res);
      if (!input) return;
      const id = await visible(req, res);
      if (!id) return;
      const { userId } = tools.caller(res);
      answer(
        res,
        await resolveAlert(
          id,
          userId,
          input.note || undefined,
          tools.auditWrite,
        ),
      );
    }),
  );
}
