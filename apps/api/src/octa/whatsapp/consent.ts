import { deps, type Item, type Put } from "../platform/store.js";
import { normalizePhone, USERS_PK, userSk } from "../platform/users.js";
import type { RecipientCheck } from "./hooks.js";
import { WA_KEYS } from "./keys.js";
import { optInPolicy } from "./opt-in-policy.js";
import type { Consent, ConsentMethod, ConsentState } from "./types.js";

/**
 * WhatsApp consent per user (PRD W3.2–W3.4). One partition per user: `CURRENT` (versioned) and an
 * `H#<at>#<version>` row for every change, so the history is never lost. Opt-out always wins: the
 * send path asks `checkRecipient`, which is ok only for an active user with a valid number who has
 * not opted out, and, only while the setting `whatsapp.require_opt_in` is on, who has opted in.
 */

/** What we keep: the shared Consent plus the day it was given (admin) and the record's version. */
export type StoredConsent = Consent & { givenOn?: string; version: number };

/** The user record's phone as 10 digits (users.ts stores Indian mobiles), or null. */
export const userPhone = (user: unknown): string | null => {
  const phone = (user as { phone?: unknown } | undefined)?.phone;
  return typeof phone === "string" ? normalizePhone(phone) : null;
};
/** Last four digits only, everywhere outside the send path. */
export const maskNumber = (phone10: string | null): string | null =>
  phone10 ? "******" + phone10.slice(-4) : null;

export async function readUser(
  userId: string,
): Promise<{ user: Record<string, unknown> } | null> {
  const item = await deps.db.get(deps.tables.config, USERS_PK, userSk(userId));
  const user = item?.user;
  return user && typeof user === "object"
    ? { user: user as Record<string, unknown> }
    : null;
}

const fromItem = (userId: string, item: Item | undefined): StoredConsent => {
  if (!item) return { userId, state: "none", at: "", by: "", version: 0 };
  const state = (["opted_in", "opted_out"] as const).includes(
    item.state as "opted_in",
  )
    ? (item.state as ConsentState)
    : "none";
  return {
    userId,
    state,
    at: String(item.at ?? ""),
    by: String(item.by ?? ""),
    ...(typeof item.method === "string"
      ? { method: item.method as ConsentMethod }
      : {}),
    ...(typeof item.note === "string" ? { note: item.note } : {}),
    ...(typeof item.givenOn === "string" ? { givenOn: item.givenOn } : {}),
    version: Number(item.version ?? 0),
  };
};

export async function readConsent(userId: string): Promise<StoredConsent> {
  return fromItem(
    userId,
    await deps.db.get(deps.tables.config, WA_KEYS.consent(userId), "CURRENT"),
  );
}

/** Newest first. */
export async function consentHistory(userId: string): Promise<StoredConsent[]> {
  const page = await deps.db.query(
    deps.tables.config,
    WA_KEYS.consent(userId),
    { prefix: "H#", desc: true, limit: 100 },
  );
  return page.items.map((i) => fromItem(userId, i));
}

export type ConsentChange = {
  userId: string;
  state: Exclude<ConsentState, "none">;
  method: ConsentMethod;
  note?: string;
  givenOn?: string;
  /** Who made the change: an admin, the user, or "whatsapp" for STOP / START. */
  by: string;
  via: "admin" | "self" | "whatsapp";
  expectedVersion: number;
};

/**
 * Writes the change, its history row and its audit row in one transaction. false = someone else
 * changed it first (stale version).
 */
export async function writeConsent(
  change: ConsentChange,
  auditWrite: (event: {
    actor: string;
    action: string;
    detail: Record<string, unknown>;
  }) => Put,
  before: ConsentState,
): Promise<StoredConsent | null> {
  const at = deps.now().toISOString();
  const version = change.expectedVersion + 1;
  const record: StoredConsent = {
    userId: change.userId,
    state: change.state,
    at,
    by: change.by,
    method: change.method,
    ...(change.note ? { note: change.note } : {}),
    ...(change.givenOn ? { givenOn: change.givenOn } : {}),
    version,
  };
  const pk = WA_KEYS.consent(change.userId);
  const ok = await deps.db.transact([
    auditWrite({
      actor: change.by,
      action: "whatsapp.consent",
      // The note stays on the consent record only: an audit row never carries free text.
      detail: {
        userId: change.userId,
        before,
        after: change.state,
        method: change.method,
        ...(change.givenOn ? { givenOn: change.givenOn } : {}),
        via: change.via,
        version,
      },
    }),
    {
      table: deps.tables.config,
      item: { pk, sk: "CURRENT", ...record },
      ifVersion: change.expectedVersion,
    },
    {
      table: deps.tables.config,
      item: {
        pk,
        sk: `H#${at}#${String(version).padStart(10, "0")}`,
        ...record,
      },
      ifNew: true,
    },
  ]);
  return ok ? record : null;
}

/** Can this user receive WhatsApp now (waHooks.recipients.check). */
export async function checkRecipient(userId: string): Promise<RecipientCheck> {
  const found = await readUser(userId);
  if (!found) return { ok: false, reasonCode: "no_user" };
  if (found.user.disabled === true)
    return { ok: false, reasonCode: "inactive" };
  const phone = userPhone(found.user);
  if (!phone) return { ok: false, reasonCode: "no_number" };
  const consent = await readConsent(userId);
  if (consent.state === "opted_out")
    return { ok: false, reasonCode: "opted_out" };
  // Owner 2026-12-07: no opt-in blocker unless the setting asks for one.
  if (consent.state !== "opted_in" && (await optInPolicy.requireOptIn()))
    return { ok: false, reasonCode: "no_consent" };
  return { ok: true, phoneE164: "+91" + phone, numberTail: phone.slice(-4) };
}

/** Every user whose phone is this number (normally one: users.ts keeps phones unique). */
async function usersByPhone(phone10: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.tables.config, USERS_PK, {
      prefix: "USER#",
      ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items)
      if (userPhone(item.user) === phone10) out.push(item.sk.slice(5));
    cursor = page.cursor;
  } while (cursor);
  return out;
}

/**
 * STOP / START from Meta's webhook (waHooks.recipients.onKeyword). Unknown numbers are ignored; a
 * repeat of the current state writes nothing, so a webhook retry is harmless.
 */
export async function onKeyword(
  phoneE164: string,
  keyword: "STOP" | "START",
  auditWrite: Parameters<typeof writeConsent>[1],
  /** When the user sent it (Meta's timestamp); a message older than the last change is stale. */
  sentAt?: string,
): Promise<void> {
  // Only an Indian mobile exactly: a foreign number whose digits look like one (+65 9123 4567 is
  // "6591234567") must not touch an Indian user's consent.
  const phone = /^\+91([6-9]\d{9})$/.exec(String(phoneE164))?.[1];
  if (!phone) return;
  const state = keyword === "STOP" ? "opted_out" : "opted_in";
  for (const userId of await usersByPhone(phone))
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await readConsent(userId);
      if (current.state === state) break;
      // A retried or replayed message never undoes what the user said after it.
      // Meta stamps whole seconds, so compare to the second of the last change.
      if (sentAt && current.at && sentAt < current.at.slice(0, 19)) break;
      // START only undoes a STOP; consent itself is given in the app or recorded by an admin.
      if (keyword === "START" && current.state !== "opted_out") break;
      const written = await writeConsent(
        {
          userId,
          state,
          method: "whatsapp",
          by: "whatsapp",
          via: "whatsapp",
          expectedVersion: current.version,
        },
        auditWrite,
        current.state,
      );
      if (written) break;
    }
}
