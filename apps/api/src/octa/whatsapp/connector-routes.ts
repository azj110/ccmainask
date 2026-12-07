import type express from "express";
import { z } from "zod";
import { deps } from "../platform/store.js";
import { WaError } from "./connector.js";
import { healthSnapshot, readTestRecord, WA_CONNECTOR_KEYS } from "./health.js";
import { waHooks } from "./hooks.js";
import { versionSk, WA_KEYS } from "./keys.js";
import { configureConnector, GRAPH_VERSION, META_ID } from "./meta-client.js";
import { secretsPresent } from "./secrets.js";
import { sendTextWhatsApp, sendWhatsApp } from "./send.js";
import type { WaTools } from "./tools.js";
import type { WaConnection } from "./types.js";

// W1.6: the one send path, installed when routes.ts loads this file.
waHooks.send = sendWhatsApp;
// C1: free text inside the reply window, under the same rules where they apply.
waHooks.sendText = sendTextWhatsApp;

const connectionBody = z
  .object({
    value: z
      .object({
        wabaId: z.string().regex(META_ID),
        phoneNumberId: z.string().regex(META_ID),
        appId: z.string().regex(META_ID),
        graphVersion: z.string().regex(GRAPH_VERSION),
      })
      .strict(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();
const emptyBody = z.object({}).strict();

const FIELDS = ["wabaId", "phoneNumberId", "appId", "graphVersion"] as const;

/**
 * Connection settings, Test connection and the health panel (W1.1, W1.2, W1.5). Every route here
 * is behind the admin gate in routes.ts. No route returns or accepts a secret: the screen learns
 * only whether each one is present.
 */
export function connectorRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;

  // Installs the Graph API connector for every admin WhatsApp route (templates included, which
  // mount after this) once connection settings and the token exist. Never blocks a request.
  router.use(async (_req, _res, next) => {
    try {
      await configureConnector();
    } catch {
      /* Unreadable settings: the connector stays as it was and refuses. */
    }
    next();
  });

  router.get(
    "/connection",
    ctx.guarded(async (_req, res) => {
      const current = await deps.db.get(
        deps.tables.config,
        WA_KEYS.connection,
        "CURRENT",
      );
      const test = await readTestRecord();
      res.json({
        value: (current?.value as WaConnection | undefined) ?? null,
        version: Number(current?.version ?? 0),
        secrets: await secretsPresent(),
        lastTestOkAt: test.okAt ?? null,
      });
    }),
  );

  router.put(
    "/connection",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(connectionBody, req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      const prev = await deps.db.get(
        deps.tables.config,
        WA_KEYS.connection,
        "CURRENT",
      );
      const before = (prev?.value ?? {}) as Partial<WaConnection>;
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
          action: "whatsapp.connection",
          detail: {
            version,
            changed: FIELDS.filter((f) => before[f] !== input.value[f]),
          },
        }),
        {
          table: deps.tables.config,
          item: { pk: WA_KEYS.connection, sk: "CURRENT", ...record },
          ifVersion: input.expectedVersion,
        },
        {
          table: deps.tables.config,
          item: { pk: WA_KEYS.connection, sk: versionSk(version), ...record },
          ifNew: true,
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      await configureConnector();
      res.json({ value: input.value, version });
    }),
  );

  router.post(
    "/connection/test",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      if (!tools.parse(emptyBody, req.body ?? {}, res)) return;
      const { userId } = tools.caller(res);
      const at = deps.now().toISOString();
      const prev = await readTestRecord();
      const { connector, missing } = await configureConnector();
      let result:
        | {
            ok: true;
            health: Awaited<ReturnType<typeof connector.getPhoneHealth>>;
          }
        | { ok: false; reason: string };
      if (missing) result = { ok: false, reason: missing };
      else
        try {
          result = { ok: true, health: await connector.getPhoneHealth() };
        } catch (e) {
          result = {
            ok: false,
            reason: e instanceof WaError ? e.code : "meta_unreachable",
          };
        }
      const item = result.ok
        ? { okAt: at, health: result.health }
        : {
            ...(prev.okAt ? { okAt: prev.okAt } : {}),
            ...(prev.health ? { health: prev.health } : {}),
            failedAt: at,
            reason: result.reason,
          };
      await deps.db.transact([
        tools.auditWrite({
          actor: userId,
          action: "whatsapp.connection_test",
          detail: result.ok
            ? { ok: true }
            : { ok: false, reason: result.reason },
        }),
        {
          table: deps.tables.config,
          item: { pk: WA_CONNECTOR_KEYS.test, sk: "CURRENT", ...item },
        },
      ]);
      res.json(
        result.ok
          ? { ok: true, health: result.health, testedAt: at }
          : { ok: false, reason: result.reason, testedAt: at },
      );
    }),
  );

  router.get(
    "/health",
    ctx.guarded(async (_req, res) => {
      res.json(await healthSnapshot());
    }),
  );
}
