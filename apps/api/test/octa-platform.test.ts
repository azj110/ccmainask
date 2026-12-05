import type { Mail } from "../src/octa/platform/smtp.js";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { verifyPassword } from "@aster/auth";
import { assertNonclinicalPrincipal } from "@aster/runtime";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import {
  actionData,
  audit,
  mountOctaPlatform,
  octaProfile,
} from "../src/octa/platform-routes.js";
import {
  reportRenderer,
  handleScheduledEvent,
  isScheduledEvent,
  runScheduledWork,
} from "../src/octa/platform/scheduler.js";
import { readSheet } from "./xlsx-reader.js";
import { seedTestUsers } from "../src/octa/platform/seed-test-users.js";
import {
  dynamoDb,
  deps,
  type Db,
  type Item,
} from "../src/octa/platform/store.js";
import {
  createOctaUser,
  strongPassword,
  type OctaUser,
} from "../src/octa/platform/users.js";

function memoryDb() {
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

const defaultTransport = deps.sendMail;
let mem: ReturnType<typeof memoryDb>;
let sent: Mail[];
let clock: Date;
const principal = (userId: string, admin = false): OctaPrincipal => ({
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
const admins = new Set(["shubham", "boss"]);
function app() {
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
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch (e) {
        void e;
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(a, ctx);
  return a;
}
const as = (u: string) => ({
  "x-test-user": u,
  "x-aster-csrf": "governed-mutation",
});
async function seed(userId: string, user: OctaUser) {
  expect(
    await createOctaUser({ userId, password: strongPassword(), user }),
  ).toBe(true);
}

beforeEach(async () => {
  mem = memoryDb();
  sent = [];
  clock = new Date("2026-11-02T03:30:00Z"); // 09:00 IST Monday
  deps.db = mem.db;
  // The go-live switch is off by default (owner decision); these exercise the work behind it.
  await mem.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: "OCTA#SETTING#automaticEmails",
        sk: "CURRENT",
        version: 1,
        value: { enabled: true },
      },
      ifNew: true,
    },
  ]);
  deps.sendMail = async (m) => void sent.push(m);
  deps.now = () => clock;
  reportRenderer.render = async () => ({ html: "<p>Verified test report</p>" });
  actionData.resolve = async () => ({
    rows: [{ uhid: "1", name: "=cmd" }],
    header: ["Unit: Hitech City"],
  });
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("ceo", {
    role: "cxo",
    displayName: "CEO",
    email: "ceo@care.test",
  });
  await seed("ch", {
    role: "cluster-head",
    displayName: "CH",
    clusterKey: "andhra-pradesh",
  });
  await seed("uh", {
    role: "unit-head",
    displayName: "UH",
    unitKeys: ["hitech"],
    email: "uh@care.test",
  });
  await seed("uu", {
    role: "unit-user",
    displayName: "UU",
    unitKeys: ["hitech"],
    pages: ["pipeline", "reports"],
  });
  await seed("doc", {
    role: "doctor",
    displayName: "Dr X",
    unitKeys: ["hitech"],
    doctorName: "DR X",
  });
  await seed("slmh", {
    role: "slm-head",
    displayName: "SLM Head",
    unitKeys: ["hitech"],
    email: "slmh@care.test",
  });
});

