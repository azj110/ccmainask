/**
 * Write handlers (lane am-ledger-tools): every write is a preview (checks, nothing written, a confirm
 * token) and then a confirm (the token spent once, scope and version checked again, then the ledger
 * or the settings service writes). One handler per operation, shared by the MCP tools and the routes.
 */
import { z } from "zod";
import {
  CLAIM_REJECT_REASONS,
  REJECT_REASONS,
  type Action,
  type ActionOp,
  type ActionView,
  type Channel,
  type Preview,
  type Principal,
  type SettingVersion,
  type WriteResult,
} from "../contracts.js";
import {
  editInputSchema,
  raiseInputSchema,
  type LedgerResult,
} from "../ledger/types.js";
import { definitionFor, checkAllowed } from "../settings/definitions.js";
import { isDay } from "../settings/calendar.js";
import type { ToolsDeps } from "./deps.js";
import { Viewer, visible, lastActor, isLeader } from "./access.js";
import { nameOf, today } from "./reads.js";
import { settingNumber } from "./settings-read.js";
// --- am-actions-ux ---
import { ACTIONS_UX_KEYS } from "./actions-ux-defs.js";
import { MAX_CASCADE } from "../ledger/service.js";
import { isOpen } from "../ledger/keys.js";
// --- end am-actions-ux ---
// --- am-audit-rules ---
import { confirmRuleOp, isRuleOp } from "../audit/rules-ops.js";
// --- end am-audit-rules ---
import {
  issueToken,
  recallIdempotent,
  redeemToken,
  rememberIdempotent,
  type Binding,
} from "./tokens.js";
// --- am-crm-adapter --- confirm_write hands CRM changes and pipeline transfers to the adapter
import { confirmCrm, isCrmOp } from "../crm/tools.js";
// --- end am-crm-adapter ---
// --- am-journey-engine --- confirm_write hands journey_* tokens (test, approve, launch, pause, resume, edit, stop)
import { confirmJourney, isJourneyOp } from "../journeys/engine/tools.js";
// --- end am-journey-engine ---
// --- am-wa-push --- confirm_write hands push_* tokens (staff and patient WhatsApp messages)
import { confirmPush, isPushOp } from "../notify/push-tools.js";
// --- end am-wa-push ---
// --- am-admin-gaps --- confirm_write runs "Run detection now" and cancels a pipeline transfer
import { DETECT_RUN_OP, confirmDetectRun } from "../admin/detect-run.js";
import { CRM_CANCEL_OP, confirmCancel } from "../admin/crm-admin.js";
// --- end am-admin-gaps ---
// --- am-worklist-ui --- confirm hands worklist_send tokens (an SLM's list sent now or again)
import { confirmWorklistSend, isWorklistOp } from "../worklist/ops.js";
// --- end am-worklist-ui ---

/** The operations a confirm token can carry. */
export const WRITE_OPS = [
  "raise_action",
  "edit_action",
  "accept",
  "reject",
  "start",
  "comment",
  "evidence",
  "claim_done",
  "confirm_done",
  "reject_done",
  "reopen",
  "extend",
  "close",
  "escalate",
  "apply_setting",
  "rollback_setting",
  // --- am-actions-ux ---
  "cancel",
  "delete",
  "restore",
  // --- end am-actions-ux ---
  // --- am-crm-adapter ---
  "crm_change",
  "crm_transfer",
  // --- end am-crm-adapter ---
] as const;
export type WriteOp = (typeof WRITE_OPS)[number];

/** Transition operations on one existing action (the workspace's `transition` and Claude's update tool). */
export const TRANSITION_OPS = [
  "accept",
  "reject",
  "start",
  "comment",
  "evidence",
  "claim_done",
  "confirm_done",
  "reject_done",
  "reopen",
  "extend",
  "close",
  "escalate",
  // --- am-actions-ux ---
  "cancel",
  "delete",
  "restore",
  // --- end am-actions-ux ---
] as const;
export type TransitionOp = (typeof TRANSITION_OPS)[number];

type Refusal = Extract<WriteResult<unknown>, { ok: false }> & {
  errors?: Record<string, string>;
  current?: ActionView;
};
/** A write's answer: the contract's WriteResult, with field errors or the current action on a refusal. */
export type WriteOut = WriteResult<unknown> | Refusal;
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
  extra: Partial<Refusal> = {},
): Refusal => ({ ok: false, reason, code, message, ...extra });

const NEXT: Partial<Record<TransitionOp, Action["status"]>> = {
  accept: "accepted",
  reject: "rejected",
  start: "in_progress",
  claim_done: "done_claimed",
  confirm_done: "closed",
  reject_done: "in_progress",
  reopen: "in_progress",
  extend: "in_progress",
  close: "closed",
  escalate: "escalated",
  // --- am-actions-ux ---
  cancel: "cancelled",
  delete: "deleted",
  restore: "proposed",
  // --- end am-actions-ux ---
};
const NEEDS_REASON: readonly TransitionOp[] = [
  "reject",
  "reject_done",
  "escalate",
  "cancel", // am-actions-ux
  "delete", // am-actions-ux
];
const NEEDS_DATE: readonly TransitionOp[] = ["reopen", "extend"];

