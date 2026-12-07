/**
 * Pipeline transfer (lane am-crm-adapter, PRD Phase 4 Flow 4.2, US-4.10 - 4.12). A Unit Head moves a departed
 * SLM's open leads to an SLM of the same unit. The preview counts the open leads by doctor and department and
 * binds the list to a confirm token. After the confirm, the bulk runner moves the leads in batches
 * (`crm.transfer.batch_size`), only inside the allowed hours (`crm.transfer.from_hour` - `to_hour`, IST). Each
 * lead is one reassign through the adapter (its own retry key, read back, ticket on failure). The first failure
 * or read-back mismatch pauses the run with the moved and unmoved lists; a resume tries only the unmoved leads.
 * The run state lives in the config table. When the transfer route is `manual`, the whole run is one ticket.
 */
import type { Principal } from "../contracts.js";
import type { Binding } from "../tools/tokens.js";
import { issueToken } from "../tools/tokens.js";
import { CRM_KEYS } from "./settings-defs.js";
import { isRefusal, refuse, type CrmService, type Refusal } from "./adapter.js";
import type { LeadMove, TransferRun } from "./store.js";

export const CRM_TRANSFER_OP = "crm_transfer";

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** IST hour (0-23) of an instant. */
const istHour = (at: Date) =>
  Number(new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 13));