describe("octa platform", () => {
  it.each([true, false])(
    "requires an explicit OCTA record even when legacy admin=%s",
    async (admin) => {
      expect(await octaProfile(principal("unassigned", admin))).toEqual({
        role: "none",
        unitKeys: [],
        patientDetail: false,
        exportAndEmail: false,
        admin: false,
      });
    },
  );

  it("staff edit enforces settings ticks, versions and immediate disabled denial", async () => {
    const a = app();
    const initial = await request(a)
      .get("/api/octa/users")
      .set(as("boss"))
      .expect(200);
    const target = initial.body.users.find(
      (u: { userId: string }) => u.userId === "uh",
    );
    expect(target.version).toBe(1);
    const update = {
      user: {
        role: "unit-head",
        displayName: "UH",
        unitKeys: ["hitech"],
        pages: ["compliance"],
        disabled: true,
      },
      expectedVersion: target.version,
    };
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("uh"))
      .send(update)
      .expect(403);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send(update)
      .expect(200);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send(update)
      .expect(409, { error: "version_conflict" });
    expect((await octaProfile(principal("uh"))).role).toBe("none");
    await request(a).get("/api/octa/users").set(as("uh")).expect(403);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("uh"))
      .send(update)
      .expect(403);
    const narrowed = {
      role: "admin" as const,
      displayName: "Boss",
      pages: ["compliance"],
    };
    await request(a)
      .put("/api/octa/users/boss")
      .set(as("boss"))
      .send({ user: narrowed, expectedVersion: 1 })
      .expect(200);
    await request(a).get("/api/octa/users").set(as("boss")).expect(403);
    await request(a)
      .get("/api/octa/settings/users")
      .set(as("boss"))
      .expect(403);
    await request(a)
      .get("/api/octa/settings/targets")
      .set(as("boss"))
      .expect(403);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({ ...update, expectedVersion: 2 })
      .expect(403);
    await request(a)
      .post("/api/octa/users")
      .set(as("boss"))
      .send({
        userId: "restricted",
        password: strongPassword(),
        user: update.user,
      })
      .expect(403);
  });
  it("denies raw admin settings after Settings tick revocation", async () => {
    const a = app();
    await request(a)
      .put("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .send({ value: { green: 95 }, expectedVersion: 0 })
      .expect(200);
    await request(a)
      .put("/api/octa/users/boss")
      .set(as("boss"))
      .send({
        user: { role: "admin", displayName: "Boss", pages: ["compliance"] },
        expectedVersion: 1,
      })
      .expect(200);
    for (const key of ["octaStatusBands", "targets", "clusters"] as const) {
      await request(a)
        .get(`/api/octa/settings/${key}`)
        .set(as("boss"))
        .expect(403);
      await request(a)
        .get(`/api/octa/settings/${key}/history`)
        .set(as("boss"))
        .expect(403);
      await request(a)
        .put(`/api/octa/settings/${key}`)
        .set(as("boss"))
        .send({ value: {}, expectedVersion: key === "octaStatusBands" ? 1 : 0 })
        .expect(403);
    }
    expect(
      (
        await mem.db.get(
          deps.tables.config,
          "OCTA#SETTING#octaStatusBands",
          "CURRENT",
        )
      )?.value,
    ).toEqual({ green: 95 });
    expect(
      mem
        .items(deps.tables.config)
        .filter(
          (item) =>
            item.pk.startsWith("OCTA#AUDIT#") &&
            item.action === "settings.update",
        ),
    ).toHaveLength(1);
    await request(a)
      .get("/api/octa/configuration?unitKey=hitech&page=compliance")
      .set(as("boss"))
      .expect(200);
    await request(a)
      .put("/api/octa/settings/octaConvViews")
      .set(as("boss"))
      .send({ value: ["mine"], expectedVersion: 0 })
      .expect(200);
    await request(a)
      .get("/api/octa/settings/octaConvViews/history")
      .set(as("boss"))
      .expect(200);
    await request(a)
      .get("/api/octa/settings/octaConvViews")
      .set(as("boss"))
      .expect(200);
    await request(a)
      .get("/api/octa/settings/octaConvViews")
      .set(as("uh"))
      .expect(200);
  });
  it("revoking a followup page hides it and prevents closure", async () => {
    const a = app();
    const created = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send({
        requestId: "revoke-page",
        unitKey: "hitech",
        to: ["slmh@care.test"],
        subject: "s",
        body: "b",
      })
      .expect(201);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({
        user: {
          role: "unit-head",
          displayName: "UH",
          unitKeys: ["hitech"],
          pages: [],
        },
        expectedVersion: 1,
      })
      .expect(200);
    expect(
      (await request(a).get("/api/octa/followups").set(as("uh")).expect(200))
        .body.followups,
    ).toHaveLength(0);
    await request(a)
      .post(`/api/octa/actions/followup/${created.body.id}/close`)
      .set(as("uh"))
      .expect(403);
  });

  it("reports an unconfigured email transport explicitly", async () => {
    deps.sendMail = defaultTransport;
    const response = await request(app())
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        unitKey: "hitech",
        to: ["ceo@care.test"],
        subject: "s",
        body: "b",
      })
      .expect(503);
    expect(response.body.error).toBe("email_transport_unavailable");
  });

  it("Dynamo partition reads are strongly consistent and transport is unavailable by default", async () => {
    let input: Record<string, unknown> = {};
    const db = dynamoDb({
      send: async (command: { input: Record<string, unknown> }) => {
        input = command.input;
        return { Items: [] };
      },
    } as never);
    await db.query("config", "OCTA#USERS");
    expect(input.ConsistentRead).toBe(true);
    await expect(
      defaultTransport({
        to: ["owner@care.test"],
        subject: "test",
        html: "test",
      }),
    ).rejects.toThrow(/unavailable/);
  });

  it("lists only owned in-scope followups and blocks out-of-page exports", async () => {
    const a = app();
    const result = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send({
        requestId: "request-list",
        unitKey: "hitech",
        to: ["slmh@care.test"],
        subject: "s",
        body: "b",
      })
      .expect(201);
    expect(
      (
        await request(a).get("/api/octa/followups").set(as("uh")).expect(200)
      ).body.followups.map((f: { id: string }) => f.id),
    ).toEqual([result.body.id]);
    expect(
      (await request(a).get("/api/octa/followups").set(as("ceo")).expect(200))
        .body.followups,
    ).toHaveLength(0);
  });

  it("lists scoped recipients and reads every report page", async () => {
    const a = app();
    const recipients = await request(a)
      .get("/api/octa/recipients?unitKey=hitech")
      .set(as("uh"))
      .expect(200);
    expect(
      recipients.body.recipients.map((r: { email: string }) => r.email),
    ).toEqual(expect.arrayContaining(["ceo@care.test", "slmh@care.test"]));
    await request(a)
      .get("/api/octa/recipients?unitKey=indore")
      .set(as("uh"))
      .expect(403);
    await request(a)
      .get("/api/octa/recipients?unitKey=hitech")
      .set(as("doc"))
      .expect(403);
    for (const name of ["one", "two"])
      await request(a)
        .post("/api/octa/reports")
        .set(as("uh"))
        .send({ name, unitKey: "hitech", definition: {} })
        .expect(201);
    const query = mem.db.query;
    mem.db.query = (table, pk, opts = {}) =>
      query(table, pk, { ...opts, limit: 1 });
    expect(
      (await request(a).get("/api/octa/reports").set(as("uh"))).body.reports,
    ).toHaveLength(2);
  });

  it("rejects oversized first budgets before touching Dynamo", async () => {
    let calls = 0;
    const db = dynamoDb({
      send: async () => {
        calls++;
        return {};
      },
    } as never);
    expect(await db.bump("test", "pk", "sk", 201, 200, 10)).toBe(false);
    expect(calls).toBe(0);
  });
  it("persists a failed followup without scheduling or duplicate sending", async () => {
    deps.sendMail = async () => {
      throw new Error("unavailable");
    };
    const input = {
      requestId: "request-one",
      unitKey: "hitech",
      to: ["slmh@care.test"],
      subject: "s",
      body: "b",
    };
    const first = await request(app())
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send(input)
      .expect(502);
    expect(first.body.id).toBeTruthy();
    await request(app())
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send(input)
      .expect(409);
    const items = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === "OCTA#FOLLOWUPS");
    expect(items).toHaveLength(1);
    expect(items[0]!.followup).toMatchObject({ deliveryStatus: "uncertain" });
    expect(
      await runScheduledWork(new Date(clock.getTime() + 5 * 86400000)),
    ).toMatchObject({ nudges: 0, escalations: 0 });
  });

  it("resolves a saved retry before the send budget and exposes status only in scope", async () => {
    const a = app();
    const input = {
      requestId: "same-intent-001",
      unitKey: "hitech",
      page: "pipeline",
      to: ["slmh@care.test"],
      subject: "Follow up",
      body: "Synthetic message",
    };
    const first = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send(input)
      .expect(201);
    mem.db.bump = async () => false;
    const retry = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send(input)
      .expect(409);
    expect(retry.body).toMatchObject({
      id: first.body.id,
      error: "request_already_recorded",
    });
    expect(sent).toHaveLength(1);
    await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send({ ...input, requestId: "new-intent-002" })
      .expect(429);
    const owned = await request(a)
      .get("/api/octa/followups")
      .set(as("uh"))
      .expect(200);
    expect(owned.body.followups).toMatchObject([
      { id: first.body.id, deliveryStatus: "sent" },
    ]);
    expect(
      (await request(a).get("/api/octa/followups").set(as("ceo")).expect(200))
        .body.followups,
    ).toEqual([]);
  });

  it("keeps report writes atomic with audit and gates mutations by page", async () => {
    const a = app();
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({
        user: {
          role: "unit-head",
          displayName: "UH",
          unitKeys: ["hitech"],
          pages: ["pipeline"],
        },
        expectedVersion: 1,
      })
      .expect(200);
    await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({ name: "r", unitKey: "hitech", definition: {} })
      .expect(403);
    const transact = mem.db.transact;
    mem.db.transact = async (puts) => {
      if (puts.some((p) => p.item.pk.startsWith("OCTA#AUDIT#")))
        throw new Error("down");
      return transact(puts);
    };
    await request(a)
      .post("/api/octa/reports")
      .set(as("ceo"))
      .send({ name: "r", unitKey: "hitech", definition: {} })
      .expect(503);
    expect(
      mem.items(deps.tables.config).filter((i) => i.pk === "OCTA#REPORTS"),
    ).toHaveLength(0);
  });

  it("validates setting shapes, enforces page restrictions and admin principal agreement", async () => {
    await request(app())
      .put("/api/octa/settings/targets")
      .set(as("boss"))
      .send({ value: { compliance: "not a number" }, expectedVersion: 0 })
      .expect(400);
    await request(app())
      .put("/api/octa/settings/octaDiagCfg")
      .set(as("boss"))
      .send({ value: ["invalid"], expectedVersion: 0 })
      .expect(400);
    await request(app())
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({
        user: {
          role: "unit-head",
          displayName: "UH",
          unitKeys: ["hitech"],
          pages: ["pipeline"],
        },
        expectedVersion: 1,
      })
      .expect(200);
    await request(app()).get("/api/octa/reports").set(as("uh")).expect(403);
    expect(await octaProfile(principal("boss", false))).toMatchObject({
      role: "none",
      unitKeys: [],
    });
  });

  it("fails closed on corrupt profiles and rejects loose user updates", async () => {
    await mem.db.transact([
      {
        table: deps.tables.config,
        item: { pk: "OCTA#USERS", sk: "USER#shubham", user: { role: "bogus" } },
      },
    ]);
    expect(await octaProfile(principal("shubham", true))).toMatchObject({
      role: "none",
      admin: false,
    });
    await request(app())
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({
        user: { role: "unit-head", displayName: "UH", unitKeys: ["hitech"] },
        expectedVersion: 1,
        extra: true,
      })
      .expect(400);
  });
  it("rolls settings back when audit transaction fails", async () => {
    const transact = mem.db.transact;
    mem.db.transact = async (puts) => {
      if (puts.some((p) => p.item.pk.startsWith("OCTA#AUDIT#")))
        throw new Error("audit down");
      return transact(puts);
    };
    await request(app())
      .put("/api/octa/settings/targets")
      .set(as("boss"))
      .send({ value: { compliance: 95 }, expectedVersion: 0 })
      .expect(503);
    expect(
      await mem.db.get(deps.tables.config, "OCTA#SETTING#targets", "CURRENT"),
    ).toBeUndefined();
  });

  it("blocks foreign recipients, raw rows and revoked owner report access", async () => {
    const a = app();
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        unitKey: "hitech",
        to: ["external@example.org"],
        subject: "s",
        body: "b",
      })
      .expect(403);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        unitKey: "hitech",
        to: ["ceo@care.test"],
        subject: "s",
        body: "b",
        rows: [{ uhid: "forged" }],
      })
      .expect(400);
    expect(sent).toHaveLength(0);
    const report = await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({ name: "r", unitKey: "hitech", definition: {} })
      .expect(201);
    await request(a)
      .put("/api/octa/users/uh")
      .set(as("boss"))
      .send({
        user: { role: "unit-head", displayName: "UH", unitKeys: ["indore"] },
        expectedVersion: 1,
      })
      .expect(200);
    expect(
      (await request(a).get("/api/octa/reports").set(as("uh"))).body.reports,
    ).toHaveLength(0);
    expect(report.body.report.id).toBeTruthy();
  });

  it("rejects unscoped email and doctor reports", async () => {
    await request(app())
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({ to: ["ceo@care.test"], subject: "s", body: "b" })
      .expect(400);
    await request(app()).get("/api/octa/reports").set(as("doc")).expect(403);
  });

  it("role -> capability matrix", async () => {
    const p = (u: string, admin = false) => octaProfile(principal(u, admin));
    expect(await p("boss", true)).toMatchObject({
      role: "admin",
      admin: true,
      unitKeys: expect.arrayContaining(["hitech", "indore"]),
    });
    expect((await p("boss", true)).unitKeys).toHaveLength(11);
    expect(await p("stranger")).toMatchObject({
      role: "none",
      unitKeys: [],
      exportAndEmail: false,
    });
    expect((await p("ceo")).unitKeys).toHaveLength(11);
    expect(await p("ceo")).toMatchObject({
      admin: false,
      exportAndEmail: true,
      patientDetail: true,
    });
    // Saved as Andhra Pradesh, read as Outside Hyderabad (two clusters, 2026-12-05).
    expect((await p("ch")).unitKeys.sort()).toEqual([
      "bhubaneswar",
      "indore",
      "raipur",
      "vizag-healthcity",
      "vizag-ramnagar",
    ]);
    expect(await p("uh")).toMatchObject({
      unitKeys: ["hitech"],
      exportAndEmail: true,
      admin: false,
    });
    expect(await p("doc")).toMatchObject({
      role: "doctor",
      unitKeys: ["hitech"],
      exportAndEmail: false,
      doctorName: "DR X",
    });
    expect((await p("boss", true)).admin).toBe(true);
    // cluster reassignment setting moves units
    await request(app())
      .put("/api/octa/settings/clusters")
      .set(as("boss"))
      .send({ value: { hitech: "andhra-pradesh" }, expectedVersion: 0 })
      .expect(200);
    expect((await p("ch")).unitKeys).toContain("hitech");

    const me = await request(app())
      .get("/api/octa/me")
      .set(as("uu"))
      .expect(200);
    expect(me.body).toMatchObject({
      displayName: "UU",
      pages: ["pipeline", "reports"],
      landing: "pipeline",
      tabRow: true,
      units: [{ key: "hitech", cluster: "outside-hyderabad" }],
    });
    const ceo = await request(app())
      .get("/api/octa/me")
      .set(as("ceo"))
      .expect(200);
    expect(ceo.body).toMatchObject({
      landing: "command-center",
      tabRow: true,
    });
    expect(ceo.body.clusters).toHaveLength(2);
    // An Admin opens on the Command Center too, not on Settings (review 2026-11-25).
    const boss = await request(app())
      .get("/api/octa/me")
      .set(as("boss"))
      .expect(200);
    expect(boss.body.landing).toBe("command-center");
    expect(boss.body.pages).toContain("settings");
  });

  it("403s, 401s and csrf", async () => {
    const a = app();
    await request(a).get("/api/octa/me").expect(401);
    await request(a).get("/api/octa/audit").set(as("ceo")).expect(403);
    await request(a).get("/api/octa/users").set(as("uh")).expect(403);
    await request(a).get("/api/octa/settings/users").set(as("uh")).expect(403);
    await request(a)
      .put("/api/octa/settings/targets")
      .set(as("ceo"))
      .send({ value: {}, expectedVersion: 0 })
      .expect(403);
    await request(a)
      .put("/api/octa/settings/targets")
      .set({ "x-test-user": "boss" })
      .send({ value: {}, expectedVersion: 0 })
      .expect(403);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("doc"))
      .send({ to: ["a@b.co"], subject: "s", body: "b" })
      .expect(403);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("stranger"))
      .send({ to: ["a@b.co"], subject: "s", body: "b" })
      .expect(403);
    await request(a)
      .post("/api/octa/users")
      .set(as("ceo"))
      .send({})
      .expect(403);
    await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({ name: "r", unitKey: "indore", definition: {} })
      .expect(403);
    await request(a)
      .put("/api/octa/settings/nope")
      .set(as("boss"))
      .send({})
      .expect(404);
    await request(a)
      .put("/api/octa/settings/targets")
      .set(as("boss"))
      .set("content-type", "application/json")
      .send("{bad")
      .expect(400);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({ to: ["a@b.co"], subject: "s", body: "b", extra: 1 })
      .expect(400);
  });

  it("settings versioning, history, audit and per-user views", async () => {
    const a = app();
    const r1 = await request(a)
      .put("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .send({ value: { green: 95 }, expectedVersion: 0 })
      .expect(200);
    expect(r1.body.version).toBe(1);
    await request(a)
      .put("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .send({ value: { green: 90 }, expectedVersion: 0 })
      .expect(409);
    await request(a)
      .put("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .send({ value: { green: 90 }, expectedVersion: 1 })
      .expect(200);
    const got = await request(a)
      .get("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .expect(200);
    expect(got.body).toMatchObject({
      version: 2,
      value: { green: 90 },
      updatedBy: "boss",
    });
    const hist = await request(a)
      .get("/api/octa/settings/octaStatusBands/history")
      .set(as("boss"))
      .expect(200);
    expect(
      hist.body.versions.map((v: { version: number }) => v.version),
    ).toEqual([2, 1]);
    // per-user saved views: non-admin may write, isolated per user
    await request(a)
      .put("/api/octa/settings/octaConvViews")
      .set(as("uh"))
      .send({ value: ["v1"], expectedVersion: 0 })
      .expect(200);
    expect(
      (await request(a).get("/api/octa/settings/octaConvViews").set(as("uu")))
        .body.value,
    ).toBeNull();
    expect(
      (await request(a).get("/api/octa/settings/octaConvViews").set(as("uh")))
        .body.value,
    ).toEqual(["v1"]);
    const log = await request(a)
      .get("/api/octa/audit?limit=2")
      .set(as("boss"))
      .expect(200);
    expect(log.body.date).toBe("2026-11-02");
    expect(log.body.events).toHaveLength(2);
    expect(log.body.nextCursor).toBeTruthy();
    const more = await request(a)
      .get(`/api/octa/audit?cursor=${encodeURIComponent(log.body.nextCursor)}`)
      .set(as("boss"))
      .expect(200);
    expect(
      more.body.events.some(
        (e: { action: string }) => e.action === "user.create",
      ),
    ).toBe(false); // seed bypasses routes
    expect(
      more.body.events.every(
        (e: { action: string }) => e.action === "settings.update",
      ),
    ).toBe(true);
  });

  it("target change emails Group CEO automatically", async () => {
    const a = app();
    await request(a)
      .put("/api/octa/settings/targets")
      .set(as("boss"))
      .send({ value: { compliance: 95, advised: 9 }, expectedVersion: 0 })
      .expect(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: ["ceo@care.test"],
      subject: "CarePro target change notice",
    });
    expect(sent[0]!.html).toContain("compliance");
    await request(a)
      .put("/api/octa/settings/targets")
      .set(as("boss"))
      .send({ value: { compliance: 95, advised: 10 }, expectedVersion: 1 })
      .expect(200);
    expect(sent[1]!.html).toContain("advised");
    expect(sent[1]!.html).not.toContain("compliance");
    await request(a)
      .put("/api/octa/settings/octaStatusBands")
      .set(as("boss"))
      .send({ value: {}, expectedVersion: 0 })
      .expect(200);
    expect(sent).toHaveLength(2);
  });

  it("user creation writes auth item shapes the runtime accepts", async () => {
    const a = app();
    const password = strongPassword(); // Generated only for this in-memory test.
    const res = await request(a)
      .post("/api/octa/users")
      .set(as("boss"))
      .send({
        userId: "new.user",
        password,
        user: { role: "unit-head", displayName: "New", unitKeys: ["indore"] },
      })
      .expect(201);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
    await request(a)
      .post("/api/octa/users")
      .set(as("boss"))
      .send({
        userId: "new.user",
        password,
        user: { role: "unit-head", displayName: "New", unitKeys: ["indore"] },
      })
      .expect(409);
    await request(a)
      .post("/api/octa/users")
      .set(as("boss"))
      .send({
        userId: "x",
        password,
        user: { role: "unit-head", displayName: "New" },
      })
      .expect(400);
    const auth = mem.items(deps.tables.auth);
    const cred = auth.find((i) => i.pk === "USER#USERNAME#new.user")!;
    expect(cred.sk).toBe("CREDENTIAL");
    expect(await verifyPassword(password, cred.passwordHash as string)).toBe(
      true,
    );
    const prin = auth.find((i) => i.pk === "USER#ID#new.user")!;
    expect(prin.sk).toBe("PRINCIPAL");
    expect(assertNonclinicalPrincipal(prin.principal).roleId).toBe(
      "nonclinical-viewer",
    );
    expect(
      assertNonclinicalPrincipal(
        auth.find((i) => i.pk === "USER#ID#boss")!.principal,
      ).roleId,
    ).toBe("nonclinical-admin");
    const upd = await request(a)
      .put("/api/octa/users/new.user")
      .set(as("boss"))
      .send({
        user: { role: "unit-user", displayName: "New", unitKeys: ["raipur"] },
        expectedVersion: 1,
      })
      .expect(200);
    expect(upd.body.version).toBe(2);
    expect((await octaProfile(principal("new.user"))).unitKeys).toEqual([
      "raipur",
    ]);
    await request(a)
      .put("/api/octa/users/new.user")
      .set(as("boss"))
      .send({ user: { role: "admin", displayName: "New" }, expectedVersion: 2 })
      .expect(400);
  });

  it.each([11, 1025])(
    "rejects a %i-character password without writing a user",
    async (length) => {
      await request(app())
        .post("/api/octa/users")
        .set(as("boss"))
        .send({
          userId: "invalid-password",
          password: strongPassword().repeat(43).slice(0, length),
          user: { role: "unit-head", displayName: "New", unitKeys: ["indore"] },
        })
        .expect(400);
      expect(
        mem
          .items(deps.tables.auth)
          .some((item) => item.pk.includes("invalid-password")),
      ).toBe(false);
    },
  );

  it("seed script creates the 5 personas once", async () => {
    mem = memoryDb();
    deps.db = mem.db;
    const delivered: { userId: string; password: string }[] = [];
    const out = await seedTestUsers(undefined, async (c) => {
      delivered.push(c);
    });
    expect(out.map((o) => o.status)).toEqual([
      "created",
      "created",
      "created",
      "created",
      "created",
    ]);
    expect(delivered.every((o) => o.password.length >= 24)).toBe(true);
    expect(
      (await octaProfile(principal("test-cluster"))).unitKeys,
    ).toHaveLength(6);
    expect(
      (
        await seedTestUsers(undefined, async () => {
          throw new Error("duplicate");
        })
      ).every((o) => o.status === "exists"),
    ).toBe(true);
  });

  it("personalised multi-send, attachment, rate limit, audit", async () => {
    const a = app();
    const res = await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        messages: [
          {
            unitKey: "hitech",
            to: ["ceo@care.test"],
            subject: "Yours",
            body: "<p>A</p>",
            selection: { kind: "pipeline", filters: {} },
            filename: "slm-a",
          },
          {
            unitKey: "hitech",
            to: ["uh@care.test"],
            cc: ["slmh@care.test"],
            subject: "Yours",
            body: "<p>B</p>",
          },
        ],
      })
      .expect(200);
    expect(res.body.results).toHaveLength(2);
    expect(sent.map((m) => m.to)).toEqual([
      ["ceo@care.test"],
      ["uh@care.test"],
    ]);
    const att = sent[0]!.attachments![0]!;
    expect(att.filename).toBe("slm-a.xlsx");
    expect(readSheet(att.content as Buffer).rows).toEqual([
      ["Unit: Hitech City"],
      [],
      ["uhid", "name"],
      ["1", "'=cmd"],
    ]);
    expect(
      mem.items(deps.tables.config).filter((i) => i.action === "email.send"),
    ).toHaveLength(2);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        messages: Array.from({ length: 50 }, () => ({
          unitKey: "hitech",
          to: ["ceo@care.test"],
          subject: "s",
          body: "b",
        })),
      })
      .expect(200);
    for (let i = 0; i < 2; i++)
      await request(a)
        .post("/api/octa/actions/email")
        .set(as("uh"))
        .send({
          messages: Array.from({ length: 50 }, () => ({
            unitKey: "hitech",
            to: ["ceo@care.test"],
            subject: "s",
            body: "b",
          })),
        })
        .expect(200);
    await request(a)
      .post("/api/octa/actions/email")
      .set(as("uh"))
      .send({
        messages: Array.from({ length: 49 }, () => ({
          unitKey: "hitech",
          to: ["ceo@care.test"],
          subject: "s",
          body: "b",
        })),
      })
      .expect(429);
    deps.sendMail = async () => {
      throw new Error("down");
    };
    clock = new Date(clock.getTime() + 3_600_000);
    expect(
      (
        await request(a)
          .post("/api/octa/actions/email")
          .set(as("uh"))
          .send({
            unitKey: "hitech",
            to: ["ceo@care.test"],
            subject: "s",
            body: "b",
          })
      ).status,
    ).toBe(502);
  });

  it("has no client-reported export audit route; audit stays append-only", async () => {
    await request(app())
      .post("/api/octa/actions/export-audit")
      .set(as("uh"))
      .send({
        kind: "excel",
        filename: "hitech-pipeline.xlsx",
        page: "pipeline",
        unitKey: "hitech",
        filters: { period: "mtd" },
        rowCount: 12,
      })
      .expect(404);
    await audit({ actor: "x", action: "a", detail: {} });
    await audit({ actor: "x", action: "a", detail: {} });
    await audit({ actor: "x", action: "a", detail: {} });
    const rows = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === "OCTA#AUDIT#2026-11-02");
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.sk)).size).toBe(3);
  });

  it("follow-up: 2-day nudge to requester, 4-day SLM Head copied, idempotent", async () => {
    const a = app();
    await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uu"))
      .send({
        requestId: "request-first",
        to: ["slmh@care.test"],
        subject: "Call UHID 1",
        body: "b",
        unitKey: "hitech",
      })
      .expect(400); // uu has no email
    const { body } = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send({
        requestId: "request-first",
        to: ["slmh@care.test"],
        subject: "Call UHID 1",
        body: "b",
        unitKey: "hitech",
      })
      .expect(201);
    expect(sent).toHaveLength(1);
    const at = (days: number) =>
      new Date(clock.getTime() + days * 86_400_000 + 60_000);
    expect(await runScheduledWork(at(1))).toMatchObject({
      nudges: 0,
      escalations: 0,
    });
    expect(await runScheduledWork(at(2))).toMatchObject({ nudges: 1 });
    expect(sent[1]).toMatchObject({
      to: ["uh@care.test"],
      subject: "Reminder (2 days): follow-up pending for Hitech City",
    });
    expect(await runScheduledWork(at(3))).toMatchObject({
      nudges: 0,
      escalations: 0,
    });
    expect(await runScheduledWork(at(4))).toMatchObject({ escalations: 1 });
    expect(sent[2]).toMatchObject({
      to: ["uh@care.test"],
      cc: ["slmh@care.test"],
    });
    expect(await runScheduledWork(at(5))).toMatchObject({
      nudges: 0,
      escalations: 0,
    });
    // closed follow-ups are ignored
    const second = await request(a)
      .post("/api/octa/actions/followup")
      .set(as("uh"))
      .send({
        requestId: "request-second",
        to: ["slmh@care.test"],
        subject: "Call 2",
        body: "b",
        unitKey: "hitech",
      })
      .expect(201);
    await request(a)
      .post(`/api/octa/actions/followup/${second.body.id}/close`)
      .set(as("ceo"))
      .expect(403);
    await request(a)
      .post(`/api/octa/actions/followup/${second.body.id}/close`)
      .set(as("uh"))
      .expect(204);
    expect(await runScheduledWork(at(3))).toMatchObject({ nudges: 0 });
    expect(body.id).toBeTruthy();
  });

  it("refuses a schedule on a definition it could not run, but stores unscheduled ones", async () => {
    const a = app();
    const schedule = {
      cadence: "daily",
      hour: 8,
      recipients: ["uh@care.test"],
    };
    for (const definition of [{}, { dataset: "nope" }, { cols: ["a"] }]) {
      const r = await request(a)
        .post("/api/octa/reports")
        .set(as("uh"))
        .send({ name: "r", unitKey: "hitech", definition, schedule })
        .expect(400);
      expect(r.body.error).toBe("invalid_report_definition");
    }
    await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({ name: "r", unitKey: "hitech", definition: { cols: ["a"] } })
      .expect(201);
  });

  it("saved reports CRUD + daily/weekly due logic", async () => {
    const a = app();
    const daily = await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({
        name: "Daily",
        unitKey: "hitech",
        shared: true,
        definition: { dataset: "pipeline" },
        schedule: { cadence: "daily", hour: 8, recipients: ["uh@care.test"] },
      })
      .expect(201);
    await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({
        name: "Weekly",
        unitKey: "hitech",
        definition: { dataset: "pipeline" },
        schedule: {
          cadence: "weekly",
          weekday: 3,
          hour: 8,
          recipients: ["uh@care.test"],
        },
      })
      .expect(201);
    await request(a)
      .post("/api/octa/reports")
      .set(as("uh"))
      .send({
        name: "Bad",
        unitKey: "hitech",
        definition: { dataset: "pipeline" },
        schedule: { cadence: "weekly", recipients: ["uh@care.test"] },
      })
      .expect(400);
    await request(a)
      .post("/api/octa/reports")
      .set(as("doc"))
      .send({
        name: "D",
        unitKey: "hitech",
        definition: { dataset: "pipeline" },
        schedule: { cadence: "daily", recipients: ["d@care.test"] },
      })
      .expect(403);
    expect(
      (
        await request(a).get("/api/octa/reports").set(as("uu"))
      ).body.reports.map((r: { name: string }) => r.name),
    ).toEqual(["Daily"]);
    expect(
      (await request(a).get("/api/octa/reports").set(as("ceo"))).body.reports,
    ).toHaveLength(1);
    await request(a)
      .delete(`/api/octa/reports/${daily.body.report.id}`)
      .set(as("uu"))
      .expect(403);

    expect(
      await runScheduledWork(new Date("2026-11-02T02:00:00Z")),
    ).toMatchObject({ reports: 0 }); // 07:30 IST
    expect(
      await runScheduledWork(new Date("2026-11-02T03:00:00Z")),
    ).toMatchObject({ reports: 1 }); // 08:30 IST Mon
    expect(
      await runScheduledWork(new Date("2026-11-02T10:00:00Z")),
    ).toMatchObject({ reports: 0 }); // same IST day
    expect(
      await runScheduledWork(new Date("2026-11-04T03:00:00Z")),
    ).toMatchObject({ reports: 2 }); // Wed: daily + weekly
    expect(sent.at(-1)!.subject).toMatch(/^CarePro report: /);
    await request(a)
      .delete(`/api/octa/reports/${daily.body.report.id}`)
      .set(as("uh"))
      .expect(204);
    expect(
      await runScheduledWork(new Date("2026-11-05T03:00:00Z")),
    ).toMatchObject({ reports: 0 });

    expect(
      isScheduledEvent({
        source: "aws.events",
        "detail-type": "Scheduled Event",
      }),
    ).toBe(true);
    expect(isScheduledEvent({ httpMethod: "GET" })).toBe(false);
    expect(
      await handleScheduledEvent({
        source: "aws.events",
        "detail-type": "Scheduled Event",
        time: "2026-11-11T03:00:00Z",
      }),
    ).toMatchObject({ reports: 1 });
  });
});

