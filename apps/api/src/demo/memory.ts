import type { MemoryEntry, MemoryStore } from "../talk/memory.js";

/**
 * The demo's memory: the demo deployment's own store (its own settings table, suffix "demo"), which
 * starts empty, with a few invented team notes shown on top. Saved notes never leave the demo
 * deployment. The invented notes cannot be deleted or reviewed; to reset the demo, clear the demo
 * settings table's memory items (owner step after each demo).
 */
export const DEMO_SEED_NOTES: readonly MemoryEntry[] = [
  {
    id: "demo0001",
    kind: "team",
    topic: "benchmarks",
    text: "Compare a unit with its own last three months before comparing it with other units.",
    author: "demo-team",
    at: "2026-01-05T09:00:00.000Z",
    status: "approved",
  },
  {
    id: "demo0002",
    kind: "team",
    topic: "leads",
    text: "An open lead with no call in 3 days goes on the unit head's daily check.",
    author: "demo-team",
    at: "2026-01-12T09:00:00.000Z",
    status: "approved",
  },
  {
    id: "demo0003",
    kind: "team",
    topic: "slm",
    text: "Judge an SLM on converted % of advised leads, with at least 20 leads in the month.",
    author: "demo-team",
    at: "2026-01-19T09:00:00.000Z",
    status: "approved",
  },
];

export function demoMemory(
  inner: MemoryStore,
  seeds: readonly MemoryEntry[] = DEMO_SEED_NOTES,
): MemoryStore {
  const seedIds = new Set(seeds.map((s) => s.id));
  return {
    ...inner,
    async list(userId) {
      return [...seeds, ...(await inner.list(userId))];
    },
    async review(id, decision, reviewer) {
      if (seedIds.has(id)) return null;
      return inner.review(id, decision, reviewer);
    },
    async remove(userId, id) {
      if (seedIds.has(id)) return "not_yours";
      return inner.remove(userId, id);
    },
  };
}
