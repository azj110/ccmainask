/**
 * Tool-call record (lane am-scope, US-0.10). One append-only entry per connector tool call, completed
 * or refused, in the platform config table, the same way the audit log is kept
 * (octa/platform-routes.ts auditWrite: one partition per IST day, a unique time-ordered key, written
 * only if new). Phase 4 moves it to locked storage.
 *
 * Holds who, role, tool, the units the call was limited to, time, outcome, a fixed reason code and
 * duration. Never the arguments, the SQL, the result, a UHID, a name or a phone: the item is built
 * field by field from the whitelist below, so nothing else can slip in.
 */
import { randomBytes } from "node:crypto";
import {
  TOOL_OUTCOME_CODES,
  type ActionRole,
  type ToolCallRecord,
} from "./contracts.js";
import { deps, istDate, type Put } from "../octa/platform/store.js";
import { UNIT_BY_KEY } from "../octa/units.js";

/** A caller with no Command Center record has no Action MCP role (contract request: allow "none"). */
export type StoredToolCallRecord = Omit<ToolCallRecord, "role"> & {
  role: ActionRole | "none";
};

/** The contract's outcome codes (integrator 2026-12-07: one list, so role refusals keep their own code). */
export const REASONS = TOOL_OUTCOME_CODES;
export type ToolCallReason = (typeof REASONS)[number];

export const toolRecordPk = (day: string) => `ACTION#TOOLCALL#${day}`;

const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const USER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The record, rebuilt from known fields only. */
export function cleanRecord(r: StoredToolCallRecord): StoredToolCallRecord {
  return {
    at: new Date(r.at).toISOString(),
    userId: USER_ID.test(r.userId) ? r.userId : "unknown",
    role: r.role,
    tool: TOOL_NAME.test(r.tool) ? r.tool : "unknown",
    scope: [...new Set(r.scope)].filter((k) => UNIT_BY_KEY.has(k)).sort(),
    outcome: r.outcome,
    ...(r.reason && (REASONS as readonly string[]).includes(r.reason)
      ? { reason: r.reason }
      : {}),
    ms: Math.max(0, Math.round(r.ms)),
  };
}

export function toolRecordPut(r: StoredToolCallRecord): Put {
  const rec = cleanRecord(r);
  return {
    table: deps.tables.config,
    item: {
      pk: toolRecordPk(istDate(new Date(rec.at))),
      sk: `${rec.at}#${randomBytes(12).toString("hex")}`,
      ...rec,
      scope: [...rec.scope],
    },
    ifNew: true,
  };
}

/** Appends one record. Throws when it cannot be written, so the caller fails closed. */
export async function recordToolCall(r: StoredToolCallRecord): Promise<void> {
  if (!(await deps.db.transact([toolRecordPut(r)])))
    throw new Error("tool-call record collision");
}

/** One IST day's records, oldest first (for the admin and the Phase 4 export). */
export async function listToolCalls(
  day: string,
): Promise<StoredToolCallRecord[]> {
  const out: StoredToolCallRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.tables.config, toolRecordPk(day), {
      ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items) {
      const rest: Record<string, unknown> = { ...item };
      delete rest.pk;
      delete rest.sk;
      out.push(rest as unknown as StoredToolCallRecord);
    }
    cursor = page.cursor;
  } while (cursor);
  return out;
}

/** Thrown by a tool to say why it was refused; the record keeps only the code. */
export interface Classified {
  outcome: "refused" | "error";
  reason: ToolCallReason;
}

/**
 * Starts the record for one tool call. Call `setScope` once the scope check has passed, then exactly
 * one of `ok()` or `fail(error)`; a second call does nothing. Either throws when the record cannot be
 * written, so the caller fails closed.
 */
export function startRecord(
  meta: { userId: string; role: ActionRole | "none"; tool: string },
  write: (r: StoredToolCallRecord) => Promise<void> = recordToolCall,
  now: () => number = () => deps.now().getTime(),
) {
  const started = now();
  let scope: readonly string[] = [];
  let done = false;
  const finish = async (
    outcome: StoredToolCallRecord["outcome"],
    reason?: ToolCallReason,
  ) => {
    if (done) return;
    done = true;
    await write({
      at: new Date(started).toISOString(),
      ...meta,
      scope,
      outcome,
      ...(reason ? { reason } : {}),
      ms: now() - started,
    });
  };
  return {
    setScope(units: readonly string[]) {
      scope = units;
    },
    ok: () => finish("ok"),
    fail(e: unknown, classify: (e: unknown) => Classified) {
      const c = classify(e);
      return finish(c.outcome, c.reason);
    },
  };
}

/** Runs one tool call and records it, completed or refused (see startRecord). */
export async function recorded<T>(
  meta: { userId: string; role: ActionRole | "none"; tool: string },
  fn: (setScope: (units: readonly string[]) => void) => Promise<T>,
  classify: (e: unknown) => Classified,
  write: (r: StoredToolCallRecord) => Promise<void> = recordToolCall,
): Promise<T> {
  const record = startRecord(meta, write);
  let result: T;
  try {
    result = await fn(record.setScope);
  } catch (e) {
    await record.fail(e, classify);
    throw e;
  }
  await record.ok();
  return result;
}
