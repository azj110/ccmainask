/**
 * The action ledger (Phase 1 core): raise, cascade, accept/edit/reject, update, evidence, claim,
 * confirm, verification outcome, slip, reopen, escalate and close.
 *
 * Every status change goes through `canTransition`, which reads ACTION_TRANSITIONS and nothing else.
 * Every change appends one or more events to the action's thread, is audited in the same
 * transaction, and emits `Notice`s through the injected `Notify` after it is committed (a failed
 * notice never undoes a committed change).
 */
import { randomUUID } from "node:crypto";
import {
  ACTION_TRANSITIONS,
  PROCESS_ADMIN_ROLES, // am-actions-ux
  type Action,
  type ActionEvent,
  type ActionEventKind,
  type ActionRole,
  type ActionStatus,
  type Channel,
  type Notice,
  type NoticeKind,
  type Principal,
  type ReminderInput, // am-ledger-tools
} from "../contracts.js";
import { istDay } from "../settings/calendar.js";
import { FINISHED, isOpen } from "./keys.js";
import { ActionStore, type Change } from "./store.js";
// --- am-audit-rules ---
import { lockedLedgerEntries } from "../audit/hooks.js";
import { recordSafely } from "../audit/locked-record.js";
// --- end am-audit-rules ---
import {
  attachmentKeySchema,
  editInputSchema,
  fail,
  noteSchema,
  raiseInputSchema,
  reasonSchema,
  type Actor,
  type EditInput,
  type LedgerDeps,
  type LedgerResult,
  type RaiseInput,
} from "./types.js";

export const canTransition = (from: ActionStatus, to: ActionStatus) =>
  ACTION_TRANSITIONS[from].includes(to);

/** Roles that may accept, edit or reject a server proposal for units in their scope. */
const DECIDER_ROLES: readonly ActionRole[] = [
  "unit-head",
  "cluster-head",
  "group-ceo",
];
const EDITABLE: readonly ActionStatus[] = [
  "proposed",
  "accepted",
  "in_progress",
];
const ESCALATABLE: readonly ActionStatus[] = [
  "accepted",
  "in_progress",
  "slipped",
];
const MAX_CHAIN = 12;
/** am-actions-ux: open children one cancel may take with it (one transaction stays small). */
export const MAX_CASCADE = 10;

type Failure = Extract<LedgerResult, { ok: false }>;
type Step = {
  kind: ActionEventKind;
  to?: ActionStatus;
  patch?: Partial<Action>;
  fields?: Pick<
    ActionEvent,
    "text" | "reason" | "before" | "after" | "mentions" | "attachmentKey"
  >;
};

const isSystem = (id: string) => id.startsWith("system:");
const userActor = (principal: Principal, channel: Channel): Actor => ({
  kind: "user",
  principal,
  channel,
});
const actorId = (a: Actor) =>
  a.kind === "user"
    ? a.principal.userId
    : a.job.startsWith("system:")
      ? a.job
      : `system:${a.job}`;
const actorChannel = (a: Actor): Channel | "system" =>
  a.kind === "user" ? a.channel : "system";

