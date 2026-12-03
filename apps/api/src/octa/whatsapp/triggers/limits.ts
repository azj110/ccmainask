import { z } from "zod";
import { deps } from "../../platform/store.js";
import { TRG_KEYS } from "./keys.js";
import { DEFAULTS, type TriggerVersion } from "./schema.js";

/**
 * LIMITS (PRD T6): cooldown and re-arm per trigger and scope, quiet hours, the daily cap per
 * person and the digest. Times are IST. Pure helpers first, then the stored state.
 */

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** Settings → WhatsApp → Triggers: quiet hours, daily cap, digest time (TRG_KEYS.limits). */
export const LimitsSetting = z
  .object({
    quietFrom: hhmm,
    quietTo: hhmm,
    dailyCap: z.number().int().min(1).max(100),
    digestAt: hhmm,
    /**
     * The approved template the digest goes by on WhatsApp. Without one the digest goes by email
     * only (a WhatsApp message needs an approved template).
     */
    digestTemplateId: z.string().min(1).max(128).optional(),
  })
  .strict()
  // Equal times would switch quiet hours off for everyone; that is not a setting, so refuse it.
  .refine((v) => v.quietFrom !== v.quietTo, {
    path: ["quietTo"],
    message: "Quiet hours must start and end at different times.",
  });
export type LimitsSetting = z.infer<typeof LimitsSetting>;
export const DEFAULT_LIMITS: LimitsSetting = {
  quietFrom: DEFAULTS.quietHours.from,
  quietTo: DEFAULTS.quietHours.to,
  dailyCap: DEFAULTS.dailyCapPerPerson,
  digestAt: "09:00",
};

/** A missing or malformed setting falls back to the owner defaults. */
export async function loadLimits(): Promise<{
  value: LimitsSetting;
  version: number;
}> {
  const item = await deps.db.get(
    deps.tables.config,
    TRG_KEYS.limits,
    "CURRENT",
  );
  const parsed = LimitsSetting.safeParse(item?.value);
  return {
    value: parsed.success ? parsed.data : DEFAULT_LIMITS,
    version: Number(item?.version ?? 0),
  };
}

const IST = 330 * 60_000;
const DAY = 86_400_000;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** IST day "YYYY-MM-DD" and minute of the day. */
export const istClock = (now: Date) => {
  const t = new Date(now.getTime() + IST);
  return {
    day: t.toISOString().slice(0, 10),
    minute: t.getUTCHours() * 60 + t.getUTCMinutes(),
  };
};
/** The instant of an IST day and "HH:MM". */
export const istInstant = (day: string, time: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + minutes(time) * 60_000 - IST);
const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

