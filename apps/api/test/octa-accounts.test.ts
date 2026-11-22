import { createHmac } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createDefaultAuthDependencies } from "@aster/auth";
import {
  createDynamoAuthUserWriteContract,
  NONCLINICAL_SCOPE,
  assertNonclinicalPrincipal,
  type NonclinicalRuntimeDependencies,
} from "@aster/runtime";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "../src/nonclinical-app.js";
import {
  credentialKey,
  FORGOT_MESSAGE,
  octaAccountHooks,
  principalKey,
  RESET_PK,
  tokenHash,
} from "../src/octa/platform/accounts.js";
import type { Mail } from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import {
  createOctaUser,
  normalizePhone,
  USERS_PK,
  userSk,
  type OctaUser,
} from "../src/octa/platform/users.js";

const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  NODE_ENV: "production",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
  ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
  APP_RELEASE_ID: "stage1-test",
  ALLOWED_ORIGIN: "https://example.test",
  API_GATEWAY_HOST: "abc123.execute-api.ap-south-1.amazonaws.com",
};
const SECRET = "a".repeat(64);
const PASS = {
  boss: "boss-passphrase-1",
  uh: "uh-passphrase-12",
  mail: "mail-passphrase-1",
  off: "off-passphrase-12",
};

/** In-memory Db with the same conditional semantics as the Dynamo one, deletes included. */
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
      const items = [...t(table).values()]
        .filter((i) => i.pk === pk && (!o.prefix || i.sk.startsWith(o.prefix)))
        .sort((a, b) => (a.sk < b.sk ? -1 : 1));
      if (o.desc) items.reverse();
      return { items: structuredClone(items) };
    },
    async transact(puts) {
      for (const p of puts) {
        const cur = t(p.table).get(k(p.item.pk, p.item.sk));
        if ((p.ifNew || p.ifVersion === 0) && cur) return false;
        if (p.ifVersion && Number(cur?.version) !== p.ifVersion) return false;
        if (p.ifExists && !cur) return false;
      }
      for (const p of puts)
        if (p.remove) t(p.table).delete(k(p.item.pk, p.item.sk));
        else t(p.table).set(k(p.item.pk, p.item.sk), structuredClone(p.item));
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
  return { db, items: (table: string) => [...t(table).values()] };
}

let mem: ReturnType<typeof memoryDb>;
let sent: Mail[];
let now: Date;
let loginSources: string[];
let app: ReturnType<typeof createNonclinicalApp>;
const AUTH = "auth";
const CONFIG = "config";
const host = { Host: "example.test", Origin: "https://example.test" };
const mutation = { ...host, "x-aster-csrf": "governed-mutation" };
const tick = (ms = 1000) => (now = new Date(now.getTime() + ms));

