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

/**
 * am-audit-rules' automatic CRM writes on am-crm-adapter's adapter. Journeys hand off nothing until
 * am-journey-engine merges and passes its approved-journey read here.
 */
async function automatic() {
  const [{ productionToolsDeps }, { crmFor }, { automaticWrites }, wl] =
    await Promise.all([
      import("./tools/runtime.js"),
      import("./crm/tools.js"),
      import("./audit/auto-writes.js"),
      import("./worklist/store.js"),
    ]);
  const d = await productionToolsDeps();
  const crm = await crmFor(d);
  const items = new wl.WorklistStore(d.db, d.table);
  return automaticWrites({
    crm: crm.adapter,
    settings: d.settings,
    // --- am-journey-engine --- only a journey whose current version is approved may hand off (US-3.8, 4.13)
    journeys: {
      isApproved: async (id) =>
        (
          await (await import("./journeys/engine/tools.js")).journeysFor(d)
        ).isApproved(id),
    },
    // --- end am-journey-engine ---
    worklistItem: async (id) => (await items.item(id))?.item ?? null,
    lockedRecord: d.lockedRecord,
    now: d.now,
  });
}

// --- am-journey-engine --- the hand-off's CRM call task (US-3.16) and the scheduled journey run
export const journeyAutomatic = () => automatic();
export async function runJourneys() {
  await wireActionChannels();
  return (await import("./journeys/engine/runtime.js")).runJourneyJob();
}
// --- end am-journey-engine ---

/** am-crm-adapter R-1: the scheduled bulk-transfer run (batches, allowed hours, pause on failure). */
export async function runCrmTransfers() {
  const { productionToolsDeps } = await import("./tools/runtime.js");
  const { crmFor } = await import("./crm/tools.js");
  return (await crmFor(await productionToolsDeps())).transfers.runAll();
}

export function wireActionChannels(): Promise<void> {
  wired ??= (async () => {
    const [staff, worklist] = await Promise.all([
      import("./notify/staff-runtime.js"),
      import("./worklist/run.js"),
    ]);
    staff.installStaffWhatsApp({
      openItems: worklist.openWorklistItems(),
      // am-audit-rules US-4.14: an SLM's own call-back reply sets the follow-up date through the CRM adapter,
      // within the automatic-write limits (switch `audit.auto.slm_follow_up`, route `crm.route.set_follow_up`).
      worklistSink: worklist.worklistReplySink({
        onCallBack: async (item) => (await automatic()).followUpFromReply(item),
      }),
      // --- am-worklist-ui --- a WhatsApp "Show list" counts as opening the list
      listOpened: worklist.worklistListOpened(),
      // --- end am-worklist-ui ---
    });
    // --- am-journey-engine --- patient replies after staff replies; other sends stop at the patient share
    await (
      await import("./journeys/engine/runtime.js")
    ).installJourneyChannels();
    // --- end am-journey-engine ---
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