function countBy(leads: readonly LeadMove[], key: "doctor" | "department") {
  const m = new Map<string, number>();
  for (const l of leads) {
    const k = l[key] ?? "(no doctor)";
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export type Progress = {
  runId: string;
  unitKey: string;
  fromSlm: string;
  toSlm: string;
  status: TransferRun["status"] | "manual" | "cancelled"; // am-admin-gaps: cancelled
  total: number;
  moved: string[];
  unmoved: string[];
  failed: string[];
  batches: number;
  pausedReason?: string;
  ticketId?: string;
  /** Why the runner did not move leads just now (outside hours), when it did not. */
  waiting?: string;
};

export class Transfers {
  constructor(readonly crm: CrmService) {}

  private get store() {
    return this.crm.d.store;
  }

  /** The departed SLM: an SLM account of the unit, or the name their open leads still carry. */
  private async fromSlm(
    from: string,
    unitKey: string,
  ): Promise<{ name: string } | Refusal> {
    const byId = await this.crm.slmById(from);
    if (byId)
      return byId.unitKeys.includes(unitKey)
        ? { name: byId.slmName }
        : refuse(
            "out_of_scope",
            "slm_out_of_unit",
            "That SLM is not in this unit.",
          );
    return { name: from };
  }

  // ---------------------------------------------------------------- US-4.10 preview

  async preview(
    p: Principal,
    a: { unitKey: string; fromSlm: string; toSlm: string },
  ) {
    const g = this.crm.gate(p, a.unitKey);
    if (g) return g;
    const from = await this.fromSlm(a.fromSlm, a.unitKey);
    if (isRefusal(from)) return from;
    const to = await this.crm.slmInUnit(a.toSlm, a.unitKey);
    if (isRefusal(to)) return to;
    if (sameName(from.name, to.slmName))
      return refuse("refused", "no_change", "Pick two different SLMs.");
    const route = await this.crm.route("transfer_pipeline");
    if (route === "off")
      return refuse(
        "refused",
        "route_off",
        "Pipeline transfers are switched off.",
      );
    const open = (await this.crm.unitLeads(a.unitKey)).filter(
      (l) => l.outcome === "Open" && sameName(l.slm, from.name),
    );
    if (!open.length)
      return refuse(
        "out_of_scope",
        "no_open_leads",
        "That SLM has no open leads in this unit.",
      );
    const max = await this.crm.number(CRM_KEYS.maxLeads);
    if (open.length > max)
      return refuse(
        "refused",
        "too_many",
        `${open.length} open leads is more than one transfer may move (${max}).`,
      );
    const leads: LeadMove[] = open
      .map((l) => ({
        crmLeadId: l.crmLeadId,
        doctor: l.doctor,
        department: l.department,
        state: "pending" as const,
        attempts: 0,
      }))
      .sort((x, y) => x.crmLeadId.localeCompare(y.crmLeadId));
    const runId = `RUN-${this.crm.newId()}`;
    const tok = await issueToken(this.crm.d.tools, {
      userId: p.userId,
      operation: CRM_TRANSFER_OP,
      args: {
        runId,
        unitKey: a.unitKey,
        fromSlm: from.name,
        toSlm: to.userId,
        leads: leads.map((l) => [l.crmLeadId, l.doctor, l.department]),
      },
      actionId: null,
      version: null,
    });
    const batch = await this.crm.number(CRM_KEYS.batchSize);
    return {
      ok: true as const,
      preview: {
        current: { slm: from.name, openLeads: String(leads.length) },
        proposed: { slm: to.slmName },
        route,
        token: tok.token,
        expiresAt: tok.expiresAt,
      },
      runId,
      openLeads: leads.length,
      byDoctor: countBy(leads, "doctor"),
      byDepartment: countBy(leads, "department"),
      batches: Math.ceil(leads.length / batch),
      warnings:
        route === "manual"
          ? [
              "Transfers are made by hand: confirming sends one ticket to Prodigy CRM support.",
            ]
          : [],
    };
  }

  // ---------------------------------------------------------------- US-4.11 confirm and run

  async confirmBound(p: Principal, b: Pick<Binding, "args">) {
    const a = b.args as {
      runId: string;
      unitKey: string;
      fromSlm: string;
      toSlm: string;
      leads: [string, string | null, string][];
    };
    const g = this.crm.gate(p, a.unitKey);
    if (g) return g;
    const to = await this.crm.slmInUnit(a.toSlm, a.unitKey);
    if (isRefusal(to)) return to;
    const now = this.crm.now().toISOString();
    const run: TransferRun = {
      runId: a.runId,
      unitKey: a.unitKey,
      fromSlm: a.fromSlm,
      toSlm: to.userId,
      fromSlmName: a.fromSlm,
      toSlmName: to.slmName,
      confirmedBy: p.userId,
      confirmedAt: now,
      status: "running",
      leads: a.leads.map(([crmLeadId, doctor, department]) => ({
        crmLeadId,
        doctor,
        department,
        state: "pending",
        attempts: 0,
      })),
      batches: 0,
      updatedAt: now,
      version: 1,
    };
    if (!(await this.store.createRun(run)))
      return refuse(
        "conflict",
        "run_exists",
        "This transfer was already confirmed.",
      );
    if ((await this.crm.route("transfer_pipeline")) === "manual")
      return this.manual(run);
    await this.step(run.runId);
    return {
      ok: true as const,
      result: await this.progressOf(run.runId),
      auditId: `crm-run:${run.runId}`,
    };
  }

  /** The manual route: the whole run is one ticket for Prodigy CRM support; nothing moves here. */
  private async manual(run: TransferRun) {
    const changeId = `${run.runId}`;
    const ticketId = await this.crm.ticket(
      {
        changeId,
        retryKey: run.runId,
        type: "transfer_pipeline",
        unitKey: run.unitKey,
        crmLeadId: null,
        fields: { fromSlm: run.fromSlmName, toSlm: run.toSlm },
        current: { slm: run.fromSlmName },
        proposed: {
          slm: run.toSlmName,
          leads: run.leads.map((l) => l.crmLeadId).join(" "),
        },
        requester: { kind: "person", userId: run.confirmedBy },
        requestedAt: run.confirmedAt,
        status: "in_progress",
        route: "manual",
        attempts: [],
      },
      "manual",
    );
    await this.store.saveRun(run, {
      ...run,
      status: "done",
      ticketId,
      pausedReason: "Sent to Prodigy CRM support to make by hand.",
      updatedAt: this.crm.now().toISOString(),
    });
    await this.crm.d.locked({
      at: this.crm.now().toISOString(),
      kind: "write",
      actor: run.confirmedBy,
      ref: `crm-run:${run.runId}`,
      detail: {
        type: "transfer_pipeline",
        unitKey: run.unitKey,
        route: "manual",
        leads: run.leads.length,
        ticketId,
        status: "manual",
      },
    });
    return {
      ok: true as const,
      result: { ...(await this.progressOf(run.runId)), status: "manual" },
      auditId: `crm-run:${run.runId}`,
    };
  }

  /**
   * One batch of a running transfer, inside the allowed hours. Each lead's retry key is its run, lead and
   * attempt, so a runner that repeats a batch (two runners, or a crash before the save) never moves a lead twice.
   */
  async step(runId: string): Promise<{ moved: number; waiting?: string }> {
    const prior = await this.store.run(runId);
    if (!prior || prior.status !== "running") return { moved: 0 };
    const hour = istHour(this.crm.now());
    const from = await this.crm.number(CRM_KEYS.fromHour);
    const to = await this.crm.number(CRM_KEYS.toHour);
    if (hour < from || hour >= to)
      return {
        moved: 0,
        waiting: `Transfers move leads between ${from}:00 and ${to}:00 IST.`,
      };
    const size = await this.crm.number(CRM_KEYS.batchSize);
    const run: TransferRun = JSON.parse(JSON.stringify(prior));
    const batch = run.leads.filter((l) => l.state === "pending").slice(0, size);
    let moved = 0;
    for (const l of batch) {
      const c = await this.crm.check({
        type: "reassign_lead",
        unitKey: run.unitKey,
        crmLeadId: l.crmLeadId,
        fields: { toSlm: run.toSlm },
      });
      if (isRefusal(c)) {
        if (c.code === "no_change") {
          l.state = "moved";
          moved += 1;
          continue;
        }
        l.state = "failed";
        l.attempts += 1;
        run.status = "paused";
        run.pausedReason = `CRM lead ${l.crmLeadId}: ${c.message}`;
        break;
      }
      const r = await this.crm.execute(
        c,
        { kind: "person", userId: run.confirmedBy },
        `${run.runId}:${l.crmLeadId}:${l.attempts}`,
        { runId: run.runId, routeType: "transfer_pipeline" },
      );
      l.changeId = r.changeId;
      if (r.status === "done") {
        l.state = "moved";
        moved += 1;
        continue;
      }
      // US-4.11 / 4.5: a failure or a read-back mismatch pauses the run.
      l.state = "failed";
      l.attempts += 1;
      run.status = "paused";
      run.pausedReason = `CRM lead ${l.crmLeadId}: ${r.reason ?? r.status}`;
      if (r.ticketId) run.ticketId = r.ticketId;
      break;
    }
    run.batches += 1;
    if (run.status === "running" && run.leads.every((l) => l.state === "moved"))
      run.status = "done";
    run.updatedAt = this.crm.now().toISOString();
    await this.store.saveRun(prior, run);
    return { moved };
  }

  /** The bulk runner: one batch of every running transfer (the scheduled job calls it). */
  async runAll(): Promise<{ runs: number; moved: number }> {
    let moved = 0;
    const ids = await this.store.activeRuns();
    for (const id of ids) moved += (await this.step(id)).moved;
    return { runs: ids.length, moved };
  }

  // ---------------------------------------------------------------- US-4.12 resume, progress

  async resume(p: Principal, runId: string) {
    const run = await this.store.run(runId);
    if (!run || !this.crm.d.scopeCheck(p, [run.unitKey]).ok)
      return refuse(
        "not_found",
        "not_found",
        "No such transfer in your units.",
      );
    if (run.confirmedBy !== p.userId && p.role !== "prodigy-admin")
      return refuse(
        "refused",
        "not_confirmer",
        "Only the person who confirmed the transfer, or a Prodigy admin, can resume it.",
      );
    if (run.status !== "paused")
      return refuse(
        "invalid_transition",
        "not_paused",
        "This transfer is not paused.",
      );
    const next: TransferRun = {
      ...run,
      status: "running",
      leads: run.leads.map((l) =>
        l.state === "failed" ? { ...l, state: "pending" } : l,
      ),
      updatedAt: this.crm.now().toISOString(),
    };
    delete next.pausedReason;
    if (!(await this.store.saveRun(run, next)))
      return refuse(
        "conflict",
        "version_conflict",
        "The transfer changed; look again.",
      );
    const s = await this.step(runId);
    return {
      ok: true as const,
      result: {
        ...(await this.progressOf(runId)),
        ...(s.waiting ? { waiting: s.waiting } : {}),
      },
      auditId: `crm-run:${runId}`,
    };
  }

  async progress(p: Principal, runId: string) {
    const run = await this.store.run(runId);
    if (!run || !this.crm.d.scopeCheck(p, [run.unitKey]).ok)
      return refuse(
        "not_found",
        "not_found",
        "No such transfer in your units.",
      );
    return { ok: true as const, progress: await this.progressOf(runId) };
  }

  async progressOf(runId: string): Promise<Progress> {
    const run = (await this.store.run(runId))!;
    const ids = (s: LeadMove["state"]) =>
      run.leads.filter((l) => l.state === s).map((l) => l.crmLeadId);
    return {
      runId,
      unitKey: run.unitKey,
      fromSlm: run.fromSlmName,
      toSlm: run.toSlmName,
      status: run.cancelledBy // am-admin-gaps
        ? "cancelled"
        : run.status === "done" && run.leads.some((l) => l.state !== "moved")
          ? "manual"
          : run.status,
      total: run.leads.length,
      moved: ids("moved"),
      unmoved: run.leads
        .filter((l) => l.state !== "moved")
        .map((l) => l.crmLeadId),
      failed: ids("failed"),
      batches: run.batches,
      ...(run.pausedReason ? { pausedReason: run.pausedReason } : {}),
      ...(run.ticketId ? { ticketId: run.ticketId } : {}),
    };
  }
}