function build() {
  const sessions = new Map<
    string,
    {
      sessionId: string;
      userId: string;
      tokenHash: string;
      createdAt: string;
      expiresAt: string;
      idleExpiresAt: string;
      revokedAt: string | null;
    }
  >();
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: SECRET,
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    session: { absoluteTtlSeconds: 36000, idleTtlSeconds: 18000 },
    // The same items the Dynamo repositories read: USER#USERNAME#<id>/CREDENTIAL, USER#ID#<id>/PRINCIPAL.
    users: {
      async findByUsername(username) {
        const key = credentialKey(username);
        const item = await mem.db.get(AUTH, key.pk, key.sk);
        return item
          ? {
              username: item.username as string,
              passwordHash: item.passwordHash as string,
              principal: item.principal as never,
            }
          : null;
      },
      async findPrincipalByUserId(userId) {
        const key = principalKey(userId);
        return ((await mem.db.get(AUTH, key.pk, key.sk))?.principal ??
          null) as never;
      },
      async findLoginFailures() {
        return null;
      },
      async recordLoginFailure() {},
      async clearLoginFailures() {},
    },
    sessions: {
      async create(record) {
        sessions.set(record.tokenHash, record);
      },
      async findByTokenHash(hash) {
        return sessions.get(hash) ?? null;
      },
      async updateIdleExpiry() {},
      async revoke(id, date) {
        for (const [key, record] of sessions)
          if (record.sessionId === id)
            sessions.set(key, { ...record, revokedAt: date.toISOString() });
      },
    },
  });
  auth.clock = { now: () => now };
  const dependencies: NonclinicalRuntimeDependencies = {
    profile: "nonclinical",
    scope: NONCLINICAL_SCOPE,
    auth,
    activateFirstUser: async () => false,
    limitActivation: async () => true,
    async limitLogin(source) {
      loginSources.push(source);
      return true;
    },
    serviceWindowRepository: {
      findServiceWindowConfig: async () => ({
        days: 7,
        version: 0,
        source: "default",
      }),
      listServiceWindowAudit: async () => ({
        entries: [],
        nextBeforeVersion: null,
      }),
      saveServiceWindowConfig: async () => ({ status: "conflict" }),
    },
    governanceRateLimiter: { consume: async () => true },
    readinessChecks: [{ name: "nonclinical-dynamodb", async check() {} }],
  };
  return createNonclinicalApp(
    validateNonclinicalApiEnv(env),
    dependencies,
    async () => {
      throw new Error("no redshift in tests");
    },
    octaAccountHooks,
  );
}

async function seed(userId: string, password: string, user: OctaUser) {
  expect(await createOctaUser({ userId, password, user })).toBe(true);
}
const login = (username: string, password: string) =>
  request(app).post("/auth/login").set(host).send({ username, password });
async function cookieFor(username: string, password: string) {
  const r = await login(username, password).expect(200);
  return r.headers["set-cookie"][0].split(";")[0] as string;
}
const sessionOk = async (cookie: string) =>
  (await request(app).get("/auth/session").set(host).set("Cookie", cookie))
    .status;
const audits = () =>
  mem.items(CONFIG).filter((i) => i.pk.startsWith("OCTA#AUDIT#"));

beforeEach(async () => {
  mem = memoryDb();
  sent = [];
  loginSources = [];
  now = new Date("2026-11-02T03:30:00.000Z");
  deps.db = mem.db;
  deps.tables = { config: CONFIG, auth: AUTH };
  deps.now = () => now;
  deps.appUrl = "https://example.test/uat/";
  deps.sendMail = async (m) => void sent.push(m);
  await seed("boss", PASS.boss, { role: "admin", displayName: "Boss" });
  await seed("uh", PASS.uh, {
    role: "unit-head",
    displayName: "UH",
    unitKeys: ["hitech"],
    email: "UH@Care.test",
    phone: "+91 98765-43210",
  });
  await seed("nomail", PASS.mail, {
    role: "unit-user",
    displayName: "No Mail",
    unitKeys: ["hitech"],
    phone: "9123456789",
  });
  await seed("off", PASS.off, {
    role: "unit-user",
    displayName: "Off",
    unitKeys: ["hitech"],
    email: "off@care.test",
    phone: "8123456789",
    disabled: true,
  });
  app = build();
});

describe("phone numbers", () => {
  it("normalizes Indian mobiles to 10 digits and rejects anything else", () => {
    for (const ok of [
      "9876543210",
      "+919876543210",
      "+91 98765 43210",
      "91-98765-43210",
      "09876543210",
    ])
      expect(normalizePhone(ok)).toBe("9876543210");
    for (const bad of [
      "98765",
      "1234567890",
      "+1 9876543210",
      "98765.43210",
      "(98765) 43210",
      "+9198765432101",
      "boss",
    ])
      expect(normalizePhone(bad)).toBeNull();
  });
  it("stores the phone normalized", async () => {
    const item = await mem.db.get(CONFIG, USERS_PK, userSk("uh"));
    expect((item!.user as OctaUser).phone).toBe("9876543210");
  });
});

