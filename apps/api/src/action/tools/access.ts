/**
 * Who sees an action and what they may do with it (lane am-ledger-tools). The rules mirror the ledger's
 * own checks in ledger/service.ts, so the pages and Claude only offer what the ledger will accept; the
 * ledger still decides on every write.
 */
import {
  ACTION_TRANSITIONS,
  PROCESS_ADMIN_ROLES,
  type Action,
  type ActionEvent,
  type ActionOp,
  type ActionRole,
  type ActionView,
  type Principal,
} from "../contracts.js";
import { FINISHED, isOpen } from "../ledger/keys.js";
import type { ToolsDeps } from "./deps.js";

/** Roles that may accept, edit or reject a server proposal in their scope (ledger DECIDER_ROLES). */
const DECIDER_ROLES: readonly ActionRole[] = [
  "unit-head",
  "cluster-head",
  "group-ceo",
];
/** Roles that raise actions (PRD: any leader, for people inside their scope). */
export const LEADER_ROLES: readonly ActionRole[] = [
  "group-ceo",
  "cluster-head",
  "review-owner",
  "unit-head",
  "prodigy-admin",
];
export const isLeader = (p: Pick<Principal, "role">) =>
  LEADER_ROLES.includes(p.role);
export const isProcessAdmin = (p: Pick<Principal, "role">) =>
  PROCESS_ADMIN_ROLES.includes(p.role);

const isSystem = (id: string) => id.startsWith("system:");
const inUnits = (p: Principal, unitKey: string) => p.unitKeys.includes(unitKey);

/** An action is visible to its owner, its raiser and anyone whose units cover it. */
export const visible = (p: Principal, a: Action) =>
  // --- am-actions-ux --- a deleted action shows only to its raiser and to process admins in scope
  a.status === "deleted"
    ? a.raisedBy === p.userId || (isProcessAdmin(p) && inUnits(p, a.unitKey))
    : // --- end am-actions-ux ---
      inUnits(p, a.unitKey) ||
      a.ownerId === p.userId ||
      a.raisedBy === p.userId;

const canDecide = (p: Principal, a: Action) =>
  p.userId === a.ownerId ||
  (isSystem(a.raisedBy) &&
    DECIDER_ROLES.includes(p.role) &&
    inUnits(p, a.unitKey));

/** What a permission check needs beyond the action: filled lazily, only where an op depends on it. */
export type AccessFacts = {
  openChildren: number;
  escalatedTo: string | null;
  hasReports: boolean;
  // --- am-actions-ux --- the viewer is above the raiser in the reporting line (may cancel, C13)
  aboveRaiser?: boolean;
  // --- end am-actions-ux ---
};

// --- am-actions-ux --- statuses a cancel applies to, and who may cancel / delete (mirrors the ledger)
const CANCELLABLE = Object.entries(ACTION_TRANSITIONS)
  .filter(([, to]) => to.includes("cancelled"))
  .map(([from]) => from);
export function mayCancel(p: Principal, a: Action, aboveRaiser = false) {
  if (!CANCELLABLE.includes(a.status)) return false;
  if (a.raisedBy === p.userId) return true;
  if (!inUnits(p, a.unitKey)) return false;
  if (isProcessAdmin(p)) return true;
  if (a.ownerId === p.userId) return false;
  if (DECIDER_ROLES.includes(p.role)) return true;
  return !isSystem(a.raisedBy) && aboveRaiser;
}
export const mayDelete = (p: Principal, a: Action) =>
  a.status === "proposed" &&
  !isSystem(a.raisedBy) &&
  (a.raisedBy === p.userId || (isProcessAdmin(p) && inUnits(p, a.unitKey)));
// --- end am-actions-ux ---

