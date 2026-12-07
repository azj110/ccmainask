/**
 * The CRM adapter (lane am-crm-adapter, PRD Phase 4 Flow 4.1): Claude changes the CRM only after a preview
 * and a confirmation. A preview checks the change (role, scope, the lead's status, the SLM's unit, the
 * values) and binds it to a single-use confirm token from am-ledger-tools (tools/tokens.ts); nothing is
 * written. A confirm (confirm_write, or `apply` with the token) makes the change by the route set for its
 * type (`crm.route.<type>`, default manual), falls back to the robot when that is switched on, reads the
 * record back and counts it done only when the record shows it. A mismatch, or both routes failing, stores a
 * ticket and emails Prodigy CRM support; the user is told the change is not made. Each change claims its
 * retry key once, so a retry never makes it twice. Every outcome goes to the locked record.
 *
 * Automatic requests (am-audit-rules: journeys and SLM replies) skip the token but pass the US-4.15 limits.
 * Ids, SLM names and dates only: never a patient name, phone or UHID.
 */
import { randomBytes } from "node:crypto";
import {
  CRM_CHANGE_TYPES,
  type CrmAdapter,
  type CrmChangePreview,
  type CrmChangeRequest,
  type CrmChangeResult,
  type CrmChangeType,
  type CrmRequester,
  type CrmRoute,
  type LockedRecord,
  type Notify,
  type Principal,
  type ScopeCheck,
  type WriteResult,
} from "../contracts.js";
import { addDays, istDay } from "../settings/calendar.js";
import { LEADER_ROLES } from "../tools/access.js";
import type { ToolsDeps } from "../tools/deps.js";
import { settingNumber, settingText } from "../tools/settings-read.js";
import { issueToken, redeemToken, type Binding } from "../tools/tokens.js";
import { redact } from "../notify/email.js";
import { escapeHtml } from "../../octa/platform/store.js";
import type { SlmPerson } from "../worklist/jobs.js";
import type { LeadRow, LeadSource } from "../worklist/source.js";
import { WorklistStore } from "../worklist/store.js";
import { CRM_KEYS } from "./settings-defs.js";
import { withKnownWrites } from "./known.js";
import {
  OctaError,
  shows,
  type LeadChangeType,
  type OctaCrm,
  type OctaWrite,
  type OctaWriteBody,
} from "./octa-api.js";
import type {
  AttemptOutcome,
  ChangeRecord,
  CrmStore,
  Ticket,
} from "./store.js";

