/**
 * The Changes page's reads and its two follow-up writes (lane am-admin-gaps, PRD Phase 4 "Website pages:
 * Changes, with history and status"). Built on the CRM adapter (crm/adapter.ts, crm/transfer.ts) without
 * changing how a change is made:
 * - a list of CRM change requests across the caller's units, filtered by unit, type, route and status;
 * - one change in full: the request, its attempts, the read-back outcome, and the ticket a manual or failed
 *   change sent to Prodigy CRM support;
 * - retry of a change that failed or was refused: a new preview of the same request (a new token, a new retry
 *   key), confirmed like any change, so it is checked again and can never repeat the first one;
 * - the pipeline transfers, with their progress, and cancel of a running or paused one (preview, then
 *   confirm_write): leads already moved stay moved, the rest stay with the departed SLM, nothing else is written.
 * Leaders only, inside their units. Ids, SLM names, days and counts: never a patient detail.
 */
import {
  CRM_CHANGE_TYPES,
  type CrmChangeType,
  type Principal,
  type Preview,
  type WriteResult,
} from "../contracts.js";
import { LEAD_CHANGE_TYPES, isRefusal } from "../crm/adapter.js";
import type { ChangeRecord, Ticket, TransferRun } from "../crm/store.js";
import { crmFor } from "../crm/tools.js";
import { auditPk } from "../ledger/keys.js";
import { recordSafely } from "../audit/locked-record.js";
import type { LeadChangeType } from "../crm/octa-api.js";
import { LEADER_ROLES } from "../tools/access.js";
import type { ToolsDeps } from "../tools/deps.js";
import { issueToken, type Binding } from "../tools/tokens.js";
import { istDay } from "../settings/calendar.js";

export const CRM_CANCEL_OP = "crm_transfer_cancel";
export const CHANGE_STATUSES = [
  "in_progress",
  "done",
  "pending_read_back",
  "mismatch",
  "failed",
  "refused",
] as const;
export const CHANGE_ROUTES = ["api", "robot", "manual", "off"] as const;

type Refusal = Extract<WriteResult<unknown>, { ok: false }>;
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({ ok: false, reason, code, message });

export type ChangeFilter = {
  unit?: string | undefined;
  type?: CrmChangeType | undefined;
  route?: (typeof CHANGE_ROUTES)[number] | undefined;
  status?: (typeof CHANGE_STATUSES)[number] | undefined;
};

const who = (c: ChangeRecord) =>
  c.requester.kind === "person"
    ? c.requester.userId
    : `system:${c.requester.source}`;

/** The units a leader asks about: one of theirs, or all of them. */
function unitsFor(
  d: ToolsDeps,
  p: Principal,
  unit: string | undefined,
): string[] | Refusal {
  if (!LEADER_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Only a leader sees CRM changes.",
    );
  if (unit && !p.unitKeys.includes(unit))
    return refuse(
      "out_of_scope",
      "out_of_scope",
      `That unit is not yours. You may see: ${p.unitKeys.map(d.unitLabel).join(", ")}.`,
    );
  return unit ? [unit] : [...p.unitKeys];
}

/** Why a change can or cannot be tried again from the page. */
function retryOf(c: ChangeRecord): { allowed: boolean; reason: string } {
  if (c.runId)
    return {
      allowed: false,
      reason:
        "This lead moved as part of a pipeline transfer: resume the transfer instead.",
    };
  if (!LEAD_CHANGE_TYPES.includes(c.type as LeadChangeType))
    return { allowed: false, reason: "Only a lead change can be retried." };
  if (c.requester.kind !== "person")
    return {
      allowed: false,
      reason:
        "An automatic change is retried by its own source (the journey or the SLM's reply).",
    };
  if (c.status === "failed" || c.status === "refused")
    return {
      allowed: true,
      reason:
        "A retry previews the same change again; it is checked afresh and made only once you confirm.",
    };
  if (c.status === "mismatch")
    return {
      allowed: false,
      reason:
        "The CRM did not show the change on read back; Prodigy CRM support has the ticket and corrects the lead.",
    };
  if (c.status === "pending_read_back")
    return {
      allowed: false,
      reason:
        c.route === "manual"
          ? "This change is made by hand from its ticket; it counts once the CRM shows it."
          : "This change is waiting for its read back.",
    };
  if (c.status === "in_progress")
    return { allowed: false, reason: "This change is still being made." };
  return { allowed: false, reason: "This change is done." };
}

