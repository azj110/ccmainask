/**
 * A person's own notice channel (lane am-actions-ux, PRD US-2.1): read from and written to their
 * Command Center user record (config table, octa/platform/users.ts), versioned, with an audit row.
 * Only `channel` changes here; everything else on the record is an admin's (Settings, Users).
 */
import { randomUUID } from "node:crypto";
import type { ChannelPreference } from "./contracts.js";
import type { Db } from "../octa/platform/store.js";
import { OctaUserSchema, USERS_PK, userSk } from "../octa/platform/users.js";
import type { ProfileStore } from "./tools/deps.js";
import { auditPk } from "./ledger/keys.js";
import { istDay } from "./settings/calendar.js";

export function userRecordProfiles(
  db: Db,
  table: string,
  now: () => Date = () => new Date(),
): ProfileStore {
  const read = async (userId: string) => {
    const item = await db.get(table, USERS_PK, userSk(userId));
    const u = OctaUserSchema.safeParse(item?.user);
    return item && u.success ? { item, user: u.data } : null;
  };
  return {
    async get(userId) {
      const r = await read(userId);
      return r
        ? {
            channel: r.user.channel ?? "email",
            hasPhone: !!r.user.phone,
            version: Number(r.item.version),
          }
        : null;
    },
    async setChannel(userId, channel: ChannelPreference, expectedVersion) {
      const r = await read(userId);
      if (!r || Number(r.item.version) !== expectedVersion) return false;
      const at = now().toISOString();
      return db.transact([
        {
          table,
          item: {
            ...r.item,
            user: { ...r.user, channel },
            version: expectedVersion + 1,
            updatedAt: at,
          },
          ifVersion: expectedVersion,
        },
        {
          table,
          item: {
            pk: auditPk(istDay(new Date(at))),
            sk: `${at}#${randomUUID()}`,
            entity: "audit",
            at,
            actor: userId,
            channel: "website",
            action: "profile.channel",
            detail: { userId, from: r.user.channel ?? "email", to: channel },
          },
          ifNew: true,
        },
      ]);
    },
  };
}

/** POST /preferences: the person sets their own channel. WhatsApp needs a mobile number on record. */
export async function savePreferences(
  d: { profiles?: ProfileStore },
  userId: string,
  input: { channel: ChannelPreference; expectedVersion: number },
) {
  if (!d.profiles)
    return {
      ok: false as const,
      reason: "refused" as const,
      code: "read_only",
      message: "Preferences can't be changed on this site yet. Ask support.",
    };
  const now = await d.profiles.get(userId);
  if (!now)
    return {
      ok: false as const,
      reason: "refused" as const,
      code: "no_record",
      message: "Your Command Center record was not found. Ask support.",
    };
  if (input.channel !== "email" && !now.hasPhone)
    return {
      ok: false as const,
      reason: "refused" as const,
      code: "no_phone",
      message:
        "WhatsApp needs your mobile number on your account. Ask an admin to add it, then choose WhatsApp.",
    };
  if (
    !(await d.profiles.setChannel(userId, input.channel, input.expectedVersion))
  )
    return {
      ok: false as const,
      reason: "conflict" as const,
      code: "version_conflict",
      message:
        "Your account changed since you opened this page. Reload and try again.",
    };
  return {
    ok: true as const,
    result: { channel: input.channel, version: input.expectedVersion + 1 },
    auditId: `profile#${userId}#${input.expectedVersion + 1}`,
  };
}
