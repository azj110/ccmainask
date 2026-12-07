/**
 * DynamoDB key design for the action ledger (single table, `pk`/`sk`, as octa/platform/store.ts).
 *
 * Access patterns, each one partition read (pk, optional sk prefix):
 *  - an action with its thread        pk ACTION#<id>                 sk A | E#<seq>
 *  - a raiser's tree                  pk ACTION#RAISER#<user>        sk <createdAt>#<id>
 *    and each action's children       pk ACTION#CHILDREN#<parent>    sk <id>
 *  - an owner's open actions          pk ACTION#OWNER#<user>         sk OPEN#<due>#<id>
 *  - a unit's open actions by type    pk ACTION#UNIT#<unit>          sk OPEN#<type>#<id>
 *  - actions due for a check on a day pk ACTION#CHECK#<day>          sk <id>
 *  - actions due on a day             pk ACTION#DUE#<day>            sk <id>
 *  - audit                            pk ACTION#AUDIT#<IST day>      sk <iso>#<uuid>
 *  - every action of a unit           pk ACTION#UNITALL#<unit>       sk <createdAt>#<id> (am-ledger-tools)
 * Index items are written and removed in the same transaction as the action they point at.
 */
import type { Action, ActionStatus, ActionType } from "../contracts.js";

export type Key = { pk: string; sk: string };

export const ACTION_SK = "A";
export const EVENT_PREFIX = "E#";

export const actionPk = (actionId: string) => `ACTION#${actionId}`;
export const actionKey = (actionId: string): Key => ({
  pk: actionPk(actionId),
  sk: ACTION_SK,
});
export const eventSk = (seq: number) =>
  `${EVENT_PREFIX}${String(seq).padStart(6, "0")}`;

export const raiserPk = (userId: string) => `ACTION#RAISER#${userId}`;
export const childrenPk = (parentId: string) => `ACTION#CHILDREN#${parentId}`;
export const ownerPk = (userId: string) => `ACTION#OWNER#${userId}`;
export const unitPk = (unitKey: string) => `ACTION#UNIT#${unitKey}`;
export const checkPk = (day: string) => `ACTION#CHECK#${day}`;
export const duePk = (day: string) => `ACTION#DUE#${day}`;
export const auditPk = (istDay: string) => `ACTION#AUDIT#${istDay}`;
// --- am-ledger-tools --- every action of a unit, open or finished (the board and lists read it)
export const unitAllPk = (unitKey: string) => `ACTION#UNITALL#${unitKey}`;
// --- end am-ledger-tools ---

export const OPEN_PREFIX = "OPEN#";
export const unitOpenPrefix = (type?: ActionType) =>
  type ? `${OPEN_PREFIX}${type}#` : OPEN_PREFIX;

/** Statuses after which an action no longer counts as open anywhere. */
export const FINISHED: readonly ActionStatus[] = [
  "closed",
  "rejected",
  // --- am-actions-ux --- a cancelled or deleted action leaves every open index (boards, caps, jobs)
  "cancelled",
  "deleted",
  // --- end am-actions-ux ---
];
export const isOpen = (s: ActionStatus) => !FINISHED.includes(s);

/** Every index item the action should have in its current state. */
export function indexKeys(a: Action): Key[] {
  const keys: Key[] = [
    { pk: raiserPk(a.raisedBy), sk: `${a.createdAt}#${a.actionId}` },
    // --- am-ledger-tools ---
    { pk: unitAllPk(a.unitKey), sk: `${a.createdAt}#${a.actionId}` },
    // --- end am-ledger-tools ---
  ];
  if (a.parentId) keys.push({ pk: childrenPk(a.parentId), sk: a.actionId });
  if (isOpen(a.status)) {
    keys.push(
      {
        pk: ownerPk(a.ownerId),
        sk: `${OPEN_PREFIX}${a.dueDate}#${a.actionId}`,
      },
      { pk: unitPk(a.unitKey), sk: `${unitOpenPrefix(a.type)}${a.actionId}` },
      { pk: duePk(a.dueDate), sk: a.actionId },
    );
    if (a.checkDate) keys.push({ pk: checkPk(a.checkDate), sk: a.actionId });
  }
  return keys;
}

const same = (a: Key, b: Key) => a.pk === b.pk && a.sk === b.sk;

/** Index items to remove and to add when an action moves from `before` to `after`. */
export function indexDiff(
  before: Action | null,
  after: Action,
): { remove: Key[]; add: Key[] } {
  const old = before ? indexKeys(before) : [];
  const now = indexKeys(after);
  return {
    remove: old.filter((k) => !now.some((n) => same(n, k))),
    add: now.filter((k) => !old.some((o) => same(o, k))),
  };
}