describe("Settings alert Test button", () => {
  const closedWeek = "2026-11-01";
  const addDays = (date: string, days: number) =>
    new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  const weekly = (value: (i: number) => number) =>
    Array.from({ length: 13 }, (_, i) => ({
      table: deps.tables.config,
      item: {
        pk: "OCTA#ALERTS",
        sk: `WEEK#${addDays(closedWeek, -7 * i)}`,
        readFor: closedWeek,
        figures: {
          hitech: {
            U4: {
              week: addDays(closedWeek, -7 * i),
              value: value(i),
              status: "available",
              denominator: 500,
            },
          },
        },
      },
    }));
  const approveTarget = async () => {
    const at = "2026-03-01T00:00:00.000Z";
    await mem.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: "OCTA#SETTING#targets",
          sk: "CURRENT",
          version: 1,
          value: { COMPLIANCE_TARGET: 0.95 },
          updatedBy: "boss",
          updatedAt: at,
          approval: { state: "approved", version: 1, actor: "boss", at },
        },
      },
    ]);
  };
  it("is Admin only and takes only a real rule", async () => {
    const path = "/api/octa/alerts/preview";
    await request(app())
      .get(path + "?rule=compliance")
      .expect(401);
    await request(app())
      .get(path + "?rule=compliance")
      .set(as("uh"))
      .expect(403);
    await request(app())
      .get(path + "?rule=stale")
      .set(as("boss"))
      .expect(400);
    await request(app()).get(path).set(as("boss")).expect(400);
  });
  it("tells what the rule finds from the stored weeks, and sends and stores no verdict", async () => {
    await approveTarget();
    await mem.db.transact(weekly((i) => (i === 0 ? 50 : 80 + (i % 2))));
    const before = mem.items(deps.tables.config).length;
    const r = await request(app())
      .get("/api/octa/alerts/preview?rule=compliance")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toMatchObject({
      rule: "compliance",
      week: closedWeek,
      weeks: { held: 13, needed: 13 },
    });
    const hitech = r.body.units.find(
      (u: { unitKey: string }) => u.unitKey === "hitech",
    );
    expect(hitech.outcome).toBe("unusual");
    expect(hitech.label).toBe("Hitech City");
    expect(hitech.line).toContain("fell");
    // COPC conversion belongs to Banjara, as in the scheduled run.
    expect(
      r.body.units.map((u: { unitKey: string }) => u.unitKey),
    ).not.toContain("copc");
    expect(sent).toEqual([]);
    const after = mem.items(deps.tables.config);
    expect(after.filter((i) => i.sk.startsWith("EVAL#"))).toEqual([]);
    expect(after.filter((i) => i.sk.startsWith("ALERT#"))).toEqual([]);
    const audits = after.filter((i) => i.action === "octa.alerts.preview");
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]!.detail)).toBe('{"rule":"compliance"}');
    expect(after.length).toBe(before + 1);
  });
  it("says a unit with no approved target is not checked", async () => {
    await mem.db.transact(weekly(() => 80));
    const r = await request(app())
      .get("/api/octa/alerts/preview?rule=compliance")
      .set(as("boss"))
      .expect(200);
    for (const u of r.body.units)
      expect(u).toMatchObject({ outcome: "not-compared", reason: "no-target" });
  });
});

