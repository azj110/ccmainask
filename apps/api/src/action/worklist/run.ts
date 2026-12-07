/**
 * Production wiring for the worklist (lane am-worklist): the scheduled Lambda calls `runWorklistJob(env)`
 * hourly. Read-only on Redshift (cc_ai, through the connector's runner); writes go to the platform config
 * table. Every unit starts with `worklist.enabled` off, so nothing is built or sent until a pilot unit is on.
 *
 * Staff messages: until am-staff-wa's WhatsApp StaffMessenger is merged, `loggingMessenger` logs that a message
 * was due (template and reference kind only, no text) and reports it held, so no item counts as sent. The
 * integrator passes the real messenger; `worklistReplySink` and `openWorklistItems` are what it hands to
 * am-staff-wa's webhook.
 */
import type {
  OpenWorklistItems,
  StaffMessenger,
  WorklistReplySink,
} from "../contracts.js";
import { jobDeps } from "../jobs/run.js";
import { productionNotify } from "../wiring.js";
import { deps as platform } from "../../octa/platform/store.js";
import { listUsers, userUnits } from "../../octa/platform/users.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import { runWorklist, type SlmPerson, type WorklistReport } from "./jobs.js";
import { createOpenItems, createReplySink, type ReplyHooks } from "./reply.js";
import { sqlLeadSource } from "./source.js";
import { WorklistStore } from "./store.js";
import { istDay } from "../settings/calendar.js"; // am-worklist-ui
// --- am-crm-adapter --- confirmed CRM writes (reassign, follow-up) count at once: a moved lead is on the new SLM's next list
import { knownWriteDays, withKnownWrites } from "../crm/known.js";
import { CrmStore } from "../crm/store.js";
// --- end am-crm-adapter ---

/** Stand-in until am-staff-wa: logs the template and reference kind, sends nothing. */
export const loggingMessenger: StaffMessenger = async (m) => {
  console.log(
    JSON.stringify({
      event: "action_staff_message_pending",
      template: m.template ?? null,
      ref: m.ref.kind,
    }),
  );
  return { status: "held", reason: "staff messenger not connected" };
};

/** Command Center's SLM accounts with the name their leads carry (users' slmName); disabled ones out. */
export async function loadSlms(): Promise<SlmPerson[]> {
  const out: SlmPerson[] = [];
  for (const u of await listUsers())
    if (u.role === "slm" && u.slmName && !u.disabled)
      out.push({
        userId: u.userId,
        slmName: u.slmName,
        unitKeys: await userUnits(u),
      });
  return out;
}

const store = () => new WorklistStore(platform.db, platform.tables.config);

/** For am-staff-wa's webhook (the integrator wires them). */
export const worklistReplySink = (hooks: ReplyHooks = {}): WorklistReplySink =>
  createReplySink(store(), () => platform.now(), hooks);
export const openWorklistItems = (): OpenWorklistItems =>
  createOpenItems(store(), () => platform.now());
// --- am-worklist-ui --- "Show list" on WhatsApp marks today's list opened (the 14:00 reminder and silent flag)
export const worklistListOpened =
  () =>
  async (userId: string): Promise<void> => {
    const at = platform.now();
    await store().markOpened({
      slmId: userId,
      day: istDay(at),
      at: at.toISOString(),
      via: "whatsapp",
    });
  };
// --- end am-worklist-ui ---

export async function runWorklistJob(
  env: NodeJS.ProcessEnv,
  messenger: StaffMessenger = loggingMessenger,
): Promise<
  | { job: "worklist"; outcome: "not_configured" }
  | { job: "worklist"; report: WorklistReport }
> {
  const config = ccAiConfig(env);
  const d = config ? await jobDeps(env, await productionNotify()) : null;
  if (!config || !d) {
    console.log(
      JSON.stringify({
        event: "action_job_skip",
        job: "worklist",
        reason: "cc_ai is not configured",
      }),
    );
    return { job: "worklist", outcome: "not_configured" };
  }
  const { run } = redshiftData(config, undefined, 120_000);
  const report = await runWorklist({
    store: new WorklistStore(d.db, d.table),
    settings: d.settings,
    isActionable: d.isActionable,
    // --- am-crm-adapter ---
    leads: withKnownWrites(
      sqlLeadSource(run),
      new CrmStore(d.db, d.table),
      d.now,
      () => knownWriteDays(d.settings),
    ),
    // --- end am-crm-adapter ---
    slms: loadSlms,
    ledger: d.ledger,
    ownerFor: (unitKey, roles) => d.people.ownerFor(unitKey, roles),
    messenger,
    unitKeys: d.unitKeys,
    now: d.now,
  });
  return { job: "worklist", report };
}
