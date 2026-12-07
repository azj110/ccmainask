/**
 * Synthetic data for lane am-optout-audience. Patient IDs look like SYN000123 (tests/action-mcp/pii.ts
 * catches them); there is no name or phone anywhere. Units are real unit keys; nothing else is real.
 */
import { vi } from "vitest";
import type { Principal } from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import type { ToolsDeps } from "../../src/action/tools/deps.js";
import type { AudienceLead } from "../../src/action/journeys/audience.js";
import type { AudienceSource } from "../../src/action/journeys/audience-source.js";
import type { LiveJourneys } from "../../src/action/journeys/audience-tool.js";
import { OptOutRegister } from "../../src/action/journeys/optout.js";
import {
  fakePatientChannel,
  patientSender,
  type PatientChannel,
} from "../../src/action/journeys/journey-send.js";
import { StaffStore } from "../../src/action/notify/staff-store.js";
import { JOURNEY_KEYS } from "../../src/action/journeys/settings-defs.js";

export const UNIT_A = "hitech";
export const UNIT_B = "nampally";
export const TABLE = "cfg";
/** 2026-12-07 10:00 IST. */
export const NOW = "2026-12-07T04:30:00.000Z";

export const pid = (n: number) => `SYN${String(n).padStart(6, "0")}`;

/** An open advised lead consulted 10 days ago, never touched. */
export function lead(n: number, o: Partial<AudienceLead> = {}): AudienceLead {
  return {
    patientId: pid(n),
    unitKey: UNIT_A,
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

export function principal(
  role: Principal["role"],
  unitKeys: readonly string[] = [UNIT_A],
  userId = `u-${role}`,
): Principal {
  return {
    userId,
    role,
    unitKeys,
    seesRealPatientIds: false,
    channel: "email",
  };
}

/** Settings at best practice, with any overrides. */
export function settingsOf(over: Record<string, number | string> = {}) {
  return {
    async get(key: string) {
      return key in over ? { value: over[key]!, version: 1 } : null;
    },
  };
}

/** A lead source over a fixed list, honouring units and dates as the SQL does. */
export function sourceOf(leads: readonly AudienceLead[]): AudienceSource & {
  asked: { unitKeys: readonly string[]; from: string; to: string }[];
} {
  const asked: { unitKeys: readonly string[]; from: string; to: string }[] = [];
  return {
    asked,
    async leads(q) {
      asked.push(q);
      return leads.filter(
        (l) =>
          q.unitKeys.includes(l.unitKey) &&
          l.consultDate >= q.from &&
          l.consultDate <= q.to,
      );
    },
  };
}

export interface World {
  db: ReturnType<typeof memoryDb>;
  clock: { now: Date };
  now: () => Date;
  settings: ReturnType<typeof settingsOf>;
  register: OptOutRegister;
  deps: (leads: readonly AudienceLead[], live?: LiveJourneys) => ToolsDeps;
}

export function world(over: Record<string, number | string> = {}): World {
  const db = memoryDb();
  const clock = { now: new Date(NOW) };
  const now = () => clock.now;
  const settings = settingsOf(over);
  return {
    db,
    clock,
    now,
    settings,
    register: new OptOutRegister(db, TABLE, now),
    deps: (leads, live) =>
      ({
        db,
        table: TABLE,
        now,
        settings,
        journeys: {
          source: sourceOf(leads),
          ...(live ? { liveJourneys: live } : {}),
        },
      }) as unknown as ToolsDeps,
  };
}

/** A sender on the world's table with a fake OCTA channel and am-staff-wa's real shared counter. */
export function senderIn(
  w: World,
  channel: PatientChannel & { sent: unknown[] } = fakePatientChannel(),
) {
  const staff = new StaffStore(w.db, TABLE, w.now);
  const limit = async () =>
    Number((await w.settings.get(JOURNEY_KEYS.dailyLimit))?.value ?? 250);
  const staffPct = async () =>
    Number((await w.settings.get(JOURNEY_KEYS.staffSharePct))?.value ?? 30);
  const sender = patientSender({
    db: w.db,
    table: TABLE,
    now: w.now,
    settings: w.settings,
    channel,
    isOptedOut: (id) => w.register.isOptedOut(id),
    takeShared: async () =>
      staff.takeBudget(
        "other",
        await limit(),
        Math.ceil(((await limit()) * (await staffPct())) / 100),
      ),
  });
  return { sender, channel, staff };
}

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
