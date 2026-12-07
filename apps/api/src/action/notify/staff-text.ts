/**
 * Every staff WhatsApp text the server writes (lane am-staff-wa, US-2.6). Pure functions, so each one is
 * checked for patient detail in the tests. An action is named by its own title (redacted), its unit and dates;
 * a lead by its CRM lead id, department, doctor and service; never a patient name, phone or UHID.
 */
import type {
  Notice,
  NoticeKind,
  StaffMessage,
  StaffTemplate,
  WorklistItem,
  WorklistReplyCode,
} from "../contracts.js";
import { oneLine, redact } from "./email.js";

/** Button ids. A tap comes back as `<op>:<actionId>` (interactive) or as the button word (template). */
export const BUTTONS = {
  accept: "Accept",
  discuss: "Discuss",
  confirm: "Confirm",
  reject: "Reject",
} as const;
export type ButtonOp = keyof typeof BUTTONS;

export const buttonId = (op: ButtonOp, actionId: string) => `${op}:${actionId}`;

/**
 * Which approved template opens a conversation for a notice kind; kinds without one go as free text inside
 * the window, else by email. Param order per template (the admin builds the Meta templates in this order):
 * new_action / reminder / verification_request: [summary, unit, due]; daily_worklist: [count, day].
 */
export const TEMPLATE_FOR: Partial<Record<NoticeKind, StaffTemplate>> = {
  action_new: "new_action",
  action_reminder: "reminder",
  escalation: "reminder",
  verify_request: "verification_request",
};
export const BUTTONS_FOR: Partial<Record<NoticeKind, ButtonOp[]>> = {
  action_new: ["accept", "discuss"],
  verify_request: ["confirm", "reject"],
};

// --- am-admin-gaps --- US-1.17: a setting change tells the other process admin what to do with it
/** A closing line for a notice kind that has no buttons. */
export const ASK_LINE: Partial<Record<NoticeKind, string>> = {
  setting_changed:
    "Open Settings in Command Center to review it, or roll it back there.",
};
// --- end am-admin-gaps ---

/** The notice kind the email fallback uses for a staff message. */
export function noticeKindFor(m: StaffMessage): NoticeKind {
  switch (m.template) {
    case "new_action":
      return "action_new";
    case "reminder":
      return "action_reminder";
    case "verification_request":
      return "verify_request";
    case "daily_worklist":
      return "worklist";
    default:
      return m.ref.kind === "worklist" ? "worklist" : "action_update";
  }
}

export const linkFor = (ref: StaffMessage["ref"]) =>
  ref.kind === "worklist"
    ? "/octa/worklist"
    : ref.id === "-"
      ? "/octa/actions"
      : `/octa/actions/${encodeURIComponent(ref.id)}`;

/** One summary line for the email fallback and the log: the text, else the template's first value. */
export const summaryOf = (m: StaffMessage) =>
  oneLine(m.text ?? m.params?.[0] ?? "A message from Command Center", 400);

/** The staff message for a ledger notice. Everything passes `redact`. */
export function noticeMessage(
  notice: Notice,
  facts: { unit: string; due: string } | null,
): StaffMessage {
  const template = TEMPLATE_FOR[notice.kind];
  const ops = notice.actionId ? (BUTTONS_FOR[notice.kind] ?? []) : [];
  const summary = oneLine(notice.summary, 200);
  return {
    toUserId: notice.toUserId,
    ...(template
      ? {
          template,
          params: [summary, facts?.unit ?? "-", facts?.due ?? "-"],
        }
      : {}),
    text: [
      summary,
      facts ? `Unit: ${facts.unit}. Due: ${facts.due}.` : "",
      ops.length
        ? `Tap ${ops.map((o) => BUTTONS[o]).join(" or ")}, or reply with an update.`
        : (ASK_LINE[notice.kind] ?? ""), // am-admin-gaps
    ]
      .filter(Boolean)
      .join("\n"),
    ...(ops.length && notice.actionId
      ? {
          buttons: ops.map((o) => ({
            id: buttonId(o, notice.actionId!),
            label: BUTTONS[o],
          })),
        }
      : {}),
    ref: notice.actionId
      ? { kind: "action", id: notice.actionId }
      : { kind: notice.kind === "worklist" ? "worklist" : "action", id: "-" },
  };
}

// ---------------------------------------------------------------- answers to a person's own reply

export const TEXT = {
  accepted: (title: string) => `Accepted: ${oneLine(title, 120)}.`,
  discuss: (title: string, raiser: string) =>
    `Noted that you want to discuss "${oneLine(title, 120)}". ${raiser} is told; reply here with your points.`,
  confirmed: (title: string) =>
    `Confirmed done and closed: ${oneLine(title, 120)}.`,
  rejectedAskReason: (title: string) =>
    `Claim rejected and the action reopened: ${oneLine(title, 120)}. What is missing? Reply with the reason.`,
  reasonNoted: (title: string) => `Reason added to "${oneLine(title, 120)}".`,
  noted: (title: string) => `Added to "${oneLine(title, 120)}".`,
  claimed: (title: string) =>
    `Claimed done: ${oneLine(title, 120)}. The raiser is asked to confirm.`,
  refused: (message: string) => `Not done: ${oneLine(message, 200)}`,
  whichAction: (titles: string[]) =>
    `Which action is this about? Reply with its number:\n${titles
      .map((t, i) => `${i + 1}. ${oneLine(t, 80)}`)
      .join("\n")}`,
  whichItem: (leads: string[]) =>
    `Which lead? Reply with the lead number and the code again:\n${leads
      .map((l) => `- ${l}`)
      .join("\n")}`,
  unclear:
    "Sorry, I could not read that. Reply with a lead number and a code (for example: 1234 done), or reply to the action message. Your message is kept.",
  lostReason: (lead: string) =>
    `Lead ${lead}: why was it lost? Reply with the reason.`,
  callbackDate: (lead: string) =>
    `Lead ${lead}: on which date should it be called back? Reply like: ${lead} cb 15/12.`,
  notOnList: (lead: string) =>
    `Lead ${lead} is not on your open list, so nothing was changed.`,
  itemDone: (
    item: Pick<WorklistItem, "crmLeadId">,
    code: WorklistReplyCode,
    extra?: string,
  ) =>
    `Lead ${item.crmLeadId}: ${CODE_LABEL[code]}${extra ? ` (${oneLine(extra, 80)})` : ""}. Noted.`,
} as const;

export const CODE_LABEL: Record<WorklistReplyCode, string> = {
  done: "done",
  not_reachable: "not reachable",
  lost: "lost",
  call_back: "call back",
};

/** Text a person typed, safe for the thread and the log. */
export const safeText = (text: string, max = 2000) =>
  redact(text).replace(/\s+\n/g, "\n").trim().slice(0, max);
