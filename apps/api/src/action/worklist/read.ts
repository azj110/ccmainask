/**
 * The workspace's worklist reads (Goal 10: "my worklist" and "unit worklist"), one handler each for the REST
 * route (routes.ts, `am-worklist` block) and, later, a Claude tool. PRD Permissions: a worklist is read by the
 * SLM it belongs to; a unit's worklists by its Unit Head and the roles above for their scope. Units come from
 * the server-resolved Principal, never from the request alone.
 */
import type { ActionRole, Principal, WorklistItem } from "../contracts.js";
import type { Db } from "../../octa/platform/store.js";
import { addDays, isDay, istDay } from "../settings/calendar.js";
import { itemLine } from "./messages.js";
import { WorklistStore, type Escalation, type ListSummary } from "./store.js";
// --- am-worklist-ui ---
import type { Opened, SilentFlag } from "./store.js";
import { answered, notWorked } from "./engagement.js";
// --- end am-worklist-ui ---

export const UNIT_VIEW_ROLES: readonly ActionRole[] = [
  "group-ceo",
  "cluster-head",
  "review-owner",
  "unit-head",
  "prodigy-admin",
  "analyst",
];

export type ReadDeps = { db: Db; table: string; now: () => Date };

type Refusal = {
  ok: false;
  reason: "out_of_scope" | "refused";
  code: string;
  message: string;
};

export type MyWorklist = {
  ok: true;
  day: string;
  items: (WorklistItem & {
    line: string;
    // --- am-worklist-ui ---
    /** On a list sent again because the data day was not complete (US-2.13). */
    carried: boolean;
    /** Where the last reply came from. */
    replyChannel: "whatsapp" | "website" | null;
    /** "done" claimed, the CRM showed no call or note (US-2.10); "done" claimed, waiting for the CRM. */
    proof: "not_verified" | "awaiting_crm" | "verified" | null;
    // --- end am-worklist-ui ---
  })[];
  notice: string | null;
  // --- am-worklist-ui ---
  sentAt: string | null;
  opened: Opened | null;
  // --- end am-worklist-ui ---
};

export type UnitWorklist = {
  ok: true;
  unitKey: string;
  day: string;
  lists: (ListSummary & {
    items: WorklistItem[];
    // --- am-worklist-ui ---
    opened: Opened | null;
    answered: number;
    verified: number;
    notWorked: number;
    silent: SilentFlag | null;
    // --- end am-worklist-ui ---
  })[];
  untouched: Escalation[];
  // --- am-worklist-ui ---
  totals: {
    lists: number;
    sent: number;
    opened: number;
    items: number;
    answered: number;
    verified: number;
    notWorked: number;
  };
  /** SLMs flagged silent on this day (Flow 2.1), with the lists that went unopened. */
  silent: SilentFlag[];
  // --- end am-worklist-ui ---
};

/** The caller's own list for a day (today by default). Empty when they have none. */
export async function myWorklist(
  d: ReadDeps,
  p: Principal,
  day?: string,
  via: "website" | "claude" = "website", // am-worklist-ui
): Promise<MyWorklist | Refusal> {
  const on = day ?? istDay(d.now());
  if (!isDay(on))
    return {
      ok: false,
      reason: "refused",
      code: "bad_day",
      message: "Give the day as YYYY-MM-DD.",
    };
  const store = new WorklistStore(d.db, d.table);
  const recs = (await store.items(p.userId, on)).filter((r) =>
    p.unitKeys.includes(r.item.unitKey),
  );
  const unit = recs[0]?.item.unitKey;
  const summary = unit ? await store.summary(unit, on, p.userId) : null;
  // --- am-worklist-ui --- the SLM looking at today's list on the website counts as opening it
  if (unit && on === istDay(d.now()) && recs.length)
    await store.markOpened({
      slmId: p.userId,
      day: on,
      at: d.now().toISOString(),
      via,
    });
  // --- end am-worklist-ui ---
  return {
    ok: true,
    day: on,
    items: recs.map((r) => ({
      ...r.item,
      line: itemLine(r.item),
      carried: r.carried,
      replyChannel: r.replyChannel ?? null,
      proof:
        r.item.status === "not_verified"
          ? "not_verified"
          : r.item.status === "verified"
            ? "verified"
            : r.item.status === "replied" && r.item.code === "done"
              ? "awaiting_crm"
              : null,
    })),
    notice: summary?.notice ?? null,
    sentAt: summary?.sentAt ?? null,
    opened: unit ? await store.opened(p.userId, on) : null,
  };
}