// --- am-actions-ux --- a reason code with the person's own words after it, as one line in the thread
function withText(args: Record<string, unknown>): string {
  const r = reasonText(args.reason);
  const t = String(args.text ?? "").trim();
  return r && t && t !== r ? `${r}: ${t}` : r || t;
}
// --- end am-actions-ux ---

/** A fixed reason code reads as its label in the thread; anything else is the person's own words. */
export function reasonText(raw: unknown): string {
  const s = String(raw ?? "").trim();
  const known = [...REJECT_REASONS, ...CLAIM_REJECT_REASONS].find(
    ([code]) => code === s,
  );
  return known ? known[1] : s;
}

export const transitionArgsSchema = z
  .object({
    actionId: z.string().min(1).max(80),
    text: z.string().max(2000).optional(),
    reason: z.string().max(1000).optional(),
    dueDate: z.string().max(10).optional(),
    checkDate: z.string().max(10).nullable().optional(),
    mentions: z.array(z.string().max(200)).max(20).optional(),
    attachmentKey: z.string().max(400).optional(),
    // --- am-actions-ux --- cancel: also cancel the open child actions (default true; false refuses if any)
    cascade: z.boolean().optional(),
    // --- end am-actions-ux ---
  })
  .strict();
export type TransitionArgs = z.infer<typeof transitionArgsSchema>;

// ------------------------------------------------------------------ checks shared by preview and the one-step route

async function loadVisible(d: ToolsDeps, p: Principal, actionId: string) {
  const a = await d.ledger.store.get(actionId);
  return a && visible(p, a)
    ? a
    : refuse(
        "not_found",
        "not_found_or_out_of_scope",
        "This action does not exist or is outside your units.",
      );
}

async function checkTransition(
  d: ToolsDeps,
  p: Principal,
  op: TransitionOp,
  args: TransitionArgs,
): Promise<
  { action: Action; proposed: Action; warnings?: string[] } | Refusal
> {
  const a = await loadVisible(d, p, args.actionId);
  if ("ok" in a) return a;
  const view = await new Viewer(d, p).view(a);
  const allowed = view.allowed as ActionOp[];
  if (!allowed.includes(op))
    return refuse(
      "refused",
      "not_allowed",
      `You can't ${op.replace(/_/g, " ")} this action while it is ${a.status.replace(/_/g, " ")}.`,
    );
  const blocked = view.blocked[op as ActionOp];
  if (blocked) return refuse("refused", "children_open", blocked);
  if (
    NEEDS_REASON.includes(op) &&
    (op === "cancel" || op === "delete" // am-actions-ux: the reason may be the person's own words
      ? withText(args)
      : reasonText(args.reason)
    ).length < 3
  )
    return refuse("refused", "reason_required", "A reason is required.", {
      errors: { reason: "A reason is required." },
    });
  if (op === "close" && a.status === "escalated" && !args.reason && !args.text)
    return refuse("refused", "reason_required", "A reason is required.", {
      errors: { reason: "A reason is required." },
    });
  if (NEEDS_DATE.includes(op)) {
    const due = args.dueDate ?? "";
    if (!isDay(due) || due < today(d))
      return refuse(
        "refused",
        "due_in_past",
        "Pick a new due date from today on.",
        { errors: { dueDate: "Pick a new due date from today on." } },
      );
  }
  if (
    (op === "comment" || op === "evidence") &&
    !args.text?.trim() &&
    !args.attachmentKey
  )
    return refuse("refused", "invalid_input", "Write something first.");
  if (
    op === "claim_done" &&
    a.verification === "raiser" &&
    !args.text?.trim() &&
    !(await d.ledger.store.thread(a.actionId)).some(
      (e) => e.kind === "evidence",
    )
  )
    return refuse(
      "refused",
      "evidence_required",
      "Add the evidence: the data can't show this one, so the raiser confirms from what you send.",
    );
  // --- am-actions-ux --- cancel names the open children it takes with it; restore keeps to its window
  const warnings: string[] = [];
  if (op === "cancel") {
    const open = (await d.ledger.openDescendants(a.actionId)).filter((c) =>
      isOpen(c.status),
    );
    if (open.length && args.cascade === false)
      return refuse(
        "refused",
        "children_open",
        `${open.length} action${open.length > 1 ? "s are" : " is"} still open below it. Cancel ${open.length > 1 ? "them" : "it"} too, or close ${open.length > 1 ? "them" : "it"} first.`,
      );
    if (open.length > MAX_CASCADE)
      return refuse(
        "refused",
        "too_many_children",
        `${open.length} open actions below it is more than ${MAX_CASCADE} at once. Cancel some of them first.`,
      );
    if (open.length)
      warnings.push(
        `${open.length === 1 ? "This open action below it is" : `These ${open.length} open actions below it are`} cancelled with it: ${open.map((c) => `${c.actionId} ${c.title}`).join("; ")}.`,
      );
    warnings.push(
      `${await nameOf(d, a.ownerId)} and ${await nameOf(d, a.raisedBy)} are told. The action and its history stay on record.`,
    );
  }
  if (op === "delete")
    warnings.push(
      `It leaves every board and count. ${await restoreNote(d)}`,
    );
  if (op === "restore") {
    const days = await settingNumber(d, ACTIONS_UX_KEYS.restoreDays);
    const at = (await d.ledger.store.thread(a.actionId))
      .filter((e) => e.kind === "deleted")
      .at(-1)?.at;
    if (!at || d.now().getTime() > Date.parse(at) + days * 86_400_000)
      return refuse(
        "refused",
        "restore_window_passed",
        `A deleted action can be restored within ${days} days of the delete; this one is past that.`,
      );
    if (a.dueDate < today(d))
      warnings.push(
        `Its due date ${a.dueDate} has passed: edit it after restoring.`,
      );
  }
  // --- end am-actions-ux ---
  const next = NEXT[op];
  const proposed: Action = {
    ...a,
    ...(next ? { status: next } : {}),
    ...(NEEDS_DATE.includes(op) && args.dueDate
      ? { dueDate: args.dueDate }
      : {}),
  };
  return { action: a, proposed, warnings };
}