export function inQuietHours(now: Date, s: LimitsSetting): boolean {
  const from = minutes(s.quietFrom);
  const to = minutes(s.quietTo);
  const m = istClock(now).minute;
  if (from === to) return false;
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** When the current quiet hours end. */
export function quietEnds(now: Date, s: LimitsSetting): Date {
  const { day, minute } = istClock(now);
  return istInstant(
    minute < minutes(s.quietTo) ? day : nextDay(day),
    s.quietTo,
  );
}

/** The IST day whose digest an item queued now goes into: today until digestAt, then tomorrow. */
export function digestDay(now: Date, s: LimitsSetting): string {
  const { day, minute } = istClock(now);
  return minute < minutes(s.digestAt) ? day : nextDay(day);
}

/** Is the trigger inside its active dates (T6.6) on this IST day? */
export function activeOn(trigger: TriggerVersion, now: Date): boolean {
  const { day } = istClock(now);
  const { activeFrom, activeTo } = trigger.limits;
  return (!activeFrom || day >= activeFrom) && (!activeTo || day <= activeTo);
}

/** Does this trigger's WhatsApp follow quiet hours? High priority sends anyway. */
export const followsQuietHours = (trigger: TriggerVersion) =>
  trigger.priority !== "high" && trigger.limits.quietHours === "follow";

// ---------- cooldown and re-arm ----------

/** Own per-trigger state: S#<scopeKey> {lastFiredAt, lastRunId, armed}, MAIL#<key> claims. */
export const ACT_KEYS = {
  trigger: (triggerId: string) => `OCTA#WA#TRGACT#${triggerId}`,
  scopeSk: (scopeKey: string) => `S#${scopeKey}`,
  mailSk: (key: string) => `MAIL#${key}`,
  /** Normal-priority WhatsApp held for quiet hours: sk <releaseAt>#<messageKey>. */
  held: "OCTA#WA#TRGACT#HELD",
  /** Users with a digest queued for an IST day: sk <userId>. */
  digest: (day: string) => `OCTA#WA#TRGACT#DIGEST#${day}`,
} as const;

export type ScopeState = {
  lastFiredAt?: string;
  lastRunId?: string;
  /** false after a firing; true again once the engine says the scope cleared. */
  armed?: boolean;
};

export type GateDecision =
  | { ok: true }
  | { ok: false; reason: "cooldown" | "not_rearmed" | "repeat_wait" };

/** Pure: may this scope fire now, given its last state? */
export function gate(
  trigger: TriggerVersion,
  state: ScopeState | undefined,
  now: Date,
  runId: string,
): GateDecision {
  if (!state?.lastFiredAt || state.lastRunId === runId) return { ok: true };
  const since = now.getTime() - Date.parse(state.lastFiredAt);
  if (since < trigger.limits.cooldownHours * 3_600_000)
    return { ok: false, reason: "cooldown" };
  const rearm = trigger.limits.rearm;
  if (rearm.kind === "after_clear" && state.armed === false)
    return { ok: false, reason: "not_rearmed" };
  if (rearm.kind === "repeat_days" && since < rearm.days * DAY)
    return { ok: false, reason: "repeat_wait" };
  return { ok: true };
}

const readState = async (triggerId: string, scopeKey: string) => {
  const item = await deps.db.get(
    deps.tables.config,
    ACT_KEYS.trigger(triggerId),
    ACT_KEYS.scopeSk(scopeKey),
  );
  return item
    ? {
        state: item as unknown as ScopeState,
        version: Number(item.version ?? 0),
      }
    : { state: undefined, version: 0 };
};

const writeState = (
  triggerId: string,
  scopeKey: string,
  state: ScopeState,
  version: number,
) =>
  deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: ACT_KEYS.trigger(triggerId),
        sk: ACT_KEYS.scopeSk(scopeKey),
        ...state,
        version: version + 1,
      },
      ifVersion: version,
    },
  ]);

/** Checks and, when allowed, records the firing (so the next run sees the cooldown). */
export async function claimFiring(
  trigger: TriggerVersion,
  scopeKey: string,
  now: Date,
  runId: string,
): Promise<GateDecision> {
  const { state, version } = await readState(trigger.triggerId, scopeKey);
  const decision = gate(trigger, state, now, runId);
  if (!decision.ok || state?.lastRunId === runId) return decision;
  const ok = await writeState(
    trigger.triggerId,
    scopeKey,
    { lastFiredAt: now.toISOString(), lastRunId: runId, armed: false },
    version,
  );
  // Another run claimed it between the read and the write: that run sends.
  return ok ? decision : { ok: false, reason: "cooldown" };
}

/** The engine said this scope is clear: it may fire again (after_clear). */
export async function markClear(
  trigger: TriggerVersion,
  scopeKey: string,
): Promise<void> {
  const { state, version } = await readState(trigger.triggerId, scopeKey);
  if (!state || state.armed !== false) return;
  await writeState(
    trigger.triggerId,
    scopeKey,
    { ...state, armed: true },
    version,
  );
}

// ---------- daily cap ----------

/** Counts one WhatsApp message for the person today; false once the cap is reached. */
export async function takeCap(
  userId: string,
  now: Date,
  cap: number,
): Promise<boolean> {
  return deps.db.bump(
    deps.tables.config,
    TRG_KEYS.personDay(userId, istClock(now).day),
    "COUNT",
    1,
    cap,
    Math.floor(now.getTime() / 1000) + 3 * 86_400,
  );
}