// --- am-worklist-ui --- the SLM's past lists (the my-worklist page's history)
export type WorklistDayLine = {
  day: string;
  count: number;
  answered: number;
  verified: number;
  notVerified: number;
  carried: boolean;
  opened: boolean;
};

/** One line per day with a list, newest first, over the last `days` days before `day` (today by default). */
export async function myWorklistHistory(
  d: ReadDeps,
  p: Principal,
  days = 14,
  day?: string,
): Promise<{ ok: true; days: WorklistDayLine[] } | Refusal> {
  const from = day ?? istDay(d.now());
  if (!isDay(from))
    return {
      ok: false,
      reason: "refused",
      code: "bad_day",
      message: "Give the day as YYYY-MM-DD.",
    };
  const store = new WorklistStore(d.db, d.table);
  const out: WorklistDayLine[] = [];
  for (let i = 1; i <= Math.min(Math.max(days, 1), 60); i += 1) {
    const on = addDays(from, -i);
    const recs = (await store.items(p.userId, on)).filter((r) =>
      p.unitKeys.includes(r.item.unitKey),
    );
    if (!recs.length) continue;
    out.push({
      day: on,
      count: recs.length,
      answered: recs.filter(answered).length,
      verified: recs.filter((r) => r.item.status === "verified").length,
      notVerified: recs.filter((r) => r.item.status === "not_verified").length,
      carried: recs.some((r) => r.carried),
      opened: !!(await store.opened(p.userId, on)),
    });
  }
  return { ok: true, days: out };
}
// --- end am-worklist-ui ---

/** A unit's lists for a day and its unresolved escalations: Unit Head and above, in scope. */
export async function unitWorklist(
  d: ReadDeps,
  p: Principal,
  unitKey: string,
  day?: string,
): Promise<UnitWorklist | Refusal> {
  if (!UNIT_VIEW_ROLES.includes(p.role))
    return {
      ok: false,
      reason: "refused",
      code: "role_not_allowed",
      message: "A unit's worklists are for its Unit Head and the roles above.",
    };
  if (!p.unitKeys.includes(unitKey))
    return {
      ok: false,
      reason: "out_of_scope",
      code: "unit_out_of_scope",
      message: "That unit is not in your scope.",
    };
  const on = day ?? istDay(d.now());
  if (!isDay(on))
    return {
      ok: false,
      reason: "refused",
      code: "bad_day",
      message: "Give the day as YYYY-MM-DD.",
    };
  const store = new WorklistStore(d.db, d.table);
  const silent = await store.silentFlags(unitKey, on);
  const lists: UnitWorklist["lists"] = [];
  for (const s of await store.summaries(unitKey, on)) {
    const recs = (await store.items(s.slmId, on)).filter(
      (r) => r.item.unitKey === unitKey,
    );
    lists.push({
      ...s,
      items: recs.map((r) => r.item),
      opened: await store.opened(s.slmId, on),
      answered: recs.filter(answered).length,
      verified: recs.filter((r) => r.item.status === "verified").length,
      notWorked: recs.filter(notWorked).length,
      silent: silent.find((f) => f.slmId === s.slmId) ?? null,
    });
  }
  return {
    ok: true,
    unitKey,
    day: on,
    lists,
    untouched: (await store.escalations(unitKey)).filter((e) => !e.resolvedOn),
    totals: {
      lists: lists.length,
      sent: lists.filter((l) => l.sentAt).length,
      opened: lists.filter((l) => l.opened).length,
      items: lists.reduce((n, l) => n + l.count, 0),
      answered: lists.reduce((n, l) => n + l.answered, 0),
      verified: lists.reduce((n, l) => n + l.verified, 0),
      notWorked: lists.reduce((n, l) => n + l.notWorked, 0),
    },
    silent,
  };
}