describe("Sharing a saved Conversion view with its unit (D-41)", () => {
  const path = "/api/octa/shared-conv-views";
  const view = { unitKey: "hitech", name: "Cardiology view", hidden: ["c3"] };
  it("a teammate reads it; another unit does not; only its owner or an Admin changes it", async () => {
    await seed("uh2", {
      role: "unit-head",
      displayName: "UH2",
      unitKeys: ["hitech"],
    } as never);
    await seed("other", {
      role: "unit-head",
      displayName: "Other",
      unitKeys: ["nampally"],
    } as never);
    await request(app()).put(path).set(as("uh2")).send(view).expect(204);
    const read = await request(app())
      .get(`${path}?unitKey=hitech`)
      .set(as("boss"))
      .expect(200);
    expect(read.body.views).toEqual([
      { name: view.name, hidden: view.hidden, by: "uh2", mine: false },
    ]);
    await request(app())
      .get(`${path}?unitKey=hitech`)
      .set(as("other"))
      .expect(403);
    await request(app()).put(path).set(as("other")).send(view).expect(403);
    await request(app())
      .put(path)
      .set({ "x-test-user": "uh2" })
      .send(view)
      .expect(403);
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.action === "conversion_view.share"),
    ).toHaveLength(1);
    await request(app())
      .delete(`${path}?unitKey=hitech&name=${encodeURIComponent(view.name)}`)
      .set(as("boss"))
      .expect(204);
    const after = await request(app())
      .get(`${path}?unitKey=hitech`)
      .set(as("uh2"))
      .expect(200);
    expect(after.body.views).toEqual([]);
  });
});

