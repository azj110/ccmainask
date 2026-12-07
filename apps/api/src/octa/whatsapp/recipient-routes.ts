import { randomBytes, randomUUID } from "node:crypto";
import type express from "express";
import { z } from "zod";
import { deps, istDate, type Put } from "../platform/store.js";
import { listUsers, userIdSchema, userUnits } from "../platform/users.js";
import {
  checkRecipient,
  consentHistory,
  maskNumber,
  onKeyword,
  readConsent,
  readUser,
  userPhone,
  writeConsent,
  type StoredConsent,
} from "./consent.js";
import {
  countsForDay,
  DELIVERY_STATUSES,
  daysBetween,
  MAX_LOG_DAYS,
  onDeliveryStatus,
  queryDelivery,
  recordDelivery,
} from "./delivery-log.js";
import { waHooks } from "./hooks.js";
import { optInPolicy } from "./opt-in-policy.js";
import { SAMPLE_PDF } from "./meta-client.js";
import type { WaTools } from "./tools.js";
import type { SendOutcome } from "./types.js";

type AuditWrite = WaTools["auditWrite"];

/**
 * Until routes.ts hands us the platform's audit writer, the same shape as platform-routes.ts
 * (append-only, partition per IST day). Used only by hooks that run before the routes mount.
 */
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

// Lane wa-recipients installs its hooks when this file loads (routes.ts imports it).
waHooks.recipients = {
  check: checkRecipient,
  onKeyword: (phone, keyword, sentAt) =>
    onKeyword(phone, keyword, auditWrite, sentAt),
};
waHooks.delivery = {
  record: recordDelivery,
  onStatus: onDeliveryStatus,
  countsForDay,
};

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) =>
      !Number.isNaN(Date.parse(d + "T00:00:00Z")) &&
      new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d,
  );
/** One line of plain text: no newlines, no control characters. */
const oneLine = (max: number) =>
  z
    .string()
    .max(max)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]*$/);

