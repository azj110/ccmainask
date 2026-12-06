/**
 * In-memory `Db` with the same semantics as `dynamoDb()` in octa/platform/store.ts:
 * conditions (ifNew, ifVersion, ifExists) are all-or-nothing across a transaction, and `remove`
 * deletes. For unit tests and dev runs only; never a stand-in for a live table.
 */
import type { Db, Item } from "../../octa/platform/store.js";

export function memoryDb(): Db & { items(table: string): Item[] } {
  const tables = new Map<string, Map<string, Item>>();
  const t = (name: string) => {
    let m = tables.get(name);
    if (!m) tables.set(name, (m = new Map()));
    return m;
  };
  const k = (pk: string, sk: string) => `${pk}\u0000${sk}`;
  return {
    items: (table) => [...t(table).values()].map((i) => structuredClone(i)),
    async get(table, pk, sk) {
      const v = t(table).get(k(pk, sk));
      return v && structuredClone(v);
    },
    async query(table, pk, o = {}) {
      let items = [...t(table).values()]
        .filter((i) => i.pk === pk && (!o.prefix || i.sk.startsWith(o.prefix)))
        .sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0));
      if (o.desc) items.reverse();
      if (o.cursor)
        items = items.filter((i) =>
          o.desc ? i.sk < o.cursor! : i.sk > o.cursor!,
        );
      const page = o.limit ? items.slice(0, o.limit) : items;
      return {
        items: structuredClone(page),
        ...(o.limit && items.length > o.limit
          ? { cursor: page.at(-1)!.sk }
          : {}),
      };
    },
    async transact(puts) {
      const seen = new Set<string>();
      for (const p of puts) {
        const key = `${p.table}\u0000${k(p.item.pk, p.item.sk)}`;
        // DynamoDB refuses two operations on one item in a transaction; so does this fake.
        if (seen.has(key))
          throw new Error("transaction touches the same item twice");
        seen.add(key);
        const cur = t(p.table).get(k(p.item.pk, p.item.sk));
        if ((p.ifNew || p.ifVersion === 0) && cur) return false;
        if (p.ifExists && !cur) return false;
        if (p.ifVersion && Number(cur?.version) !== p.ifVersion) return false;
      }
      for (const p of puts) {
        if (p.remove) t(p.table).delete(k(p.item.pk, p.item.sk));
        else t(p.table).set(k(p.item.pk, p.item.sk), structuredClone(p.item));
      }
      return true;
    },
    async delete(table, pk, sk) {
      t(table).delete(k(pk, sk));
    },
    async bump(table, pk, sk, n, max) {
      const cur = t(table).get(k(pk, sk));
      const c = Number(cur?.count ?? 0);
      if (c + n > max) return false;
      t(table).set(k(pk, sk), { pk, sk, count: c + n });
      return true;
    },
  };
}
