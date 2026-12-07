// Shared test ground for the WhatsApp lanes: an in-memory table, the Express app with a test
// session, and seeded users. Copied from octa-platform.test.ts so WhatsApp tests stand alone.
import express from "express";
import { expect } from "vitest";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import {
  createOctaUser,
  strongPassword,
  type OctaUser,
} from "../src/octa/platform/users.js";

export function memoryDb() {
  const tables = new Map<string, Map<string, Item>>();
  const t = (n: string) =>
    tables.get(n) ?? (tables.set(n, new Map()), tables.get(n)!);
  const k = (pk: string, sk: string) => `${pk}\u0000${sk}`;
  const db: Db = {
    async get(table, pk, sk) {
      const v = t(table).get(k(pk, sk));
      return v && structuredClone(v);
    },
    async query(table, pk, o = {}) {
      let items = [...t(table).values()]
        .filter((i) => i.pk === pk && (!o.prefix || i.sk.startsWith(o.prefix)))
        .sort((a, b) => (a.sk < b.sk ? -1 : 1));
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
      for (const p of puts) {
        const cur = t(p.table).get(k(p.item.pk, p.item.sk));
        if ((p.ifNew || p.ifVersion === 0) && cur) return false;
        if (p.ifVersion && Number(cur?.version) !== p.ifVersion) return false;
      }
      for (const p of puts)
        t(p.table).set(k(p.item.pk, p.item.sk), structuredClone(p.item));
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
  return { db, tables, items: (table: string) => [...t(table).values()] };
}

const principal = (userId: string, admin: boolean): OctaPrincipal => ({
  userId,
  displayName: userId,
  roleId: admin ? "nonclinical-admin" : "nonclinical-viewer",
  permissions: admin ? ["dashboard.read", "admin.write"] : ["dashboard.read"],
  scope: {
    authorizedUnits: [
      { orgId: "nonclinical", clusterId: "sandbox", unitId: "unit-1" },
    ],
    admin,
    patientDetail: false,
    phiExport: false,
  },
});

/** The Express app as the Lambda builds it, with `x-test-user` standing in for the session. */
export function waApp(
  admins: ReadonlySet<string>,
  opts: { guarded?: OctaContext["guarded"] } = {},
) {
  const a = express();
  const ctx: OctaContext = {
    async session(req, res) {
      const u = req.headers["x-test-user"];
      if (typeof u !== "string")
        return (void res.status(401).json({ error: "unauthenticated" }), null);
      return { principal: principal(u, admins.has(u)) };
    },
    protectedMutation: (req) =>
      req.headers["x-aster-csrf"] === "governed-mutation",
    guarded:
      opts.guarded ??
      ((h) => async (req, res, next) => {
        try {
          await h(req, res, next);
        } catch (e) {
          void e;
          if (!res.headersSent)
            res.status(503).json({ error: "service_unavailable" });
        }
      }),
  };
  mountOctaPlatform(a, ctx);
  return a;
}

/** Signed-in headers; `csrf: false` leaves the mutation header off. */
export const as = (u: string, csrf = true) => ({
  "x-test-user": u,
  ...(csrf ? { "x-aster-csrf": "governed-mutation" } : {}),
});

export async function seed(userId: string, user: OctaUser) {
  expect(
    await createOctaUser({ userId, password: strongPassword(), user }),
  ).toBe(true);
}

/** Fresh table and clock; returns the table so a test can read what was written. */
export function freshStore(now = new Date("2026-11-30T05:30:00Z")) {
  const mem = memoryDb();
  deps.db = mem.db;
  deps.now = () => now;
  return mem;
}