const adminConsentBody = z
  .object({
    state: z.enum(["opted_in", "opted_out"]),
    givenOn: isoDay,
    method: z.enum(["written_form", "email", "in_app"]),
    note: oneLine(200).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();
const selfConsentBody = z
  .object({
    state: z.enum(["opted_in", "opted_out"]),
    expectedVersion: z.number().int().min(0),
  })
  .strict();
/**
 * No target and no values in the body, ever: a test goes to the caller's own record with the
 * catalogue's sample values, so nothing typed (a patient's name, say) can reach WhatsApp.
 */
const testSendBody = z
  .object({ templateId: z.string().min(1).max(128) })
  .strict();
const logQuery = z
  .object({
    from: isoDay,
    to: isoDay,
    status: z.enum(DELIVERY_STATUSES).optional(),
    templateId: z.string().min(1).max(128).optional(),
    userId: userIdSchema.optional(),
  })
  .strict();

/** What the screens see of a consent record. */
const publicConsent = (c: StoredConsent) =>
  c.state === "none"
    ? { state: "none" as const }
    : {
        state: c.state,
        at: c.at,
        by: c.by,
        ...(c.method ? { method: c.method } : {}),
        ...(c.givenOn ? { givenOn: c.givenOn } : {}),
        ...(c.note ? { note: c.note } : {}),
      };

/**
 * Routes for recipients, consent, My WhatsApp (on `tools.me`, any signed-in user, own record only),
 * test send and the delivery log (W3.1–W3.6). Every route on `router` is already behind the admin
 * gate in routes.ts; `tools.caller(res)` says who passed it.
 */
export function recipientRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;
  auditWrite = tools.auditWrite;

  // W3.1 every active user, masked number, consent state and when.
  router.get(
    "/recipients",
    ctx.guarded(async (_req, res) => {
      const users = (await listUsers()).filter((u) => !u.disabled);
      const recipients = await Promise.all(
        users.map(async (u) => {
          const consent = await readConsent(u.userId);
          const phone = userPhone(u);
          return {
            userId: u.userId,
            displayName: u.displayName,
            role: u.role,
            units: await userUnits(u),
            ...(u.clusterKey ? { clusterKey: u.clusterKey } : {}),
            number: maskNumber(phone),
            numberValid: phone !== null,
            consent: publicConsent(consent),
            version: consent.version,
          };
        }),
      );
      recipients.sort((a, b) => a.displayName.localeCompare(b.displayName));
      res.json({
        recipients,
        me: tools.caller(res).userId,
        requireOptIn: await optInPolicy.requireOptIn(),
      });
    }),
  );

  router.get(
    "/recipients/:userId/consent/history",
    ctx.guarded(async (req, res) => {
      const userId = tools.parse(userIdSchema, req.params.userId, res);
      if (!userId) return;
      res.json({
        history: (await consentHistory(userId)).map(publicConsent),
      });
    }),
  );

  // W3.2 an admin records or withdraws consent for a user.
  router.put(
    "/recipients/:userId/consent",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const userId = tools.parse(userIdSchema, req.params.userId, res);
      if (!userId) return;
      const input = tools.parse(adminConsentBody, req.body, res);
      if (!input) return;
      if (input.givenOn > istDate(deps.now()))
        return void res.status(400).json({ error: "future_date" });
      const found = await readUser(userId);
      if (!found) return void res.status(404).json({ error: "no_user" });
      if (input.state === "opted_in") {
        if (found.user.disabled === true)
          return void res.status(400).json({ error: "inactive" });
        if (!userPhone(found.user))
          return void res.status(400).json({ error: "no_number" });
      }
      const current = await readConsent(userId);
      if (current.version !== input.expectedVersion)
        return void res.status(409).json({ error: "version_conflict" });
      const written = await writeConsent(
        {
          userId,
          state: input.state,
          method: input.method,
          givenOn: input.givenOn,
          ...(input.note ? { note: input.note } : {}),
          by: tools.caller(res).userId,
          via: "admin",
          expectedVersion: input.expectedVersion,
        },
        tools.auditWrite,
        current.state,
      );
      if (!written)
        return void res.status(409).json({ error: "version_conflict" });
      res.json({ consent: publicConsent(written), version: written.version });
    }),
  );

  // W3.3 My WhatsApp: the caller's own record only. The id comes from the session, never the request.
  tools.me.get(
    "/consent",
    ctx.guarded(async (_req, res) => {
      const { userId } = tools.caller(res);
      const found = await readUser(userId);
      const phone = userPhone(found?.user);
      const consent = await readConsent(userId);
      res.json({
        number: maskNumber(phone),
        numberValid: phone !== null,
        active: !!found && found.user.disabled !== true,
        consent: publicConsent(consent),
        version: consent.version,
        requireOptIn: await optInPolicy.requireOptIn(),
      });
    }),
  );
  tools.me.put(
    "/consent",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(selfConsentBody, req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      const found = await readUser(userId);
      if (!found) return void res.status(404).json({ error: "no_user" });
      if (input.state === "opted_in") {
        if (found.user.disabled === true)
          return void res.status(400).json({ error: "inactive" });
        if (!userPhone(found.user))
          return void res.status(400).json({ error: "no_number" });
      }
      const current = await readConsent(userId);
      if (current.version !== input.expectedVersion)
        return void res.status(409).json({ error: "version_conflict" });
      const written = await writeConsent(
        {
          userId,
          state: input.state,
          method: "in_app",
          by: userId,
          via: "self",
          expectedVersion: input.expectedVersion,
        },
        tools.auditWrite,
        current.state,
      );
      if (!written)
        return void res.status(409).json({ error: "version_conflict" });
      res.json({ consent: publicConsent(written), version: written.version });
    }),
  );

  // W3.5 test send: the templates the picker offers.
  router.get(
    "/test-send/templates",
    ctx.guarded(async (_req, res) => {
      res.json({ templates: await waHooks.templates.listSendable() });
    }),
  );

  // W3.5 test send: what the picker needs to know about a sendable template.
  router.get(
    "/test-send/template",
    ctx.guarded(async (req, res) => {
      const templateId = tools.parse(
        z.string().min(1).max(128),
        req.query.templateId,
        res,
      );
      if (!templateId) return;
      const v = await waHooks.templates.sendable(templateId);
      if (!v)
        return void res.status(404).json({ error: "template_not_sendable" });
      const samples = await waHooks.templates.samples();
      res.json({
        templateId: v.templateId,
        version: v.version,
        metaName: v.metaName,
        language: v.language,
        fields: v.fields,
        samples: Object.fromEntries(v.fields.map((f) => [f, samples[f] ?? ""])),
      });
    }),
  );

  // W3.5 test send: always to the caller's own record, through the one send path (W1.6).
  router.post(
    "/test-send",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(testSendBody, req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      const version = await waHooks.templates.sendable(input.templateId);
      if (!version)
        return void res.status(400).json({ error: "template_not_sendable" });
      const samples = await waHooks.templates.samples();
      const values = Object.fromEntries(
        version.fields.map((f) => [f, samples[f] ?? ""]),
      );
      let outcome: SendOutcome;
      try {
        outcome = await waHooks.send({
          userId,
          templateId: input.templateId,
          values,
          // A document-header template needs a PDF: a test uses the built-in placeholder.
          ...(version.header.type === "document"
            ? {
                document: {
                  filename: "sample.pdf",
                  bytes: new Uint8Array(SAMPLE_PDF),
                },
              }
            : {}),
          reason: { kind: "test", by: userId },
          requestKey: `test-${randomUUID()}`,
        });
      } catch {
        // It may or may not have gone: say so, never retry.
        outcome = { status: "uncertain", reasonCode: "send_error" };
      }
      await deps.db.transact([
        tools.auditWrite({
          actor: userId,
          action: "whatsapp.test_send",
          // Codes only: never the values.
          detail: {
            templateId: input.templateId,
            templateVersion: version.version,
            status: outcome.status,
            ...("reasonCode" in outcome
              ? { reasonCode: outcome.reasonCode }
              : {}),
            ...(outcome.deliveryId ? { deliveryId: outcome.deliveryId } : {}),
          },
        }),
      ]);
      res.json({ outcome });
    }),
  );

  // W3.6 delivery log: masked numbers, names, status trail; never message text.
  router.get(
    "/delivery",
    ctx.guarded(async (req, res) => {
      const q = tools.parse(logQuery, req.query, res);
      if (!q) return;
      if (q.from > q.to)
        return void res.status(400).json({ error: "bad_range" });
      if (daysBetween(q.from, q.to).length > MAX_LOG_DAYS)
        return void res.status(400).json({ error: "range_too_long" });
      const [{ records, truncated }, users] = await Promise.all([
        queryDelivery(q),
        listUsers(),
      ]);
      const names = new Map(users.map((u) => [u.userId, u.displayName]));
      res.json({
        records: records.map(({ numberTail, ...r }) => ({
          ...r,
          name: names.get(r.userId) ?? null,
          number: numberTail ? "******" + numberTail : null,
        })),
        truncated,
      });
    }),
  );
}