const brief = (d: ToolsDeps, c: ChangeRecord) => ({
  changeId: c.changeId,
  type: c.type,
  unitKey: c.unitKey,
  unit: d.unitLabel(c.unitKey),
  crmLeadId: c.crmLeadId,
  status: c.status,
  route: c.route,
  requestedBy: who(c),
  requestedAt: c.requestedAt,
  ...(c.finishedAt ? { finishedAt: c.finishedAt } : {}),
  ...(c.ticketId ? { ticketId: c.ticketId } : {}),
  ...(c.runId ? { runId: c.runId } : {}),
  attempts: c.attempts.length,
});

/** The changes page's list: newest first, across the caller's units, with counts by status. */
export async function changesList(d: ToolsDeps, p: Principal, f: ChangeFilter) {
  const units = unitsFor(d, p, f.unit);
  if (!Array.isArray(units)) return units;
  const { adapter } = await crmFor(d);
  const all: ChangeRecord[] = [];
  for (const u of units) all.push(...(await adapter.d.store.changes(u)));
  const byStatus: Record<string, number> = {};
  for (const c of all) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
  const rows = all
    .filter(
      (c) =>
        (!f.type || c.type === f.type) &&
        (!f.route || c.route === f.route) &&
        (!f.status || c.status === f.status),
    )
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
    .map((c) => brief(d, c));
  return {
    ok: true as const,
    units: units.map((key) => ({ key, label: d.unitLabel(key) })),
    filter: f,
    total: all.length,
    byStatus,
    changes: rows,
    types: CRM_CHANGE_TYPES,
    routes: CHANGE_ROUTES,
    statuses: CHANGE_STATUSES,
  };
}

const ticketView = (t: Ticket) => ({
  ticketId: t.ticketId,
  why: t.why,
  at: t.at,
  mail: t.mail,
  proposed: t.proposed,
});

/** One change in full, its ticket, and whether it may be retried. */
export async function changeDetail(
  d: ToolsDeps,
  p: Principal,
  changeId: string,
) {
  const units = unitsFor(d, p, undefined);
  if (!Array.isArray(units)) return units;
  const { adapter } = await crmFor(d);
  const s = await adapter.status(p, changeId);
  if (!s.ok) return s;
  const rec = (await adapter.d.store.change(changeId))!;
  const ticket = rec.ticketId
    ? await adapter.d.store.ticket(rec.ticketId)
    : null;
  return {
    ok: true as const,
    change: {
      ...s.change,
      unit: d.unitLabel(rec.unitKey),
      requestedBy: who(rec),
      fields: rec.fields,
    },
    ticket: ticket ? ticketView(ticket) : null,
    retry: retryOf(rec),
  };
}

/** A retry: the same request previewed again, with a new token; confirm_write makes it. */
export async function previewRetry(
  d: ToolsDeps,
  p: Principal,
  changeId: string,
) {
  const units = unitsFor(d, p, undefined);
  if (!Array.isArray(units)) return units;
  const { adapter } = await crmFor(d);
  const rec = await adapter.d.store.change(changeId);
  if (!rec || !p.unitKeys.includes(rec.unitKey))
    return refuse("not_found", "not_found", "No such change in your units.");
  const r = retryOf(rec);
  if (!r.allowed) return refuse("refused", "not_retryable", r.reason);
  const out = await adapter.previewFor(p, {
    type: rec.type,
    unitKey: rec.unitKey,
    crmLeadId: rec.crmLeadId,
    fields: rec.fields,
  });
  if (isRefusal(out)) return out;
  return {
    ...out,
    retryOf: changeId,
    warnings: [
      `A new request for the change ${changeId}; the first one stays on record as ${rec.status.replace(/_/g, " ")}.`,
      ...out.warnings,
    ],
  };
}

// ---------------------------------------------------------------- transfers

