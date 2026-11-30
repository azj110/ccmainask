import { createHash } from "node:crypto";
import { deps, queryAll, type Put } from "../../platform/store.js";
import type { AlertRecord } from "./hooks.js";
import { trgHooks } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import type { RunResult, ScopeVerdict, TriggerVersion } from "./schema.js";

/**
 * Escalation (PRD T5.5). Each fired scope writes an in-app alert (trg-alerts stores it) and one
 * row per escalation step under TRG_KEYS.escalations, sk <dueAt>#<alertId>#<step>. A step's
 * `afterHours` counts from the step before it (step 1 from the firing). The tick sends a step only
 * while the alert is still open, then tells the alerts lane; acknowledging stops the rest.
 */

export type EscalationRow = {
  alertId: string;
  step: number;
  triggerId: string;
  version: number;
  runId: string;
  at: string;
  periodLabel: string;
  verdict: ScopeVerdict;
};

/** Deterministic, so a retried run records the same alert once. */
export const alertIdFor = (runId: string, scopeKey: string) =>
  "al_" +
  createHash("sha256")
    .update(`${runId}\u0000${scopeKey}`)
    .digest("hex")
    .slice(0, 24);

export function alertFor(
  trigger: TriggerVersion,
  run: Pick<RunResult, "runId" | "at">,
  verdict: ScopeVerdict,
  summary: string[],
): AlertRecord {
  return {
    alertId: alertIdFor(run.runId, verdict.scope.key),
    triggerId: trigger.triggerId,
    triggerVersion: trigger.version,
    triggerName: trigger.name,
    priority: trigger.priority,
    runId: run.runId,
    at: run.at,
    scope: verdict.scope,
    summary,
    status: "open",
    step: 0,
  };
}

/** One row per step; ifNew so a retried run never schedules twice. */
export async function scheduleEscalations(
  trigger: TriggerVersion,
  run: Pick<RunResult, "runId" | "at" | "periodLabel">,
  verdict: ScopeVerdict,
  alertId: string,
): Promise<number> {
  let due = Date.parse(run.at);
  let scheduled = 0;
  for (const [i, step] of trigger.escalation.steps.entries()) {
    due += step.afterHours * 3_600_000;
    const row: EscalationRow = {
      alertId,
      step: i + 1,
      triggerId: trigger.triggerId,
      version: trigger.version,
      runId: run.runId,
      at: run.at,
      periodLabel: run.periodLabel,
      verdict,
    };
    const put: Put = {
      table: deps.tables.config,
      item: {
        pk: TRG_KEYS.escalations,
        sk: `${new Date(due).toISOString()}#${alertId}#${i + 1}`,
        ...row,
      },
      ifNew: true,
    };
    if (await deps.db.transact([put])) scheduled++;
  }
  return scheduled;
}

/** Rows due at or before now, oldest first. */
export async function dueEscalations(
  now: Date,
): Promise<(EscalationRow & { sk: string })[]> {
  const iso = now.toISOString();
  return (await queryAll(TRG_KEYS.escalations, ""))
    .filter((i) => i.sk.slice(0, iso.length) <= iso)
    .map((i) => ({ ...(i as unknown as EscalationRow), sk: i.sk }));
}

export const removeEscalation = (sk: string) =>
  deps.db.delete(deps.tables.config, TRG_KEYS.escalations, sk);

/**
 * Sends every due step whose alert is still open. `send` delivers the step to its recipients;
 * a closed, missing or retired alert just drops the row.
 */
export async function processEscalations(
  now: Date,
  send: (trigger: TriggerVersion, row: EscalationRow) => Promise<void>,
): Promise<number> {
  let sent = 0;
  for (const row of await dueEscalations(now)) {
    const alert = await trgHooks.alerts.get(row.alertId);
    const trigger =
      alert?.status === "open"
        ? await trgHooks.triggers.get(row.triggerId, row.version)
        : null;
    if (
      alert?.status === "open" &&
      trigger?.status === "active" &&
      trigger.escalation.steps[row.step - 1] &&
      alert.step < row.step
    ) {
      await send(trigger, row);
      await trgHooks.alerts.escalated(row.alertId, row.step);
      sent++;
    }
    await removeEscalation(row.sk);
  }
  return sent;
}