describe("A user's own saved Conversion department views", () => {
  const path = "/api/octa/my-views";
  it("saves, lists only the user's own, and deletes", async () => {
    await seed("uh2", {
      role: "unit-head",
      displayName: "UH2",
      unitKeys: ["hitech"],
    } as never);
    await seed("uh3", {
      role: "unit-head",
      displayName: "UH3",
      unitKeys: ["hitech"],
    } as never);
    const view = {
      page: "conversion",
      name: "Without the eleven",
      departments: ["Cardiology", "Neurology", "Cardiology"],
    };
    await request(app()).put(path).set(as("uh2")).send(view).expect(204);
    await request(app())
      .put(path)
      .set(as("uh2"))
      .send({ ...view, name: "Alpha", departments: ["Urology"] })
      .expect(204);
    const mine = await request(app())
      .get(`${path}?page=conversion`)
      .set(as("uh2"))
      .expect(200);
    // Sorted by name, duplicates dropped.
    expect(mine.body.views).toEqual([
      { name: "Alpha", departments: ["Urology"] },
      { name: view.name, departments: ["Cardiology", "Neurology"] },
    ]);
    // Another user of the same unit never sees them.
    const other = await request(app())
      .get(`${path}?page=conversion`)
      .set(as("uh3"))
      .expect(200);
    expect(other.body.views).toEqual([]);
    // A filter view (review 2026-11-25) sits apart from the department views of the same name.
    const filters = { payor: "CTI", specialty: "CONGO", base: "adv" };
    await request(app())
      .put(path)
      .set(as("uh2"))
      .send({ page: "compliance", kind: "filters", name: "Alpha", filters })
      .expect(204);
    const kept = await request(app())
      .get(`${path}?page=compliance&kind=filters`)
      .set(as("uh2"))
      .expect(200);
    expect(kept.body.views).toEqual([{ name: "Alpha", filters }]);
    await request(app())
      .get(`${path}?page=compliance`)
      .set(as("uh2"))
      .expect(200)
      .then((r) => expect(r.body.views).toEqual([]));
    for (const bad of [
      { ...filters, specialty: "Everything" },
      { ...filters, from: "2026-11-01" },
    ])
      await request(app())
        .put(path)
        .set(as("uh2"))
        .send({
          page: "compliance",
          kind: "filters",
          name: "Bad",
          filters: bad,
        })
        .expect(400);
    await request(app())
      .delete(`${path}?page=compliance&kind=filters&name=Alpha`)
      .set(as("uh2"))
      .expect(204);
    // A page with no filters has no views, and a department view needs a department.
    await request(app())
      .get(`${path}?page=settings`)
      .set(as("uh2"))
      .expect(400);
    await request(app())
      .put(path)
      .set(as("uh2"))
      .send({ ...view, departments: [] })
      .expect(400);
    // A mutation needs the CSRF header.
    await request(app())
      .put(path)
      .set({ "x-test-user": "uh2" })
      .send(view)
      .expect(403);
    expect(
      mem.items(deps.tables.config).filter((i) => i.action === "my_view.save"),
    ).toHaveLength(3);
    // Deleting another user's name touches only that user's own views.
    await request(app())
      .delete(`${path}?page=conversion&name=Alpha`)
      .set(as("uh3"))
      .expect(204);
    await request(app())
      .delete(`${path}?page=conversion&name=${encodeURIComponent(view.name)}`)
      .set(as("uh2"))
      .expect(204);
    const after = await request(app())
      .get(`${path}?page=conversion`)
      .set(as("uh2"))
      .expect(200);
    expect(after.body.views).toEqual([
      { name: "Alpha", departments: ["Urology"] },
    ]);
  });
});

describe("A saved Compliance filter view keeps its doctors", () => {
  const path = "/api/octa/my-views";
  it("round-trips doctors with departments, and refuses a bad doctor list", async () => {
    await seed("uh4", {
      role: "unit-head",
      displayName: "UH4",
      unitKeys: ["hitech"],
    } as never);
    const filters = {
      payor: "All",
      departments: ["Cardiology", "Urology"],
      doctors: ["Dr A", "Dr B"],
    };
    await request(app())
      .put(path)
      .set(as("uh4"))
      .send({ page: "compliance", kind: "filters", name: "Two", filters })
      .expect(204);
    const kept = await request(app())
      .get(`${path}?page=compliance&kind=filters`)
      .set(as("uh4"))
      .expect(200);
    expect(kept.body.views).toEqual([{ name: "Two", filters }]);
    for (const doctors of [
      [""],
      ["x".repeat(201)],
      Array.from({ length: 101 }, (_, i) => `Dr ${i}`),
      "Dr A",
    ])
      await request(app())
        .put(path)
        .set(as("uh4"))
        .send({
          page: "compliance",
          kind: "filters",
          name: "Bad",
          filters: { ...filters, doctors },
        })
        .expect(400);
  });
});