/** The transfers of the caller's units: every run with a change or ticket on record, and every active run. */
export async function transfersList(
  d: ToolsDeps,
  p: Principal,
  unit: string | undefined,
) {
  const units = unitsFor(d, p, unit);
  if (!Array.isArray(units)) return units;
  const { adapter, transfers } = await crmFor(d);
  const store = adapter.d.store;
  const ids = new Set<string>();
  for (const u of units) {
    for (const c of await store.changes(u)) if (c.runId) ids.add(c.runId);
    for (const t of await store.tickets(u))
      if (t.type === "transfer_pipeline") ids.add(t.changeId);
  }
  for (const id of await store.activeRuns()) ids.add(id);
  const out = [];
  for (const id of ids) {
    const run = await store.run(id);
    if (!run || !units.includes(run.unitKey)) continue;
    const progress = await transfers.progressOf(id);
    const mayAct = run.confirmedBy === p.userId || p.role === "prodigy-admin";
    out.push({
      ...progress,
      unit: d.unitLabel(run.unitKey),
      confirmedBy: run.confirmedBy,
      confirmedAt: run.confirmedAt,
      updatedAt: run.updatedAt,
      ...(run.cancelledBy
        ? { cancelledBy: run.cancelledBy, cancelledAt: run.cancelledAt }
        : {}),
      canResume: mayAct && run.status === "paused",
      canCancel:
        mayAct && (run.status === "running" || run.status === "paused"),
    });
  }
  out.sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
  return {
    ok: true as const,
    units: units.map((key) => ({ key, label: d.unitLabel(key) })),
    transfers: out,
  };
}

async function cancellable(
  d: ToolsDeps,
  p: Principal,
  runId: string,
): Promise<TransferRun | Refusal> {
  const units = unitsFor(d, p, undefined);
  if (!Array.isArray(units)) return units;
  const { adapter } = await crmFor(d);
  const run = await adapter.d.store.run(runId);
  if (!run || !p.unitKeys.includes(run.unitKey))
    return refuse("not_found", "not_found", "No such transfer in your units.");
  if (run.confirmedBy !== p.userId && p.role !== "prodigy-admin")
    return refuse(
      "refused",
      "not_confirmer",
      "Only the person who confirmed the transfer, or a Prodigy admin, can cancel it.",
    );
  if (run.status !== "running" && run.status !== "paused")
    return refuse(
      "invalid_transition",
      "not_cancellable",
      "This transfer has finished; there is nothing to cancel.",
    );
  return run;
}

/** Cancel a running or paused transfer: the preview says what stays where and returns a token. */
export async function previewCancel(
  d: ToolsDeps,
  p: Principal,
  runId: string,
): Promise<{ ok: true; preview: Preview<unknown> } | Refusal> {
  const run = await cancellable(d, p, runId);
  if ("ok" in run) return run;
  const moved = run.leads.filter((l) => l.state === "moved").length;
  const unmoved = run.leads.length - moved;
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: CRM_CANCEL_OP,
    args: { runId },
    actionId: null,
    version: run.version,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: CRM_CANCEL_OP,
      current: { status: run.status, moved, unmoved },
      proposed: { status: "cancelled", moved, unmoved },
      warnings: [
        `${moved} lead${moved === 1 ? "" : "s"} already moved stay${moved === 1 ? "s" : ""} with ${run.toSlmName}; the ${unmoved} not moved stay with ${run.fromSlmName}. Nothing is written to the CRM, and a cancelled transfer cannot be resumed.`,
      ],
    },
  };
}

/** confirm_write's step for a cancel: the run must not have moved on since the preview. */
export async function confirmCancel(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "args" | "version">,
): Promise<WriteResult<unknown>> {
  const runId = String((b.args as { runId?: unknown }).runId ?? "");
  const run = await cancellable(d, p, runId);
  if ("ok" in run) return run;
  if (run.version !== b.version)
    return refuse(
      "conflict",
      "version_conflict",
      "The transfer moved on since you previewed the cancel. Look again.",
    );
  const { adapter, transfers } = await crmFor(d);
  const at = d.now().toISOString();
  const next: TransferRun = {
    ...run,
    status: "done",
    cancelledBy: p.userId,
    cancelledAt: at,
    pausedReason: `Cancelled by ${p.userId}.`,
    updatedAt: at,
  };
  if (!(await adapter.d.store.saveRun(run, next)))
    return refuse(
      "conflict",
      "version_conflict",
      "The transfer moved on since you previewed the cancel. Look again.",
    );
  const progress = await transfers.progressOf(runId);
  const detail = {
    unitKey: run.unitKey,
    runId,
    moved: progress.moved.length,
    unmoved: progress.unmoved.length,
  };
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: auditPk(istDay(new Date(at))),
        sk: `${at}#crm-run-cancel#${runId}`,
        entity: "audit",
        at,
        actor: p.userId,
        action: "crm.transfer_cancelled",
        detail,
      },
      ifNew: true,
    },
  ]);
  await recordSafely(adapter.d.locked)({
    at,
    kind: "write",
    actor: p.userId,
    ref: `crm-run:${runId}`,
    detail: { ...detail, status: "cancelled" },
  });
  return { ok: true, result: progress, auditId: `crm-run:${runId}#cancel` };
}