describe("sign in with user ID, email or phone", () => {
  it("resolves all three spellings to the same account and one rate-limit key", async () => {
    for (const typed of [
      "uh",
      "UH",
      "uh@care.test",
      "Uh@CARE.test",
      "9876543210",
      "+91 98765 43210",
    ]) {
      const r = await login(typed, PASS.uh).expect(200);
      expect(r.body.principal.userId).toBe("uh");
    }
    const expected = createHmac("sha256", SECRET)
      .update("aster-login-username:v1\0")
      .update("uh")
      .digest("hex");
    expect(new Set(loginSources)).toEqual(new Set([expected]));
  });

  it("answers no match, a disabled account and an ambiguous email exactly like a wrong password", async () => {
    // A duplicate written straight to the store (the API refuses one) makes the email ambiguous.
    await mem.db.transact([
      {
        table: CONFIG,
        item: {
          pk: USERS_PK,
          sk: userSk("twin"),
          version: 1,
          user: {
            role: "cxo",
            displayName: "Twin",
            email: "twin@care.test",
          },
        },
      },
      {
        table: CONFIG,
        item: {
          pk: USERS_PK,
          sk: userSk("twin2"),
          version: 1,
          user: {
            role: "cxo",
            displayName: "Twin 2",
            email: "TWIN@care.test",
          },
        },
      },
    ]);
    const wrong = await login("uh", "not-the-password");
    expect(wrong.status).toBe(401);
    for (const typed of [
      "nobody@care.test",
      "9000000000",
      "nobody",
      "off@care.test",
      "8123456789",
      "twin@care.test",
    ]) {
      const r = await login(typed, PASS.off);
      expect([r.status, r.body]).toEqual([wrong.status, wrong.body]);
    }
  });
});

describe("unique email and phone", () => {
  const create = (userId: string, user: Partial<OctaUser>) =>
    request(app)
      .post("/api/octa/users")
      .set(mutation)
      .set("Cookie", bossCookie)
      .send({
        userId,
        password: "a-temporary-pass-1",
        user: {
          role: "unit-user",
          displayName: userId,
          unitKeys: ["hitech"],
          ...user,
        },
      });
  let bossCookie = "";
  beforeEach(async () => {
    bossCookie = await cookieFor("boss", PASS.boss);
  });

  it("refuses an email or phone another account has, in any spelling", async () => {
    expect((await create("new1", { email: "uh@CARE.TEST" })).body).toEqual({
      error: "email_in_use",
    });
    const phone = await create("new2", { phone: "098765 43210" });
    expect([phone.status, phone.body]).toEqual([
      409,
      { error: "phone_in_use" },
    ]);
    expect((await create("new3", { phone: "12345" })).status).toBe(400);
    const ok = await create("new4", {
      email: "new4@care.test",
      phone: "+91 7000000000",
    });
    expect(ok.status).toBe(201);
    expect(ok.body.user.phone).toBe("7000000000");
  });

  it("checks edits too, but lets an account keep its own email and phone", async () => {
    const edit = (user: Partial<OctaUser>, expectedVersion = 1) =>
      request(app)
        .put("/api/octa/users/nomail")
        .set(mutation)
        .set("Cookie", bossCookie)
        .send({
          user: {
            role: "unit-user",
            displayName: "No Mail",
            unitKeys: ["hitech"],
            ...user,
          },
          expectedVersion,
        });
    expect((await edit({ email: "Off@care.test" })).body).toEqual({
      error: "email_in_use",
    });
    expect((await edit({ phone: "9876543210" })).body).toEqual({
      error: "phone_in_use",
    });
    const own = await edit({ phone: "91 9123456789", email: "nm@care.test" });
    expect(own.status).toBe(200);
    expect(own.body.user.phone).toBe("9123456789");
  });
});

