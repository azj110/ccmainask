/**
 * Storage keys for phase 2 on the config table (pk/sk). Versioned records keep CURRENT plus
 * V#<10-digit version> (versionSk in ../keys.ts), as phase 1 does.
 */
export const TRG_KEYS = {
  /** One partition per trigger: CURRENT, V#…, TRAIL#<at>#… (lifecycle lane). */
  trigger: (triggerId: string) => `OCTA#WA#TRG#${triggerId}`,
  /** Index of trigger ids and names: sk T#<id>, NAME#<name> (lifecycle lane). */
  triggers: "OCTA#WA#TRGS",
  /** Per trigger and scope state for persistence, crossing, cooldown, re-arm: sk <scopeKey>. */
  state: (triggerId: string) => `OCTA#WA#TRGSTATE#${triggerId}`,
  /** Firing log by IST day: sk <at>#<runId> (actions lane writes, engine supplies the run). */
  runs: (istDay: string) => `OCTA#WA#TRGRUN#${istDay}`,
  /** A run's per-scope verdicts and messages: pk per run, sk S#<scopeKey> / M#<messageKey>. */
  run: (runId: string) => `OCTA#WA#TRGRUNDETAIL#${runId}`,
  /** Last time each trigger was evaluated by the scheduler: sk <triggerId>. */
  schedule: "OCTA#WA#TRGSCHED",
  /** "Data refreshed" events the warm job writes: sk CURRENT {stamp, at} plus H#<at>. */
  dataRefresh: "OCTA#WA#DATAREFRESH",
  /** In-app alerts by unit: sk <at>#<alertId> (alerts lane). */
  alerts: (unitKey: string) => `OCTA#WA#ALERT#${unitKey}`,
  /** One alert's record and history: sk CURRENT / H#<at> (alerts lane). */
  alert: (alertId: string) => `OCTA#WA#ALERTREC#${alertId}`,
  /** Escalations waiting for acknowledgement: sk <dueAt>#<alertId>#<step> (actions lane). */
  escalations: "OCTA#WA#ESCALATION",
  /** Per person per IST day message counter (daily cap) and their digest queue (actions lane). */
  personDay: (userId: string, istDay: string) =>
    `OCTA#WA#PERSONDAY#${userId}#${istDay}`,
  /** WhatsApp groups of users (Settings → WhatsApp → Triggers): CURRENT + V#. */
  groups: "OCTA#WA#GROUPS",
  /** Quiet hours, daily cap and digest time (Settings): CURRENT + V#. */
  limits: "OCTA#WA#TRGLIMITS",
  /** Backtest jobs: sk CURRENT {status, progress, result} (engine lane). */
  backtest: (jobId: string) => `OCTA#WA#BACKTEST#${jobId}`,
  /** Backtests waiting for the trigger tick (the API Lambda stops when it answers): sk <at>#<jobId>. */
  backtestQueue: "OCTA#WA#BACKTESTQ",
} as const;
