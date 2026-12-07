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
import { productionEmailNotify } from "../review/runtime.js";
import { deps as platform } from "../../octa/platform/store.js";
import { listUsers, userUnits } from "../../octa/platform/users.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import { runWorklist, type SlmPerson, type WorklistReport } from "./jobs.js";
import { createOpenItems, createReplySink } from "./reply.js";
import { sqlLeadSource } from "./source.js";
import { WorklistStore } from "./store.js";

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
export const worklistReplySink = (): WorklistReplySink =>
  createReplySink(store(), () => platform.now());
export const openWorklistItems = (): OpenWorklistItems =>
  createOpenItems(store(), () => platform.now());

export async function runWorklistJob(
  env: NodeJS.ProcessEnv,
  messenger: StaffMessenger = loggingMessenger,
): Promise<
  | { job: "worklist"; outcome: "not_configured" }
  | { job: "worklist"; report: WorklistReport }
> {
  const config = ccAiConfig(env);
  const d = config ? await jobDeps(env, productionEmailNotify()) : null;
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
    leads: sqlLeadSource(run),
    slms: loadSlms,
    ledger: d.ledger,
    ownerFor: (unitKey, roles) => d.people.ownerFor(unitKey, roles),
    messenger,
    unitKeys: d.unitKeys,
    now: d.now,
  });
  return { job: "worklist", report };
}
