/**
 * Synthetic setup for lane am-journey-engine: the real Action tools in the test host (newLedgerHost), the real
 * journey engine attached to its ToolsDeps, the real patient sender over a fake OCTA patient channel, the real
 * opt-out register, the real worklist hand-off and am-audit-rules' real automatic writes over a recording CRM
 * adapter. Patient IDs are SYN000nnn (tests/action-mcp/pii.ts catches them); there is no name or phone anywhere.
 */
import { vi } from "vitest";
import type {
  CrmChangeRequest,
  LockedRecordEntry,
  Notice,
  Principal,
} from "../../src/action/contracts.js";
import { automaticWrites } from "../../src/action/audit/auto-writes.js";
import type { AudienceLead } from "../../src/action/journeys/audience.js";
import {
  fakePatientChannel,
  patientSender,
  type PatientSendOutcome,
  type PatientSendRequest,
} from "../../src/action/journeys/journey-send.js";
import {
  OptOutRegister,
  patientHash,
} from "../../src/action/journeys/optout.js";
import { JOURNEY_KEYS } from "../../src/action/journeys/settings-defs.js";
import {
  journeyEngine,
  type JourneyEngine,
} from "../../src/action/journeys/engine/engine.js";
import { worklistHandOff } from "../../src/action/journeys/engine/handoff.js";
import type { JourneySpec } from "../../src/action/journeys/engine/model.js";
import type { JourneyTemplate } from "../../src/action/journeys/engine/library.js";
import {
  attachJourneys,
  audiencePort,
  conversionPort,
} from "../../src/action/journeys/engine/tools.js";
import { StaffStore } from "../../src/action/notify/staff-store.js";
import { WorklistStore } from "../../src/action/worklist/store.js";
import {
  fixtureOf,
  newLedgerHost,
} from "../../../../tests/action-mcp/ledger-tools-host.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { SLMS } from "./worklist-fixtures.js";

export const NORTH = "syn-north";
export const SOUTH = "syn-south";
/** 2026-12-07 11:00 IST: working hours, after the daily pass hour. */
export const NOW = "2026-12-07T05:30:00.000Z";
export const HOUR = 3_600_000;

export const pid = (n: number) => `SYN${String(n).padStart(6, "0")}`;
export const TEST_IDS = ["SYN900001", "SYN900002"];

export const UH = PRINCIPALS.unitHeadNorth;
export const ANALYST = PRINCIPALS.analyst;
export const ADMIN = PRINCIPALS.prodigyAdmin;
export const MARKETING: Principal = {
  userId: "u-mkt-north",
  role: "marketing",
  unitKeys: [NORTH],
  seesRealPatientIds: false,
  channel: "email",
};
export const NORTH_SLM = SLMS.find((s) => s.unitKeys.includes(NORTH))!;
export const SLM_P: Principal = {
  userId: NORTH_SLM.userId,
  role: "slm",
  unitKeys: [NORTH],
  seesRealPatientIds: false,
  channel: "email",
};
export const OTHER_SLM: Principal = { ...SLM_P, userId: "u-slm-other" };

/** An open advised lead in the north unit, consulted ten days ago, never touched. */
export function lead(n: number, o: Partial<AudienceLead> = {}): AudienceLead {
  return {
    patientId: pid(n),
    unitKey: NORTH,
    consultDate: "2026-11-27",
    specialty: "Cardiology",
    caseMix: "Surgical",
    payorGroup: "CTI",
    outcome: "Open",
    leadDisposition: null,
    callDisposition: null,
    lastCallAt: null,
    lastNoteAt: null,
    estimateValue: null,
    ...o,
  };
}

/** The `journey` tool's JSON answer, read field by field in the checks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JourneyAnswer = Record<string, any> & { ok?: boolean };

/**
 * The journey most stories use: an opening template with two buttons; "yes" thanks the patient in free text
 * and hands off; "no" declines; no reply sends a reminder template, waits, hands off and closes unreachable.
 */