describe("admin password reset", () => {
  it("sets a temporary password shown once, ends old sessions and never audits the password", async () => {
    const boss = await cookieFor("boss", PASS.boss);
    const victim = await cookieFor("uh", PASS.uh);
    tick();
    const r = await request(app)
      .post("/api/octa/users/uh/password")
      .set(mutation)
      .set("Cookie", boss)
      .send({ mode: "temporary" })
      .expect(200);
    const temporary = r.body.temporaryPassword as string;
    expect(temporary.length).toBeGreaterThanOrEqual(12);
    expect(await sessionOk(victim)).toBe(401);
    expect((await login("uh", PASS.uh)).status).toBe(401);
    expect((await login("uh@care.test", temporary)).status).toBe(200);
    const event = audits().find((a) => a.action === "user.password_reset")!;
    expect(event).toMatchObject({
      actor: "boss",
      detail: { userId: "uh", mode: "temporary" },
    });
    const all = JSON.stringify(mem.items(CONFIG));
    expect(all).not.toContain(temporary);
    expect(JSON.stringify(audits())).not.toMatch(/passwordHash|scrypt/);
    // The admin's own session carries on.
    expect(await sessionOk(boss)).toBe(200);
  });

  it("emails the same reset link as Forgot password, only to an account with an email", async () => {
    const boss = await cookieFor("boss", PASS.boss);
    const send = (userId: string) =>
      request(app)
        .post(`/api/octa/users/${userId}/password`)
        .set(mutation)
        .set("Cookie", boss)
        .send({ mode: "email" });
    expect((await send("nomail")).body).toEqual({ error: "no_email" });
    expect(sent).toHaveLength(0);
    const r = await send("uh");
    expect([r.status, r.body]).toEqual([202, { emailed: "UH@Care.test" }]);
    expect(sent[0]!.to).toEqual(["UH@Care.test"]);
    const token = /\?reset=([A-Za-z0-9_-]{43})"/.exec(sent[0]!.html)![1]!;
    expect(sent[0]!.html).toContain(`https://example.test/uat/?reset=${token}`);
    const stored = await mem.db.get(CONFIG, RESET_PK, tokenHash(token));
    expect(stored).toMatchObject({ userId: "uh", used: false });
    expect(JSON.stringify(mem.items(CONFIG))).not.toContain(token);
    expect(
      audits().find((a) => a.action === "user.password_reset_link"),
    ).toMatchObject({ actor: "boss", detail: { userId: "uh" } });
  });

  it("is for admins only", async () => {
    const uh = await cookieFor("uh", PASS.uh);
    await request(app)
      .post("/api/octa/users/nomail/password")
      .set(mutation)
      .set("Cookie", uh)
      .send({ mode: "temporary" })
      .expect(403);
    await request(app)
      .delete("/api/octa/users/nomail")
      .set(mutation)
      .set("Cookie", uh)
      .expect(403);
  });
});