// --- am-actions-ux ---
async function restoreNote(d: ToolsDeps) {
  const days = await settingNumber(d, ACTIONS_UX_KEYS.restoreDays);
  return days > 0
    ? `A process admin can restore it within ${days} days.`
    : "It cannot be restored.";
}
// --- end am-actions-ux ---

/** Field errors for the raise form, from the ledger's own schema. */
function fieldErrors(issues: readonly z.core.$ZodIssue[]) {
  const errors: Record<string, string> = {};
  for (const i of issues) {
    const k = String(i.path[0] ?? "input");
    errors[k] ??= i.message;
  }
  return errors;
}

export const raiseArgsSchema = z
  .object({
    parentId: z.string().max(80).nullable().optional(),
  })
  .catchall(z.unknown());

/** The raise input as the ledger takes it: known fields only, numbers as numbers. */
function raiseInput(args: Record<string, unknown>) {
  const m = args.metric as Record<string, unknown> | null | undefined;
  const num = (v: unknown) =>
    v === null || v === undefined || v === "" ? null : Number(v);
  return {
    type: args.type,
    title: typeof args.title === "string" ? args.title.trim() : args.title,
    expectedResult:
      typeof args.expectedResult === "string"
        ? args.expectedResult.trim()
        : args.expectedResult,
    ownerId: args.ownerId,
    unitKey: args.unitKey,
    target: args.target,
    metric:
      args.verification === "data" && m
        ? {
            measure: m.measure,
            baseline: num(m.baseline),
            target: num(m.target),
            measured: null,
          }
        : null,
    verification: args.verification,
    dueDate: args.dueDate,
    checkDate: args.checkDate || null,
    ...(Array.isArray(args.evidence) ? { evidence: args.evidence } : {}),
  };
}

async function checkRaise(
  d: ToolsDeps,
  p: Principal,
  args: Record<string, unknown>,
): Promise<
  | {
      proposed: Action;
      warnings: string[];
      duplicates: {
        actionId: string;
        title: string;
        status: string;
        ownerId: string;
      }[];
      parent: Action | null;
    }
  | Refusal