export function spec(o: Partial<JourneySpec> = {}): JourneySpec {
  return {
    name: "Untouched lead follow-up",
    unitKeys: [NORTH],
    audience: { kind: "cohort", segmentBy: "case_mix" },
    languages: ["en"],
    start: "hello",
    steps: [
      {
        id: "hello",
        kind: "message",
        text: {
          en: "Hello from CARE Hospitals. Would you like help planning your visit?",
        },
        template: { name: "care_hello", params: [] },
        buttons: [
          { id: "yes", label: { en: "Yes please" } },
          { id: "no", label: { en: "Not now" } },
        ],
        next: "ask",
      },
      {
        id: "ask",
        kind: "choice",
        hours: 48,
        options: [
          { button: "yes", next: "thanks" },
          { button: "no", next: "bye" },
        ],
        noReply: "remind",
      },
      {
        id: "thanks",
        kind: "message",
        text: { en: "Thank you. Our team will call you today." },
        next: "call",
      },
      { id: "call", kind: "handoff", next: "done" },
      { id: "done", kind: "closure", outcome: "handed_off" },
      { id: "bye", kind: "closure", outcome: "declined" },
      {
        id: "remind",
        kind: "message",
        text: { en: "A reminder from CARE Hospitals: we are here to help." },
        template: { name: "care_reminder", params: [] },
        next: "wait2",
      },
      { id: "wait2", kind: "wait", hours: 48, next: "late" },
      { id: "late", kind: "handoff", next: "unreachable" },
      { id: "unreachable", kind: "closure", outcome: "unreachable" },
    ],
    ...o,
  };
}

export interface SetupOptions {
  leads?: AudienceLead[];
  settings?: Record<string, number | string>;
  channel?: (r: PatientSendRequest) => PatientSendOutcome;
  /** Units whose yesterday is a complete data day (default: both). */
  completeUnits?: string[];
  // --- am-journey-gaps ---
  /** The WhatsApp templates store as the engine reads it (absent: no store). */
  templates?: () => Promise<JourneyTemplate[] | null>;
  /** Template names approved for the patient number (default care_hello, care_reminder). */
  approvedTemplates?: string[];
  // --- end am-journey-gaps ---
}