describe("admin delete", () => {
  it("refuses deleting yourself", async () => {
    const boss = await cookieFor("boss", PASS.boss);
    const r = await request(app)
      .delete("/api/octa/users/boss")
      .set(mutation)
      .set("Cookie", boss);
    expect([r.status, r.body]).toEqual([400, { error: "cannot_delete_self" }]);
  });

  it("refuses deleting the last active admin", async () => {
    // The acting admin's record turns disabled after sign-in checks: the target is then the only active admin.
    await seed("boss2", "boss2-passphrase", {
      role: "admin",
      displayName: "Boss 2",
    });
    const boss = await cookieFor("boss", PASS.boss);
    const original = mem.db.query.bind(mem.db);
    mem.db.query = async (table, pk, o) => {
      const page = await original(table, pk, o);
      if (pk === USERS_PK)
        for (const item of page.items)
          if (item.sk === userSk("boss"))
            (item.user as OctaUser).disabled = true;
      return page;
    };
    const r = await request(app)
      .delete("/api/octa/users/boss2")
      .set(mutation)
      .set("Cookie", boss);
    expect([r.status, r.body]).toEqual([400, { error: "last_admin" }]);
    mem.db.query = original;
    await request(app)
      .delete("/api/octa/users/boss2")
      .set(mutation)
      .set("Cookie", boss)
      .expect(200);
  });

  it("removes credential, principal and record together, audits the record and ends the user's session", async () => {
    const boss = await cookieFor("boss", PASS.boss);
    const victim = await cookieFor("uh", PASS.uh);
    expect(await sessionOk(victim)).toBe(200);
    await request(app)
      .delete("/api/octa/users/uh")
      .set(mutation)
      .set("Cookie", boss)
      .expect(200);
    const c = credentialKey("uh");
    const p = principalKey("uh");
    expect(await mem.db.get(AUTH, c.pk, c.sk)).toBeUndefined();
    expect(await mem.db.get(AUTH, p.pk, p.sk)).toBeUndefined();
    expect(await mem.db.get(CONFIG, USERS_PK, userSk("uh"))).toBeUndefined();
    expect(await sessionOk(victim)).toBe(401);
    expect((await login("uh", PASS.uh)).status).toBe(401);
    const event = audits().find((a) => a.action === "user.delete")!;
    expect(event).toMatchObject({
      actor: "boss",
      detail: {
        userId: "uh",
        before: {
          version: 1,
          user: { role: "unit-head", email: "UH@Care.test" },
        },
      },
    });
    await request(app)
      .delete("/api/octa/users/uh")
      .set(mutation)
      .set("Cookie", boss)
      .expect(404);
  });

  it("uses the same auth keys as the runtime's write contract", () => {
    const principal = assertNonclinicalPrincipal({
      userId: "uh",
      displayName: "UH",
      roleId: "nonclinical-viewer",
      permissions: ["dashboard.read"],
      scope: {
        authorizedUnits: [NONCLINICAL_SCOPE],
        patientDetail: false,
        phiExport: false,
        reportIds: [],
        exportIds: [],
        actionIds: [],
        admin: false,
      },
    });
    const records = createDynamoAuthUserWriteContract({
      username: "uh",
      passwordHash: "x",
      principal,
    });
    expect(records.credential).toMatchObject(credentialKey("uh"));
    expect(records.principal).toMatchObject(principalKey("uh"));
  });
});

