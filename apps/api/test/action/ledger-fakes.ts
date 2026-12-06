/** Fakes for ledger and settings tests: people, scope, notify and a clock. No real people or patients. */
import type {
  ActionRole,
  Notice,
  Notify,
  Principal,
  ScopeCheck,
} from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { Ledger } from "../../src/action/ledger/service.js";
import type {
  Directory,
  Person,
  RaiseInput,
} from "../../src/action/ledger/types.js";

export const TABLE = "action-test";

const PEOPLE: Person[] = [
  { userId: "u-ceo", role: "group-ceo", unitKeys: ["BAN", "MAL", "VIZ"] },
  {
    userId: "u-ch",
    role: "cluster-head",
    unitKeys: ["BAN", "MAL"],
    reportsTo: "u-ceo",
  },
  {
    userId: "u-uh-ban",
    role: "unit-head",
    unitKeys: ["BAN"],
    reportsTo: "u-ch",
  },
  {
    userId: "u-uh-mal",
    role: "unit-head",
    unitKeys: ["MAL"],
    reportsTo: "u-ch",
  },
  {
    userId: "u-slm-ban",
    role: "slm",
    unitKeys: ["BAN"],
    reportsTo: "u-uh-ban",
  },
  {
    userId: "u-slm-ban2",
    role: "slm",
    unitKeys: ["BAN"],
    reportsTo: "u-uh-ban",
  },
  // Outside Hyderabad: no manager on record, so escalations go to the Group CEO.
  { userId: "u-uh-viz", role: "unit-head", unitKeys: ["VIZ"] },
  { userId: "u-admin", role: "prodigy-admin", unitKeys: ["BAN", "MAL", "VIZ"] },
  { userId: "u-review", role: "review-owner", unitKeys: ["BAN", "MAL", "VIZ"] },
];

export const person = (userId: string) =>
  PEOPLE.find((p) => p.userId === userId)!;

export const principal = (userId: string): Principal => {
  const p = person(userId);
  return {
    userId: p.userId,
    role: p.role as ActionRole,
    unitKeys: p.unitKeys,
    ...(p.reportsTo ? { reportsTo: p.reportsTo } : {}),
    seesRealPatientIds: false,
    channel: "email",
  };
};

export const scopeCheck: ScopeCheck = (p, requested) => {
  if (requested === "all") return { ok: true, unitKeys: p.unitKeys };
  return requested.every((u) => p.unitKeys.includes(u))
    ? { ok: true, unitKeys: requested }
    : { ok: false, reason: "out_of_scope", allowed: p.unitKeys };
};

export function fakeNotify() {
  const sent: Notice[] = [];
  const notify: Notify = async (n) => {
    sent.push(n);
    return { delivered: ["email"], failed: [] };
  };
  return { sent, notify };
}

export function directory(opts: { ceo?: string | null } = {}): Directory {
  return {
    person: async (id) => PEOPLE.find((p) => p.userId === id) ?? null,
    groupCeo: async () => (opts.ceo === undefined ? "u-ceo" : opts.ceo),
  };
}

/** Monday 7 Dec 2026, 10:00 IST. */
export const NOW = new Date("2026-12-07T04:30:00Z");

export function setup(opts: { ceo?: string | null } = {}) {
  const db = memoryDb();
  const { sent, notify } = fakeNotify();
  let n = 0;
  const clock = { now: NOW };
  const ledger = new Ledger({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    directory: directory(opts),
    now: () => clock.now,
    newId: () => `act-${String(++n).padStart(3, "0")}`,
  });
  return { db, sent, ledger, clock };
}

export const input = (over: Partial<RaiseInput> = {}): RaiseInput => ({
  type: "performance",
  title: "Lift cardiology OP to IP",
  expectedResult: "Cardiology OP to IP back above 12% by month end",
  ownerId: "u-uh-ban",
  unitKey: "BAN",
  target: { kind: "specialty", key: "CARDIOLOGY", label: "Cardiology" },
  metric: {
    measure: "op_to_ip_pct",
    baseline: 9.5,
    target: 12,
    measured: null,
  },
  verification: "data",
  dueDate: "2026-12-31",
  checkDate: "2027-01-07",
  ...over,
});

export const raiserInput = (over: Partial<RaiseInput> = {}): RaiseInput =>
  input({
    type: "process",
    title: "Run the SLM huddle daily",
    expectedResult: "Daily huddle minutes shared for two weeks",
    metric: null,
    verification: "raiser",
    target: { kind: "unit", key: "BAN", label: "Banjara" },
    checkDate: null,
    ...over,
  });
