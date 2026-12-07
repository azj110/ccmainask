/**
 * What the existing write paths hand the locked record (lane am-audit-rules, US-4.19), so their own logic
 * stays as it was: each path calls one of these in its marked block, after its own audit is committed.
 * Ids, codes and counts only.
 */
import type {
  ActionEventKind,
  LockedRecordEntry,
  StaffMessage,
  StaffSendResult,
} from "../contracts.js";
import type { Change } from "../ledger/store.js";

/** Ledger events that are someone's decision on someone else's work. */
const APPROVALS: readonly ActionEventKind[] = [
  "accepted",
  "rejected",
  "verified",
  "confirmed_by_raiser",
  "rejected_by_raiser",
];

/** One entry per event of a committed ledger change. */
export function lockedLedgerEntries(
  changes: readonly Change[],
): LockedRecordEntry[] {
  return changes.flatMap((c) =>
    c.events.map(
      (e): LockedRecordEntry => ({
        at: e.at,
        kind: APPROVALS.includes(e.kind) ? "approval" : "write",
        actor: e.actor,
        ref: `action:${c.after.actionId}`,
        detail: {
          event: e.kind,
          seq: e.seq,
          status: c.after.status,
          unit: c.after.unitKey,
          channel: e.channel,
        },
      }),
    ),
  );
}

/** A stored setting version: an admin's approval of a process change. */
export function lockedSettingEntry(v: {
  key: string;
  unitKey: string | null;
  value: number | string;
  version: number;
  changedBy: string;
  changedAt: string;
  startsOn: string;
  kind: "apply" | "rollback";
}): LockedRecordEntry {
  return {
    at: v.changedAt,
    kind: "approval",
    actor: v.changedBy,
    ref: `setting:${v.key}`,
    detail: {
      op: v.kind,
      unit: v.unitKey,
      version: v.version,
      value:
        typeof v.value === "number" ? v.value : String(v.value).slice(0, 200),
      startsOn: v.startsOn,
    },
  };
}

/** A staff message's outcome (WhatsApp or the email fallback). */
export function lockedSendEntry(
  at: string,
  m: Pick<StaffMessage, "toUserId" | "ref" | "template">,
  kind: string,
  r: StaffSendResult,
): LockedRecordEntry {
  return {
    at,
    kind: "send",
    actor: "system:staff-wa",
    ref: `${m.ref.kind}:${m.ref.id}`,
    detail: {
      to: m.toUserId,
      notice: kind,
      template: m.template ?? null,
      status: r.status,
      reason: r.reason ?? null,
    },
  };
}
