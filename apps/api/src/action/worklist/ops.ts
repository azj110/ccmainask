/**
 * The worklist's website writes and Claude's `worklist` tool (lane am-worklist-ui; PRD Phase 2 Goal 10, tools
 * table `get_worklist`, `send_worklist`, `staff_message_log` folded into one tool with an `op`).
 *
 * - reply (website): an SLM answers a lead from the my-worklist page through the same reply sink WhatsApp uses,
 *   with channel `website`. One step: the page's 10-second undo is its confirm, as for action transitions; it is
 *   bound to the item version the page drew (a reply on WhatsApp in between is a version conflict).
 * - send: a Unit Head (or a leader above, in scope) sends an SLM's list for today now, or again, through the
 *   staff messenger. Preview first; nothing goes until confirm (website `/confirm`, Claude `confirm_write`).
 * - log (process admins): the staff message log, with kinds, statuses and redacted text; never a phone number.
 *
 * Scope: units come from the server-resolved Principal; a named SLM must share a unit with the caller.
 * Results carry CRM lead ids, departments and staff names, never a patient name, phone or UHID.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PROCESS_ADMIN_ROLES,
  WORKLIST_REPLY_CODES,
  type ActionRole,
  type Principal,
  type StaffSendStatus,
  type ToolDefinition,
  type WorklistItem,
  type WriteResult,
} from "../contracts.js";
import type { PersonRecord, ToolsDeps } from "../tools/deps.js";
import { issueToken, type Binding } from "../tools/tokens.js";
import { isDay, istDay } from "../settings/calendar.js";
import { redact } from "../notify/email.js";
import { StaffStore } from "../notify/staff-store.js";
import { pushFor } from "../notify/push-tools.js";
import { DELIVERED, deliverList, istTime } from "./jobs.js";
import { resendMessage } from "./messages.js";
import { UNIT_VIEW_ROLES, myWorklist, unitWorklist } from "./read.js";
import { createReplySink, type ReplyHooks } from "./reply.js";
import { WorklistStore } from "./store.js";
import { WORKLIST_KEYS } from "./settings-defs.js";

type Refusal = Extract<WriteResult<never>, { ok: false }> & {
  current?: unknown;
  candidates?: { userId: string; name: string }[];
};
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
  extra: object = {},
): Refusal => ({ ok: false, reason, code, message, ...extra });

const storeOf = (d: ToolsDeps) => new WorklistStore(d.db, d.table);

/** Who may send or re-send an SLM's list: the leaders, in their units (analysts read only). */
export const SEND_ROLES: readonly ActionRole[] = UNIT_VIEW_ROLES.filter(
  (r) => r !== "analyst",
);
/** Every role the `worklist` tool is listed for. */
export const WORKLIST_TOOL_ROLES: readonly ActionRole[] = [
  "slm",
  ...UNIT_VIEW_ROLES,
];

async function audit(
  d: ToolsDeps,
  actor: string,
  channel: "website" | "claude",
  action: string,
  detail: Record<string, unknown>,
): Promise<string> {
  const at = d.now().toISOString();
  const sk = `${at}#${randomUUID()}`;
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: `OCTA#AUDIT#${istDay(d.now())}`,
        sk,
        at,
        actor,
        channel,
        action,
        // Ids, codes and statuses only: never a reason's text, a number or a patient detail.
        detail,
      },
      ifNew: true,
    },
  ]);
  return sk;
}

// ---------------------------------------------------------------- reply from the website

/** What runs after a saved call-back reply (the CRM follow-up date), per ToolsDeps; production by default. */
const hooksFor = new WeakMap<object, ReplyHooks>();
export function attachWorklistHooks(d: ToolsDeps, hooks: ReplyHooks): void {
  hooksFor.set(d, hooks);
}
const productionHooks: ReplyHooks = {
  // am-audit-rules US-4.14, as the WhatsApp reply sink is wired (action/wiring.ts).
  onCallBack: async (item) =>
    (await (await import("../wiring.js")).journeyAutomatic()).followUpFromReply(
      item,
    ),
};

