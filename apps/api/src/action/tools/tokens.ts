/**
 * Preview -> confirm tokens (lane am-ledger-tools). A preview stores what will be written, bound to the
 * user, the operation, a hash of its arguments and the action's version, under the SHA-256 of a random
 * 256-bit token; only the person holding the token can confirm it, once, before it expires (setting
 * actions.confirm_token_minutes). The binding lives server-side, so a token cannot be forged or edited:
 * it is a key, not a carrier. A retry with the same idempotency key answers the first result.
 */
import { createHash, randomBytes } from "node:crypto";
import type { WriteResult } from "../contracts.js";
import type { ToolsDeps } from "./deps.js";
import { settingNumber } from "./settings-read.js";
import { TOOL_KEYS } from "./settings-defs.js";

export const tokenPk = (hash: string) => `ACTION#TOKEN#${hash}`;
export const idempotencyPk = (userId: string) => `ACTION#IDEM#${userId}`;
const BOUND = "BOUND";
const USED = "USED";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Stable JSON: keys sorted, so the same arguments always hash the same. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
export const argsHash = (operation: string, args: unknown) =>
  sha(`${operation}\u0000${stable(args)}`);

export type Binding = {
  userId: string;
  operation: string;
  args: Record<string, unknown>;
  argsHash: string;
  /** The action the write is about and the version previewed; null for a new action or a setting. */
  actionId: string | null;
  version: number | null;
  expiresAt: string;
};

export async function issueToken(
  d: ToolsDeps,
  b: Omit<Binding, "argsHash" | "expiresAt">,
): Promise<{ token: string; expiresAt: string }> {
  const minutes = await settingNumber(d, TOOL_KEYS.tokenMinutes);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    d.now().getTime() + minutes * 60_000,
  ).toISOString();
  const binding: Binding = {
    ...b,
    argsHash: argsHash(b.operation, b.args),
    expiresAt,
  };
  const ok = await d.db.transact([
    {
      table: d.table,
      item: {
        pk: tokenPk(sha(token)),
        sk: BOUND,
        entity: "confirm_token",
        ...JSON.parse(JSON.stringify(binding)),
      },
      ifNew: true,
    },
  ]);
  if (!ok) throw new Error("token collision");
  return { token, expiresAt };
}

type Refusal = Extract<WriteResult<unknown>, { ok: false }>;
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({ ok: false, reason, code, message });

/**
 * Spends a token: refused when unknown, another user's, expired, tampered with or already used.
 * Marking it used is one conditional write, so two confirms of one token never both pass.
 */
export async function redeemToken(
  d: ToolsDeps,
  userId: string,
  token: string,
): Promise<{ ok: true; binding: Binding } | Refusal> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(token))
    return refuse(
      "token_mismatch",
      "token_unknown",
      "This preview is not yours or no longer exists. Preview again.",
    );
  const pk = tokenPk(sha(token));
  const item = await d.db.get(d.table, pk, BOUND);
  if (!item || item.userId !== userId)
    return refuse(
      "token_mismatch",
      "token_unknown",
      "This preview is not yours or no longer exists. Preview again.",
    );
  const binding = item as unknown as Binding;
  if (argsHash(binding.operation, binding.args) !== binding.argsHash)
    return refuse(
      "token_mismatch",
      "token_tampered",
      "This preview does not match what was shown. Preview again.",
    );
  if (Date.parse(binding.expiresAt) < d.now().getTime())
    return refuse(
      "token_expired",
      "token_expired",
      "The preview expired. Preview again.",
    );
  const spent = await d.db.transact([
    {
      table: d.table,
      item: { pk, sk: USED, entity: "confirm_token_used", userId },
      ifNew: true,
    },
  ]);
  if (!spent)
    return refuse(
      "token_mismatch",
      "token_used",
      "This preview was already confirmed. Preview again for another change.",
    );
  return { ok: true, binding };
}

/** The stored answer to an idempotency key, if this user confirmed with it before. */
export async function recallIdempotent(
  d: ToolsDeps,
  userId: string,
  key: string,
): Promise<WriteResult<unknown> | null> {
  const item = await d.db.get(d.table, idempotencyPk(userId), key);
  return item ? (item.result as WriteResult<unknown>) : null;
}

export async function rememberIdempotent(
  d: ToolsDeps,
  userId: string,
  key: string,
  result: WriteResult<unknown>,
): Promise<void> {
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: idempotencyPk(userId),
        sk: key,
        entity: "idempotent_result",
        at: d.now().toISOString(),
        result: JSON.parse(JSON.stringify(result)),
      },
      ifNew: true,
    },
  ]);
}
