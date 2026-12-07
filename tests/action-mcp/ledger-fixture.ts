/**
 * Synthetic ToolsDeps for the ledger tools (lane am-ledger-tools): memoryDb, the synthetic principals
 * as the people book (invented ids and role names only, no person data), the real Ledger and
 * SettingsService, and a fake warehouse that records the SQL it was given.
 */
import type { Principal } from "../../apps/api/src/action/contracts.js";
import { Ledger } from "../../apps/api/src/action/ledger/service.js";
import { memoryDb } from "../../apps/api/src/action/ledger/memory-db.js";
import { SettingsService } from "../../apps/api/src/action/settings/service.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import {
  peopleBook,
  type PersonRecord,
  type ToolsDeps,
} from "../../apps/api/src/action/tools/deps.js";
import type { Table } from "../../apps/api/src/talk/cc-ai.js";
import { PRINCIPALS } from "./principals.js";
import { DEFAULT_NOW } from "./host.js";

export type LedgerFixture = ToolsDeps & {
  clock: { ms: number };
  sql: string[];
  rows: unknown[][];
};

export function ledgerFixture(now = DEFAULT_NOW): LedgerFixture {
  const clock = { ms: Date.parse(now) };
  const nowFn = () => new Date(clock.ms);
  const db = memoryDb();
  const table = "config";
  const people: PersonRecord[] = Object.values(PRINCIPALS)
    .filter((p) => p.unitKeys.length)
    .map((p: Principal) => ({
      userId: p.userId,
      name: `Person ${p.userId}`,
      role: p.role,
      unitKeys: [...p.unitKeys],
      reportsTo: p.reportsTo ?? null,
      channel: "email",
    }));
  const book = peopleBook(people, "u-ceo");
  const notify = async () => ({ delivered: [], failed: [] });
  let n = 2000;
  const sql: string[] = [];
  const rows: unknown[][] = [];
  const f: LedgerFixture = {
    clock,
    sql,
    rows,
    ledger: new Ledger({
      db,
      table,
      scopeCheck: checkScope,
      notify,
      directory: book,
      now: nowFn,
      newId: () => `A-${++n}`,
    }),
    settings: new SettingsService({
      db,
      table,
      scopeCheck: checkScope,
      notify,
      processAdmins: async () => ["u-review", "u-admin"],
      now: nowFn,
    }),
    people: book,
    db,
    table,
    now: nowFn,
    dayStatus: async () => [],
    warehouse: {
      schema: "cc_ai_m",
      run: async (q: string): Promise<Table> => {
        sql.push(q);
        return {
          columns: [
            "unit",
            "payor_group",
            "payor_type",
            "headline_billed",
            "headline_admitted",
          ],
          rows,
        };
      },
    },
    unitLabel: (k) => k.replace("syn-", "Synthetic "),
    targets: async (p) =>
      p.unitKeys.map((k) => ({ kind: "unit" as const, key: k, label: k })),
  };
  return f;
}

/** A complete raise, owned by the unit head of syn-north. */
export const RAISE = {
  title: "Call back the advised patients still out",
  expectedResult: "Every advised patient still out at day 3 gets a call",
  type: "process",
  unitKey: "syn-north",
  ownerId: "u-uh-north",
  target: { kind: "unit", key: "syn-north", label: "syn-north" },
  verification: "raiser",
  dueDate: "2026-12-10",
} as const;
