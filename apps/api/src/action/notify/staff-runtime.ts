/**
 * Production wiring for staff WhatsApp (lane am-staff-wa). Tests never load this file.
 *
 * - Templates go through `waHooks.send` (sendWhatsApp: obeys `whatsappSendingOn()`, consent and the hourly
 *   budget). A staff template is the sendable WhatsApp template whose Meta name is `staff_<template>` (or a
 *   later `_v<n>` version of it).
 * - Free text (C1, lane am-wa-push): `waHooks.sendText` (sendTextWhatsApp: the same switch, recipient and hourly
 *   budget rules), with the messenger's reply buttons as interactive buttons. Meta refusing a shut window comes
 *   back as `window_closed`, and the messenger then uses the template or email.
 * - The email fallback is am-review's email Notify with the channel preference set aside; it still obeys
 *   `notify.email_enabled`.
 *
 * The integrator wires: `installStaffWhatsApp({ openItems, worklistSink })` once at API start (after the
 * WhatsApp routes have installed `waHooks`), `productionStaffNotify()` as the ledger's Notify in place of
 * `productionEmailNotify()`, and `staffMessenger()` into am-worklist.
 */
import type {
  Notify,
  OpenWorklistItems,
  StaffMessenger,
  StaffTemplate,
  WorklistReplySink,
} from "../contracts.js";
import { checkScope } from "../scope.js";
import { ActionStore } from "../ledger/store.js";
import { SettingsService } from "../settings/service.js";
import { productionEmailNotify } from "../review/runtime.js";
import { productionPrincipal, productionToolsDeps } from "../tools/runtime.js";
import { combineNotify, createEmailNotify } from "./email.js";
import {
  STAFF_SEND_REASON,
  staffWhatsApp,
  type StaffWhatsApp,
} from "./whatsapp.js";
import { handleStaffInbound } from "./staff-replies.js";
import { deps as platform } from "../../octa/platform/store.js";
import {
  getOctaUser,
  listUsers,
  normalizePhone,
} from "../../octa/platform/users.js";
import { UNIT_BY_KEY } from "../../octa/units.js";
import { waHooks } from "../../octa/whatsapp/hooks.js";
import { whatsappSendingOn } from "../../octa/whatsapp/switch.js";
import { staffHooks } from "../../octa/whatsapp/webhook.js";

function settings() {
  return new SettingsService({
    db: platform.db,
    table: platform.tables.config,
    scopeCheck: checkScope,
    notify: async () => ({ delivered: [], failed: [] }),
    processAdmins: async () => [],
  });
}

/** The sendable version of a staff template: Meta name `staff_<template>`, or a later `_v<n>` of it. */
export async function staffTemplateFor(t: StaffTemplate) {
  const name = new RegExp(`^staff_${t}(_v\\d+)?$`);
  const hit = (await waHooks.templates.listSendable())
    .filter((x) => name.test(x.metaName))
    .sort((a, b) => b.version - a.version)[0];
  return hit ? waHooks.templates.sendable(hit.templateId) : null;
}

/** The staff channel on the platform's config table (cheap to build: its state lives in the table). */
export function productionStaffWhatsApp(): StaffWhatsApp {
  const db = platform.db;
  const table = platform.tables.config;
  const now = () => platform.now();
  const s = settings();
  const store = new ActionStore(db, table);
  const user = async (userId: string) => {
    const u = await getOctaUser(userId);
    return u
      ? {
          userId,
          email: u.email ?? null,
          channel: u.channel ?? ("email" as const),
          disabled: u.disabled === true,
        }
      : null;
  };
  return staffWhatsApp({
    db,
    table,
    now,
    settings: s,
    person: user,
    sendTemplate: (r) => waHooks.send(r),
    templateFor: staffTemplateFor,
    sendText: (r) =>
      waHooks.sendText({
        userId: r.userId,
        body: r.body,
        ...(r.buttons?.length
          ? { buttons: r.buttons.map((b) => ({ id: b.id, title: b.label })) }
          : {}),
        reason: STAFF_SEND_REASON,
        requestKey: r.requestKey,
      }),
    sendingOn: whatsappSendingOn,
    email: createEmailNotify({
      db,
      table,
      now,
      settings: s,
      sendMail: platform.sendMail,
      appUrl: platform.appUrl,
      recipient: async (userId) => {
        const u = await user(userId);
        return u ? { ...u, channel: "email" } : null;
      },
      action: (id) => store.get(id),
    }),
    actionFacts: async (id) => {
      const a = await store.get(id);
      return a
        ? {
            unit: UNIT_BY_KEY.get(a.unitKey)?.label ?? a.unitKey,
            due: a.dueDate,
          }
        : null;
    },
  });
}

/** The contract's StaffMessenger, for am-worklist. */
export const staffMessenger = (): StaffMessenger =>
  productionStaffWhatsApp().messenger;

/** The ledger's Notify: email and WhatsApp, each following the person's channel preference. */
export const productionStaffNotify = (): Notify =>
  combineNotify(productionEmailNotify(), productionStaffWhatsApp().notify);

async function userByPhone(e164: string): Promise<string | null> {
  const phone = /^\+91([6-9]\d{9})$/.exec(e164)?.[1];
  if (!phone) return null;
  const hits = (await listUsers()).filter(
    (u) => !u.disabled && u.phone && normalizePhone(u.phone) === phone,
  );
  // users.ts keeps phones unique; two would be ambiguous, so neither is assumed.
  return hits.length === 1 ? hits[0]!.userId : null;
}

let installed = false;

/** Once per process: the webhook's staff hooks and the staff share guard around the send path. */
export function installStaffWhatsApp(worklist: {
  openItems: OpenWorklistItems;
  worklistSink: WorklistReplySink;
  listOpened?: (userId: string) => Promise<void>; // am-worklist-ui
}): void {
  if (installed) return;
  installed = true;
  const wa = productionStaffWhatsApp();
  waHooks.send = wa.guardOtherSends(waHooks.send);
  staffHooks.status = (e) => wa.onStatus(e);
  staffHooks.inbound = (m) =>
    handleStaffInbound(
      {
        wa,
        settings: settings(),
        now: () => platform.now(),
        userByPhone,
        principal: (userId) =>
          productionPrincipal(userId, { sessionAdmin: false, analyst: false }),
        tools: productionToolsDeps,
        ...worklist,
      },
      m,
    );
}

/** The hourly scheduled job: sends what quiet hours held once they are over. */
export async function runStaffFlushJob() {
  return productionStaffWhatsApp().flush();
}
