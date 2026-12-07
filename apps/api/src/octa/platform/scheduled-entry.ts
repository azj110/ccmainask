import { invocationDeadline } from "../context.js";
import {
  handleScheduledEvent,
  isScheduledEvent,
  type LambdaClock,
} from "./scheduler.js";

/**
 * EventBridge Lambda entry, never reachable from HTTP. Handler string:
 * apps/api/dist/octa/platform/scheduled-entry.scheduledHandler. See README for the rule.
 */
// Stop short of the Lambda timeout so outcomes can still be persisted.
const FINALIZE_MARGIN_MS = 5000;

/**
 * CloudFormation's after-deploy call (Custom::OctaWarmAfterDeploy in own-uat-stack.ts). It is
 * answered at once, so a slow or failed warm-up never holds the stack, then a new release's
 * figures are read into the cache: the first page load after a deploy is never a cold one.
 */
type DeployEvent = {
  RequestType: "Create" | "Update" | "Delete";
  ResponseURL: string;
  StackId: string;
  RequestId: string;
  LogicalResourceId: string;
  ResourceType: string;
};
export const isDeployEvent = (event: unknown): event is DeployEvent => {
  const e = event as Partial<DeployEvent> | null;
  if (!e || e.ResourceType !== "Custom::OctaWarmAfterDeploy") return false;
  if (!["Create", "Update", "Delete"].includes(String(e.RequestType)))
    return false;
  try {
    const url = new URL(String(e.ResponseURL));
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".amazonaws.com") &&
      [e.StackId, e.RequestId, e.LogicalResourceId].every(
        (v) => typeof v === "string" && v.length > 0,
      )
    );
  } catch {
    return false;
  }
};
async function answerDeploy(
  event: DeployEvent,
  send: typeof fetch,
): Promise<void> {
  const body = JSON.stringify({
    Status: "SUCCESS",
    PhysicalResourceId: "octa-warm-after-deploy",
    StackId: event.StackId,
    RequestId: event.RequestId,
    LogicalResourceId: event.LogicalResourceId,
    Data: {},
  });
  await send(event.ResponseURL, {
    method: "PUT",
    headers: { "content-type": "", "content-length": String(body.length) },
    body,
  });
}