export class Ledger {
  readonly store: ActionStore;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly d: LedgerDeps) {
    this.store = new ActionStore(d.db, d.table);
    this.now = d.now ?? (() => new Date());
    this.newId = d.newId ?? (() => `act_${randomUUID()}`);
  }

  private today = () => istDay(this.now());

  // ------------------------------------------------------------------ people and scope

  /** true when `userId` reports to `managerId`, directly or further up the line. */
  async reportsUpTo(userId: string, managerId: string): Promise<boolean> {
    let cur = (await this.d.directory.person(userId))?.reportsTo;
    for (let i = 0; cur && i < MAX_CHAIN; i += 1) {
      if (cur === managerId) return true;
      cur = (await this.d.directory.person(cur))?.reportsTo;
    }
    return false;
  }

  private unitInScope(p: Principal, unitKey: string): Failure | null {
    const r = this.d.scopeCheck(p, [unitKey]);
    return r.ok && r.unitKeys.includes(unitKey)
      ? null
      : fail(
          "out_of_scope",
          "unit_out_of_scope",
          `Unit ${unitKey} is outside your scope.`,
        );
  }

  /** US-1.2: the owner must be inside the raiser's units or reporting line. */
  private async ownerInScope(
    raiser: Principal,
    ownerId: string,
    unitKey: string,
  ): Promise<Failure | null> {
    const unit = this.unitInScope(raiser, unitKey);
    if (unit) return unit;
    if (ownerId === raiser.userId) return null;
    const owner = await this.d.directory.person(ownerId);
    if (!owner)
      return fail(
        "out_of_scope",
        "owner_unknown",
        `${ownerId} is not a known user, so they cannot own an action.`,
      );
    // The unit is already inside the raiser's scope; the owner must hold it or report to the raiser.
    if (
      owner.unitKeys.includes(unitKey) ||
      (await this.reportsUpTo(ownerId, raiser.userId))
    )
      return null;
    return fail(
      "out_of_scope",
      "owner_out_of_scope",
      `${ownerId} is outside your units and reporting line, so the action was not created.`,
    );
  }

  private canDecide(p: Principal, a: Action): boolean {
    if (p.userId === a.ownerId) return true;
    return (
      isSystem(a.raisedBy) &&
      DECIDER_ROLES.includes(p.role) &&
      this.unitInScope(p, a.unitKey) === null
    );
  }

  // ------------------------------------------------------------------ the one write path

  private notice(
    kind: NoticeKind,
    toUserId: string,
    a: Action,
    what: string,
  ): Notice {
    return {
      kind,
      toUserId,
      link: `/octa/actions/${encodeURIComponent(a.actionId)}`,
      summary: `${what}: ${a.title}`,
      actionId: a.actionId,
    };
  }

  private async send(notices: Notice[], actor: string): Promise<Notice[]> {
    const seen = new Set<string>();
    const out = notices.filter((n) => {
      const k = `${n.kind}|${n.toUserId}`;
      if (isSystem(n.toUserId) || n.toUserId === actor || seen.has(k))
        return false;
      seen.add(k);
      return true;
    });
    for (const n of out) {
      try {
        await this.d.notify(n);
      } catch {
        // The change is committed; a failed notice is the channel's to retry, never a rollback.
      }
    }
    return out;
  }

  /** Apply steps to one action (checked against ACTION_TRANSITIONS), plus optional other changes. */
  private build(
    actor: Actor,
    before: Action,
    steps: Step[],
  ): { after: Action; events: ActionEvent[] } | Failure {
    const at = this.now().toISOString();
    let cur = before;
    const events: ActionEvent[] = [];
    for (const s of steps) {
      if (s.to && !canTransition(cur.status, s.to))
        return fail(
          "invalid_transition",
          "invalid_transition",
          `An action that is ${cur.status} cannot become ${s.to}.`,
        );
      const next: Action = {
        ...cur,
        ...s.patch,
        ...(s.to ? { status: s.to } : {}),
        version: cur.version + 1,
        updatedAt: at,
      };
      events.push({
        actionId: cur.actionId,
        seq: next.version,
        kind: s.kind,
        actor: actorId(actor),
        channel: actorChannel(actor),
        at,
        ...s.fields,
      });
      cur = next;
    }
    return { after: cur, events };
  }

  private async write(
    actor: Actor,
    changes: Change[],
    notices: Notice[],
    warnings: string[] = [],
  ): Promise<LedgerResult> {
    if (!(await this.store.commit(changes)))
      return fail(
        "conflict",
        "conflict",
        "The action changed while you were working on it. Read it again and retry.",
      );
    // --- am-audit-rules --- US-4.19: each committed event in the locked record; a failure never undoes it
    const lock = recordSafely(this.d.lockedRecord);
    for (const e of lockedLedgerEntries(changes)) await lock(e);
    // --- end am-audit-rules ---
    const main = changes[0]!;
    return {
      ok: true,
      action: main.after,
      event: main.events.at(-1)!,
      warnings,
      notices: await this.send(notices, actorId(actor)),
    };
  }

  private async change(
    actor: Actor,
    before: Action,
    steps: Step[],
    notices: (after: Action) => Notice[],
  ): Promise<LedgerResult> {
    const built = this.build(actor, before, steps);
    if ("ok" in built) return built;
    return this.write(actor, [{ before, ...built }], notices(built.after));
  }

  private async load(actionId: string): Promise<Action | Failure> {
    const a = await this.store.get(actionId);
    return (
      a ?? fail("refused", "not_found", `Action ${actionId} does not exist.`)
    );
  }

  // ------------------------------------------------------------------ raise (US-1.1, 1.2, Flow 1.1)

  private draft(
    input: ReturnType<typeof raiseInputSchema.parse>,
    raisedBy: string,
    parentId: string | null,
    source: Action["source"],
  ): Action | Failure {
    const today = this.today();
    if (input.dueDate < today)
      return fail(
        "refused",
        "due_in_past",
        `The due date ${input.dueDate} is in the past.`,
      );
    if (input.checkDate && input.checkDate < today)
      return fail(
        "refused",
        "check_in_past",
        `The check date ${input.checkDate} is in the past.`,
      );
    const at = this.now().toISOString();
    return {
      actionId: this.newId(),
      type: input.type,
      title: input.title,
      expectedResult: input.expectedResult,
      parentId,
      raisedBy,
      ownerId: input.ownerId,
      unitKey: input.unitKey,
      target: input.target,
      metric: input.metric,
      verification: input.verification,
      dueDate: input.dueDate,
      checkDate: input.checkDate,
      status: "proposed",
      slips: 0,
      evidence: input.evidence,
      source,
      createdAt: at,
      updatedAt: at,
      version: 1,
    };
  }

  private parse(input: RaiseInput) {
    const r = raiseInputSchema.safeParse(input);
    return r.success
      ? r.data
      : fail(
          "refused",
          "invalid_input",
          r.error.issues
            .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
            .join("; "),
        );
  }

  /** Flow 1.1: an open action on the same unit, target and measure. Returned as warnings. */
  async nearDuplicates(input: {
    unitKey: string;
    target: Action["target"];
    metric: Action["metric"];
  }): Promise<Action[]> {
    const open = await this.store.unitOpen(input.unitKey);
    return open.filter(
      (a) =>
        a.target.kind === input.target.kind &&
        a.target.key === input.target.key &&
        (a.metric?.measure ?? null) === (input.metric?.measure ?? null),
    );
  }

  private async duplicateWarnings(a: Action): Promise<string[]> {
    return (await this.nearDuplicates(a))
      .filter((d) => d.actionId !== a.actionId)
      .map(
        (d) =>
          `Near-duplicate of open action ${d.actionId} "${d.title}" (${d.status}, owner ${d.ownerId}, due ${d.dueDate}).`,
      );
  }

  private async prepareRaise(
    raiser: Principal,
    input: RaiseInput,
  ): Promise<{ action: Action; warnings: string[] } | Failure> {
    const parsed = this.parse(input);
    if ("ok" in parsed) return parsed;
    const scope = await this.ownerInScope(
      raiser,
      parsed.ownerId,
      parsed.unitKey,
    );
    if (scope) return scope;
    const action = this.draft(parsed, raiser.userId, null, null);
    if ("ok" in action) return action;
    return { action, warnings: await this.duplicateWarnings(action) };
  }

  /** The checks of `raise`, without writing: for the preview step of preview → confirm. */
  async previewRaise(
    raiser: Principal,
    input: RaiseInput,
  ): Promise<{ ok: true; action: Action; warnings: string[] } | Failure> {
    const r = await this.prepareRaise(raiser, input);
    return "ok" in r ? r : { ok: true, ...r };
  }

  /** US-1.1: created as proposed, awaiting the owner's acceptance; the owner is notified. */
  async raise(
    raiser: Principal,
    input: RaiseInput,
    channel: Channel = "claude",
  ): Promise<LedgerResult> {
    const r = await this.prepareRaise(raiser, input);
    if ("ok" in r) return r;
    return this.create(userActor(raiser, channel), r.action, r.warnings);
  }

  private async create(
    actor: Actor,
    action: Action,
    warnings: string[],
    parent?: { before: Action; steps: Step[] },
  ): Promise<LedgerResult> {
    const event: ActionEvent = {
      actionId: action.actionId,
      seq: 1,
      kind: "created",
      actor: actorId(actor),
      channel: actorChannel(actor),
      at: action.createdAt,
    };
    const changes: Change[] = [
      { before: null, after: action, events: [event] },
    ];
    if (parent) {
      const built = this.build(actor, parent.before, parent.steps);
      if ("ok" in built) return built;
      changes.push({ before: parent.before, ...built });
    }
    return this.write(
      actor,
      changes,
      [this.notice("action_new", action.ownerId, action, "New action for you")],
      warnings,
    );
  }

  /** For am-detection: a server proposal with its evidence and source. The owner must have the unit. */
  async propose(
    job: string,
    input: RaiseInput,
    source: NonNullable<Action["source"]>,
  ): Promise<LedgerResult> {
    const parsed = this.parse(input);
    if ("ok" in parsed) return parsed;
    const owner = await this.d.directory.person(parsed.ownerId);
    if (!owner || !owner.unitKeys.includes(parsed.unitKey))
      return fail(
        "out_of_scope",
        "owner_out_of_scope",
        `${parsed.ownerId} does not hold unit ${parsed.unitKey}.`,
      );
    const actor: Actor = { kind: "system", job };
    const action = this.draft(parsed, actorId(actor), null, source);
    if ("ok" in action) return action;
    return this.create(actor, action, await this.duplicateWarnings(action));
  }

  // ------------------------------------------------------------------ cascade (US-1.3)

  async addChild(
    owner: Principal,
    parentId: string,
    input: RaiseInput,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const parent = await this.load(parentId);
    if ("ok" in parent) return parent;
    if (parent.ownerId !== owner.userId)
      return fail(
        "refused",
        "not_owner",
        "Only the action's owner can add a child action.",
      );
    if (!["accepted", "in_progress"].includes(parent.status))
      return fail(
        "invalid_transition",
        "parent_not_active",
        `A child can be added only to an accepted or in-progress action; this one is ${parent.status}.`,
      );
    const parsed = this.parse(input);
    if ("ok" in parsed) return parsed;
    const unit = this.unitInScope(owner, parsed.unitKey);
    if (unit) return unit;
    if (!(await this.reportsUpTo(parsed.ownerId, owner.userId)))
      return fail(
        "out_of_scope",
        "owner_out_of_scope",
        `${parsed.ownerId} does not report to you, so you cannot give them a child action.`,
      );
    const child = this.draft(parsed, owner.userId, parent.actionId, null);
    if ("ok" in child) return child;
    return this.create(
      userActor(owner, channel),
      child,
      await this.duplicateWarnings(child),
      {
        before: parent,
        steps: [
          {
            kind: "child_added",
            fields: {
              text: `Child action ${child.actionId} for ${child.ownerId}`,
              after: { actionId: child.actionId },
            },
          },
        ],
      },
    );
  }

  // ------------------------------------------------------------------ accept, edit, reject (US-1.8)

  async accept(
    p: Principal,
    actionId: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (!this.canDecide(p, a))
      return fail(
        "refused",
        "not_allowed",
        "Only the owner, or a Unit Head or leader in scope for a server proposal, can accept it.",
      );
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "accepted", to: "accepted" }],
      (x) => [this.notice("action_update", x.raisedBy, x, "Accepted")],
    );
  }

  async reject(
    p: Principal,
    actionId: string,
    reason: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (!this.canDecide(p, a))
      return fail(
        "refused",
        "not_allowed",
        "Only the owner, or a Unit Head or leader in scope for a server proposal, can reject it.",
      );
    const r = reasonSchema.safeParse(reason);
    if (!r.success)
      return fail(
        "refused",
        "reason_required",
        "A rejection needs a reason (at least 3 characters).",
      );
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "rejected", to: "rejected", fields: { reason: r.data } }],
      (x) => [this.notice("action_update", x.raisedBy, x, "Rejected")],
    );
  }

  async edit(
    p: Principal,
    actionId: string,
    changes: EditInput,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    const parsed = editInputSchema.safeParse(changes);
    if (!parsed.success)
      return fail(
        "refused",
        "invalid_input",
        parsed.error.issues.map((i) => i.message).join("; "),
      );
    const c = parsed.data;
    if (!EDITABLE.includes(a.status))
      return fail(
        "invalid_transition",
        "not_editable",
        `An action that is ${a.status} cannot be edited.`,
      );
    const mayEdit =
      p.userId === a.raisedBy ||
      (isSystem(a.raisedBy) && this.canDecide(p, a)) ||
      // --- am-actions-ux --- a process admin in scope can correct any open action (C13)
      (PROCESS_ADMIN_ROLES.includes(p.role) &&
        this.unitInScope(p, a.unitKey) === null);
    // --- end am-actions-ux ---
    if (!mayEdit)
      return fail(
        "refused",
        "not_allowed",
        "Only the raiser, or the decider of a server proposal, can edit an action.",
      );
    if (c.dueDate && c.dueDate < this.today())
      return fail(
        "refused",
        "due_in_past",
        `The due date ${c.dueDate} is in the past.`,
      );
    if (c.checkDate && c.checkDate < this.today())
      return fail(
        "refused",
        "check_in_past",
        `The check date ${c.checkDate} is in the past.`,
      );
    if ("metric" in c && c.metric === null && a.verification === "data")
      return fail(
        "refused",
        "invalid_input",
        "A data-verified action needs a metric.",
      );
    if (c.ownerId && c.ownerId !== a.ownerId) {
      // am-actions-ux (playbook C13): reassign any time the action is open for edits; the new owner is
      // told as for a new action, and the status stays. Before this, owners were locked after acceptance.
      const scope = await this.ownerInScope(p, c.ownerId, a.unitKey);
      if (scope) return scope;
    }
    const keys = Object.keys(c) as (keyof typeof c)[];
    const before: Partial<Action> = {};
    const after: Partial<Action> = {};
    for (const k of keys) {
      Object.assign(before, { [k]: a[k] });
      Object.assign(after, { [k]: c[k] });
    }
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "edited", patch: after, fields: { before, after } }],
      (x) => [
        this.notice(
          x.ownerId !== a.ownerId ? "action_new" : "action_update",
          x.ownerId,
          x,
          x.ownerId !== a.ownerId ? "New action for you" : "Edited",
        ),
        this.notice("action_update", x.raisedBy, x, "Edited"),
      ],
    );
  }

  // ------------------------------------------------------------------ work (US-1.10)

  async start(
    p: Principal,
    actionId: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (p.userId !== a.ownerId)
      return fail(
        "refused",
        "not_owner",
        "Only the owner can change its status.",
      );
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "status", to: "in_progress", fields: { text: "In progress" } }],
      (x) => [this.notice("action_update", x.raisedBy, x, "In progress")],
    );
  }

  /** A note in the thread. The owner, the raiser, or anyone whose scope covers the unit. */
  async comment(
    p: Principal,
    actionId: string,
    text: string,
    opts: { channel?: Channel; mentions?: string[] } = {},
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    const party = p.userId === a.ownerId || p.userId === a.raisedBy;
    if (!party && this.unitInScope(p, a.unitKey))
      return fail(
        "out_of_scope",
        "unit_out_of_scope",
        `Unit ${a.unitKey} is outside your scope.`,
      );
    const t = noteSchema.safeParse(text);
    if (!t.success)
      return fail("refused", "invalid_input", "A note needs some text.");
    const mentions = [...new Set(opts.mentions ?? [])].slice(0, 20);
    return this.change(
      userActor(p, opts.channel ?? "website"),
      a,
      [
        {
          kind: "comment",
          fields: { text: t.data, ...(mentions.length ? { mentions } : {}) },
        },
      ],
      (x) =>
        [x.ownerId, x.raisedBy, ...mentions].map((u) =>
          this.notice("action_update", u, x, "New note"),
        ),
    );
  }

  /** Evidence: a note and/or a stored file's object key (never inline content). The owner only. */
  async addEvidence(
    p: Principal,
    actionId: string,
    ev: { text?: string; attachmentKey?: string },
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (p.userId !== a.ownerId)
      return fail("refused", "not_owner", "Only the owner can add evidence.");
    if (!isOpen(a.status))
      return fail(
        "invalid_transition",
        "not_open",
        `An action that is ${a.status} takes no more evidence.`,
      );
    const text =
      ev.text === undefined ? undefined : noteSchema.safeParse(ev.text);
    const key =
      ev.attachmentKey === undefined
        ? undefined
        : attachmentKeySchema.safeParse(ev.attachmentKey);
    if ((!text && !key) || text?.success === false || key?.success === false)
      return fail(
        "refused",
        "invalid_input",
        "Evidence needs a note or a stored file key.",
      );
    return this.change(
      userActor(p, channel),
      a,
      [
        {
          kind: "evidence",
          fields: {
            ...(text?.success ? { text: text.data } : {}),
            ...(key?.success ? { attachmentKey: key.data } : {}),
          },
        },
      ],
      (x) => [this.notice("action_update", x.raisedBy, x, "New evidence")],
    );
  }

  // ------------------------------------------------------------------ claim and confirm (1.4, 1.11, 1.14)

  async claimDone(
    p: Principal,
    actionId: string,
    note?: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (p.userId !== a.ownerId)
      return fail("refused", "not_owner", "Only the owner can claim done.");
    if (!canTransition(a.status, "done_claimed"))
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} cannot be claimed done.`,
      );
    const open = (await this.store.children(a.actionId)).filter(
      (c) => !FINISHED.includes(c.status),
    );
    if (open.length)
      return fail(
        "refused",
        "children_open",
        `${open.length} child action(s) are still open: ${open.map((c) => c.actionId).join(", ")}. Close them first.`,
      );
    if (a.verification === "raiser") {
      const thread = await this.store.thread(a.actionId);
      if (!thread.some((e) => e.kind === "evidence"))
        return fail(
          "refused",
          "evidence_required",
          "The data cannot verify this action, so add evidence (a note or a file) before claiming done.",
        );
    }
    const text = note === undefined ? undefined : noteSchema.safeParse(note);
    return this.change(
      userActor(p, channel),
      a,
      [
        {
          kind: "done_claimed",
          to: "done_claimed",
          fields: text?.success ? { text: text.data } : {},
        },
      ],
      (x) => [
        x.verification === "raiser"
          ? this.notice("verify_request", x.raisedBy, x, "Please confirm done")
          : this.notice("action_update", x.raisedBy, x, "Claimed done"),
      ],
    );
  }

  private mayConfirm(p: Principal, a: Action) {
    return (
      p.userId === a.raisedBy || (isSystem(a.raisedBy) && this.canDecide(p, a))
    );
  }

  private confirmable(p: Principal, a: Action): Failure | null {
    if (a.verification !== "raiser")
      return fail(
        "refused",
        "data_verified",
        "This action is verified on data, not by the raiser.",
      );
    if (!this.mayConfirm(p, a))
      return fail(
        "refused",
        "not_raiser",
        "Only the raiser can confirm or reject a claim.",
      );
    if (a.status !== "done_claimed")
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} has no claim to confirm.`,
      );
    return null;
  }

  async confirmDone(
    p: Principal,
    actionId: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    const no = this.confirmable(p, a);
    if (no) return no;
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "confirmed_by_raiser" }, { kind: "closed", to: "closed" }],
      (x) => [
        this.notice("action_update", x.ownerId, x, "Confirmed and closed"),
      ],
    );
  }

  async rejectDone(
    p: Principal,
    actionId: string,
    reason: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    const no = this.confirmable(p, a);
    if (no) return no;
    const r = reasonSchema.safeParse(reason);
    if (!r.success)
      return fail(
        "refused",
        "reason_required",
        "Rejecting a claim needs a reason (at least 3 characters).",
      );
    return this.change(
      userActor(p, channel),
      a,
      [
        {
          kind: "rejected_by_raiser",
          to: "in_progress",
          fields: { reason: r.data },
        },
      ],
      (x) => [this.notice("action_update", x.ownerId, x, "Claim not accepted")],
    );
  }

  // ------------------------------------------------------------------ verification, slip, escalation (1.15)

  /** Where an escalation about `ownerId` goes: their manager, else the Group CEO (US-0.9). */
  async escalationTarget(ownerId: string): Promise<string | null> {
    const manager = (await this.d.directory.person(ownerId))?.reportsTo;
    if (manager && manager !== ownerId) return manager;
    const ceo = await this.d.directory.groupCeo();
    return ceo && ceo !== ownerId ? ceo : null;
  }

  private async escalationStep(
    a: Action,
    reason: string,
  ): Promise<{ step: Step; to: string } | Failure> {
    const to = await this.escalationTarget(a.ownerId);
    if (!to)
      return fail(
        "refused",
        "no_escalation_target",
        `No manager is recorded for ${a.ownerId} and no Group CEO is known, so the action cannot escalate.`,
      );
    return {
      to,
      step: {
        kind: "escalated",
        to: "escalated",
        fields: { reason, mentions: [to] },
      },
    };
  }

  /**
   * The verification outcome, written by the am-detection verification job (US-1.12, 1.13).
   * `measured` is null with a reason when the value is unknown; never 0. A second slip escalates.
   */
  async recordVerification(
    job: string,
    actionId: string,
    outcome: {
      status: "landed" | "slipped" | "awaiting_data";
      measured: number | null;
      reason?: string;
    },
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (outcome.measured === null && !outcome.reason)
      return fail(
        "refused",
        "reason_required",
        "An unknown measured value needs a reason.",
      );
    const actor: Actor = { kind: "system", job };
    const slips = outcome.status === "slipped" ? a.slips + 1 : a.slips;
    const metric = a.metric
      ? { ...a.metric, measured: outcome.measured }
      : null;
    const steps: Step[] = [
      {
        kind: "verified",
        to: outcome.status,
        patch: { metric, slips },
        fields: {
          after: { metric, status: outcome.status },
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
      },
    ];
    let escalatedTo: string | null = null;
    if (outcome.status === "slipped" && slips >= 2) {
      const esc = await this.escalationStep(a, "Slipped a second time");
      if ("ok" in esc) return esc;
      steps.push(esc.step);
      escalatedTo = esc.to;
    }
    return this.change(actor, a, steps, (x) => [
      ...(escalatedTo
        ? [
            this.notice(
              "escalation",
              escalatedTo,
              x,
              "Escalated after a second slip",
            ),
          ]
        : []),
      this.notice("action_update", x.ownerId, x, `Verified: ${outcome.status}`),
      this.notice(
        "action_update",
        x.raisedBy,
        x,
        `Verified: ${outcome.status}`,
      ),
    ]);
  }

  /** A slipped action reopens once with a new date (Flow 1.4). */
  async reopen(
    p: Principal,
    actionId: string,
    dates: { dueDate: string; checkDate?: string | null },
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (p.userId !== a.ownerId && p.userId !== a.raisedBy)
      return fail(
        "refused",
        "not_allowed",
        "Only the owner or the raiser can reopen a slipped action.",
      );
    if (a.status !== "slipped")
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} cannot reopen.`,
      );
    if (a.slips > 1)
      return fail(
        "refused",
        "reopened_once",
        "This action has already reopened once; it escalates instead.",
      );
    const today = this.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dates.dueDate) || dates.dueDate < today)
      return fail(
        "refused",
        "due_in_past",
        "Reopening needs a new due date that is not in the past.",
      );
    const checkDate =
      dates.checkDate === undefined ? a.checkDate : dates.checkDate;
    if (checkDate !== null && checkDate < today)
      return fail(
        "refused",
        "check_in_past",
        "Reopening needs a check date that is not in the past.",
      );
    const patch = { dueDate: dates.dueDate, checkDate };
    return this.change(
      userActor(p, channel),
      a,
      [
        {
          kind: "status",
          to: "in_progress",
          patch,
          fields: {
            text: "Reopened with a new date",
            before: { dueDate: a.dueDate, checkDate: a.checkDate },
            after: patch,
          },
        },
      ],
      (x) => [
        this.notice("action_update", x.ownerId, x, "Reopened"),
        this.notice("action_update", x.raisedBy, x, "Reopened"),
      ],
    );
  }

  /** Escalate along the owner's reporting line (raiser, owner, or a job such as the overdue ladder). */
  async escalate(
    actor: Actor,
    actionId: string,
    reason: string,
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (
      actor.kind === "user" &&
      actor.principal.userId !== a.raisedBy &&
      actor.principal.userId !== a.ownerId
    )
      return fail(
        "refused",
        "not_allowed",
        "Only the raiser or the owner can escalate an action.",
      );
    if (
      !ESCALATABLE.includes(a.status) ||
      !canTransition(a.status, "escalated")
    )
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} cannot escalate.`,
      );
    const r = reasonSchema.safeParse(reason);
    if (!r.success)
      return fail(
        "refused",
        "reason_required",
        "An escalation needs a reason.",
      );
    const esc = await this.escalationStep(a, r.data);
    if ("ok" in esc) return esc;
    return this.change(actor, a, [esc.step], (x) => [
      this.notice("escalation", esc.to, x, "Escalated to you"),
      this.notice("action_update", x.ownerId, x, "Escalated"),
      this.notice("action_update", x.raisedBy, x, "Escalated"),
    ]);
  }

  private async escalatedTo(a: Action): Promise<string | null> {
    const last = (await this.store.thread(a.actionId))
      .filter((e) => e.kind === "escalated")
      .at(-1);
    return last?.mentions?.[0] ?? null;
  }

  private async mayResolveEscalation(p: Principal, a: Action) {
    return (
      p.userId === a.raisedBy ||
      p.role === "group-ceo" ||
      p.userId === (await this.escalatedTo(a))
    );
  }

  /** The person an action escalated to sends it back to work with a new due date. */
  async resumeEscalated(
    p: Principal,
    actionId: string,
    dueDate: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (a.status !== "escalated")
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} is not escalated.`,
      );
    if (!(await this.mayResolveEscalation(p, a)))
      return fail(
        "refused",
        "not_allowed",
        "Only the person it escalated to, the raiser or the Group CEO can decide it.",
      );
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate < this.today())
      return fail("refused", "due_in_past", "The new due date is in the past.");
    return this.change(
      userActor(p, channel),
      a,
      [
        {
          kind: "status",
          to: "in_progress",
          patch: { dueDate },
          fields: {
            text: "Back to work after escalation",
            before: { dueDate: a.dueDate },
            after: { dueDate },
          },
        },
      ],
      (x) => [this.notice("action_update", x.ownerId, x, "Back to work")],
    );
  }

  /**
   * Close: a landed action (raiser or the verification job), or an escalated one (the person it
   * escalated to, the raiser or the Group CEO). A claim the raiser verifies closes via confirmDone.
   */
  async close(
    actor: Actor,
    actionId: string,
    note?: string,
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (a.status !== "landed" && a.status !== "escalated")
      return fail(
        "invalid_transition",
        "invalid_transition",
        a.status === "done_claimed"
          ? "A claim closes when the raiser confirms it or the data verifies it."
          : `An action that is ${a.status} cannot close.`,
      );
    if (actor.kind === "user") {
      const p = actor.principal;
      const ok =
        a.status === "landed"
          ? p.userId === a.raisedBy
          : await this.mayResolveEscalation(p, a);
      if (!ok)
        return fail("refused", "not_allowed", "You cannot close this action.");
    }
    const t = note === undefined ? undefined : noteSchema.safeParse(note);
    return this.change(
      actor,
      a,
      [
        {
          kind: "closed",
          to: "closed",
          fields: t?.success ? { text: t.data } : {},
        },
      ],
      (x) => [
        this.notice("action_update", x.ownerId, x, "Closed"),
        this.notice("action_update", x.raisedBy, x, "Closed"),
      ],
    );
  }

  // --- am-actions-ux --- cancel a live action, delete one raised by mistake, restore a deleted one

  /** Who may cancel: the raiser, a leader above them in scope, or a process admin in scope (playbook C13). */
  async mayCancel(p: Principal, a: Action): Promise<boolean> {
    if (p.userId === a.raisedBy) return true;
    if (this.unitInScope(p, a.unitKey)) return false;
    if (PROCESS_ADMIN_ROLES.includes(p.role)) return true;
    // The owner does not cancel work given to them: they escalate, or ask the raiser.
    if (p.userId === a.ownerId) return false;
    if (DECIDER_ROLES.includes(p.role)) return true;
    return !isSystem(a.raisedBy) && this.reportsUpTo(a.raisedBy, p.userId);
  }

  /** Delete (soft): only a proposal no one has worked on, by its raiser or a process admin in scope. */
  mayDelete(p: Principal, a: Action): boolean {
    if (isSystem(a.raisedBy) || a.status !== "proposed") return false;
    return (
      p.userId === a.raisedBy ||
      (PROCESS_ADMIN_ROLES.includes(p.role) &&
        this.unitInScope(p, a.unitKey) === null)
    );
  }

  /**
   * Cancel with a reason. Open child actions are refused unless `cascade`, which cancels each of them in
   * the same transaction (at most MAX_CASCADE) with the same reason.
   */
  async cancel(
    p: Principal,
    actionId: string,
    reason: string,
    opts: { cascade?: boolean; channel?: Channel } = {},
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (!canTransition(a.status, "cancelled"))
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} cannot be cancelled.`,
      );
    if (!(await this.mayCancel(p, a)))
      return fail(
        "refused",
        "not_allowed",
        "Only the raiser, a leader above them or a process admin can cancel an action.",
      );
    const r = reasonSchema.safeParse(reason);
    if (!r.success)
      return fail(
        "refused",
        "reason_required",
        "Cancelling needs a reason (at least 3 characters).",
      );
    const open = await this.openDescendants(a.actionId);
    if (open.length && !opts.cascade)
      return fail(
        "refused",
        "children_open",
        `${open.length} child action(s) are still open: ${open.map((c) => c.actionId).join(", ")}. Cancel them too, or close them first.`,
      );
    if (open.length > MAX_CASCADE)
      return fail(
        "refused",
        "too_many_children",
        `${open.length} open child actions is more than ${MAX_CASCADE} at once. Cancel some of them first.`,
      );
    const actor = userActor(p, opts.channel ?? "website");
    const step = (text: string): Step => ({
      kind: "cancelled",
      to: "cancelled",
      fields: { reason: r.data, text },
    });
    const main = this.build(actor, a, [step("Cancelled")]);
    if ("ok" in main) return main;
    const changes: Change[] = [{ before: a, ...main }];
    for (const c of open) {
      const built = this.build(actor, c, [
        step(`Cancelled with its parent ${a.actionId}`),
      ]);
      if ("ok" in built) return built;
      changes.push({ before: c, ...built });
    }
    const notices = changes.flatMap(({ after: x }) => [
      this.notice("action_update", x.ownerId, x, "Cancelled"),
      this.notice("action_update", x.raisedBy, x, "Cancelled"),
    ]);
    return this.write(actor, changes, notices);
  }

  /** Open actions below this one, children first, then theirs (a cancel takes the whole open branch). */
  async openDescendants(actionId: string): Promise<Action[]> {
    const out: Action[] = [];
    const seen = new Set([actionId]);
    let level = [actionId];
    for (let depth = 0; level.length && depth < MAX_CHAIN; depth += 1) {
      const next: string[] = [];
      for (const id of level)
        for (const c of await this.store.children(id)) {
          if (seen.has(c.actionId)) continue;
          seen.add(c.actionId);
          next.push(c.actionId);
          if (!FINISHED.includes(c.status)) out.push(c);
        }
      level = next;
    }
    return out;
  }

  /** Delete: a proposal raised by mistake leaves every list; it stays in the ledger for audit and restore. */
  async remove(
    p: Principal,
    actionId: string,
    reason: string,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (a.status !== "proposed")
      return fail(
        "invalid_transition",
        "not_deletable",
        `Only a proposal no one has accepted can be deleted; this one is ${a.status}. Cancel it instead.`,
      );
    if (!this.mayDelete(p, a))
      return fail(
        "refused",
        "not_allowed",
        isSystem(a.raisedBy)
          ? "A proposal from the data is rejected with a reason, not deleted."
          : "Only the raiser or a process admin can delete an action.",
      );
    if ((await this.store.children(a.actionId)).length)
      return fail(
        "refused",
        "has_children",
        "This action has child actions, so it is cancelled rather than deleted.",
      );
    const r = reasonSchema.safeParse(reason);
    if (!r.success)
      return fail(
        "refused",
        "reason_required",
        "Deleting needs a reason (at least 3 characters).",
      );
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "deleted", to: "deleted", fields: { reason: r.data } }],
      (x) => [this.notice("action_update", x.ownerId, x, "Withdrawn")],
    );
  }

  /** Restore a deleted action as a proposal, by a process admin in scope, within `withinDays` of the delete. */
  async restore(
    p: Principal,
    actionId: string,
    withinDays: number,
    channel: Channel = "website",
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    if (a.status !== "deleted")
      return fail(
        "invalid_transition",
        "invalid_transition",
        `An action that is ${a.status} is not deleted.`,
      );
    if (
      !PROCESS_ADMIN_ROLES.includes(p.role) ||
      this.unitInScope(p, a.unitKey)
    )
      return fail(
        "refused",
        "not_allowed",
        "Only a process admin can restore a deleted action.",
      );
    const deletedAt = (await this.store.thread(a.actionId))
      .filter((e) => e.kind === "deleted")
      .at(-1)?.at;
    const limit = deletedAt
      ? new Date(Date.parse(deletedAt) + withinDays * 86_400_000)
      : null;
    if (!limit || this.now() > limit)
      return fail(
        "refused",
        "restore_window_passed",
        `A deleted action can be restored within ${withinDays} days; this one was deleted ${deletedAt ? istDay(new Date(deletedAt)) : "too long ago"}.`,
      );
    return this.change(
      userActor(p, channel),
      a,
      [{ kind: "restored", to: "proposed", fields: { text: "Restored" } }],
      (x) => [
        this.notice("action_new", x.ownerId, x, "Restored for you"),
        this.notice("action_update", x.raisedBy, x, "Restored"),
      ],
    );
  }
  // --- end am-actions-ux ---

  // ------------------------------------------------------------------ reads

  // --- am-ledger-tools --- contract addition: reminders go through the ledger's one write path
  /**
   * A reminder written to the action's thread (the escalation job, US-1.9, US-1.16). No status change
   * and no notice: the job claims the rung once and sends the notice itself after this commits.
   */
  async recordReminder(
    job: string,
    actionId: string,
    input: ReminderInput,
  ): Promise<LedgerResult> {
    const a = await this.load(actionId);
    if ("ok" in a) return a;
    const t = noteSchema.safeParse(input.text);
    if (!t.success || !input.to || !input.rung)
      return fail(
        "refused",
        "invalid_input",
        "A reminder needs a recipient, a rung and text.",
      );
    return this.change(
      { kind: "system", job },
      a,
      [
        {
          kind: "reminder_sent",
          fields: { text: t.data, reason: input.rung, mentions: [input.to] },
        },
      ],
      () => [],
    );
  }
  // --- end am-ledger-tools ---

  async get(actionId: string) {
    return this.store.withThread(actionId);
  }

  /** A raiser's tree: what they raised, each with its children (raised by anyone) below it. */
  async tree(raiserId: string): Promise<TreeNode[]> {
    const raised = await this.store.raisedBy(raiserId);
    const ids = new Set(raised.map((a) => a.actionId));
    // A child the raiser raised under their own parent shows once, under that parent.
    const roots = raised.filter((a) => !a.parentId || !ids.has(a.parentId));
    const seen = new Set<string>();
    const grow = async (a: Action, depth: number): Promise<TreeNode> => {
      seen.add(a.actionId);
      const kids =
        depth >= MAX_CHAIN
          ? []
          : (await this.store.children(a.actionId)).filter(
              (c) => !seen.has(c.actionId),
            );
      const children: TreeNode[] = [];
      for (const c of kids) children.push(await grow(c, depth + 1));
      return { action: a, children };
    };
    const out: TreeNode[] = [];
    for (const r of roots)
      if (!seen.has(r.actionId)) out.push(await grow(r, 0));
    return out;
  }
}

export type TreeNode = { action: Action; children: TreeNode[] };