> {
  const input = raiseInput(args);
  const parsed = raiseInputSchema.safeParse(input);
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
  const t = today(d);
  if (
    typeof input.dueDate === "string" &&
    isDay(input.dueDate) &&
    input.dueDate < t
  )
    errors.dueDate = "The due date is in the past.";
  if (input.verification === "data" && !input.checkDate)
    errors.checkDate = "Data-checked actions need a check date.";
  if (
    typeof input.checkDate === "string" &&
    typeof input.dueDate === "string" &&
    input.checkDate < input.dueDate
  )
    errors.checkDate = "The check date can't be before the due date.";
  if (typeof input.unitKey === "string" && !p.unitKeys.includes(input.unitKey))
    errors.unitKey = "Pick one of your units.";
  if (Object.keys(errors).length || !parsed.success)
    return refuse("refused", "invalid_input", "Fix the marked fields.", {
      errors,
    });
  const parentId = typeof args.parentId === "string" ? args.parentId : null;
  let parent: Action | null = null;
  let proposed: Action;
  if (parentId) {
    const pa = await loadVisible(d, p, parentId);
    if ("ok" in pa)
      return refuse("refused", "invalid_input", "Parent not found.", {
        errors: { parentId: "Parent not found." },
      });
    const pv = await new Viewer(d, p).view(pa);
    if (!pv.allowed.includes("add_child"))
      return refuse(
        "refused",
        "not_owner",
        "You can add child actions only to your own open actions.",
        {
          errors: {
            parentId:
              "You can add child actions only to your own open actions.",
          },
        },
      );
    if (!(await d.ledger.reportsUpTo(parsed.data.ownerId, p.userId)))
      return refuse(
        "out_of_scope",
        "owner_out_of_scope",
        `${await nameOf(d, parsed.data.ownerId)} does not report to you, so you cannot give them a child action.`,
        { errors: { ownerId: "Outside your reporting line." } },
      );
    parent = pa;
    const at = d.now().toISOString();
    proposed = {
      ...parsed.data,
      actionId: "(new)",
      parentId,
      raisedBy: p.userId,
      status: "proposed",
      slips: 0,
      source: null,
      createdAt: at,
      updatedAt: at,
      version: 1,
    };
  } else {
    // Integrator (am-eval-port R-1): PRD permissions, a new top-level action is raised by a leader only.
    if (!isLeader(p))
      return refuse(
        "refused",
        "role_not_allowed",
        "Only a leader can raise a new action. You can add child actions to your own open actions.",
      );
    const r = await d.ledger.previewRaise(p, input as never);
    if (!r.ok)
      return refuse(r.reason, r.code, r.message, {
        errors:
          r.code === "owner_out_of_scope" || r.code === "owner_unknown"
            ? { ownerId: "Outside your scope." }
            : r.code === "due_in_past"
              ? { dueDate: "The due date is in the past." }
              : {},
      });
    proposed = { ...r.action, actionId: "(new)" };
  }
  const dups = (
    await d.ledger.nearDuplicates({
      unitKey: proposed.unitKey,
      target: proposed.target,
      metric: proposed.metric,
    })
  ).filter((x) => visible(p, x));
  const warnings: string[] = [];
  if (dups.length)
    warnings.push(
      `Looks like ${dups.length === 1 ? "an open action" : `${dups.length} open actions`} on the same thing: ${dups.map((x) => `${x.actionId} ${x.title}`).join("; ")}.`,
    );
  if (proposed.type === "performance") {
    const cap = await settingNumber(
      d,
      "unit.open_performance_cap",
      proposed.unitKey,
    );
    const open = await d.ledger.store.unitOpenCount(
      proposed.unitKey,
      "performance",
    );
    if (open >= cap)
      warnings.push(
        `${d.unitLabel(proposed.unitKey)} already holds ${open} open performance actions (cap ${cap}). This one waits in the backlog until a slot opens.`,
      );
  }
  if (proposed.verification === "data" && proposed.metric?.baseline == null)
    warnings.push(
      "No baseline from Command Center yet: verification will compare against the value on the day it is accepted.",
    );
  return {
    proposed,
    warnings,
    duplicates: dups.map((x) => ({
      actionId: x.actionId,
      title: x.title,
      status: x.status,
      ownerId: x.ownerId,
    })),
    parent,
  };
}

// ------------------------------------------------------------------ previews

export type PreviewResult<T> =
  | { ok: true; preview: Preview<T>; duplicates?: unknown[] }
  | Refusal;

export async function previewRaise(
  d: ToolsDeps,
  p: Principal,
  args: Record<string, unknown>,
): Promise<PreviewResult<Action>> {
  const c = await checkRaise(d, p, args);
  if ("ok" in c) return c;
  const bound = { ...args };
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: "raise_action",
    args: bound,
    actionId: c.parent?.actionId ?? null,
    version: c.parent?.version ?? null,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: "raise_action",
      current: null,
      proposed: c.proposed,
      warnings: c.warnings,
    },
    duplicates: c.duplicates,
  };
}

export async function previewTransition(
  d: ToolsDeps,
  p: Principal,
  op: TransitionOp,
  args: TransitionArgs,
): Promise<PreviewResult<Action>> {
  const c = await checkTransition(d, p, op, args);
  if ("ok" in c) return c;
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: op,
    args,
    actionId: c.action.actionId,
    version: c.action.version,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: op,
      current: c.action,
      proposed: c.proposed,
      warnings: c.warnings ?? [], // am-actions-ux
    },
  };
}

/** Edit changes as the workspace sends them: target is the metric's target value. */
function editChanges(a: Action, raw: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of [
    "title",
    "expectedResult",
    "ownerId",
    "dueDate",
    "checkDate",
  ])
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "")
      out[k] = raw[k];
  if (raw.target !== undefined && raw.target !== null && raw.target !== "") {
    if (typeof raw.target === "object") out.target = raw.target;
    else if (a.metric) out.metric = { ...a.metric, target: Number(raw.target) };
  }
  if (raw.metric !== undefined) out.metric = raw.metric;
  return out;
}

