/**
 * Fixtures for the am-crm-adapter tests: the real ledger tools in the test host (newLedgerHost), the real
 * CRM adapter attached to its ToolsDeps, and a fake OCTA (API and robot) seeded with am-factory's synthetic
 * leads. SLMs are the synthetic codes (SLM-A..F as u-slm-a..f), leads are LD-nnnnn: no real data. Settings
 * are read through the real SettingsService, with test overrides laid on top.
 */
import type {
  LockedRecordEntry,
  Notice,
  Principal,
} from "../../src/action/contracts.js";
import { checkScope } from "../../src/action/scope.js";
import { FakeOcta } from "../../src/action/crm/fake-octa.js";
import { CrmStore } from "../../src/action/crm/store.js";
import { attachCrm } from "../../src/action/crm/tools.js";
import type { CrmDeps } from "../../src/action/crm/adapter.js";
import type { LeadRow } from "../../src/action/worklist/source.js";
import {
  fixtureOf,
  newLedgerHost,
} from "../../../../tests/action-mcp/ledger-tools-host.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { SLMS, syntheticLeads } from "./worklist-fixtures.js";

export const NORTH = "syn-north";
export const SOUTH = "syn-south";
export const UH_NORTH = PRINCIPALS.unitHeadNorth;
export const UH_SOUTH = PRINCIPALS.unitHeadSouth;
export const slmId = (name: string) =>
  SLMS.find((s) => s.slmName === name)!.userId;

export function crmSetup(
  options: { now?: string; deps?: Partial<Omit<CrmDeps, "tools">> } = {},
) {
  const host = newLedgerHost(options.now ? { now: options.now } : {});
  const f = fixtureOf(host);
  const leads = syntheticLeads();
  const octa = new FakeOcta("api");
  const robot = new FakeOcta("robot");
  const locked: LockedRecordEntry[] = [];
  const mails: {
    ticketId: string;
    to: string[];
    subject: string;
    html: string;
  }[] = [];
  const notices: Notice[] = [];
  const logs: Record<string, unknown>[] = [];
  const overrides = new Map<string, number | string>();
  const get = f.settings.get.bind(f.settings);
  f.settings.get = async (key, unitKey, day) => {
    const r = await get(key, unitKey, day);
    return r && overrides.has(key)
      ? { ...r, value: overrides.get(key)!, version: 1 }
      : r;
  };
  let n = 0;
  const store = new CrmStore(f.db, f.table);
  const crm = attachCrm(f, {
    store,
    octa,
    robot,
    leads,
    slms: async () => SLMS,
    locked: async (e) => {
      locked.push(e);
    },
    supportMail: async (m) => {
      mails.push(m);
      return "sent";
    },
    notify: async (x) => {
      notices.push(x);
      return { delivered: ["email"], failed: [] };
    },
    scopeCheck: checkScope,
    newId: () => `C${String(++n).padStart(4, "0")}`,
    log: (e) => logs.push(e),
    ...options.deps,
  });
  const s = {
    host,
    f,
    leads,
    octa,
    robot,
    locked,
    mails,
    notices,
    logs,
    overrides,
    store,
    crm,
    /** Sets a setting as if a process admin had applied it. */
    set(key: string, value: number | string) {
      overrides.set(key, value);
      return s;
    },
    /** Command Center's leads of a unit today (the synthetic source). */
    async unitLeads(unitKey: string): Promise<LeadRow[]> {
      return (
        await leads.leads({
          unitKeys: [unitKey],
          from: "2026-06-01",
          to: s.host.now().toISOString().slice(0, 10),
        })
      ).filter((r) => r.unitKey === unitKey);
    },
    async openLead(unitKey: string, slm: string): Promise<LeadRow> {
      const l = (await s.unitLeads(unitKey)).find(
        (r) => r.outcome === "Open" && r.slm === slm,
      );
      if (!l) throw new Error(`no open lead for ${slm}`);
      return l;
    },
    async closedLead(unitKey: string): Promise<LeadRow> {
      const l = (await s.unitLeads(unitKey)).find((r) => r.outcome !== "Open");
      if (!l) throw new Error("no closed lead");
      return l;
    },
    call(p: Principal, tool: string, args: unknown) {
      return host.callTool(p, tool, args);
    },
    /** Preview through crm_change, then the result's token. */
    async previewToken(p: Principal, args: Record<string, unknown>) {
      const out = await host.callTool(p, "crm_change", args);
      const r = (
        out as { result?: { ok: boolean; preview?: { token: string } } }
      ).result;
      if (!out.ok || !r?.ok) throw new Error(JSON.stringify(out));
      return r.preview!.token;
    },
    confirm(p: Principal, token: string, idempotencyKey = "k-1") {
      return host.callTool(p, "confirm_write", { token, idempotencyKey });
    },
  };
  return s;
}
export type CrmSetup = Awaited<ReturnType<typeof crmSetup>>;

/** Seeds the fake OCTA (API and robot) with every synthetic lead as Command Center shows it. */
export async function seedOcta(s: CrmSetup) {
  for (const u of [NORTH, SOUTH])
    for (const l of await s.unitLeads(u)) {
      s.octa.lead(l.crmLeadId, l.slm);
      s.robot.lead(l.crmLeadId, l.slm);
    }
  return s;
}

/** A setup with the fake OCTA seeded and the API route on for every lead change. */
export async function apiSetup(
  options: Parameters<typeof crmSetup>[0] = {},
): Promise<CrmSetup> {
  const s = crmSetup(options);
  for (const t of [
    "reassign_lead",
    "set_follow_up",
    "add_note",
    "create_call_task",
    "transfer_pipeline",
  ])
    s.set(`crm.route.${t}`, "api");
  s.set("crm.support_emails", "crm-support@example.test");
  return seedOcta(s);
}
