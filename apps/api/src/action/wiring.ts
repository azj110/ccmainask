/**
 * Integrator wiring for the Action MCP channels (2026-12-07). The lanes built each side against the
 * contracts; this joins them once per process:
 * - the staff WhatsApp hooks (webhook replies, delivery status, the staff share guard on other sends),
 *   with am-worklist's reply sink and open items;
 * - the ledger's Notify: email and WhatsApp, each following the person's channel preference;
 * - am-worklist's messenger: am-staff-wa's StaffMessenger.
 * Nothing here sends by itself: email obeys `notify.email_enabled` (off by default) and WhatsApp obeys
 * `whatsappSendingOn()` (off until DEPLOY.md).
 * Imports are dynamic because staff-runtime reads tools/runtime, which reads this module.
 */
import type { Notify, StaffMessenger } from "./contracts.js";

let wired: Promise<void> | null = null;

export function wireActionChannels(): Promise<void> {
  wired ??= (async () => {
    const [staff, worklist] = await Promise.all([
      import("./notify/staff-runtime.js"),
      import("./worklist/run.js"),
    ]);
    staff.installStaffWhatsApp({
      openItems: worklist.openWorklistItems(),
      worklistSink: worklist.worklistReplySink(),
    });
  })();
  return wired;
}

/** The production ledger Notify, with the channels wired. */
export async function productionNotify(): Promise<Notify> {
  await wireActionChannels();
  return (await import("./notify/staff-runtime.js")).productionStaffNotify();
}

/** The production StaffMessenger for the worklist, with the channels wired. */
export async function productionMessenger(): Promise<StaffMessenger> {
  await wireActionChannels();
  return (await import("./notify/staff-runtime.js")).staffMessenger();
}
