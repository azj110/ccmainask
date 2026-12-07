/**
 * Production wiring for the Action MCP jobs (lane am-detection): the scheduled Lambda calls
 * `runActionJob("detect" | "escalate" | "verify", env)`. Read-only on Redshift (aggregates through the
 * connector's cc_ai reader); writes go to the platform config table through the ledger.
 *
 * Notices: until am-review's email Notify is merged, this logs each notice's kind and nothing else
 * (no address, no text), so nothing is sent from a job. The integrator swaps in the real Notify.
 */
import type { Notify } from "../contracts.js";
import { createFeedGate, readFeedSnapshot } from "../feed-gate.js";
import { readFeedGateSettings } from "../feed-alarm.js";
import { Ledger } from "../ledger/service.js";
import { checkScope } from "../scope.js";
import { SettingsService } from "../settings/service.js";
import { sqlCountSource } from "../detection/measures.js";
import { loadPeople } from "../detection/people.js";
import { deps } from "../../octa/platform/store.js";
import { UNITS } from "../../octa/units.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import type { JobDeps, JobName } from "./common.js";
import { runDetect } from "./detect.js";
import { runEscalate } from "./escalate.js";
import { runVerify } from "./verify.js";
import { productionNotify } from "../wiring.js";

/** For tests and dry runs: records that a notice was due, by kind only. Production jobs use the email Notify. */
export const loggingNotify: Notify = async (n) => {
  console.log(JSON.stringify({ event: "action_notice_pending", kind: n.kind }));
  return {
    delivered: [],
    failed: [{ channel: "email", reason: "channel not connected" }],
  };
};

export async function jobDeps(
  env: NodeJS.ProcessEnv,
  notify: Notify = loggingNotify,
): Promise<JobDeps | null> {
  const config = ccAiConfig(env);
  if (!config) return null;
  const { run } = redshiftData(config, undefined, 120_000);
  const now = () => deps.now();
  const people = await loadPeople();
  const table = deps.tables.config;
  const settings = new SettingsService({
    db: deps.db,
    table,
    scopeCheck: checkScope,
    notify,
    processAdmins: async () => [],
    now,
  });
  const gate = createFeedGate({
    load: () => readFeedSnapshot(run, "cc_ai"),
    settings: readFeedGateSettings,
    now,
    ttlMs: 10 * 60_000,
  });
  return {
    ledger: new Ledger({
      db: deps.db,
      table,
      scopeCheck: checkScope,
      notify,
      directory: people,
      now,
    }),
    settings,
    isActionable: gate.isActionable,
    source: sqlCountSource(run),
    people,
    notify,
    db: deps.db,
    table,
    unitKeys: UNITS.map((u) => u.key),
    now,
  };
}

export async function runActionJob(job: JobName, env: NodeJS.ProcessEnv) {
  // Email and WhatsApp by preference; email only while notify.email_enabled is on, WhatsApp only once its switch is on.
  const d = await jobDeps(env, await productionNotify());
  if (!d) {
    console.log(
      JSON.stringify({
        event: "action_job_skip",
        job,
        reason: "cc_ai is not configured",
      }),
    );
    return { job, outcome: "not_configured" as const };
  }
  if (job === "detect") return { job, report: await runDetect(d) };
  if (job === "escalate") return { job, report: await runEscalate(d) };
  return { job, report: await runVerify(d) };
}
