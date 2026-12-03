import type express from "express";
import { z } from "zod";
import { deps } from "../../platform/store.js";
import { listUsers } from "../../platform/users.js";
import { versionSk } from "../keys.js";
import type { WaTools } from "../tools.js";
import { act, runActionsTick, wouldSend } from "./actions.js";
import { getRun, listRuns } from "./firing-log.js";
import { trgHooks } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import { LimitsSetting, loadLimits } from "./limits.js";
import { GroupsSetting, loadGroups } from "./recipients.js";

/**
 * Lane trg-actions (docs/whatsapp/lanes/trg-actions.md): Recipient resolution, WhatsApp and email
 * sends, report attachments, limits (cooldown, re-arm, quiet hours, daily cap, digest), escalation,
 * firing log. Installs trgHooks.actions when this file loads. The engine lane's runner calls
 * `runActionsTick` every tick (held messages, escalations, digests).
 * `router` is behind the admin gate at /api/octa/whatsapp; `tools.me` is for any signed-in
 * user's own view (never admin data).
 */
trgHooks.actions = { act, wouldSend, tick: runActionsTick };
export { runActionsTick };

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const runsQuery = z
  .object({
    from: isoDay.optional(),
    to: isoDay.optional(),
    triggerId: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
      .optional(),
    verdict: z.enum(["fired", "clear", "not_checked"]).optional(),
  })
  .strict();
const runIdParam = z.string().regex(/^[A-Za-z0-9:_.-]{1,128}$/);
const DAY = 86_400_000;

const putBody = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ value, expectedVersion: z.number().int().min(0) }).strict();

/** CURRENT + V#, the audit row in the same transaction; false on a stale version. */
async function saveVersioned(
  tools: WaTools,
  pk: string,
  value: unknown,
  expectedVersion: number,
  actor: string,
  action: string,
  detail: Record<string, unknown>,
): Promise<boolean> {
  const version = expectedVersion + 1;
  const record = {
    value,
    version,
    updatedBy: actor,
    updatedAt: deps.now().toISOString(),
  };
  return deps.db.transact([
    tools.auditWrite({ actor, action, detail: { version, ...detail } }),
    {
      table: deps.tables.config,
      item: { pk, sk: "CURRENT", ...record },
      ifVersion: expectedVersion,
    },
    {
      table: deps.tables.config,
      item: { pk, sk: versionSk(version), ...record },
      ifNew: true,
    },
  ]);
}

export function actionsRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;

  router.get(
    "/trigger-groups",
    ctx.guarded(async (_req, res) => {
      res.json(await loadGroups());
    }),
  );
  router.put(
    "/trigger-groups",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(putBody(GroupsSetting), req.body, res);
      if (!input) return;
      const known = new Set((await listUsers()).map((u) => u.userId));
      const unknown = input.value.groups.flatMap((g) =>
        g.users.filter((u) => !known.has(u)),
      );
      if (unknown.length)
        return void res.status(400).json({
          error: "invalid",
          message: "Every member must be a user.",
          fields: { "value.groups": `Unknown users: ${unknown.length}` },
        });
      const { userId } = tools.caller(res);
      const ok = await saveVersioned(
        tools,
        TRG_KEYS.groups,
        input.value,
        input.expectedVersion,
        userId,
        "whatsapp.trigger_groups",
        {
          groups: input.value.groups.length,
          ids: input.value.groups.map((g) => g.id),
          members: input.value.groups.reduce((n, g) => n + g.users.length, 0),
        },
      );
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.json({ value: input.value, version: input.expectedVersion + 1 });
    }),
  );

  router.get(
    "/trigger-limits",
    ctx.guarded(async (_req, res) => {
      res.json(await loadLimits());
    }),
  );
  router.put(
    "/trigger-limits",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(putBody(LimitsSetting), req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      const ok = await saveVersioned(
        tools,
        TRG_KEYS.limits,
        input.value,
        input.expectedVersion,
        userId,
        "whatsapp.trigger_limits",
        {
          dailyCap: input.value.dailyCap,
          digestTemplate: !!input.value.digestTemplateId,
        },
      );
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.json({ value: input.value, version: input.expectedVersion + 1 });
    }),
  );

  router.get(
    "/trigger-runs",
    ctx.guarded(async (req, res) => {
      const q = tools.parse(runsQuery, req.query, res);
      if (!q) return;
      const today = new Date(deps.now().getTime() + 330 * 60_000)
        .toISOString()
        .slice(0, 10);
      const to = q.to ?? today;
      const from =
        q.from ??
        new Date(Date.parse(`${to}T00:00:00Z`) - 6 * DAY)
          .toISOString()
          .slice(0, 10);
      const span = (Date.parse(to) - Date.parse(from)) / DAY;
      if (span < 0 || span > 30)
        return void res.status(400).json({
          error: "invalid",
          message: "Pick at most 31 days, from before to.",
          fields: { from: "At most 31 days" },
        });
      res.json({
        runs: await listRuns({
          from,
          to,
          ...(q.triggerId ? { triggerId: q.triggerId } : {}),
          ...(q.verdict ? { verdict: q.verdict } : {}),
        }),
      });
    }),
  );
  router.get(
    "/trigger-runs/:runId",
    ctx.guarded(async (req, res) => {
      const runId = runIdParam.safeParse(req.params.runId);
      if (!runId.success)
        return void res.status(404).json({ error: "not_found" });
      const found = await getRun(runId.data);
      if (!found) return void res.status(404).json({ error: "not_found" });
      res.json(found);
    }),
  );
}
