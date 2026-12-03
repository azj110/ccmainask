import { randomUUID } from "node:crypto";
import { deps } from "../octa/platform/store.js";

/**
 * The connector's memory, so it gets richer with use (owner decisions 3 Dec 2026):
 * - team notes: decisions, findings and definitions anyone saves, shared with everyone at once
 *   (no approval step);
 * - personal notes: one user's own preferences and working notes;
 * - query log: every open query's question and SQL, so a question already worked out is recalled
 *   instead of solved again.
 * Kept in the platform config table beside the Ask settings. recall returns only the few most
 * relevant entries, never the whole memory, to keep each person's Claude usage low.
 */
export type MemoryKind = "team" | "personal" | "query";
export type MemoryEntry = {
  id: string;
  kind: MemoryKind;
  topic: string;
  text: string;
  author: string;
  at: string;
  sql?: string;
};
export type MemoryStore = {
  add: (
    entry: Omit<MemoryEntry, "id" | "at"> & { owner?: string },
  ) => Promise<MemoryEntry>;
  list: (userId: string) => Promise<MemoryEntry[]>;
  remove: (
    userId: string,
    id: string,
  ) => Promise<"deleted" | "not_found" | "not_yours">;
  /** Each user's profile: role, focus units, interests, answer style. */
  getProfile: (userId: string) => Promise<Profile | null>;
  setProfile: (userId: string, patch: Profile) => Promise<Profile>;
};
export type Profile = Record<string, string | string[]>;

const PK = "OCTA#MEMORY";
const skFor = (kind: MemoryKind, userId: string, at: string, id: string) =>
  kind === "team"
    ? `TEAM#${at}#${id}`
    : kind === "query"
      ? `LOG#${at}#${id}`
      : `USER#${userId}#${at}#${id}`;

const toEntry = (i: Record<string, unknown>): MemoryEntry => ({
  id: String(i.id),
  kind: i.kind as MemoryKind,
  topic: String(i.topic ?? ""),
  text: String(i.text ?? ""),
  author: String(i.author ?? ""),
  at: String(i.at ?? ""),
  ...(typeof i.sql === "string" ? { sql: i.sql } : {}),
});

export function platformMemoryStore(): MemoryStore {
  const table = () => deps.tables.config;
  const all = async (prefix: string, limit: number) =>
    (await deps.db.query(table(), PK, { prefix, limit, desc: true })).items;
  return {
    async add(e) {
      const id = randomUUID().slice(0, 8);
      const at = deps.now().toISOString();
      const entry: MemoryEntry = {
        id,
        at,
        kind: e.kind,
        topic: e.topic,
        text: e.text,
        author: e.author,
        ...(e.sql ? { sql: e.sql } : {}),
      };
      await deps.db.transact([
        {
          table: table(),
          item: { pk: PK, sk: skFor(e.kind, e.author, at, id), ...entry },
        },
      ]);
      return entry;
    },
    async list(userId) {
      const [team, mine, log] = await Promise.all([
        all("TEAM#", 500),
        all(`USER#${userId}#`, 200),
        all("LOG#", 300),
      ]);
      return [...team, ...mine, ...log].map(toEntry);
    },
    async getProfile(userId) {
      const item = await deps.db.get(table(), PK, `PROFILE#${userId}`);
      return item?.profile && typeof item.profile === "object"
        ? (item.profile as Profile)
        : null;
    },
    async setProfile(userId, patch) {
      const item = await deps.db.get(table(), PK, `PROFILE#${userId}`);
      const profile = {
        ...((item?.profile as Profile | undefined) ?? {}),
        ...patch,
      };
      await deps.db.transact([
        {
          table: table(),
          item: {
            pk: PK,
            sk: `PROFILE#${userId}`,
            profile,
            updatedAt: deps.now().toISOString(),
          },
        },
      ]);
      return profile;
    },
    async remove(userId, id) {
      const items = [
        ...(await all("TEAM#", 500)),
        ...(await all(`USER#${userId}#`, 200)),
      ];
      const hit = items.find((i) => i.id === id);
      if (!hit) return "not_found";
      if (hit.author !== userId) return "not_yours";
      await deps.db.delete(table(), PK, String(hit.sk));
      return "deleted";
    },
  };
}

const WORD = /[a-z0-9]+/g;
const STOP = new Set(
  "the a an and or of to in on for is are was what how why which with by at from this that it as be".split(
    " ",
  ),
);
const words = (s: string) =>
  new Set((s.toLowerCase().match(WORD) ?? []).filter((w) => !STOP.has(w)));

/** The few entries that best match the question: word overlap, team notes first, then newest. */
export function rank(
  entries: MemoryEntry[],
  query: string,
  topic?: string,
  limit = 5,
): MemoryEntry[] {
  const q = words(query);
  const weight: Record<MemoryKind, number> = {
    team: 1.5,
    personal: 1.2,
    query: 1,
  };
  return entries
    .filter((e) => !topic || e.topic === topic)
    .map((e) => {
      const w = words(`${e.topic} ${e.text}`);
      let hit = 0;
      for (const x of q) if (w.has(x)) hit += 1;
      return { e, score: q.size ? (hit / q.size) * weight[e.kind] : 0 };
    })
    .filter((x) => !q.size || x.score > 0)
    .sort((a, b) => b.score - a.score || b.e.at.localeCompare(a.e.at))
    .slice(0, limit)
    .map((x) => x.e);
}
