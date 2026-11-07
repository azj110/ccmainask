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

export function createScheduledEntry(env: NodeJS.ProcessEnv) {
  return async (event: unknown, context?: LambdaClock) => {
    if (!isScheduledEvent(event))
      throw new Error("Not a scheduled event: refused");
    if (!env.ASTER_GOVERNANCE_CONFIG_TABLE_NAME)
      throw new Error("Scheduled configuration unavailable");
    const remaining = context?.getRemainingTimeInMillis();
    return invocationDeadline.run(
      remaining === undefined
        ? Infinity
        : Date.now() + Math.max(0, remaining - FINALIZE_MARGIN_MS),
      async () =>
        (event as { job?: unknown }).job === "warm"
          ? // Loaded here so the reports' cold start and code path do not change.
            (await import("../data/figure-warm.js")).runWarm()
          : handleScheduledEvent(event, context),
    );
  };
}

export const scheduledHandler = createScheduledEntry(process.env);