export async function previewEdit(
  d: ToolsDeps,
  p: Principal,
  actionId: string,
  raw: Record<string, unknown>,
): Promise<PreviewResult<Action>> {
  const a = await loadVisible(d, p, actionId);
  if ("ok" in a) return a;
  const view = await new Viewer(d, p).view(a);
  if (!view.allowed.includes("edit"))
    return refuse("refused", "not_allowed", "You can't edit this action now.");
  const changes = editChanges(a, raw);
  const parsed = editInputSchema.safeParse(changes);
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
  if (typeof changes.dueDate === "string" && changes.dueDate < today(d))
    errors.dueDate = "The due date is in the past.";
  if (
    changes.metric &&
    !Number.isFinite((changes.metric as { target?: unknown }).target)
  )
    errors.target = "Enter a number.";
  // --- am-actions-ux --- reassign any time the action is open for edits (playbook C13)
  const editWarnings: string[] = [];
  if (typeof changes.ownerId === "string" && changes.ownerId !== a.ownerId) {
    const o = await d.people.person(changes.ownerId);
    if (
      !o ||
      !(
        o.unitKeys.includes(a.unitKey) ||
        (await d.ledger.reportsUpTo(changes.ownerId, p.userId))
      )
    )
      errors.ownerId = `Pick someone in ${d.unitLabel(a.unitKey)}.`;
    else
      editWarnings.push(
        `${await nameOf(d, changes.ownerId)} is told it is theirs now${a.status === "proposed" ? " and asked to accept" : ""}; ${await nameOf(d, a.ownerId)} no longer owns it.`,
      );
  }
  if (
    typeof changes.checkDate === "string" &&
    typeof (changes.dueDate ?? a.dueDate) === "string" &&
    changes.checkDate < String(changes.dueDate ?? a.dueDate)
  )
    errors.checkDate = "The check date can't be before the due date.";
  if (
    changes.target &&
    typeof changes.target === "object" &&
    (changes.target as { kind?: string; key?: string }).kind === "unit" &&
    (changes.target as { key?: string }).key !== a.unitKey
  )
    errors.target = "An action stays in its unit; pick something in it.";
  // --- end am-actions-ux ---
  if (Object.keys(errors).length || !parsed.success)
    return refuse("refused", "invalid_input", "Fix the marked fields.", {
      errors,
    });
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: "edit_action",
    args: { actionId, changes: parsed.data },
    actionId,
    version: a.version,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: "edit_action",
      current: a,
      proposed: { ...a, ...(parsed.data as Partial<Action>) },
      warnings: editWarnings, // am-actions-ux
    },
  };
}

// ------------------------------------------------------------------ settings previews (US-1.17, 1.19)

export async function previewSetting(
  d: ToolsDeps,
  p: Principal,
  args: {
    key: string;
    unitKey: string | null;
    value: unknown;
    startsOn: string;
    note?: string;
  },
): Promise<PreviewResult<SettingVersion>> {
  const def = definitionFor(args.key);
  if (!def) return refuse("refused", "unknown_setting", "Unknown setting.");
  const unitKey = def.level === "unit" ? (args.unitKey ?? null) : null;
  const value =
    def.allowed.kind === "int" || def.allowed.kind === "hours"
      ? Number(args.value)
      : String(args.value ?? "");
  const bad = checkAllowed(def, value);
  if (bad)
    return refuse("refused", "out_of_range", bad, { errors: { value: bad } });
  if (!isDay(args.startsOn) || args.startsOn < today(d))
    return refuse("refused", "start_in_past", "Start today or later.", {
      errors: { startsOn: "Start today or later." },
    });
  const may = mayChangeSetting(p, def.level, unitKey);
  if (may) return refuse("out_of_scope", "not_allowed", may);
  const history = await d.settings.history(args.key, unitKey);
  const current = await d.settings.get(args.key, unitKey);
  const proposed: SettingVersion = {
    key: args.key,
    unitKey,
    value,
    version: (history.at(-1)?.version ?? 0) + 1,
    changedBy: p.userId,
    changedAt: d.now().toISOString(),
    startsOn: args.startsOn,
    ...(args.note ? { note: String(args.note).slice(0, 300) } : {}),
  };
  const warnings: string[] = [];
  if (String(value) !== String(def.bestPractice))
    warnings.push(`Differs from best practice (${def.bestPractice}).`);
  const admins = (await d.people.all())
    .filter(
      (x) =>
        ["review-owner", "prodigy-admin"].includes(x.role) &&
        x.userId !== p.userId,
    )
    .map((x) => x.name);
  if (admins.length)
    warnings.push(`On confirm, ${admins.join(" and ")} will be told.`);
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: "apply_setting",
    args: {
      key: args.key,
      unitKey,
      value,
      startsOn: args.startsOn,
      note: args.note ?? null,
    },
    actionId: null,
    version: history.at(-1)?.version ?? 0,
  });
  const live = history.filter((v) => v.startsOn <= today(d)).at(-1);
  return {
    ok: true,
    preview: {
      ...tok,
      operation: "apply_setting",
      current: live
        ? live
        : current
          ? {
              key: args.key,
              unitKey,
              value: current.value,
              version: 0,
              changedBy: "best practice",
              changedAt: "",
              startsOn: "",
            }
          : null,
      proposed,
      warnings,
    },
  };
}