export const CRM_CHANGE_OP = "crm_change";
export const LEAD_CHANGE_TYPES = CRM_CHANGE_TYPES.filter(
  (t): t is LeadChangeType => t !== "transfer_pipeline",
);
/** US-4.15: the only changes an automatic source may make. */
export const AUTOMATIC_TYPES: readonly CrmChangeType[] = [
  "create_call_task",
  "set_follow_up",
];
/** US-4.9 (and a call task, which has no use on a closed lead): refused when the lead is not open. */
const OPEN_ONLY: readonly CrmChangeType[] = [
  "reassign_lead",
  "set_follow_up",
  "create_call_task",
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Refusal = Extract<WriteResult<never>, { ok: false }>;
export const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({ ok: false, reason, code, message });

/** Sends a ticket email; answers what happened (sent, held, failed, ...). */
export type SupportMail = (m: {
  ticketId: string;
  to: string[];
  subject: string;
  html: string;
}) => Promise<string>;

export interface CrmDeps {
  /** am-ledger-tools' deps: tokens, settings, people, the config table and the clock. */
  tools: ToolsDeps;
  store: CrmStore;
  /** OCTA's API, and the robot (am-rpa) when there is one. */
  octa: OctaCrm;
  robot: OctaCrm | null;
  /** Command Center's lead data (am-worklist's source); the adapter lays its own writes over it. */
  leads: LeadSource;
  slms: () => Promise<readonly SlmPerson[]>;
  locked: LockedRecord;
  supportMail: SupportMail;
  /** Tells the requester when a change is not made; absent = the answer alone tells them. */
  notify?: Notify;
  scopeCheck: ScopeCheck;
  /** US-4.15: whether a journey is approved (am-optout-audience / journeys). Absent: journey writes refused. */
  journeyApproved?: (journeyId: string) => Promise<boolean>;
  newId?: () => string;
  log?: (e: Record<string, unknown>) => void;
}

/** What a checked change will do. */
export interface Checked {
  type: LeadChangeType;
  unitKey: string;
  crmLeadId: string;
  fields: Record<string, string>;
  current: Record<string, string | null>;
  proposed: Record<string, string>;
  write: OctaWriteBody;
  /** The lead's open 48-hour escalation, when it has one (the digest's reassign, US-4.18). */
  untouchedHours?: number;
}

export type PreviewOut =
  | {
      ok: true;
      preview: CrmChangePreview & { token: string; expiresAt: string };
      changeType: CrmChangeType;
      warnings: string[];
    }
  | Refusal;

export type ExecuteOut = CrmChangeResult & { changeId: string };

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export const isRefusal = (x: unknown): x is Refusal =>
  !!x && typeof x === "object" && (x as { ok?: unknown }).ok === false;

/** The confirm answer for an executed change: done or handed to support is ok; anything else is not made. */
export function writeOutOf(r: ExecuteOut): WriteResult<unknown> & {
  change?: ExecuteOut;
} {
  if (r.status === "done" || r.status === "pending_read_back")
    return { ok: true, result: r, auditId: `crm:${r.changeId}` };
  if (r.status === "refused")
    return {
      ...refuse("refused", "crm_refused", r.reason ?? "Refused."),
      change: r,
    };
  return {
    ...refuse(
      "refused",
      `crm_${r.status}`,
      r.reason ?? "The change is not made.",
    ),
    change: r,
  };
}

export class CrmService implements CrmAdapter {
  readonly worklist: WorklistStore;
  constructor(readonly d: CrmDeps) {
    this.worklist = new WorklistStore(d.tools.db, d.tools.table);
  }

  now = () => this.d.tools.now();
  today = () => istDay(this.now());
  newId = () =>
    (this.d.newId ?? (() => randomBytes(6).toString("hex").toUpperCase()))();
  private log(e: Record<string, unknown>) {
    (this.d.log ?? ((x) => console.log(JSON.stringify(x))))({
      event: "action_crm",
      ...e,
    });
  }

  setting = (key: string) => settingText(this.d.tools, key);
  number = (key: string) => settingNumber(this.d.tools, key);

  /** Command Center's leads of a unit, with the server's own writes applied. */
  async unitLeads(unitKey: string): Promise<LeadRow[]> {
    const source = withKnownWrites(this.d.leads, this.d.store, this.now, () =>
      this.number(CRM_KEYS.knownWriteDays),
    );
    const today = this.today();
    const rows = await source.leads({
      unitKeys: [unitKey],
      from: addDays(today, -(await this.number(CRM_KEYS.leadLookbackDays))),
      to: today,
    });
    return rows.filter((r) => r.unitKey === unitKey);
  }

  async slmById(userId: string): Promise<SlmPerson | null> {
    return (await this.d.slms()).find((s) => s.userId === userId) ?? null;
  }

  async slmByName(name: string): Promise<SlmPerson | null> {
    return (await this.d.slms()).find((s) => sameName(s.slmName, name)) ?? null;
  }

  /** Role and scope: a leader, for a unit they hold (US-4.8). */
  gate(p: Principal, unitKey: string): Refusal | null {
    if (!LEADER_ROLES.includes(p.role))
      return refuse(
        "refused",
        "role_not_allowed",
        "Only a leader can change the CRM.",
      );
    const s = this.d.scopeCheck(p, [unitKey]);
    if (!s.ok)
      return refuse("out_of_scope", "out_of_scope", "That unit is not yours.");
    return null;
  }

  /** An SLM of this unit, or a refusal (US-4.8). */
  async slmInUnit(
    userId: string | undefined,
    unitKey: string,
  ): Promise<SlmPerson | Refusal> {
    const s = userId ? await this.slmById(userId) : null;
    if (!s || !s.unitKeys.includes(unitKey))
      return refuse(
        "out_of_scope",
        "slm_out_of_unit",
        "That SLM is not in this unit.",
      );
    return s;
  }

  dayInRange(day: string | undefined, max: number): string | null {
    if (!day || !DAY.test(day)) return "Give the date as YYYY-MM-DD.";
    const today = this.today();
    if (day < today) return "The date is in the past.";
    if (day > addDays(today, max))
      return `The date is more than ${max} days ahead.`;
    return null;
  }

  /** Checks one lead change and works out its current and proposed values. Nothing is written. */
  async check(
    r: Pick<CrmChangeRequest, "type" | "unitKey" | "crmLeadId" | "fields">,
  ): Promise<Checked | Refusal> {
    const type = r.type;
    if (!LEAD_CHANGE_TYPES.includes(type as LeadChangeType))
      return refuse("refused", "invalid_input", "Unknown change type.");
    const t = type as LeadChangeType;
    if (!r.crmLeadId)
      return refuse("refused", "invalid_input", "Name the CRM lead id.");
    const lead = (await this.unitLeads(r.unitKey)).find(
      (l) => l.crmLeadId === r.crmLeadId,
    );
    if (!lead)
      return refuse(
        "out_of_scope",
        "lead_not_in_unit",
        "That lead is not in this unit's leads.",
      );
    if (OPEN_ONLY.includes(t) && lead.outcome !== "Open")
      return refuse(
        "refused",
        "lead_closed",
        `This lead is ${lead.outcome}, so it cannot be changed.`,
      );
    const f = r.fields;
    const crmLeadId = lead.crmLeadId;
    const base = { type: t, unitKey: r.unitKey, crmLeadId };
    const escalation = (await this.worklist.escalations(r.unitKey)).find(
      (e) => e.crmLeadId === crmLeadId && !e.resolvedOn,
    );
    const extra = escalation ? { untouchedHours: escalation.hours } : {};
    switch (t) {
      case "reassign_lead": {
        const to = await this.slmInUnit(f.toSlm, r.unitKey);
        if (isRefusal(to)) return to;
        if (sameName(to.slmName, lead.slm))
          return refuse(
            "refused",
            "no_change",
            "The lead is already with that SLM.",
          );
        return {
          ...base,
          ...extra,
          fields: { toSlm: to.userId },
          current: { slm: lead.slm },
          proposed: { slm: to.slmName },
          write: { type: t, crmLeadId, toSlm: to.slmName },
        };
      }
      case "set_follow_up": {
        const bad = this.dayInRange(
          f.followUpOn,
          await this.number(CRM_KEYS.followUpMaxDays),
        );
        if (bad) return refuse("refused", "invalid_date", bad);
        const on = f.followUpOn!;
        return {
          ...base,
          ...extra,
          fields: { followUpOn: on },
          current: { followUpOn: lead.followUpAt?.slice(0, 10) ?? null },
          proposed: { followUpOn: on },
          write: { type: t, crmLeadId, followUpOn: on },
        };
      }
      case "add_note": {
        const note = (f.note ?? "").trim();
        const outcome = (f.outcome ?? "").trim();
        const max = await this.number(CRM_KEYS.noteMaxChars);
        if (!note && !outcome)
          return refuse("refused", "invalid_input", "Give a note or outcome.");
        if (note.length > max || outcome.length > 60)
          return refuse(
            "refused",
            "too_long",
            `A note is at most ${max} characters, an outcome 60.`,
          );
        if (redact(note) !== note || redact(outcome) !== outcome)
          return refuse(
            "refused",
            "patient_data",
            "Take out phone numbers and patient ids: the CRM note must not carry them.",
          );
        return {
          ...base,
          ...extra,
          fields: { note, ...(outcome ? { outcome } : {}) },
          current: { slm: lead.slm },
          proposed: { note, ...(outcome ? { outcome } : {}) },
          write: {
            type: t,
            crmLeadId,
            note,
            outcome: outcome || null,
          },
        };
      }
      case "create_call_task": {
        const bad = this.dayInRange(
          f.due,
          await this.number(CRM_KEYS.followUpMaxDays),
        );
        if (bad) return refuse("refused", "invalid_date", bad);
        let slm = lead.slm;
        if (f.slm) {
          const s = await this.slmInUnit(f.slm, r.unitKey);
          if (isRefusal(s)) return s;
          slm = s.slmName;
        }
        return {
          ...base,
          ...extra,
          fields: { due: f.due!, ...(f.slm ? { slm: f.slm } : {}) },
          current: { slm: lead.slm },
          proposed: { slm, due: f.due! },
          write: { type: t, crmLeadId, slm, due: f.due! },
        };
      }
    }
  }

  async route(type: CrmChangeType): Promise<CrmRoute> {
    return (await this.setting(CRM_KEYS.route(type))) as CrmRoute;
  }

  // ---------------------------------------------------------------- preview (US-4.1)

  /** A person's preview: checks, then a token bound to the change. Nothing is written. */
  async previewFor(
    p: Principal,
    r: Pick<CrmChangeRequest, "type" | "unitKey" | "crmLeadId" | "fields">,
  ): Promise<PreviewOut> {
    const g = this.gate(p, r.unitKey);
    if (g) return g;
    const c = await this.check(r);
    if (isRefusal(c)) return c;
    const route = await this.route(c.type);
    if (route === "off")
      return refuse(
        "refused",
        "route_off",
        "Changes of this type are switched off.",
      );
    const warnings: string[] = [];
    if (route === "manual")
      warnings.push(
        "This change type is made by hand: confirming sends it to Prodigy CRM support as a ticket.",
      );
    if (c.untouchedHours !== undefined)
      warnings.push(
        `Untouched for ${c.untouchedHours} hours on the current SLM's worklist.`,
      );
    const tok = await issueToken(this.d.tools, {
      userId: p.userId,
      operation: CRM_CHANGE_OP,
      args: {
        previewId: this.newId(),
        type: c.type,
        unitKey: c.unitKey,
        crmLeadId: c.crmLeadId,
        fields: c.fields,
      },
      actionId: null,
      version: null,
    });
    return {
      ok: true,
      changeType: c.type,
      warnings,
      preview: {
        current: c.current,
        proposed: c.proposed,
        route,
        token: tok.token,
        expiresAt: tok.expiresAt,
      },
    };
  }

  /** The contract's preview: a person request through the people book; an automatic one checked, no token. */
  async preview(
    r: CrmChangeRequest,
  ): Promise<CrmChangePreview | WriteResult<never>> {
    if (r.requester.kind === "person") {
      const p = await this.principalOf(r.requester.userId);
      if (!p)
        return refuse(
          "refused",
          "unknown_user",
          "Unknown Command Center user.",
        );
      if (r.type === "transfer_pipeline")
        return refuse(
          "refused",
          "use_transfer",
          "Preview a pipeline transfer with crm_transfer.",
        );
      const out = await this.previewFor(p, r);
      return out.ok ? out.preview : out;
    }
    const limit = await this.automaticLimits(r);
    if (limit) return limit;
    const c = await this.check(r);
    if (isRefusal(c)) return c;
    return {
      current: c.current,
      proposed: c.proposed,
      route: await this.route(c.type),
    };
  }

  async principalOf(userId: string): Promise<Principal | null> {
    const person = await this.d.tools.people.person(userId);
    return person
      ? {
          userId: person.userId,
          role: person.role,
          unitKeys: person.unitKeys,
          seesRealPatientIds: false,
          channel: "email",
        }
      : null;
  }

  // ---------------------------------------------------------------- apply (US-4.2, 4.3, 4.15)

  async apply(
    r: { token: string; userId: string } | CrmChangeRequest,
  ): Promise<CrmChangeResult> {
    if ("token" in r) {
      const t = await redeemToken(this.d.tools, r.userId, r.token);
      if (!t.ok) return { status: "refused", route: null, reason: t.message };
      if (t.binding.operation !== CRM_CHANGE_OP)
        return {
          status: "refused",
          route: null,
          reason: "This token is not for a CRM change.",
        };
      const p = await this.principalOf(r.userId);
      if (!p)
        return {
          status: "refused",
          route: null,
          reason: "Unknown Command Center user.",
        };
      const out = await this.confirmBound(p, t.binding);
      return isRefusal(out)
        ? { status: "refused", route: null, reason: out.message }
        : out;
    }
    if (r.requester.kind === "person")
      return {
        status: "refused",
        route: null,
        reason: "A person's change needs a preview and its token.",
      };
    const limit = await this.automaticLimits(r);
    if (limit) return { status: "refused", route: null, reason: limit.message };
    const c = await this.check(r);
    if (isRefusal(c))
      return { status: "refused", route: null, reason: c.message };
    return this.execute(c, r.requester, r.retryKey);
  }

  /** US-4.15: automatic writes are call tasks or follow-up dates, from an approved journey or the lead's own SLM. */
  async automaticLimits(r: CrmChangeRequest): Promise<Refusal | null> {
    const q = r.requester;
    if (q.kind !== "automatic") return null;
    if (!AUTOMATIC_TYPES.includes(r.type))
      return refuse(
        "refused",
        "automatic_not_allowed",
        "Automatic changes are limited to call tasks and follow-up dates.",
      );
    if (!r.retryKey)
      return refuse("refused", "invalid_input", "A retry key is needed.");
    if (q.source === "journey") {
      const ok = this.d.journeyApproved
        ? await this.d.journeyApproved(q.ref)
        : false;
      if (!ok)
        return refuse(
          "refused",
          "journey_not_approved",
          "Only an approved journey may write to the CRM.",
        );
      return null;
    }
    // slm_reply: the worklist item the SLM answered must be on that lead, and the lead must be theirs.
    const rec = await this.worklist.item(q.ref);
    const slm = rec ? await this.slmById(rec.item.slmId) : null;
    const lead = rec
      ? (await this.unitLeads(rec.item.unitKey)).find(
          (l) => l.crmLeadId === rec.item.crmLeadId,
        )
      : null;
    if (
      !rec ||
      !slm ||
      !lead ||
      rec.item.crmLeadId !== r.crmLeadId ||
      rec.item.unitKey !== r.unitKey ||
      !sameName(lead.slm, slm.slmName)
    )
      return refuse(
        "refused",
        "not_own_lead",
        "An SLM's reply may change only their own lead.",
      );
    return null;
  }

  /** Confirm of a bound preview (confirm_write and `apply`): checked again, then made. */
  async confirmBound(
    p: Principal,
    b: Pick<Binding, "args">,
  ): Promise<ExecuteOut | Refusal> {
    const a = b.args as {
      previewId: string;
      type: LeadChangeType;
      unitKey: string;
      crmLeadId: string;
      fields: Record<string, string>;
    };
    const g = this.gate(p, a.unitKey);
    if (g) return g;
    const c = await this.check(a);
    if (isRefusal(c)) return c;
    return this.execute(
      c,
      { kind: "person", userId: p.userId },
      `preview:${p.userId}:${a.previewId}`,
    );
  }

  // ---------------------------------------------------------------- execute (US-4.2, 4.4 - 4.7)

  private async finish(
    rec: ChangeRecord,
    result: Omit<CrmChangeResult, "route"> & { route: CrmRoute | null },
  ): Promise<ExecuteOut> {
    const done: ChangeRecord = {
      ...rec,
      status: result.status,
      route: result.route,
      ...(result.ticketId ? { ticketId: result.ticketId } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
      finishedAt: this.now().toISOString(),
    };
    await this.d.store.putChange(done);
    try {
      await this.d.locked({
        at: done.finishedAt!,
        kind: "write",
        actor:
          rec.requester.kind === "person"
            ? rec.requester.userId
            : `system:${rec.requester.source}`,
        ref: `crm:${rec.changeId}`,
        detail: {
          type: rec.type,
          unitKey: rec.unitKey,
          crmLeadId: rec.crmLeadId,
          requester: rec.requester.kind,
          source: rec.requester.kind === "automatic" ? rec.requester.ref : null,
          runId: rec.runId ?? null,
          route: done.route,
          attempts: done.attempts
            .map((x) => `${x.route}:${x.outcome}`)
            .join(","),
          status: done.status,
          ticketId: done.ticketId ?? null,
        },
      });
    } catch (e) {
      this.log({
        step: "locked_record_failed",
        changeId: rec.changeId,
        error: e instanceof Error ? e.name : "unknown",
      });
    }
    this.log({
      step: "change",
      changeId: rec.changeId,
      type: rec.type,
      unit: rec.unitKey,
      route: done.route,
      status: done.status,
    });
    return {
      changeId: rec.changeId,
      status: result.status,
      route: result.route,
      ...(result.ticketId ? { ticketId: result.ticketId } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
    };
  }

  /** The stored answer of a change already claimed by this retry key. */
  private async answerOf(changeId: string): Promise<ExecuteOut> {
    const c = await this.d.store.change(changeId);
    if (!c || c.status === "in_progress")
      return {
        changeId,
        status: "pending_read_back",
        route: c?.route ?? null,
        reason: "This change is already being made; check its status shortly.",
      };
    return {
      changeId,
      status: c.status,
      route: c.route,
      ...(c.ticketId ? { ticketId: c.ticketId } : {}),
      ...(c.reason ? { reason: c.reason } : {}),
    };
  }

  /** One route's attempt: write, and on a time-out read back before deciding. */
  private async attempt(
    via: OctaCrm,
    w: OctaWrite,
    timeoutMs: number,
  ): Promise<{ outcome: AttemptOutcome; detail?: string }> {
    try {
      await via.write(w, { timeoutMs });
      return { outcome: "ok" };
    } catch (e) {
      const kind = e instanceof OctaError ? e.kind : "failed";
      // Integrator (am-rpa R-1): the robot's message names the screen it stopped on and its screenshot.
      const detail =
        via.route === "robot" && e instanceof OctaError && e.message
          ? e.message.slice(0, 300)
          : undefined;
      const out = (outcome: AttemptOutcome) =>
        detail ? { outcome, detail } : { outcome };
      if (kind === "timeout") {
        // The change may have landed: read back before trying anything else, so it is never made twice.
        try {
          if (shows(w, await via.read(w.crmLeadId))) return { outcome: "ok" };
        } catch {
          /* unreadable: counts as the time-out */
        }
      }
      return out(kind);
    }
  }

  /** Makes one checked lead change: once per retry key, by route, read back, ticket on failure. */
  async execute(
    c: Checked,
    requester: CrmRequester,
    retryKey: string,
    opts: { runId?: string; routeType?: CrmChangeType } = {},
  ): Promise<ExecuteOut> {
    const runId = opts.runId;
    const changeId = this.newId();
    const claim = await this.d.store.claim(retryKey, changeId);
    if (!claim.ok) return this.answerOf(claim.changeId);
    const rec: ChangeRecord = {
      changeId,
      retryKey,
      type: c.type,
      unitKey: c.unitKey,
      crmLeadId: c.crmLeadId,
      fields: c.fields,
      current: c.current,
      proposed: c.proposed,
      requester,
      ...(runId ? { runId } : {}),
      requestedAt: this.now().toISOString(),
      status: "in_progress",
      route: null,
      attempts: [],
    };
    await this.d.store.putChange(rec);
    const routeType = opts.routeType ?? c.type;
    const route = await this.route(routeType);
    if (route === "off")
      return this.finish(rec, {
        status: "refused",
        route: "off",
        reason: "Changes of this type are switched off.",
      });
    if (route === "manual") {
      const ticketId = await this.ticket(rec, "manual");
      return this.finish(rec, {
        status: "pending_read_back",
        route: "manual",
        ticketId,
        reason: `Sent to Prodigy CRM support to make by hand (ticket ${ticketId}); it counts once the CRM shows it.`,
      });
    }
    const chain: { route: CrmRoute; via: OctaCrm | null }[] =
      route === "api"
        ? [
            { route: "api", via: this.d.octa },
            ...((await this.setting(CRM_KEYS.robotFallback(routeType))) === "on"
              ? [{ route: "robot" as const, via: this.d.robot }]
              : []),
          ]
        : [{ route: "robot", via: this.d.robot }];
    const w = { ...c.write, ref: changeId } as OctaWrite;
    const timeoutMs = (await this.number(CRM_KEYS.apiTimeoutSeconds)) * 1000;
    for (const step of chain) {
      const { outcome, detail } = step.via
        ? await this.attempt(step.via, w, timeoutMs)
        : { outcome: "not_configured" as const, detail: undefined };
      rec.attempts.push({
        route: step.route,
        outcome,
        at: this.now().toISOString(),
        ...(detail ? { detail } : {}),
      });
      if (outcome !== "ok") continue;
      // US-4.5: done only when the record shows the new value.
      let ok: boolean;
      try {
        ok = shows(w, await step.via!.read(c.crmLeadId));
      } catch {
        ok = false;
      }
      if (ok) {
        await this.remember(c);
        return this.finish(rec, { status: "done", route: step.route });
      }
      const ticketId = await this.ticket(rec, "mismatch");
      await this.tell(rec, ticketId);
      return this.finish(rec, {
        status: "mismatch",
        route: step.route,
        ticketId,
        reason: `The CRM does not show the change after it was made, so it is not counted as made. Ticket ${ticketId} went to Prodigy CRM support.`,
      });
    }
    const ticketId = await this.ticket(rec, "routes_failed");
    await this.tell(rec, ticketId);
    return this.finish(rec, {
      status: "failed",
      route: rec.attempts.at(-1)?.route ?? route,
      ticketId,
      reason: `The change is not made: the CRM could not be reached. Ticket ${ticketId} went to Prodigy CRM support.`,
    });
  }

  /** Confirmed writes the day-old lead data does not show yet; and a moved lead leaves its old SLM's escalation. */
  private async remember(c: Checked) {
    const at = this.now().toISOString();
    if (c.type === "reassign_lead") {
      await this.d.store.putKnown({
        unitKey: c.unitKey,
        crmLeadId: c.crmLeadId,
        slm: c.proposed.slm!,
        at,
      });
      for (const e of await this.worklist.escalations(c.unitKey))
        if (e.crmLeadId === c.crmLeadId && !e.resolvedOn)
          await this.worklist.resolveEscalation(e, this.today());
      await this.worklist.endEpisode(c.unitKey, c.crmLeadId);
    }
    if (c.type === "set_follow_up")
      await this.d.store.putKnown({
        unitKey: c.unitKey,
        crmLeadId: c.crmLeadId,
        followUpOn: c.proposed.followUpOn!,
        at,
      });
  }

  // ---------------------------------------------------------------- tickets (US-4.5, 4.7)

  async ticket(rec: ChangeRecord, why: Ticket["why"]): Promise<string> {
    const ticketId = `CRM-T-${this.newId()}`;
    const to = (await this.setting(CRM_KEYS.supportEmails))
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    const what = {
      mismatch:
        "The change was made but the record does not show it on read back. Please check and correct the lead.",
      routes_failed:
        "The change could not be made by the API or the robot. Please make it by hand.",
      manual: "This change type is made by hand. Please make it.",
    }[why];
    const rows: [string, string][] = [
      ["Change", rec.changeId],
      ["Type", rec.type],
      ["Unit", rec.unitKey],
      ["CRM lead", rec.crmLeadId ?? "-"],
      ...Object.entries(rec.current).map(([k, v]): [string, string] => [
        `Now: ${k}`,
        v ?? "-",
      ]),
      ...Object.entries(rec.proposed).map(([k, v]): [string, string] => [
        `Change to: ${k}`,
        v,
      ]),
      [
        "Attempts",
        rec.attempts
          .map(
            (a) => `${a.route} ${a.outcome}${a.detail ? ` (${a.detail})` : ""}`,
          )
          .join(", ") || "-",
      ],
    ];
    const html = `<p>${escapeHtml(what)}</p><table>${rows
      .map(
        ([k, v]) =>
          `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(redact(v))}</td></tr>`,
      )
      .join("")}</table>`;
    let mail = "no_recipients";
    if (to.length)
      try {
        mail = await this.d.supportMail({
          ticketId,
          to,
          subject: `CRM change ${why === "manual" ? "to make" : "not made"}: ${rec.type} ${rec.crmLeadId ?? rec.unitKey} (${ticketId})`,
          html,
        });
      } catch {
        mail = "failed";
      }
    await this.d.store.putTicket({
      ticketId,
      changeId: rec.changeId,
      unitKey: rec.unitKey,
      type: rec.type,
      crmLeadId: rec.crmLeadId,
      why,
      proposed: rec.proposed,
      at: this.now().toISOString(),
      mail,
    });
    this.log({ step: "ticket", ticketId, why, mail });
    return ticketId;
  }

  /** The requester hears the change is not made (their channel preference; email obeys its switch). */
  async tell(rec: ChangeRecord, ticketId: string) {
    if (!this.d.notify || rec.requester.kind !== "person") return;
    try {
      await this.d.notify({
        kind: "alarm",
        toUserId: rec.requester.userId,
        link: "/octa/actions",
        summary: `Your CRM change (${rec.type.replace(/_/g, " ")}, CRM lead ${rec.crmLeadId ?? "-"}) is not made. Ticket ${ticketId} went to Prodigy CRM support.`,
      });
    } catch {
      this.log({ step: "tell_failed", changeId: rec.changeId });
    }
  }

  // ---------------------------------------------------------------- reads

  /** A change, for a caller who holds its unit. */
  async status(p: Principal, changeId: string) {
    const c = await this.d.store.change(changeId);
    if (!c || !this.d.scopeCheck(p, [c.unitKey]).ok)
      return refuse("not_found", "not_found", "No such change in your units.");
    return {
      ok: true as const,
      change: {
        changeId: c.changeId,
        type: c.type,
        unitKey: c.unitKey,
        crmLeadId: c.crmLeadId,
        current: c.current,
        proposed: c.proposed,
        status: c.status,
        route: c.route,
        attempts: c.attempts,
        requestedAt: c.requestedAt,
        ...(c.finishedAt ? { finishedAt: c.finishedAt } : {}),
        ...(c.ticketId ? { ticketId: c.ticketId } : {}),
        ...(c.reason ? { reason: c.reason } : {}),
        ...(c.runId ? { runId: c.runId } : {}),
      },
    };
  }

  /** The changes page: a unit's changes and tickets, newest first. */
  async changes(p: Principal, unitKey: string) {
    if (!this.d.scopeCheck(p, [unitKey]).ok)
      return refuse("out_of_scope", "out_of_scope", "That unit is not yours.");
    return {
      ok: true as const,
      changes: await this.d.store.changes(unitKey),
      tickets: await this.d.store.tickets(unitKey),
    };
  }

  /** The digest's 48-hour untouched leads a leader may reassign (US-4.18). */
  async untouched(p: Principal, unitKey: string) {
    const g = this.gate(p, unitKey);
    if (g) return g;
    const slms = (await this.d.slms()).filter((s) =>
      s.unitKeys.includes(unitKey),
    );
    return {
      ok: true as const,
      leads: (await this.worklist.escalations(unitKey))
        .filter((e) => !e.resolvedOn)
        .map((e) => ({
          crmLeadId: e.crmLeadId,
          department: e.department,
          slmName: e.slmName,
          hours: e.hours,
          firstListedOn: e.firstListedOn,
        })),
      slms: slms.map((s) => ({ userId: s.userId, slmName: s.slmName })),
    };
  }
}
