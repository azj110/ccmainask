/**
 * Fixtures for the am-worklist tests: am-factory's synthetic leads as a LeadSource (as of a data day, with
 * calls and notes that tests add), the synthetic feed gate, the real Ledger and SettingsService on a memory
 * table, a fake StaffMessenger that records what would be sent, and a movable clock. Nothing real: SLMs are
 * the synthetic codes (SLM-A..F), leads are LD-nnnnn, users are invented ids.
 */
import type {
  IsActionable,
  Notify,
  StaffMessage,
  StaffSendResult,
} from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { Ledger } from "../../src/action/ledger/service.js";
import { SettingsService } from "../../src/action/settings/service.js";
import { peopleFrom } from "../../src/action/detection/people.js";
import type { LeadRow, LeadSource } from "../../src/action/worklist/source.js";
import { WorklistStore } from "../../src/action/worklist/store.js";
import type {
  SlmPerson,
  WorklistDeps,
} from "../../src/action/worklist/jobs.js";
import { PEOPLE, syntheticGate } from "./detection-fixtures.js";
import {
  synthetic,
  type SyntheticData,
} from "../../../../scripts/action-mcp/synthetic.js";

export const TABLE = "worklist-test";
export const UNITS = ["syn-north", "syn-south"] as const;

/** Synthetic SLM accounts: u-slm-a holds SLM-A's leads, and so on. */
export const SLMS: SlmPerson[] = synthetic().slms.map((s) => ({
  userId: `u-slm-${s.slmKey.slice(-1).toLowerCase()}`,
  slmName: s.slmKey,
  unitKeys: [s.unitKey],
}));
export const slmUser = (slmKey: string) =>
  SLMS.find((s) => s.slmName === slmKey)!.userId;

/** An IST clock time on a day as an instant. */
export const ist = (day: string, hhmm: string) =>
  new Date(Date.parse(`${day}T${hhmm}:00+05:30`));

/** Synthetic leads as of a data day: calls and notes up to it, converted once the admission day is in. */
export function syntheticLeads(data: SyntheticData = synthetic()) {
  const lastCall = new Map<string, string>();
  for (const c of data.octa_call) {
    const prev = lastCall.get(c.lead_id);
    if (!prev || c.call_date > prev) lastCall.set(c.lead_id, c.call_date);
  }
  const extra: { leadId: string; at: string }[] = [];
  const src = {
    reads: 0,
    /** A call or note logged in the CRM at this IST time (tests' "the SLM worked the lead"). */
    touch(leadId: string, atIst: string) {
      extra.push({ leadId, at: atIst });
    },
    async leads(q: { unitKeys: readonly string[]; from: string; to: string }) {
      src.reads += 1;
      const calls = new Map<string, string>();
      for (const c of data.octa_call)
        if (c.call_date <= q.to) {
          const t = `${c.call_date} 11:00:00`;
          const p = calls.get(c.lead_id);
          if (!p || t > p) calls.set(c.lead_id, t);
        }
      for (const e of extra)
        if (e.at.slice(0, 10) <= q.to) {
          const p = calls.get(e.leadId);
          if (!p || e.at > p) calls.set(e.leadId, e.at);
        }
      const rows: LeadRow[] = [];
      for (const a of data.advice) {
        if (!q.unitKeys.includes(a.unit_key)) continue;
        if (a.consult_date < q.from || a.consult_date > q.to) continue;
        const n = Number(a.lead_id.slice(3));
        rows.push({
          unitKey: a.unit_key,
          slm: a.slm,
          crmLeadId: a.lead_id,
          consultDate: a.consult_date,
          department: a.department_label,
          doctor: a.doctor_label,
          advisedService: n % 3 === 0 ? "MM" : "Surgery",
          outcome:
            a.converted_date && a.converted_date <= q.to
              ? "Converted"
              : a.lead_outcome === "Lost"
                ? "Lost"
                : "Open",
          lastCallAt: calls.get(a.lead_id) ?? null,
          lastNoteAt: null,
          followUpAt: null,
          estimateValue: 50_000 + (n % 7) * 25_000,
          probability: ["high", "medium", "low", null][n % 4] ?? null,
        });
      }
      return rows;
    },
  };
  return src satisfies LeadSource & { reads: number };
}

/** SettingsService with some values overridden (as if an admin set them), the rest best practice. */
export class OverrideSettings extends SettingsService {
  overrides = new Map<string, number | string>();
  override async get(key: string, unitKey: string | null, day?: string) {
    const r = await super.get(key, unitKey, day);
    return this.overrides.has(key) && r
      ? { ...r, value: this.overrides.get(key)!, version: 1 }
      : r;
  }
}

export function setup(start: Date) {
  const db = memoryDb();
  const clock = { now: start };
  const now = () => clock.now;
  const notify: Notify = async () => ({ delivered: ["email"], failed: [] });
  const scopeCheck = (
    p: { unitKeys: readonly string[] },
    requested: readonly string[] | "all",
  ) =>
    requested === "all"
      ? { ok: true as const, unitKeys: p.unitKeys }
      : requested.every((u) => p.unitKeys.includes(u))
        ? { ok: true as const, unitKeys: requested }
        : {
            ok: false as const,
            reason: "out_of_scope" as const,
            allowed: p.unitKeys,
          };
  const people = peopleFrom(PEOPLE, "u-ceo");
  let n = 0;
  const ledger = new Ledger({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    directory: people,
    now,
    newId: () => `act-${String(++n).padStart(3, "0")}`,
  });
  const settings = new OverrideSettings({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    processAdmins: async () => ["u-admin"],
    now,
  });
  settings.overrides.set("worklist.enabled", "on");
  const sent: StaffMessage[] = [];
  const result: { next: StaffSendResult } = { next: { status: "sent" } };
  const leads = syntheticLeads();
  const gate = { fn: syntheticGate() as IsActionable };
  const logs: Record<string, unknown>[] = [];
  const store = new WorklistStore(db, TABLE);
  const d: WorklistDeps = {
    store,
    settings,
    isActionable: (u, day) => gate.fn(u, day),
    leads,
    slms: async () => SLMS,
    ledger,
    ownerFor: (u, roles) => people.ownerFor(u, roles),
    messenger: async (m) => {
      sent.push(m);
      return result.next;
    },
    unitKeys: UNITS,
    now,
    log: (e) => logs.push(e),
  };
  return {
    d,
    db,
    store,
    clock,
    sent,
    result,
    leads,
    gate,
    ledger,
    settings,
    logs,
  };
}
export type Setup = ReturnType<typeof setup>;
