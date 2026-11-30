import { deps, queryAll, type Put } from "../../platform/store.js";
import { TRG_KEYS } from "./keys.js";
import type { RunResult, ScopeVerdict, TriggerVersion } from "./schema.js";
import { istClock } from "./limits.js";

/**
 * The firing log (PRD T7.3). One row per run by IST day, and the run's detail: its header, each
 * scope's verdict (numbers and scope names only) and each message (user, channel, status,
 * delivery id, why it was held). No message text and no template value is stored here.
 */

export type RunRow = {
  runId: string;
  at: string;
  triggerId: string;
  name: string;
  version: number;
  cause: string;
  fired: number;
  notChecked: number;
  messages: number;
  held: number;
};

export type MessageStatus =
  | "sent"
  | "refused"
  | "failed"
  | "uncertain"
  | "switched_off"
  | "held"
  | "digest"
  | "dropped"
  | "skipped";
export type MessageRow = {
  userId: string;
  name: string;
  channel: "whatsapp" | "email" | "report";
  status: MessageStatus;
  /** The scope key, or "list" for a one_list message, or "digest". */
  scopeKey: string;
  deliveryId?: string;
  heldReason?: string;
  reasonCode?: string;
  at: string;
};

export const RUN_SK = "RUN";
export const scopeSk = (scopeKey: string) => `S#${scopeKey}`;
export const messageSk = (key: string) => `M#${key}`;

const table = () => deps.tables.config;

/** The run's header and every scope verdict. Rewriting it on a retried run is harmless. */
export async function writeRunDetail(
  trigger: TriggerVersion,
  run: RunResult,
  gates: Map<string, string>,
): Promise<void> {
  const pk = TRG_KEYS.run(run.runId);
  const puts: Put[] = [
    {
      table: table(),
      item: {
        pk,
        sk: RUN_SK,
        runId: run.runId,
        triggerId: trigger.triggerId,
        version: trigger.version,
        name: trigger.name,
        at: run.at,
        cause: run.cause,
        periodLabel: run.periodLabel,
        ...(run.dataStamp ? { dataStamp: run.dataStamp } : {}),
      },
    },
  ];
  for (const v of run.verdicts)
    puts.push({
      table: table(),
      item: {
        pk,
        sk: scopeSk(v.scope.key),
        verdict: v,
        ...(gates.has(v.scope.key) ? { limit: gates.get(v.scope.key) } : {}),
      },
    });
  // DynamoDB takes at most 100 writes per transaction.
  for (let i = 0; i < puts.length; i += 100)
    await deps.db.transact(puts.slice(i, i + 100));
}

/** A message row, written once; the first outcome stands (a retried run reuses it). */
export async function readMessage(
  runId: string,
  key: string,
): Promise<MessageRow | null> {
  const item = await deps.db.get(table(), TRG_KEYS.run(runId), messageSk(key));
  return item ? (item.message as MessageRow) : null;
}
export async function writeMessage(
  runId: string,
  key: string,
  message: MessageRow,
): Promise<void> {
  await deps.db.transact([
    {
      table: table(),
      item: { pk: TRG_KEYS.run(runId), sk: messageSk(key), message },
    },
  ]);
}

export async function writeRunRow(row: RunRow): Promise<void> {
  await deps.db.transact([
    {
      table: table(),
      item: {
        pk: TRG_KEYS.runs(istClock(new Date(row.at)).day),
        sk: `${row.at}#${row.runId}`,
        ...row,
      },
    },
  ]);
}

/** Runs between two IST days (inclusive), newest first. */
export async function listRuns(filter: {
  from: string;
  to: string;
  triggerId?: string;
  verdict?: "fired" | "clear" | "not_checked";
}): Promise<RunRow[]> {
  const out: RunRow[] = [];
  for (
    let day = filter.to;
    day >= filter.from;
    day = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10)
  ) {
    const items = await queryAll(TRG_KEYS.runs(day), "");
    for (const item of items.reverse()) {
      const row: RunRow = {
        runId: String(item.runId),
        at: String(item.at),
        triggerId: String(item.triggerId),
        name: String(item.name),
        version: Number(item.version),
        cause: String(item.cause),
        fired: Number(item.fired),
        notChecked: Number(item.notChecked),
        messages: Number(item.messages),
        held: Number(item.held),
      };
      if (filter.triggerId && row.triggerId !== filter.triggerId) continue;
      if (filter.verdict === "fired" && !row.fired) continue;
      if (filter.verdict === "not_checked" && !row.notChecked) continue;
      if (filter.verdict === "clear" && row.fired) continue;
      out.push(row);
    }
  }
  return out;
}

/** A run as the engine produced it, plus who was messaged. */
export async function getRun(runId: string): Promise<{
  run: RunResult & { name: string };
  messages: (Omit<MessageRow, "at"> & { at: string })[];
  limits: Record<string, string>;
} | null> {
  const items = await queryAll(TRG_KEYS.run(runId), "");
  const head = items.find((i) => i.sk === RUN_SK);
  if (!head) return null;
  const verdicts: ScopeVerdict[] = [];
  const limits: Record<string, string> = {};
  const messages: MessageRow[] = [];
  for (const i of items) {
    if (i.sk.startsWith("S#")) {
      const v = i.verdict as ScopeVerdict;
      verdicts.push(v);
      if (typeof i.limit === "string") limits[v.scope.key] = i.limit;
    } else if (i.sk.startsWith("M#")) messages.push(i.message as MessageRow);
  }
  return {
    run: {
      runId: String(head.runId),
      triggerId: String(head.triggerId),
      version: Number(head.version),
      name: String(head.name),
      at: String(head.at),
      cause: String(head.cause),
      periodLabel: String(head.periodLabel ?? ""),
      ...(head.dataStamp ? { dataStamp: String(head.dataStamp) } : {}),
      verdicts,
    },
    messages: messages.sort((a, b) => (a.at < b.at ? -1 : 1)),
    limits,
  };
}