/** null = allowed; else the reason (Flow 1.5). The settings service checks again on apply. */
export function mayChangeSetting(
  p: Principal,
  level: "group" | "unit",
  unitKey: string | null,
): string | null {
  if (["review-owner", "prodigy-admin"].includes(p.role)) {
    if (unitKey && !p.unitKeys.includes(unitKey))
      return "That unit is outside your units.";
    return null;
  }
  if (
    p.role === "unit-head" &&
    level === "unit" &&
    unitKey &&
    p.unitKeys.includes(unitKey)
  )
    return null;
  return level === "group"
    ? "Group-level: only the two process admins change it."
    : "Unit Heads change unit-level settings for their own unit only.";
}

export async function previewRollback(
  d: ToolsDeps,
  p: Principal,
  args: { key: string; unitKey: string | null; note?: string },
): Promise<PreviewResult<SettingVersion>> {
  const def = definitionFor(args.key);
  if (!def) return refuse("refused", "unknown_setting", "Unknown setting.");
  const unitKey = def.level === "unit" ? (args.unitKey ?? null) : null;
  const may = mayChangeSetting(p, def.level, unitKey);
  if (may) return refuse("out_of_scope", "not_allowed", may);
  const history = await d.settings.history(args.key, unitKey);
  const last = history.at(-1);
  if (!last)
    return refuse(
      "refused",
      "nothing_to_roll_back",
      "This setting has no change to roll back.",
    );
  if (last.kind === "rollback")
    return refuse(
      "refused",
      "already_rolled_back",
      `The latest change is already a rollback (of version ${last.rollbackOf}). Apply a new value instead.`,
    );
  const prior = history.find((x) => x.version === last.replaces);
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: "rollback_setting",
    args: { key: args.key, unitKey, note: args.note ?? null },
    actionId: null,
    version: last.version,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: "rollback_setting",
      current: last,
      proposed: {
        ...last,
        value: prior && !prior.inherit ? prior.value : def.bestPractice,
        version: last.version + 1,
        changedBy: p.userId,
        changedAt: d.now().toISOString(),
        startsOn: today(d),
        note: `Rolls back version ${last.version}`,
      },
      warnings: [],
    },
  };
}

// ------------------------------------------------------------------ confirm and the one-step route

async function resultOf(
  d: ToolsDeps,
  p: Principal,
  r: LedgerResult,
): Promise<WriteResult<ActionView>> {
  if (!r.ok)
    return r.reason === "conflict"
      ? refuse("conflict", "version_conflict", r.message)
      : refuse(r.reason, r.code, r.message);
  return {
    ok: true,
    result: await new Viewer(d, p).view(r.action),
    auditId: `${r.action.actionId}#${r.event.seq}`,
  };
}

async function conflictFor(
  d: ToolsDeps,
  actionId: string,
  when: string,
): Promise<Refusal> {
  const thread = await d.ledger.store.thread(actionId);
  return refuse(
    "conflict",
    "version_conflict",
    `Changed by ${await nameOf(d, lastActor(thread))} ${when}.`,
  );
}