describe("forgot password and reset link", () => {
  const forgot = (identifier: string, headers = mutation) =>
    request(app)
      .post("/api/octa/account/forgot")
      .set(headers)
      .send({ identifier });
  const reset = (token: string, password: string) =>
    request(app)
      .post("/api/octa/account/reset")
      .set(mutation)
      .send({ token, password });
  const lastToken = () =>
    /\?reset=([A-Za-z0-9_-]{43})"/.exec(sent.at(-1)!.html)![1]!;

  it("gives one answer whether or not an account matched, and mails only a match with an email", async () => {
    const answers = [];
    for (const typed of [
      "nobody@care.test",
      "nobody",
      "nomail",
      "9123456789",
      "off@care.test",
    ])
      answers.push(await forgot(typed));
    expect(sent).toHaveLength(0);
    answers.push(await forgot("UH@care.TEST"));
    answers.push(await forgot("+91 98765 43210"));
    answers.push(await forgot("uh"));
    for (const r of answers)
      expect([r.status, r.body]).toEqual([202, { message: FORGOT_MESSAGE }]);
    expect(sent.map((m) => m.to[0])).toEqual([
      "UH@Care.test",
      "UH@Care.test",
      "UH@Care.test",
    ]);
  });

  it("limits requests per account and per identifier silently", async () => {
    for (const typed of ["uh", "uh@care.test", "9876543210", "UH"])
      expect((await forgot(typed)).body).toEqual({ message: FORGOT_MESSAGE });
    expect(sent).toHaveLength(3);
    for (let i = 0; i < 4; i++) await forgot("someone@care.test");
    const limits = mem
      .items(CONFIG)
      .filter((i) => i.pk.startsWith("OCTA#RATE#RESET#ID#"));
    expect(limits.some((i) => i.count === 3)).toBe(true);
    now = new Date(now.getTime() + 3_600_000);
    await forgot("uh");
    expect(sent).toHaveLength(4);
  });

  it("refuses a request without the site's origin and CSRF header", async () => {
    await forgot("uh", host as typeof mutation).expect(403);
    await request(app)
      .post("/api/octa/account/forgot")
      .set({ ...mutation, Origin: "https://evil.test" })
      .send({ identifier: "uh" })
      .expect(403);
    expect(sent).toHaveLength(0);
  });

  it("stores only the token's hash with a 30-minute expiry and lets it set a password once", async () => {
    const victim = await cookieFor("uh", PASS.uh);
    tick();
    await forgot("uh@care.test");
    const token = lastToken();
    const stored = (await mem.db.get(CONFIG, RESET_PK, tokenHash(token)))!;
    expect(stored).toMatchObject({ userId: "uh", used: false, version: 1 });
    expect(Date.parse(stored.expiresAt as string) - now.getTime()).toBe(
      30 * 60_000,
    );
    expect(JSON.stringify(mem.items(CONFIG))).not.toContain(token);
    tick();
    expect((await reset(token, "short")).status).toBe(400);
    await reset(token, "a-brand-new-pass").expect(204);
    expect(await sessionOk(victim)).toBe(401);
    expect((await login("uh", PASS.uh)).status).toBe(401);
    expect((await login("9876543210", "a-brand-new-pass")).status).toBe(200);
    const again = await reset(token, "another-new-pass");
    expect([again.status, again.body]).toEqual([
      400,
      { error: "reset_link_invalid" },
    ]);
    expect((await mem.db.get(CONFIG, RESET_PK, tokenHash(token)))!.used).toBe(
      true,
    );
    const event = audits().find(
      (a) => a.action === "user.password_reset" && a.actor === "uh",
    )!;
    expect(event.detail).toEqual({ userId: "uh", mode: "link" });
    expect(JSON.stringify(audits())).not.toContain("a-brand-new-pass");
  });

  it("refuses an expired, unknown or superseded link", async () => {
    await forgot("uh");
    const first = lastToken();
    tick(31 * 60_000);
    expect((await reset(first, "a-brand-new-pass")).body).toEqual({
      error: "reset_link_invalid",
    });
    expect((await reset("A".repeat(43), "a-brand-new-pass")).body).toEqual({
      error: "reset_link_invalid",
    });
    // Two links; once one sets a password, the older one is spent too.
    await forgot("uh");
    const second = lastToken();
    tick();
    await forgot("uh@care.test");
    const third = lastToken();
    tick();
    await reset(third, "a-brand-new-pass").expect(204);
    expect((await reset(second, "other-new-pass-1")).status).toBe(400);
  });

  it("refuses a link once the account is disabled or deleted and re-created", async () => {
    await forgot("uh");
    const token = lastToken();
    const item = (await mem.db.get(CONFIG, USERS_PK, userSk("uh")))!;
    await mem.db.transact([
      {
        table: CONFIG,
        item: {
          ...item,
          user: { ...(item.user as OctaUser), disabled: true },
          version: 2,
        },
      },
    ]);
    expect((await reset(token, "a-brand-new-pass")).status).toBe(400);
    const boss = await cookieFor("boss", PASS.boss);
    await request(app)
      .delete("/api/octa/users/uh")
      .set(mutation)
      .set("Cookie", boss)
      .expect(200);
    tick();
    await seed("uh", PASS.uh, {
      role: "unit-head",
      displayName: "UH again",
      unitKeys: ["hitech"],
    });
    expect((await reset(token, "a-brand-new-pass")).status).toBe(400);
    expect((await login("uh", PASS.uh)).status).toBe(200);
  });
});
