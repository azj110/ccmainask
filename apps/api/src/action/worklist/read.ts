/**
 * The workspace's worklist reads (Goal 10: "my worklist" and "unit worklist"), one handler each for the REST
 * route (routes.ts, `am-worklist` block) and, later, a Claude tool. PRD Permissions: a worklist is read by the
 * SLM it belongs to; a unit's worklists by its Unit Head and the roles above for their scope. Units come from
 * the server-resolved Principal, never from the request alone.
 */
import type { ActionRole, Principal, WorklistItem } from "../contracts.js";
import type { Db } from "../../octa/platform/store.js";
import { isDay, istDay } from "../settings/calendar.js";
import { itemLine } from "./messages.js";
import { WorklistStore, type Escalation, type ListSummary } from "./store.js";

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
  items: (WorklistItem & { line: string })[];
  notice: string | null;
};

export type UnitWorklist = {
  ok: true;
  unitKey: string;
  day: string;
  lists: (ListSummary & { items: WorklistItem[] })[];
  untouched: Escalation[];
};

/** The caller's own list for a day (today by default). Empty when they have none. */
export async function myWorklist(
  d: ReadDeps,
  p: Principal,
  day?: string,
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
  return {
    ok: true,
    day: on,
    items: recs.map((r) => ({ ...r.item, line: itemLine(r.item) })),
    notice: summary?.notice ?? null,
  };
}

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
  const lists = [];
  for (const s of await store.summaries(unitKey, on))
    lists.push({
      ...s,
      items: (await store.items(s.slmId, on))
        .map((r) => r.item)
        .filter((i) => i.unitKey === unitKey),
    });
  return {
    ok: true,
    unitKey,
    day: on,
    lists,
    untouched: (await store.escalations(unitKey)).filter((e) => !e.resolvedOn),
  };
}
