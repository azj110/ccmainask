/**
 * Every staff message the worklist composes (US-2.5, US-2.6, US-2.10, US-2.13). Pure, so a test checks each
 * one for patient identity. A lead is shown only by its CRM lead id, department, doctor label, advised service
 * and days since last contact (PRD principle: no patient name or phone in a staff message).
 *
 * Templates: the daily worklist template takes two parameters, the count and a notice line (empty on a normal
 * day); "verification_request" takes the CRM lead id and the line. am-staff-wa maps them to the approved Meta
 * templates and decides template or free text by the reply window.
 */
import type { StaffMessage, WorklistItem } from "../contracts.js";

export const CARRIED_NOTICE =
  "Yesterday's data is not complete, so no new list was made: these are your unfinished leads from the last list.";

export const listRef = (slmId: string, day: string) => `${slmId}~${day}`;

/**
 * The daily template's reply button (lane am-wa-push, C3): its payload asks for the list, which am-staff-wa
 * sends back as free text in the window the tap opened. Typing "list" does the same.
 */
export const SHOW_LIST = { label: "Show list", idPrefix: "list:" } as const;

/** US-2.5 / US-2.13: the daily template with the count (and the notice when the list is carried). */
export function worklistMessage(
  slmId: string,
  day: string,
  count: number,
  notice: string | null,
): StaffMessage {
  return {
    toUserId: slmId,
    template: "daily_worklist",
    params: [String(count), notice ?? ""],
    buttons: [
      {
        id: `${SHOW_LIST.idPrefix}${listRef(slmId, day)}`,
        label: SHOW_LIST.label,
      },
    ],
    ref: { kind: "worklist", id: listRef(slmId, day) },
  };
}

const contact = (d: number | null) =>
  d === null
    ? "never contacted"
    : d === 0
      ? "contacted today"
      : `${d} day${d === 1 ? "" : "s"} since contact`;

/** One line per lead, as the SLM reads the list after a tap (and the my-worklist page shows it). */
export function itemLine(i: WorklistItem): string {
  return [
    `${i.rank}. CRM ${i.crmLeadId}`,
    i.department,
    i.doctor ?? "doctor not mapped",
    i.advisedService ?? "service not given",
    contact(i.daysSinceContact),
  ].join(" | ");
}

/** The list after the tap: lines plus how to reply. `replyHint` comes from the reply-words settings. */
export function listText(
  items: readonly WorklistItem[],
  replyHint: string,
): string {
  if (!items.length) return "No leads on your list today.";
  return [...items.map(itemLine), "", replyHint].join("\n");
}

/** How to reply, from the first word of each code's reply words. */
export function replyHint(words: Record<string, string>): string {
  const first = (code: string) =>
    (words[code] ?? code).split(",")[0]!.trim() || code;
  return `Reply with the lead number and ${first("done")}, ${first("not_reachable")}, ${first("lost")} and a reason, or ${first("call_back")} and a date.`;
}

/** US-2.10: told once that a "done" has no call or note in the CRM, and the lead is back on the list. */
export function notVerifiedMessage(i: WorklistItem): StaffMessage {
  const line = `Lead CRM ${i.crmLeadId} (${i.department}) was marked done on ${i.day}, but the CRM shows no call or note after the list was sent. It is back on your list.`;
  return {
    toUserId: i.slmId,
    template: "verification_request",
    params: [i.crmLeadId, line],
    text: line,
    ref: { kind: "worklist", id: i.id },
  };
}

// --- am-worklist-ui --- the 14:00 not-opened reminder (Flow 2.1) and a list sent again from the unit page or Claude
export const REMINDER_NOTICE =
  "Reminder: today's list is not opened yet. Tap Show list, or open My worklist in Command Center.";
export const RESENT_NOTICE = "Your list for today, sent again.";

/** The daily template again with the reminder line; its own ref, so it is a new message (sent once a day). */
export function reminderMessage(
  slmId: string,
  day: string,
  count: number,
): StaffMessage {
  const m = worklistMessage(slmId, day, count, REMINDER_NOTICE);
  return {
    ...m,
    ref: { kind: "worklist", id: `${listRef(slmId, day)}~remind` },
  };
}

/** A list sent again on request; `n` numbers the sends of the day so each is its own message. */
export function resendMessage(
  slmId: string,
  day: string,
  count: number,
  notice: string | null,
  n: number,
): StaffMessage {
  const m = worklistMessage(
    slmId,
    day,
    count,
    notice ? `${RESENT_NOTICE} ${notice}` : RESENT_NOTICE,
  );
  return {
    ...m,
    ref: { kind: "worklist", id: `${listRef(slmId, day)}~resend${n}` },
  };
}
// --- end am-worklist-ui ---