/** Runs one bound write through the ledger or the settings service. Scope and version are checked first. */
async function run(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args" | "actionId" | "version">,
  channel: Channel,
  when: string,
): Promise<WriteOut> {
  // --- am-audit-rules --- a CARE rule token (define, apply, retire) runs the rule's own confirm
  if (isRuleOp(b.operation)) return confirmRuleOp(d, p, b);
  // --- end am-audit-rules ---
  // --- am-journey-engine ---
  if (isJourneyOp(b.operation)) return confirmJourney(d, p, b);
  // --- end am-journey-engine ---
  // --- am-wa-push ---
  if (isPushOp(b.operation)) return confirmPush(d, p, b);
  // --- end am-wa-push ---
  // --- am-admin-gaps ---
  if (b.operation === DETECT_RUN_OP) return confirmDetectRun(d, p, b);
  if (b.operation === CRM_CANCEL_OP) return confirmCancel(d, p, b);
  // --- end am-admin-gaps ---
  // --- am-worklist-ui ---
  if (isWorklistOp(b.operation))
    return confirmWorklistSend(
      d,
      p,
      b,
      channel === "website" ? "website" : "claude",
    );
  // --- end am-worklist-ui ---
  const op = b.operation as WriteOp;
  const args = b.args;
  // --- am-crm-adapter --- US-4.2: the token's CRM change, checked again and made by its route
  if (isCrmOp(op)) return confirmCrm(d, p, b);
  // --- end am-crm-adapter ---
  if (b.actionId && op !== "apply_setting" && op !== "rollback_setting") {
    const a = await d.ledger.store.get(b.actionId);
    if (!a || !visible(p, a))
      return refuse(
        "out_of_scope",
        "out_of_scope",
        "This action is not in your units.",
      );
    if (b.version !== null && a.version !== b.version) {
      const c = await conflictFor(d, a.actionId, when);
      return { ...c, current: await new Viewer(d, p).view(a) };
    }
  }
  const id = String(args.actionId ?? b.actionId ?? "");
  const L = d.ledger;
  switch (op) {
    case "raise_action": {
      const input = raiseInput(args) as never;
      const child = typeof args.parentId === "string" && args.parentId;
      if (!child && !isLeader(p))
        return refuse(
          "refused",
          "role_not_allowed",
          "Only a leader can raise a new action.",
        );
      return resultOf(
        d,
        p,
        child
          ? await L.addChild(p, args.parentId as string, input, channel)
          : await L.raise(p, input, channel),
      );
    }
    case "edit_action":
      return resultOf(
        d,
        p,
        await L.edit(p, id, args.changes as never, channel),
      );
    case "accept":
      return resultOf(d, p, await L.accept(p, id, channel));
    case "reject":
      return resultOf(
        d,
        p,
        await L.reject(p, id, reasonText(args.reason), channel),
      );
    case "start":
      return resultOf(d, p, await L.start(p, id, channel));
    case "comment": {
      const r = await L.comment(p, id, String(args.text ?? ""), {
        channel,
        mentions: (args.mentions as string[] | undefined) ?? [],
      });
      if (!r.ok) return resultOf(d, p, r);
      return { ok: true, result: r.event, auditId: `${id}#${r.event.seq}` };
    }
    case "evidence":
      return resultOf(
        d,
        p,
        await L.addEvidence(
          p,
          id,
          {
            ...(args.text ? { text: String(args.text) } : {}),
            ...(args.attachmentKey
              ? { attachmentKey: String(args.attachmentKey) }
              : {}),
          },
          channel,
        ),
      );
    case "claim_done": {
      const a = await L.store.get(id);
      const text = String(args.text ?? "").trim();
      if (a?.verification === "raiser" && text) {
        const ev = await L.addEvidence(p, id, { text }, channel);
        if (!ev.ok) return resultOf(d, p, ev);
        return resultOf(d, p, await L.claimDone(p, id, undefined, channel));
      }
      return resultOf(
        d,
        p,
        await L.claimDone(p, id, text || undefined, channel),
      );
    }
    case "confirm_done":
      return resultOf(d, p, await L.confirmDone(p, id, channel));
    case "reject_done":
      return resultOf(
        d,
        p,
        await L.rejectDone(p, id, reasonText(args.reason), channel),
      );
    case "reopen":
      return resultOf(
        d,
        p,
        await L.reopen(
          p,
          id,
          {
            dueDate: String(args.dueDate),
            ...(args.checkDate !== undefined
              ? { checkDate: args.checkDate as string | null }
              : {}),
          },
          channel,
        ),
      );
    case "extend":
      return resultOf(
        d,
        p,
        await L.resumeEscalated(p, id, String(args.dueDate), channel),
      );
    case "close": {
      const note = reasonText(args.reason ?? args.text);
      return resultOf(
        d,
        p,
        await L.close(
          { kind: "user", principal: p, channel },
          id,
          note.length ? note : undefined,
        ),
      );
    }
    case "escalate":
      return resultOf(
        d,
        p,
        await L.escalate(
          { kind: "user", principal: p, channel },
          id,
          reasonText(args.reason),
        ),
      );
    // --- am-actions-ux ---
    case "cancel":
      return resultOf(
        d,
        p,
        await L.cancel(p, id, withText(args), {
          cascade: args.cascade !== false,
          channel,
        }),
      );
    case "delete":
      return resultOf(d, p, await L.remove(p, id, withText(args), channel));
    case "restore":
      return resultOf(
        d,
        p,
        await L.restore(
          p,
          id,
          await settingNumber(d, ACTIONS_UX_KEYS.restoreDays),
          channel,
        ),
      );
    // --- end am-actions-ux ---
    case "apply_setting":
    case "rollback_setting": {
      const key = String(args.key);
      const unitKey = (args.unitKey as string | null) ?? null;
      const history = await d.settings.history(key, unitKey);
      const latest = history.at(-1);
      if ((latest?.version ?? 0) !== b.version)
        return refuse(
          "conflict",
          "version_conflict",
          `Changed by ${await nameOf(d, latest?.changedBy ?? null)} ${when}.`,
        );
      const r =
        op === "apply_setting"
          ? await d.settings.apply(p, {
              key,
              unitKey,
              value: args.value as number | string,
              startsOn: String(args.startsOn),
              ...(args.note ? { note: String(args.note) } : {}),
            })
          : await d.settings.rollback(p, {
              key,
              unitKey,
              ...(args.note ? { note: String(args.note) } : {}),
            });
      if (!r.ok)
        return refuse(
          r.reason === "unavailable" ? "refused" : r.reason,
          r.code,
          r.message,
        );
      return {
        ok: true,
        result: r.version,
        auditId: `${key}#${r.version.version}`,
      };
    }
  }
  return refuse("refused", "unknown_operation", "Unknown operation.");
}