export function createScheduledEntry(
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
) {
  return async (event: unknown, context?: LambdaClock) => {
    if (isDeployEvent(event)) {
      await answerDeploy(event, send);
      if (event.RequestType === "Delete")
        return { job: "deploy", warmed: false };
      event = { octaScheduled: true, job: "warm" };
    }
    if (!isScheduledEvent(event))
      throw new Error("Not a scheduled event: refused");
    if (!env.ASTER_GOVERNANCE_CONFIG_TABLE_NAME)
      throw new Error("Scheduled configuration unavailable");
    const remaining = context?.getRemainingTimeInMillis();
    return invocationDeadline.run(
      remaining === undefined
        ? Infinity
        : Date.now() + Math.max(0, remaining - FINALIZE_MARGIN_MS),
      async () => {
        const job = (event as { job?: unknown }).job;
        // Loaded here so the reports' cold start and code path do not change.
        if (job === "warm")
          return (await import("../data/figure-warm.js")).runWarm();
        // A page read that ran out of time (data/backfill.ts), on its own function.
        if (job === "backfill")
          return (await import("../data/figure-warm.js")).runBackfill(
            (event as { task?: unknown }).task,
          );
        // The patient lists' table, at its five daily times (9, 12, 15, 18, 21 IST).
        if (job === "list-leads") {
          const outcome = await (
            await import("../data/figure-warm.js")
          ).refreshListLeads(new Date(), { force: true });
          return { job, outcome };
        }
        // The Claude connector copy's D-1 tables (data/cc_ai/03-daily.sql): starts
        // CALL cc_ai.refresh_daily() as cc_ai_refresher and returns; Redshift finishes it (~2 min).
        if (job === "cc-ai-refresh") {
          const { startDailyRefresh } = await import("../../talk/cc-ai.js");
          return { job, statementId: await startDailyRefresh(env) };
        }
        // Nightly parity of the connector's cc_ai figures against this engine (talk/parity.ts).
        if (job === "cc-ai-parity") {
          const { runParity } = await import("../../talk/parity.js");
          const r = await runParity(env);
          // --- am-feedgate --- US-0.11: parity gaps, a stale refresh or an incomplete feed alarm at once.
          const { runFeedCheck } = await import("../../action/feed-check.js");
          const alarm = await runFeedCheck(env, {
            parity: {
              gaps: r.gaps,
              stale: r.stale,
              from: r.from,
              to: r.to,
              differences: r.differences,
            },
          });
          // --- end am-feedgate ---
          return {
            job,
            checked: r.checked,
            gaps: r.gaps,
            stale: r.stale,
            alarm: alarm.outcome,
          };
        }
        // --- am-feedgate --- the feed check on its own, minutes after the morning refresh (US-0.4, US-0.11).
        if (job === "cc-ai-feed-check") {
          const { runFeedCheck } = await import("../../action/feed-check.js");
          const alarm = await runFeedCheck(env);
          return {
            job,
            alarm: alarm.outcome,
            problems: alarm.problems.map((p) => p.kind),
          };
        }
        // --- end am-feedgate ---
        // --- am-review --- the daily digest and the weekly review pack (US-1.20, US-1.23). Woken hourly;
        // each job reads its day, hour and switches from the versioned settings and claims once per day or week.
        if (job === "digest" || job === "review-pack") {
          const review = await import("../../action/review/runtime.js");
          const run =
            job === "digest"
              ? await review.runDigestJob(env)
              : await review.runReviewPackJob(env);
          return { job, ...run };
        }
        // --- end am-review ---
        // --- am-staff-wa --- hourly: staff WhatsApp messages held by quiet hours go once they end (US-2.17).
        if (job === "staff-wa-flush") {
          const { runStaffFlushJob } = await import(
            "../../action/notify/staff-runtime.js"
          );
          await (await import("../../action/wiring.js")).wireActionChannels(); // integrator
          return { job, ...(await runStaffFlushJob()) };
        }
        // --- end am-staff-wa ---
        // --- am-detection --- Action MCP jobs after the 10:00 IST feed check (US-1.5-1.7, 1.9, 1.12, 1.13, 1.16).
        if (
          job === "action-detect" ||
          job === "action-escalate" ||
          job === "action-verify"
        ) {
          const { runActionJob } = await import("../../action/jobs/run.js");
          const name = job.slice("action-".length) as
            | "detect"
            | "escalate"
            | "verify";
          return runActionJob(name, env);
        }
        // --- end am-detection ---
        // --- am-worklist --- the SLM worklist (US-2.4-2.13), woken hourly on the IST half hour; the job reads
        // its times from the versioned settings and claims each day, so extra wake-ups change nothing.
        if (job === "worklist") {
          const { runWorklistJob } = await import(
            "../../action/worklist/run.js"
          );
          const { productionMessenger } = await import(
            "../../action/wiring.js"
          ); // integrator: am-staff-wa's messenger
          return runWorklistJob(env, await productionMessenger());
        }
        // --- end am-worklist ---
        // --- integrator --- am-crm-adapter's bulk transfers (US-4.11): runs the confirmed, unpaused ones.
        if (job === "crm-transfers") {
          const { runCrmTransfers } = await import("../../action/wiring.js");
          return { job, report: await runCrmTransfers() };
        }
        // --- end integrator ---
        // --- am-rpa --- the OCTA robot's nightly smoke test (US-4.17): woken hourly, runs once a day at
        // crm.robot.smoke_hour (IST); with no test lead or no robot it reports "not configured".
        if (job === "crm-robot-smoke") {
          const { runRobotSmokeJob } = await import(
            "../../action/crm/rpa/runtime.js"
          );
          return { job, report: await runRobotSmokeJob() };
        }
        // --- end am-rpa ---
        // --- am-journey-engine --- the journey step runner (every 15 minutes) and its once-a-day pass.
        if (job === "journeys") {
          const { runJourneys } = await import("../../action/wiring.js");
          return { job, ...(await runJourneys()) };
        }
        // --- end am-journey-engine ---
        // WhatsApp phase 2 (lane trg-engine): the 15-minute trigger tick. Every lane's hooks load
        // with the trigger routes' index, so the tick reaches lifecycle and actions as the API does.
        if (job === "triggers") {
          await import("../whatsapp/triggers/index.js");
          // Integrator: the staff share guard (am-staff-wa) also wraps the tick's sends.
          await (await import("../../action/wiring.js")).wireActionChannels();
          return (await import("../whatsapp/triggers/runner.js")).runTick(
            new Date(),
          );
        }
        return handleScheduledEvent(event, context);
      },
    );
  };
}

export const scheduledHandler = createScheduledEntry(process.env);