export const replyBodySchema = z
  .object({
    itemId: z.string().min(1).max(120),
    code: z.enum(WORKLIST_REPLY_CODES),
    reason: z.string().max(300).optional(),
    callbackOn: z.string().max(10).optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();
export type ReplyBody = z.infer<typeof replyBodySchema>;

/** An SLM's reply from the my-worklist page: the WhatsApp reply sink, channel `website`. */
export async function replyNow(
  d: ToolsDeps,
  p: Principal,
  b: ReplyBody,
): Promise<WriteResult<WorklistItem> | Refusal> {
  const store = storeOf(d);
  const rec = await store.item(b.itemId);
  if (!rec || rec.item.slmId !== p.userId)
    return refuse(
      "not_found",
      "item_not_found",
      "That lead is not on your list.",
    );
  if (!p.unitKeys.includes(rec.item.unitKey))
    return refuse(
      "out_of_scope",
      "out_of_scope",
      "That list is outside your units.",
    );
  if (b.expectedVersion != null && b.expectedVersion !== rec.item.version)
    return refuse(
      "conflict",
      "version_conflict",
      rec.replyChannel === "whatsapp"
        ? "You answered this lead on WhatsApp since the page was drawn."
        : "This lead changed since the page was drawn (a reply, or the morning's CRM check).",
      { current: rec.item },
    );
  const sink = createReplySink(
    store,
    d.now,
    hooksFor.get(d) ?? productionHooks,
  );
  const r = await sink({
    fromUserId: p.userId,
    itemId: b.itemId,
    code: b.code,
    ...(b.reason ? { reason: b.reason } : {}),
    ...(b.callbackOn ? { callbackOn: b.callbackOn } : {}),
    rawText: `[website] ${b.code}`,
    at: d.now().toISOString(),
    channel: "website",
  });
  if (!r.ok) return r;
  await audit(d, p.userId, "website", "worklist.reply", {
    itemId: r.result.id,
    code: b.code,
    version: r.result.version,
  });
  return r;
}

// ---------------------------------------------------------------- send now / send again

export const WORKLIST_SEND_OP = "worklist_send";
export const isWorklistOp = (op: string) => op === WORKLIST_SEND_OP;

/** An SLM by user id, else by name (exact, then a unique part), among the SLMs sharing a unit with the caller. */
export async function resolveSlm(
  d: ToolsDeps,
  p: Principal,
  slm: string,
): Promise<{ person: PersonRecord } | Refusal> {
  const all = (await d.people.all()).filter((x) => x.role === "slm");
  const mine = all.filter((x) =>
    x.unitKeys.some((u) => p.unitKeys.includes(u)),
  );
  const byId = all.find((x) => x.userId === slm);
  if (byId)
    return mine.includes(byId)
      ? { person: byId }
      : refuse(
          "out_of_scope",
          "out_of_scope",
          "That SLM is outside your units.",
        );
  const want = slm.trim().toLowerCase();
  const exact = mine.filter((x) => x.name.trim().toLowerCase() === want);
  const hits = exact.length
    ? exact
    : want.length >= 2
      ? mine.filter((x) => x.name.toLowerCase().includes(want))
      : [];
  if (hits.length === 1) return { person: hits[0]! };
  if (!hits.length)
    return refuse(
      "not_found",
      "no_slm",
      "No SLM by that name or user id in your units.",
    );
  return refuse(
    "refused",
    "ambiguous",
    "More than one SLM matches: give the user id.",
    {
      candidates: hits
        .slice(0, 5)
        .map((x) => ({ userId: x.userId, name: x.name })),
    },
  );
}

type SendArgs = { slmId: string; unitKey: string; day: string };

async function checkSend(d: ToolsDeps, p: Principal, a: SendArgs) {
  if (!SEND_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Sending a worklist is for the Unit Head and the leaders above.",
    );
  if (!p.unitKeys.includes(a.unitKey))
    return refuse(
      "out_of_scope",
      "out_of_scope",
      "That unit is not in your scope.",
    );
  if (a.day !== istDay(d.now()))
    return refuse("refused", "not_today", "Only today's list can be sent.");
  const sum = await storeOf(d).summary(a.unitKey, a.day, a.slmId);
  if (!sum)
    return refuse(
      "refused",
      "no_list",
      "No list was built for this SLM today: the unit's worklist may be off, or the data day is not ready yet.",
    );
  if (!sum.count)
    return refuse("refused", "nothing_to_send", "Their list is empty today.");
  return sum;
}

/** Preview a send (or a send again) of an SLM's list for today. Returns a token for confirm. */
export async function previewWorklistSend(
  d: ToolsDeps,
  p: Principal,
  a: { slm: string; unit?: string | undefined },
) {
  if (!SEND_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Sending a worklist is for the Unit Head and the leaders above.",
    );
  const who = await resolveSlm(d, p, a.slm);
  if ("ok" in who) return who;
  const person = who.person;
  const day = istDay(d.now());
  const units = person.unitKeys.filter(
    (u) => p.unitKeys.includes(u) && (!a.unit || u === a.unit),
  );
  const store = storeOf(d);
  let unitKey: string | null = null;
  for (const u of units)
    if (await store.summary(u, day, person.userId)) {
      unitKey = u;
      break;
    }
  if (!unitKey)
    return refuse(
      "refused",
      "no_list",
      `No list was built for ${person.name} today: the unit's worklist may be off, or the data day is not ready yet.`,
    );
  const args: SendArgs = { slmId: person.userId, unitKey, day };
  const sum = await checkSend(d, p, args);
  if ("ok" in sum) return sum;
  const sendTime = String(
    (
      await d.settings
        .get(WORKLIST_KEYS.sendTime, unitKey, day)
        .catch(() => null)
    )?.value ?? "09:30",
  );
  const warnings: string[] = [];
  if (sum.sentAt)
    warnings.push(
      `Their list already went at ${istTime(new Date(sum.sentAt))}; this sends it again with the line "sent again".`,
    );
  else
    warnings.push(
      istTime(d.now()) < sendTime
        ? `This sends it now, before the worklist time (${sendTime}); the morning job will not send it again.`
        : "The morning send has not gone yet; this sends it now and the job will not send it again.",
    );
  warnings.push(
    "Their channel preference, quiet hours, the staff share of today's limit and the WhatsApp switch still apply.",
  );
  const t = await issueToken(d, {
    userId: p.userId,
    operation: WORKLIST_SEND_OP,
    args: { ...args },
    actionId: null,
    version: null,
  });
  return {
    ok: true as const,
    preview: {
      token: t.token,
      expiresAt: t.expiresAt,
      operation: WORKLIST_SEND_OP,
      current: { sentAt: sum.sentAt, sendStatus: sum.sendStatus },
      proposed: {
        to: { userId: person.userId, name: person.name },
        unit: unitKey,
        day,
        leads: sum.count,
        mode: sum.sentAt ? "send_again" : "send_now",
        ...(sum.notice ? { notice: sum.notice } : {}),
      },
      warnings,
    },
  };
}

/** confirm's hand-off for a worklist send: checked again, claimed, sent. */
export async function confirmWorklistSend(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args">,
  channel: "website" | "claude",
): Promise<WriteResult<unknown>> {
  const a = b.args as SendArgs;
  const sum = await checkSend(d, p, a);
  if ("ok" in sum) return sum;
  const store = storeOf(d);
  const messenger = (await pushFor(d)).staff.send;
  const at = d.now();
  let status: StaffSendStatus;
  let mode: "send_now" | "send_again";
  if (
    !sum.sentAt &&
    !sum.sendStatus &&
    (await store.claim("send", a.day, a.slmId, at.toISOString(), {
      by: p.userId,
    }))
  ) {
    mode = "send_now";
    status = await deliverList({ store, messenger }, a.unitKey, sum, at);
  } else {
    mode = "send_again";
    let n = 1;
    while (
      n <= 20 &&
      !(await store.claim(
        "resend",
        a.day,
        `${a.slmId}#${n}`,
        at.toISOString(),
        {
          by: p.userId,
        },
      ))
    )
      n += 1;
    if (n > 20)
      return refuse(
        "refused",
        "too_many",
        "This list was sent again 20 times today already.",
      );
    status = (
      await messenger(resendMessage(a.slmId, a.day, sum.count, sum.notice, n))
    ).status;
  }
  const auditId = await audit(d, p.userId, channel, "worklist.send", {
    slmId: a.slmId,
    unitKey: a.unitKey,
    day: a.day,
    mode,
    status,
  });
  if (DELIVERED.includes(status))
    return { ok: true, result: { status, mode, leads: sum.count }, auditId };
  return refuse(
    "refused",
    status,
    status === "held"
      ? "Held: WhatsApp and email are switched off, so nothing went. It can be sent once they are on."
      : `Not sent (${status}).`,
  );
}

// ---------------------------------------------------------------- the staff message log (process admins)

/** A phone number or any long digit run is masked; the store already redacts, this is belt and braces. */
const scrub = (t: string) =>
  redact(t)
    .replace(/\+?\d[\d -]{6,}\d/g, "[number removed]")
    .slice(0, 300);

export async function staffMessageLog(
  d: ToolsDeps,
  p: Principal,
  a: { day?: string | undefined; userId?: string | undefined },
) {
  if (!PROCESS_ADMIN_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "The staff message log is for process admins.",
    );
  const day = a.day ?? istDay(d.now());
  if (!isDay(day))
    return refuse("refused", "bad_day", "Give the day as YYYY-MM-DD.");
  const rows = await new StaffStore(d.db, d.table, d.now).logFor(day);
  const mine = rows
    .filter((r) => !a.userId || r.userId === a.userId)
    .sort((x, y) => y.at.localeCompare(x.at));
  const counts: Record<string, number> = {};
  for (const r of mine) {
    const k = `${r.direction}:${r.status}`;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return {
    ok: true as const,
    day,
    total: mine.length,
    counts,
    rows: mine.slice(0, 100).map((r) => ({
      at: r.at,
      userId: r.userId,
      direction: r.direction,
      kind: r.kind,
      status: r.status,
      ...(r.reason ? { reason: scrub(String(r.reason)) } : {}),
      ...(r.ref ? { ref: r.ref.kind } : {}),
      ...(r.text ? { text: scrub(String(r.text)) } : {}),
    })),
  };
}

// ---------------------------------------------------------------- Claude's tool

type Def = ToolDefinition<never, ToolsDeps>;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const worklistTool = {
  name: "worklist",
  description:
    "SLM worklists. op get (yours or slm's), unit (per-SLM counts), send (token for confirm_write), log (admins).",
  input: z
    .object({
      op: z.enum(["get", "unit", "send", "log"]),
      slm: z.string().max(120).optional(),
      unit: z.string().max(64).optional(),
      day: z.string().regex(DAY).optional(),
    })
    .strict(),
  roles: WORKLIST_TOOL_ROLES,
  units: (a: { unit?: string | undefined }) => (a.unit ? [a.unit] : "all"),
  kind: "write",
  async handler(
    d: ToolsDeps,
    { principal: p }: { principal: Principal },
    a: {
      op: "get" | "unit" | "send" | "log";
      slm?: string;
      unit?: string;
      day?: string;
    },
  ) {
    if (a.op === "log") return staffMessageLog(d, p, { day: a.day });
    if (a.op === "send") {
      if (!a.slm)
        return refuse("refused", "invalid_input", "Name the SLM (slm).");
      return previewWorklistSend(d, p, { slm: a.slm, unit: a.unit });
    }
    if (a.op === "unit") {
      const unitKey =
        a.unit ?? (p.unitKeys.length === 1 ? p.unitKeys[0]! : null);
      if (!unitKey)
        return refuse("refused", "invalid_input", "Name the unit (unit).");
      const r = await unitWorklist(d, p, unitKey, a.day);
      if (!r.ok) return r;
      // The lists without their items: Claude asks get for one SLM's leads.
      return {
        ...r,
        lists: r.lists.map(({ items, ...l }) => ({
          ...l,
          notWorkedLeads: items
            .filter(
              (i) =>
                i.code === undefined &&
                i.status !== "verified" &&
                i.status !== "expired",
            )
            .map((i) => i.crmLeadId),
        })),
      };
    }
    // get: your own list, or (Unit Head and above) a named SLM's, in your units.
    if (!a.slm) return myWorklist(d, p, a.day, "claude");
    if (!UNIT_VIEW_ROLES.includes(p.role))
      return refuse(
        "refused",
        "role_not_allowed",
        "You can read your own list only.",
      );
    const who = await resolveSlm(d, p, a.slm);
    if ("ok" in who) return who;
    const store = storeOf(d);
    const day = a.day ?? istDay(d.now());
    if (!isDay(day))
      return refuse("refused", "bad_day", "Give the day as YYYY-MM-DD.");
    const recs = (await store.items(who.person.userId, day)).filter(
      (r) =>
        p.unitKeys.includes(r.item.unitKey) &&
        (!a.unit || r.item.unitKey === a.unit),
    );
    return {
      ok: true as const,
      slm: { userId: who.person.userId, name: who.person.name },
      day,
      items: recs.map((r) => ({ ...r.item, carried: r.carried })),
      opened: await store.opened(who.person.userId, day),
    };
  },
} as unknown as Def;
