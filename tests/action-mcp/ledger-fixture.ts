/**
 * Synthetic ToolsDeps for the ledger tools (lane am-ledger-tools): memoryDb, the synthetic principals
 * as the people book (invented ids and role names only, no person data), the real Ledger and
 * SettingsService, and a fake warehouse that records the SQL it was given.
 *
 * am-eval-port: the clock can follow a test host's clock, and with synthetic data the unit-day status
 * is the real feed gate (`judgeUnitDay`) over the synthetic feeds.
 */
import {
  FEEDS,
  type Principal,
  type UnitDayStatus,
} from "../../apps/api/src/action/contracts.js";
import {
  DEFAULT_FEED_GATE_SETTINGS,
  judgeUnitDay,
  type FeedRow,
} from "../../apps/api/src/action/feed-gate.js";
import {
  addDays,
  feedRows,
  type SyntheticData,
} from "../../scripts/action-mcp/synthetic.js";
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
  db: ReturnType<typeof memoryDb>;
};

export interface FixtureOptions {
  /** Use this clock instead of the fixture's own (e.g. a ToolHost's `now`). */
  clock?: () => Date;
  /** Judge unit-days with the real feed gate over these synthetic feeds. */
  data?: SyntheticData;
}

/**
 * The real feed gate's judgement of one synthetic unit-day: the feed's rows against half its average on
 * the same weekday over the 4 weeks before (no floor until 4 weeks of history exist).
 */
export function syntheticDayStatus(
  data: SyntheticData,
  unitKey: string,
  day: string,
  checkedAt: string,
): UnitDayStatus {
  const now = feedRows(data, unitKey, day);
  const history = [7, 14, 21, 28].map((n) => addDays(day, -n));
  const past = history.every((d) => data.days.includes(d))
    ? history.map((d) => feedRows(data, unitKey, d))
    : null;
  const rows: FeedRow[] = FEEDS.map((feed) => ({
    unitKey,
    day,
    feed,
    rows: now[feed],
    baselineAvg: past ? past.reduce((n, r) => n + r[feed], 0) / 4 : null,
  }));
  return judgeUnitDay(
    unitKey,
    day,
    rows,
    DEFAULT_FEED_GATE_SETTINGS,
    checkedAt,
  );
}

export function ledgerFixture(
  now = DEFAULT_NOW,
  options: FixtureOptions = {},
): LedgerFixture {
  const clock = { ms: Date.parse(now) };
  const nowFn = options.clock ?? (() => new Date(clock.ms));
  const data = options.data;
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
    dayStatus: async (unitKeys, day) =>
      data && data.days.includes(day)
        ? unitKeys.map((u) =>
            syntheticDayStatus(data, u, day, nowFn().toISOString()),
          )
        : [],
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

/**
 * The audit trail as the checklist reads it, in confirm_write's auditId form: `<actionId>#<seq>` for an
 * action event, `<setting key>#<version>` for a setting version.
 */
export function ledgerAudit(f: LedgerFixture): { auditId: string }[] {
  return f.db
    .items(f.table)
    .filter((i) => i.entity === "audit")
    .map((i) => {
      const d = i.detail as {
        actionId?: string;
        seq?: number;
        key?: string;
        version?: number;
      };
      return {
        auditId: d.actionId
          ? `${d.actionId}#${d.seq}`
          : `${d.key}#${d.version}`,
      };
    });
}

/** Confirm bookkeeping: preview tokens, spent tokens and the answers kept per idempotency key. */
const BOOKKEEPING = new Set([
  "confirm_token",
  "confirm_token_used",
  "idempotent_result",
]);

/** Everything the tools persist about actions and settings, without confirm bookkeeping. */
export function ledgerPersisted(f: LedgerFixture): unknown[] {
  return f.db
    .items(f.table)
    .filter((i) => !BOOKKEEPING.has(String(i.entity)))
    .map((i) => ({ ...i }))
    .sort((a, b) => `${a.pk}|${a.sk}`.localeCompare(`${b.pk}|${b.sk}`));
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