export const confirmSchema = z
  .object({
    token: z.string().min(1).max(200),
    idempotencyKey: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_.:-]+$/),
  })
  .strict();

/** Confirm a preview: the token once, by the person it was issued to, before it expires. */
export async function confirm(
  d: ToolsDeps,
  p: Principal,
  req: { token: string; idempotencyKey: string },
  channel: Channel,
): Promise<WriteOut> {
  const parsed = confirmSchema.safeParse(req);
  if (!parsed.success)
    return refuse(
      "token_mismatch",
      "invalid_input",
      "A token and an idempotency key are needed.",
    );
  const seen = await recallIdempotent(d, p.userId, parsed.data.idempotencyKey);
  if (seen) return seen;
  const t = await redeemToken(d, p.userId, parsed.data.token);
  if (!t.ok) return t;
  const result = await run(d, p, t.binding, channel, "since you previewed it");
  await rememberIdempotent(d, p.userId, parsed.data.idempotencyKey, result);
  return result;
}

/**
 * The workspace's one-step status change: the page's undo window is its confirm step. Checked as a
 * preview, bound to the version the page drew (expectedVersion), then written.
 */
export async function transitionNow(
  d: ToolsDeps,
  p: Principal,
  actionId: string,
  op: TransitionOp,
  body: Omit<TransitionArgs, "actionId"> & { expectedVersion?: number },
): Promise<WriteOut> {
  const { expectedVersion, ...rest } = body;
  const a = await loadVisible(d, p, actionId);
  if ("ok" in a)
    return refuse(
      "out_of_scope",
      "out_of_scope",
      "This action is not in your units.",
    );
  if (expectedVersion != null && expectedVersion !== a.version) {
    const c = await conflictFor(d, actionId, "since you opened it");
    return { ...c, current: await new Viewer(d, p).view(a) };
  }
  const args: TransitionArgs = { ...rest, actionId };
  const c = await checkTransition(d, p, op, args);
  if ("ok" in c) return c;
  return run(
    d,
    p,
    { operation: op, args, actionId, version: a.version },
    "website",
    "since you opened it",
  );
}

/** A note in the thread, in one step (the workspace's comment box). */
export async function commentNow(
  d: ToolsDeps,
  p: Principal,
  actionId: string,
  text: string,
  mentions: string[],
): Promise<WriteOut> {
  const body = String(text ?? "").trim();
  if (!body)
    return refuse("refused", "invalid_input", "Write something first.");
  if (body.length > 2000)
    return refuse("refused", "invalid_input", "Keep it under 2000 characters.");
  const a = await loadVisible(d, p, actionId);
  if ("ok" in a)
    return refuse(
      "out_of_scope",
      "out_of_scope",
      "This action is not in your units.",
    );
  const allowed = new Set(
    (await d.people.all())
      .filter((x) => x.unitKeys.includes(a.unitKey))
      .map((x) => x.userId),
  );
  return run(
    d,
    p,
    {
      operation: "comment",
      args: {
        actionId,
        text: body,
        mentions: mentions.filter((m) => allowed.has(m)),
      },
      actionId,
      version: null,
    },
    "website",
    "since you opened it",
  );
}

/** Settings rollback in one step from the settings page (one step back to what the last change replaced). */
export async function rollbackNow(
  d: ToolsDeps,
  p: Principal,
  key: string,
  unitKey: string | null,
  toVersion: number,
): Promise<WriteOut> {
  const def = definitionFor(key);
  if (!def) return refuse("refused", "unknown_setting", "Unknown setting.");
  const scopeKey = def.level === "unit" ? unitKey : null;
  const may = mayChangeSetting(p, def.level, scopeKey);
  if (may) return refuse("out_of_scope", "not_allowed", may);
  const history = await d.settings.history(key, scopeKey);
  const last = history.at(-1);
  if (!last || last.version === toVersion || last.replaces !== toVersion)
    return refuse(
      "refused",
      "one_step_only",
      last && last.replaces
        ? `A rollback goes one step back, to version ${last.replaces}.`
        : "Pick an earlier version.",
    );
  return run(
    d,
    p,
    {
      operation: "rollback_setting",
      args: { key, unitKey: scopeKey },
      actionId: null,
      version: last.version,
    },
    "website",
    "since you opened it",
  );
}