export function permissions(
  p: Principal,
  a: Action,
  f: AccessFacts,
): Pick<ActionView, "allowed" | "blocked"> {
  const ops: ActionOp[] = [];
  const blocked: ActionView["blocked"] = {};
  if (!visible(p, a)) return { allowed: [], blocked };
  const owner = a.ownerId === p.userId;
  const raiser = a.raisedBy === p.userId;
  const s = a.status;
  if (s === "proposed" && canDecide(p, a)) ops.push("accept", "reject");
  if (
    ["proposed", "accepted", "in_progress"].includes(s) &&
    (raiser ||
      (isSystem(a.raisedBy) && canDecide(p, a)) ||
      (isProcessAdmin(p) && inUnits(p, a.unitKey))) // am-actions-ux
  )
    ops.push("edit");
  if (owner && s === "accepted") ops.push("start");
  if (owner && ACTION_TRANSITIONS[s].includes("done_claimed")) {
    ops.push("claim_done");
    blocked.claim_done = f.openChildren
      ? `Close the ${f.openChildren} open child action${f.openChildren > 1 ? "s" : ""} first.`
      : null;
    if (f.hasReports || isLeader(p)) ops.push("add_child");
  }
  const mayConfirm = raiser || (isSystem(a.raisedBy) && canDecide(p, a));
  if (s === "done_claimed" && a.verification === "raiser" && mayConfirm)
    ops.push("confirm_done", "reject_done");
  if (s === "slipped" && (owner || raiser) && a.slips <= 1) ops.push("reopen");
  const resolver =
    raiser || p.role === "group-ceo" || p.userId === f.escalatedTo;
  if (s === "escalated" && resolver) ops.push("extend", "close");
  if (s === "landed" && raiser) ops.push("close");
  if (["accepted", "in_progress", "slipped"].includes(s) && (owner || raiser))
    ops.push("escalate");
  if (owner && isOpen(s)) ops.push("evidence");
  if (!FINISHED.includes(s)) ops.push("comment");
  // --- am-actions-ux --- delete a mistake (raiser, process admin), else cancel; restore within the window
  if (mayDelete(p, a)) ops.push("delete");
  else if (
    mayCancel(p, a, f.aboveRaiser) &&
    !(s === "proposed" && ops.includes("reject"))
  )
    ops.push("cancel");
  if (s === "deleted" && isProcessAdmin(p) && inUnits(p, a.unitKey))
    ops.push("restore");
  // --- end am-actions-ux ---
  return { allowed: ops, blocked: s === "proposed" ? {} : blocked };
}

/** The latest actor on the thread: who changed the action last. */
export const lastActor = (thread: readonly ActionEvent[]) =>
  thread.at(-1)?.actor ?? null;

/** The person an escalated action went to: the latest escalation's first mention. */
export const escalationOf = (thread: readonly ActionEvent[]) =>
  thread.filter((e) => e.kind === "escalated").at(-1)?.mentions?.[0] ?? null;

/** Builds ActionViews, reading children and threads only where a permission or a field needs them. */
export class Viewer {
  private reports: boolean | null = null;
  private threads = new Map<string, Promise<ActionEvent[]>>();
  constructor(
    private readonly d: ToolsDeps,
    readonly p: Principal,
  ) {}

  thread(actionId: string): Promise<ActionEvent[]> {
    let t = this.threads.get(actionId);
    if (!t) {
      t = this.d.ledger.store.thread(actionId);
      this.threads.set(actionId, t);
    }
    return t;
  }

  private async hasReports(): Promise<boolean> {
    if (this.reports === null)
      this.reports = (await this.d.people.all()).some(
        (x) => x.reportsTo === this.p.userId,
      );
    return this.reports;
  }

  // --- am-actions-ux --- the viewer is somewhere above `userId` in the reporting line
  private async above(userId: string): Promise<boolean> {
    const book = await this.d.people.all();
    let cur = book.find((x) => x.userId === userId)?.reportsTo;
    for (let i = 0; cur && i < 12; i += 1) {
      if (cur === this.p.userId) return true;
      cur = book.find((x) => x.userId === cur)?.reportsTo;
    }
    return false;
  }
  // --- end am-actions-ux ---

  async facts(a: Action): Promise<AccessFacts> {
    const owner = a.ownerId === this.p.userId;
    const claimable =
      owner && ACTION_TRANSITIONS[a.status].includes("done_claimed");
    const children = claimable
      ? await this.d.ledger.store.children(a.actionId)
      : [];
    return {
      openChildren: children.filter((c) => !FINISHED.includes(c.status)).length,
      escalatedTo:
        a.status === "escalated"
          ? escalationOf(await this.thread(a.actionId))
          : null,
      hasReports: claimable ? await this.hasReports() : false,
      // --- am-actions-ux ---
      aboveRaiser:
        CANCELLABLE.includes(a.status) &&
        a.raisedBy !== this.p.userId &&
        !isSystem(a.raisedBy) &&
        !DECIDER_ROLES.includes(this.p.role) &&
        !isProcessAdmin(this.p)
          ? await this.above(a.raisedBy)
          : false,
      // --- end am-actions-ux ---
    };
  }

  async view(a: Action, childCount?: number): Promise<ActionView> {
    const [facts, thread] = await Promise.all([
      this.facts(a),
      this.thread(a.actionId),
    ]);
    return {
      ...a,
      ...permissions(this.p, a, facts),
      updatedBy: lastActor(thread),
      childCount:
        childCount ?? (await this.d.ledger.store.children(a.actionId)).length,
    };
  }
}
