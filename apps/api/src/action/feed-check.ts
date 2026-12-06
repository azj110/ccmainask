/**
 * The scheduled feed check (lane am-feedgate; US-0.4, US-0.11): reads cc_ai.feed_status once, judges every unit
 * for yesterday and alarms the named recipients straight away. Runs as job "cc-ai-feed-check" (a few minutes
 * after the 09:45 IST refresh) and after the nightly parity job. Read-only on Redshift.
 */
import { ccAiConfig, redshiftData, type Runner } from "../talk/cc-ai.js";
import { createFeedGate, readFeedSnapshot } from "./feed-gate.js";
import {
  readFeedGateSettings,
  runFeedAlarm,
  type AlarmResult,
  type ParityOutcome,
} from "./feed-alarm.js";

export async function runFeedCheck(
  env: NodeJS.ProcessEnv,
  options: { run?: Runner; parity?: ParityOutcome; now?: Date } = {},
): Promise<AlarmResult> {
  const config = ccAiConfig(env);
  const run =
    options.run ??
    (config ? redshiftData(config, undefined, 120_000).run : null);
  const settings = await readFeedGateSettings();
  const now = options.now ?? new Date();
  if (!run)
    return runFeedAlarm({
      evaluation: null,
      unreadableReason: "cc_ai is not configured",
      parity: options.parity,
      settings,
      now,
    });
  const gate = createFeedGate({
    load: () => readFeedSnapshot(run, "cc_ai"),
    settings: async () => settings,
    now: () => now,
    ttlMs: 0,
  });
  const read = await gate.read();
  const result = await runFeedAlarm({
    evaluation: read.ok ? read.evaluation : null,
    unreadableReason: read.ok ? undefined : read.reason,
    parity: options.parity,
    settings,
    now,
  });
  console.log(
    JSON.stringify({
      event: "action_feed_check",
      outcome: result.outcome,
      problems: result.problems.map((p) => p.kind),
      incompleteYesterday: read.ok
        ? read.evaluation.statuses.filter(
            (s) => s.day === read.evaluation.expectedDay && !s.complete,
          ).length
        : null,
    }),
  );
  return result;
}
