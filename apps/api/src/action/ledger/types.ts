/** Inputs, results and injected dependencies of the action ledger. */
import { z } from "zod";
import {
  ACTION_TYPES,
  VERIFICATION_KINDS,
  metricRefSchema,
  targetSchema,
  type Action,
  type ActionEvent,
  type Channel,
  type Notice,
  type Notify,
  type Principal,
  type ScopeCheck,
  type WriteResult,
  type LockedRecord, // am-audit-rules
} from "../contracts.js";
import type { Db } from "../../octa/platform/store.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const raiseInputSchema = z
  .object({
    type: z.enum(ACTION_TYPES),
    title: z.string().trim().min(3).max(200),
    expectedResult: z.string().trim().min(3).max(1000),
    ownerId: z.string().min(1).max(200),
    unitKey: z.string().min(1).max(200),
    target: targetSchema,
    metric: metricRefSchema.nullable().default(null),
    verification: z.enum(VERIFICATION_KINDS),
    dueDate: day,
    checkDate: day.nullable().default(null),
    evidence: z
      .array(
        z.object({
          label: z.string().min(1).max(200),
          value: z.string().max(200),
        }),
      )
      .max(20)
      .default([]),
  })
  .strict()
  .refine((v) => v.verification !== "data" || v.metric !== null, {
    message: "a data-verified action needs a metric",
    path: ["metric"],
  });
export type RaiseInput = z.input<typeof raiseInputSchema>;

/** Fields an edit may change (US-1.8). The previous values are kept in the event's `before`. */
export const editInputSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    expectedResult: z.string().trim().min(3).max(1000),
    ownerId: z.string().min(1).max(200),
    target: targetSchema,
    metric: metricRefSchema.nullable(),
    dueDate: day,
    checkDate: day.nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "nothing to change",
  });
export type EditInput = z.input<typeof editInputSchema>;

export const reasonSchema = z.string().trim().min(3).max(1000);
export const noteSchema = z.string().trim().min(1).max(2000);
/** A stored file's object key; never inline content. */
export const attachmentKeySchema = z
  .string()
  .min(1)
  .max(400)
  .regex(/^[A-Za-z0-9!_.*'()/-]+$/, "not an object key");

/** A person as the ledger needs them: the scope and reporting line of `Principal`. */
export type Person = Pick<Principal, "userId" | "role" | "unitKeys"> & {
  reportsTo?: string;
};

/** Lookups the ledger needs; the am-scope lane provides the real one. */
export interface Directory {
  person(userId: string): Promise<Person | null>;
  /** The Group CEO's userId, where escalations go without a manager (US-0.9, US-1.15). */
  groupCeo(): Promise<string | null>;
}

export interface LedgerDeps {
  db: Db;
  table: string;
  scopeCheck: ScopeCheck;
  notify: Notify;
  directory: Directory;
  now?: () => Date;
  newId?: () => string;
  // --- am-audit-rules --- every committed change also goes to the locked record (US-4.19)
  lockedRecord?: LockedRecord;
  // --- end am-audit-rules ---
}

/** Who acts and through which channel. A system actor is a job such as "system:detection". */
export type Actor =
  | { kind: "user"; principal: Principal; channel: Channel }
  | { kind: "system"; job: string };

export type FailReason = Extract<WriteResult<unknown>, { ok: false }>["reason"];

export type LedgerResult<T = Action> =
  | {
      ok: true;
      action: T;
      event: ActionEvent;
      warnings: string[];
      notices: Notice[];
    }
  | {
      ok: false;
      reason: FailReason;
      /** Finer reason for callers and tests, e.g. "evidence_required", "children_open". */
      code: string;
      message: string;
    };

export const fail = (
  reason: FailReason,
  code: string,
  message: string,
): Extract<LedgerResult, { ok: false }> => ({
  ok: false,
  reason,
  code,
  message,
});