export function setup(o: SetupOptions = {}) {
  const host = newLedgerHost({ now: NOW });
  const f = fixtureOf(host);
  const overrides = new Map<string, number | string>(
    Object.entries({
      [JOURNEY_KEYS.dailyLimit]: 1000,
      "journeys.holdout_pct": 0,
      "journeys.test_patient_ids": TEST_IDS.join(","),
      ...o.settings,
    }),
  );
  const get = f.settings.get.bind(f.settings);
  f.settings.get = async (key, unitKey, day) => {
    const r = await get(key, unitKey, day);
    return r && overrides.has(key)
      ? { ...r, value: overrides.get(key)!, version: 1 }
      : r;
  };
  let leads = o.leads ?? Array.from({ length: 10 }, (_, i) => lead(i + 1));
  const source = {
    async leads(q: { unitKeys: readonly string[]; from: string; to: string }) {
      return leads.filter(
        (l) =>
          q.unitKeys.includes(l.unitKey) &&
          l.consultDate >= q.from &&
          l.consultDate <= q.to,
      );
    },
  };
  f.journeys = { source };
  const complete = new Set(o.completeUnits ?? [NORTH, SOUTH]);
  f.dayStatus = async (units, day) =>
    units.map((unitKey) => ({
      unitKey,
      day,
      complete: complete.has(unitKey),
      feeds: {} as never,
      checkedAt: NOW,
    }));
  const channel = fakePatientChannel(o.channel);
  const register = new OptOutRegister(f.db, f.table, host.now);
  const staff = new StaffStore(f.db, f.table, host.now);
  const sender = patientSender({
    db: f.db,
    table: f.table,
    now: host.now,
    settings: f.settings,
    channel,
    isOptedOut: (id) => register.isOptedOut(id),
    takeShared: () => staff.takeBudget("other", 1000, 300),
  });
  const notices: Notice[] = [];
  const locked: LockedRecordEntry[] = [];
  const crmCalls: CrmChangeRequest[] = [];
  const logs: Record<string, unknown>[] = [];
  const notify = async (n: Notice) => {
    notices.push(n);
    return { delivered: ["email" as const], failed: [] };
  };
  const items = new WorklistStore(f.db, f.table);
  let engine: JourneyEngine | null = null;
  const auto = automaticWrites({
    crm: {
      preview: async () => ({ current: {}, proposed: {}, route: "manual" }),
      apply: async (r) => {
        crmCalls.push(r as CrmChangeRequest);
        return { status: "done", route: "manual", ticketId: "T-1" };
      },
    },
    settings: f.settings,
    journeys: { isApproved: (id) => engine!.isApproved(id) },
    worklistItem: async (id) => (await items.item(id))?.item ?? null,
    lockedRecord: async (e) => {
      locked.push(e);
    },
    now: host.now,
    log: () => {},
  });
  let n = 0;
  engine = journeyEngine({
    db: f.db,
    table: f.table,
    now: host.now,
    settings: f.settings,
    sender,
    register,
    templateApproved: async (name) =>
      (o.approvedTemplates ?? ["care_hello", "care_reminder"]).includes(name),
    ...(o.templates ? { templates: o.templates } : {}), // am-journey-gaps
    audience: audiencePort(f, (ids) => engine!.liveJourneys(ids)),
    conversions: conversionPort(f),
    handOff: worklistHandOff({
      db: f.db,
      table: f.table,
      now: host.now,
      lookup: async (patientId, unitKey) => ({
        crmLeadId: `LD-${patientId.slice(-5)}`,
        slmName: unitKey === NORTH ? NORTH_SLM.slmName : "nobody",
        department: "Cardiology",
        doctor: null,
      }),
      slms: async () => SLMS,
      automatic: async () => auto,
      notify,
    }),
    notify,
    lockedRecord: async (e) => {
      locked.push(e);
    },
    newId: () => `J-${String(++n).padStart(4, "0")}`,
    log: (e) => logs.push(e),
  });
  attachJourneys(f, engine);

  const s = {
    host,
    f,
    engine,
    channel,
    sender,
    register,
    notices,
    locked,
    crmCalls,
    logs,
    items,
    set(key: string, value: number | string) {
      overrides.set(key, value);
      return s;
    },
    setLeads(next: AudienceLead[]) {
      leads = next;
    },
    call(p: Principal, tool: string, args: unknown) {
      return host.callTool(p, tool, args);
    },
    /** The `journey` tool's answer (throws on a host refusal). */
    async journey(p: Principal, args: Record<string, unknown>) {
      const out = await host.callTool(p, "journey", args);
      if (!out.ok) throw new Error(JSON.stringify(out));
      return out.result as JourneyAnswer;
    },
    /** Preview through `journey`, then confirm_write. */
    async write(p: Principal, args: Record<string, unknown>, key = "k") {
      const prev = await s.journey(p, args);
      if (!prev.ok) return { preview: prev, confirmed: null };
      const out = await host.callTool(p, "confirm_write", {
        token: prev.token,
        idempotencyKey: `${key}-${args.op}-${Math.random().toString(36).slice(2, 8)}`,
      });
      if (!out.ok) throw new Error(JSON.stringify(out));
      return {
        preview: prev,
        confirmed: out.result as Record<string, unknown> & { ok: boolean },
      };
    },
    /** Draft, test, approve and launch: a live journey and its id. */
    async live(sp: JourneySpec = spec()) {
      const d = await s.journey(UH, { op: "draft", spec: sp });
      const id = String(d.journeyId);
      await s.write(UH, { op: "test", journeyId: id });
      // The test run's patients finish their own way; the journey proper starts clean.
      s.channel.sent.length = 0;
      await s.write(MARKETING, { op: "approve", journeyId: id, consent: true });
      const l = await s.write(UH, { op: "launch", journeyId: id });
      if (!l.confirmed?.ok) throw new Error(JSON.stringify(l));
      return id;
    },
    advance(hours: number) {
      host.advanceClock(hours * HOUR);
    },
    /** Sets the clock to an IST time on a day. */
    at(day: string, hhmm: string) {
      host.advanceClock(
        Date.parse(`${day}T${hhmm}:00+05:30`) - host.now().getTime(),
      );
    },
    run: () => engine!.runDue(),
    sentTo: (id: string) => channel.sent.filter((r) => r.patientId === id),
    enrolment: (journeyId: string, id: string) =>
      engine!.store.enrolment(journeyId, refOf(id)),
  };
  return s;
}
export type Setup = ReturnType<typeof setup>;

export const refOf = (id: string) => patientHash(id);

/** Every console.log line written while `fn` runs. */
export async function logsOf<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => {
    lines.push(a.map(String).join(" "));
  });
  try {
    return { result: await fn(), lines };
  } finally {
    spy.mockRestore();
  }
}
