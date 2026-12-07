import type { Runner, Table } from "../talk/cc-ai.js";
import type { MemoryEntry, MemoryStore, Profile } from "../talk/memory.js";
import type { DemoConfig } from "./config.js";
import { demoRunner } from "./data.js";
import { demoMemory } from "./memory.js";
import type { DemoTalk } from "./talk.js";
import {
  runLeakTest,
  type AccessAttempt,
  type Alias,
  type DemoTable,
  type Evidence,
  type LeakReport,
  type RealNames,
  type Volume,
} from "./leak.js";
import { DEMO_TABLES } from "./text.js";
import { demoTexts, sweepQuestions, sweepTools } from "./sweep.js";

/**
 * Evidence for the leak test from a snapshot held in memory: the tests' synthetic snapshot, or an
 * export the owner makes. The same sweeps run as against the database; only the runner differs: it
 * answers each query with the rows of the first demo table the SQL names.
 */
export type Snapshot = {
  label: string;
  tables: DemoTable[];
  /** Results of the demo user trying the real schemas (recorded by the owner's run). */
  access: AccessAttempt[];
  aliases: Alias[];
  realVolumes: Volume[];
  realOf: Record<string, string>;
  months: { from: string; to: string };
  doctor: string;
};

/** Answers SQL from the snapshot's tables (first demo table named wins). */
export function snapshotRunner(tables: DemoTable[]): Runner {
  const byName = new Map(tables.map((t) => [t.table, t]));
  return async (sql: string): Promise<Table> => {
    const hit = DEMO_TABLES.map((name) => ({
      name,
      at: sql.search(new RegExp(`\\b${name}\\b`)),
    }))
      .filter((x) => x.at >= 0 && byName.has(x.name))
      .sort((a, b) => a.at - b.at)[0];
    const t = hit ? byName.get(hit.name)! : undefined;
    return t
      ? { columns: t.columns, rows: t.rows }
      : { columns: ["n"], rows: [[0]] };
  };
}

/** A memory store in memory (the sweep's notes go nowhere). */
export function memoryInMemory(): MemoryStore {
  const items: MemoryEntry[] = [];
  const profiles = new Map<string, Profile>();
  let n = 0;
  return {
    async add(e) {
      const entry: MemoryEntry = {
        id: `m${(n += 1)}`,
        at: new Date(0).toISOString(),
        kind: e.kind,
        topic: e.topic,
        text: e.text,
        author: e.author,
        ...(e.sql ? { sql: e.sql } : {}),
        ...(e.kind === "team" ? { status: e.status ?? "pending" } : {}),
      };
      items.push(entry);
      return entry;
    },
    async list(userId) {
      return items.filter((e) => e.kind !== "personal" || e.author === userId);
    },
    async pending() {
      return items.filter((e) => e.status === "pending");
    },
    async review() {
      return null;
    },
    async remove(userId, id) {
      const i = items.findIndex((e) => e.id === id);
      if (i < 0) return "not_found";
      if (items[i]!.author !== userId) return "not_yours";
      items.splice(i, 1);
      return "deleted";
    },
    async getProfile(userId) {
      return profiles.get(userId) ?? null;
    },
    async setProfile(userId, patch) {
      const p = { ...(profiles.get(userId) ?? {}), ...patch };
      profiles.set(userId, p);
      return p;
    },
  };
}

/** Monthly OPD volume per demo unit, from the snapshot's opd_visit. */
export function demoVolumes(tables: DemoTable[]): Volume[] {
  const t = tables.find((x) => x.table === "opd_visit");
  if (!t) return [];
  const u = t.columns.indexOf("unit_key");
  const d = t.columns.indexOf("visit_date");
  const m = new Map<string, number>();
  for (const r of t.rows) {
    const k = `${String(r[u])}|${String(r[d]).slice(0, 7)}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].map(([k, volume]) => {
    const [unit, month] = k.split("|") as [string, string];
    return { unit, month, volume };
  });
}

export async function snapshotEvidence(
  snap: Snapshot,
  cfg: DemoConfig,
  talk: DemoTalk,
): Promise<Evidence> {
  const input = {
    cfg,
    talk,
    run: demoRunner(snapshotRunner(snap.tables)),
    memory: demoMemory(memoryInMemory()),
    months: snap.months,
    doctor: snap.doctor,
  };
  return {
    snapshot: snap.label,
    tables: snap.tables,
    tools: await sweepTools(input),
    questions: await sweepQuestions(input),
    access: snap.access,
    texts: demoTexts(talk),
    aliases: [
      ...snap.aliases,
      { kind: "group", alias: cfg.groupName },
      ...cfg.units.map((u) => ({ kind: "unit" as const, alias: u.label })),
    ],
    demoVolumes: demoVolumes(snap.tables),
    realVolumes: snap.realVolumes,
    realOf: snap.realOf,
  };
}

export async function leakTestSnapshot(
  snap: Snapshot,
  cfg: DemoConfig,
  talk: DemoTalk,
  names: RealNames,
): Promise<LeakReport> {
  return runLeakTest(await snapshotEvidence(snap, cfg, talk), names);
}
