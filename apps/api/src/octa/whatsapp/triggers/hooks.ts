import type { Level, RunResult, ScopeRef, TriggerVersion } from "./schema.js";

/**
 * How the phase 2 lanes call each other without importing each other's files. Each lane installs
 * its part when its file loads (triggers/index.ts imports them all):
 * - trg-lifecycle installs `triggers`
 * - trg-engine installs `engine`
 * - trg-actions installs `actions`
 * - trg-alerts installs `alerts`
 * The defaults do nothing and fire nothing, so a missing lane can never send a message.
 */
export type AlertStatus = "open" | "acknowledged" | "resolved";
export type AlertRecord = {
  alertId: string;
  triggerId: string;
  triggerVersion: number;
  triggerName: string;
  priority: "high" | "normal" | "low";
  runId: string;
  at: string;
  scope: ScopeRef;
  /** One line per condition, e.g. "Advised → IP 41% vs 48% last month (−7 pts)". Totals and rates only. */
  summary: string[];
  status: AlertStatus;
  /** Who acknowledged / resolved and why. */
  acknowledgedBy?: string;
  acknowledgedAt?: string;
  reason?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  resolveNote?: string;
  /** Escalation step reached (0 = first recipients). */
  step: number;
};

export type BacktestPoint = {
  /** The day the trigger would have run (IST "YYYY-MM-DD"). */
  day: string;
  run: RunResult;
};
export type BacktestResult = {
  from: string;
  to: string;
  points: BacktestPoint[];
  /** How many messages each user would have received (after limits), by user id. */
  messagesByUser: Record<string, number>;
  firings: number;
};

export type TrgHooks = {
  triggers: {
    /** Every active trigger's current active version. */
    active(): Promise<TriggerVersion[]>;
    /** One version (any state), or null. */
    get(triggerId: string, version?: number): Promise<TriggerVersion | null>;
  };
  engine: {
    /**
     * Evaluates a trigger now (or as of `asOf` for a backtest day) and returns its verdicts.
     * Reads figures; sends nothing; updates per-scope state only when `commit` is true.
     */
    evaluate(
      trigger: TriggerVersion,
      opts: { cause: string; asOf?: Date; commit: boolean },
    ): Promise<RunResult>;
    /** Backtest over the last `days` days; nothing is sent, no state is changed. */
    backtest(trigger: TriggerVersion, days: number): Promise<BacktestResult>;
    /** Scope names for the builder's pickers at a level (units, clusters, departments, doctors). */
    scopes(
      level: Level,
      units: "all" | string[],
    ): Promise<{ key: string; label: string; unitKey?: string }[]>;
  };
  actions: {
    /**
     * Acts on a run: resolves recipients, applies limits, sends WhatsApp / email / reports,
     * records alerts and the firing log. `testTo` sends only to that user (Test now).
     */
    act(
      trigger: TriggerVersion,
      run: RunResult,
      opts: { testTo?: string },
    ): Promise<{ messages: number; alerts: number; held: number }>;
    /** How many messages each user would get for these runs after limits (backtest). */
    wouldSend(
      trigger: TriggerVersion,
      runs: RunResult[],
    ): Promise<Record<string, number>>;
    /** The 15-minute tick: releases held messages, sends due escalations and digests. */
    tick(
      now: Date,
    ): Promise<{ released: number; escalated: number; digests: number }>;
  };
  alerts: {
    record(alert: AlertRecord): Promise<void>;
    get(alertId: string): Promise<AlertRecord | null>;
    /** Moves an alert to the next escalation step (actions lane calls it). */
    escalated(alertId: string, step: number): Promise<void>;
  };
};

const nothing = async () => {};
export const defaultTrgHooks = (): TrgHooks => ({
  triggers: { active: async () => [], get: async () => null },
  engine: {
    evaluate: async (trigger, opts) => ({
      runId: "none",
      triggerId: trigger.triggerId,
      version: trigger.version,
      at: (opts.asOf ?? new Date()).toISOString(),
      cause: opts.cause,
      periodLabel: "",
      verdicts: [],
    }),
    backtest: async () => ({
      from: "",
      to: "",
      points: [],
      messagesByUser: {},
      firings: 0,
    }),
    scopes: async () => [],
  },
  actions: {
    act: async () => ({ messages: 0, alerts: 0, held: 0 }),
    wouldSend: async () => ({}),
    tick: async () => ({ released: 0, escalated: 0, digests: 0 }),
  },
  alerts: { record: nothing, get: async () => null, escalated: nothing },
});

/** Process-wide, like waHooks. Tests restore what they change. */
export const trgHooks: TrgHooks = defaultTrgHooks();
