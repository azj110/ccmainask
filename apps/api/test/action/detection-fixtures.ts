/**
 * Fixtures for the am-detection job tests: the am-factory synthetic data as a CountSource and an
 * IsActionable, synthetic people, the real Ledger and SettingsService on a memory table, a fixed clock.
 * No real people, units or patients.
 */
import type {
  IsActionable,
  Notice,
  Notify,
  Principal,
  ScopeCheck,
} from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { Ledger } from "../../src/action/ledger/service.js";
import type { Person } from "../../src/action/ledger/types.js";
import { SettingsService } from "../../src/action/settings/service.js";
import type {
  CountRow,
  CountSource,
} from "../../src/action/detection/measures.js";
import { peopleFrom } from "../../src/action/detection/people.js";
import type { JobDeps } from "../../src/action/jobs/common.js";
import {
  feedRows,
  synthetic,
  type SyntheticData,
} from "../../../../scripts/action-mcp/synthetic.js";

export const TABLE = "detect-test";
export const UNITS = ["syn-north", "syn-south"] as const;

/** 10:15 IST on a day: the detection job's slot. */
export const at = (day: string) => new Date(`${day}T04:45:00.000Z`);

export const PEOPLE: Person[] = [
  { userId: "u-ceo", role: "group-ceo", unitKeys: [...UNITS] },
  {
    userId: "u-cluster",
    role: "cluster-head",
    unitKeys: [...UNITS],
    reportsTo: "u-ceo",
  },
  { userId: "u-admin", role: "prodigy-admin", unitKeys: [...UNITS] },
  {
    userId: "u-uh-north",
    role: "unit-head",
    unitKeys: ["syn-north"],
    reportsTo: "u-cluster",
  },
  {
    userId: "u-uh-south",
    role: "unit-head",
    unitKeys: ["syn-south"],
    reportsTo: "u-cluster",
  },
  {
    userId: "u-md-north",
    role: "medical-director",
    unitKeys: ["syn-north"],
    reportsTo: "u-uh-north",
  },
];

export const principal = (userId: string): Principal => {
  const p = PEOPLE.find((x) => x.userId === userId)!;
  return {
    userId: p.userId,
    role: p.role,
    unitKeys: p.unitKeys,
    ...(p.reportsTo ? { reportsTo: p.reportsTo } : {}),
    seesRealPatientIds: false,
    channel: "email",
  };
};

const scopeCheck: ScopeCheck = (p, requested) => {
  if (requested === "all") return { ok: true, unitKeys: p.unitKeys };
  return requested.every((u) => p.unitKeys.includes(u))
    ? { ok: true, unitKeys: requested }
    : { ok: false, reason: "out_of_scope", allowed: p.unitKeys };
};

/** The synthetic data as Command Center counts. Synthetic advice has no case mix: every lead counts as surgical. */
export function syntheticSource(
  data: SyntheticData = synthetic(),
): CountSource & { calls: number } {
  const src = {
    calls: 0,
    async counts(q: { unitKeys: readonly string[]; from: string; to: string }) {
      src.calls += 1;
      const rows = new Map<string, CountRow>();
      const row = (unitKey: string, department: string, doctor: string) => {
        const k = `${unitKey}|${department}|${doctor}`;
        let r = rows.get(k);
        if (!r)
          rows.set(
            k,
            (r = {
              unitKey,
              department,
              doctor,
              opdBilled: 0,
              captured: 0,
              advised: 0,
              converted: 0,
              surgicalAdvised: 0,
              surgicalConverted: 0,
              called: 0,
              followupLeads: 0,
              headlineBilled: null,
              headlineAdmitted: null,
            }),
          );
        return r;
      };
      const inq = (u: string, d: string) =>
        q.unitKeys.includes(u) && d >= q.from && d <= q.to;
      for (const v of data.opd_visit) {
        if (!inq(v.unit_key, v.visit_date)) continue;
        const r = row(v.unit_key, v.department_label, v.doctor_label);
        r.opdBilled! += 1;
        r.captured! += v.is_captured;
      }
      for (const a of data.advice) {
        if (!inq(a.unit_key, a.consult_date)) continue;
        const r = row(a.unit_key, a.department_label, a.doctor_label);
        const won = a.lead_outcome === "Converted" ? 1 : 0;
        r.advised! += 1;
        r.converted! += won;
        r.surgicalAdvised! += 1;
        r.surgicalConverted! += won;
        r.followupLeads! += 1;
        r.called! += a.first_call_date ? 1 : 0;
      }
      return [...rows.values()];
    },
  };
  return src;
}

/** Actionable when every feed has rows that unit and day (the planted missing day is not). */
export function syntheticGate(data: SyntheticData = synthetic()): IsActionable {
  return async (unitKey, day) => {
    const f = feedRows(data, unitKey, day);
    const empty = Object.entries(f)
      .filter(([, n]) => n === 0)
      .map(([k]) => k);
    return empty.length
      ? {
          actionable: false,
          reason: `${empty.join(", ")} feed has no rows`,
          kind: "incomplete",
        }
      : { actionable: true };
  };
}

export function setup(day: string, over: Partial<JobDeps> = {}) {
  const db = memoryDb();
  const sent: Notice[] = [];
  const notify: Notify = async (n) => {
    sent.push(n);
    return { delivered: ["email"], failed: [] };
  };
  const clock = { now: at(day) };
  const now = () => clock.now;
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
  const settings = new SettingsService({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    processAdmins: async () => ["u-admin"],
    now,
  });
  const logs: Record<string, unknown>[] = [];
  const source = syntheticSource();
  const d: JobDeps = {
    ledger,
    settings,
    isActionable: syntheticGate(),
    source,
    people,
    notify,
    db,
    table: TABLE,
    unitKeys: UNITS,
    now,
    log: (e) => logs.push(e),
    ...over,
  };
  return { d, db, sent, logs, clock, ledger, settings, source };
}

export const setDay = (s: { clock: { now: Date } }, day: string) => {
  s.clock.now = at(day);
};
