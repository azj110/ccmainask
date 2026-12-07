// Lane wa-recipients: recipients, consent, My WhatsApp, test send, delivery log (PRD W3.1–W3.6).
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps, istDate } from "../src/octa/platform/store.js";
import { CATALOGUE } from "../src/octa/whatsapp/catalogue.js";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import "../src/octa/whatsapp/recipient-routes.js";
import { optInPolicy } from "../src/octa/whatsapp/opt-in-policy.js";
import { SettingsService } from "../src/action/settings/service.js";
import { checkScope } from "../src/action/scope.js";
import type {
  DeliveryRecord,
  SendRequest,
  TemplateVersion,
} from "../src/octa/whatsapp/types.js";
import { bootApp } from "./octa-interactions-harness.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["boss", "boss2"]);
const app = () => waApp(admins);
const saved = {
  now: deps.now,
  db: deps.db,
  send: waHooks.send,
  sendable: waHooks.templates.sendable,
  requireOptIn: optInPolicy.requireOptIn,
};
let mem: ReturnType<typeof freshStore>;

beforeEach(async () => {
  mem = freshStore();
  await seed("boss", {
    role: "admin",
    displayName: "Boss",
    phone: "9876543210",
  });
  await seed("boss2", { role: "admin", displayName: "Second admin" });
  await seed("ceo", {
    role: "cxo",
    displayName: "CEO",
    phone: "+91 91234 56789",
  });
  await seed("uh", {
    role: "unit-head",
    displayName: "Unit <b>head</b>",
    unitKeys: ["hitech"],
    phone: "8000011111",
  });
  await seed("gone", {
    role: "cxo",
    displayName: "Left",
    phone: "7000022222",
    disabled: true,
  });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  waHooks.send = saved.send;
  waHooks.templates.sendable = saved.sendable;
  optInPolicy.requireOptIn = saved.requireOptIn;
});

/** Stores whatsapp.require_opt_in as a real versioned setting, as an admin would. */
async function setRequireOptIn(value: "on" | "off") {
  const s = new SettingsService({
    db: deps.db,
    table: deps.tables.config,
    scopeCheck: checkScope,
    notify: async () => ({ delivered: [], failed: [] }),
    processAdmins: async () => [],
    now: () => deps.now(),
  });
  const r = await s.apply(
    {
      userId: "boss",
      role: "prodigy-admin",
      unitKeys: [],
      channelPreference: "email",
    } as never,
    {
      key: "whatsapp.require_opt_in",
      unitKey: null,
      value,
      startsOn: istDate(deps.now()),
    },
  );
  expect(JSON.stringify(r)).toContain('"ok":true');
}

const waSamples: Record<string, string> = Object.fromEntries(
  CATALOGUE.map((f) => [f.key, f.sample]),
);
const audits = (action: string) =>
  mem.items(deps.tables.config).filter((i) => i.action === action);
const consentBody = (over: Record<string, unknown> = {}) => ({
  state: "opted_in",
  givenOn: "2026-11-29",
  method: "written_form",
  note: "Signed form on file",
  expectedVersion: 0,
  ...over,
});
const optIn = (userId: string, version = 0) =>
  request(app())
    .put(`/api/octa/whatsapp/recipients/${userId}/consent`)
    .set(as("boss"))
    .send(consentBody({ expectedVersion: version }));

describe("W3.1 recipients list", () => {
  it("lists active users with role, units, masked number and consent state", async () => {
    await optIn("uh").expect(200);
    const r = await request(app())
      .get("/api/octa/whatsapp/recipients")
      .set(as("boss"))
      .expect(200);
    const rows = r.body.recipients as Record<string, unknown>[];
    expect(rows.map((x) => x.userId).sort()).toEqual([
      "boss",
      "boss2",
      "ceo",
      "uh",
    ]);
    const uh = rows.find((x) => x.userId === "uh")!;
    expect(uh).toMatchObject({
      displayName: "Unit <b>head</b>",
      role: "unit-head",
      units: ["hitech"],
      number: "******1111",
      numberValid: true,
      consent: { state: "opted_in", method: "written_form", by: "boss" },
    });
    expect(rows.find((x) => x.userId === "boss2")).toMatchObject({
      number: null,
      numberValid: false,
      consent: { state: "none" },
    });
    expect(JSON.stringify(r.body)).not.toMatch(/8000011111|9876543210/);
  });
  it("is admin-only", async () => {
    await request(app())
      .get("/api/octa/whatsapp/recipients")
      .set(as("uh"))
      .expect(403);
  });
});

describe("W3.2 record and withdraw consent (admin)", () => {
  it("records opt-in with date, method and note, audited, with history kept", async () => {
    const r = await optIn("uh").expect(200);
    expect(r.body).toMatchObject({
      consent: { state: "opted_in", givenOn: "2026-11-29" },
      version: 1,
    });
    await request(app())
      .put("/api/octa/whatsapp/recipients/uh/consent")
      .set(as("boss2"))
      .send(
        consentBody({
          state: "opted_out",
          method: "email",
          expectedVersion: 1,
        }),
      )
      .expect(200);
    const rows = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === WA_KEYS.consent("uh"));
    expect(rows.filter((i) => i.sk.startsWith("H#"))).toHaveLength(2);
    expect(rows.find((i) => i.sk === "CURRENT")).toMatchObject({
      state: "opted_out",
      by: "boss2",
      method: "email",
      version: 2,
    });
    const a = audits("whatsapp.consent");
    expect(a.map((x) => [x.actor, x.detail])).toEqual([
      [
        "boss",
        {
          userId: "uh",
          before: "none",
          after: "opted_in",
          method: "written_form",
          givenOn: "2026-11-29",
          via: "admin",
          version: 1,
        },
      ],
      [
        "boss2",
        {
          userId: "uh",
          before: "opted_in",
          after: "opted_out",
          method: "email",
          givenOn: "2026-11-29",
          via: "admin",
          version: 2,
        },
      ],
    ]);
    const h = await request(app())
      .get("/api/octa/whatsapp/recipients/uh/consent/history")
      .set(as("boss"))
      .expect(200);
    expect(h.body.history.map((x: { state: string }) => x.state)).toEqual([
      "opted_out",
      "opted_in",
    ]);
  });
  it("refuses opt-in for a user without a valid number, or inactive, or unknown", async () => {
    const r = await optIn("boss2").expect(400);
    expect(r.body.error).toBe("no_number");
    expect((await optIn("gone").expect(400)).body.error).toBe("inactive");
    await optIn("nobody").expect(404);
    expect(audits("whatsapp.consent")).toHaveLength(0);
  });
  it("lets a withdrawal through for a user without a number", async () => {
    await request(app())
      .put("/api/octa/whatsapp/recipients/boss2/consent")
      .set(as("boss"))
      .send(consentBody({ state: "opted_out" }))
      .expect(200);
  });
  it("refuses a stale version and malformed bodies", async () => {
    await optIn("uh").expect(200);
    await optIn("uh", 0).expect(409);
    for (const bad of [
      consentBody({ method: "whatsapp" }),
      consentBody({ method: "phone" }),
      consentBody({ note: "x".repeat(201) }),
      consentBody({ note: "two\nlines" }),
      consentBody({ givenOn: "29/11/2026" }),
      consentBody({ givenOn: "2026-12-25" }),
      consentBody({ state: "none" }),
      consentBody({ extra: 1 }),
    ])
      await request(app())
        .put("/api/octa/whatsapp/recipients/uh/consent")
        .set(as("boss"))
        .send({ ...bad, expectedVersion: 1 })
        .expect(400);
    await request(app())
      .put("/api/octa/whatsapp/recipients/BAD%20ID/consent")
      .set(as("boss"))
      .send(consentBody())
      .expect(400);
  });
  it("is admin-only", async () => {
    await request(app())
      .put("/api/octa/whatsapp/recipients/uh/consent")
      .set(as("uh"))
      .send(consentBody())
      .expect(403);
  });
});

describe("W3.3 My WhatsApp (own record only)", () => {
  it("shows a user their own masked number and state", async () => {
    const r = await request(app())
      .get("/api/octa/whatsapp/me/consent")
      .set(as("uh"))
      .expect(200);
    expect(r.body).toEqual({
      number: "******1111",
      numberValid: true,
      active: true,
      consent: { state: "none" },
      version: 0,
      requireOptIn: false,
    });
  });
  it("lets a user give and withdraw consent in the app, audited, and only for themselves", async () => {
    const r = await request(app())
      .put("/api/octa/whatsapp/me/consent")
      .set(as("uh"))
      .send({ state: "opted_in", expectedVersion: 0 })
      .expect(200);
    expect(r.body.consent).toMatchObject({
      state: "opted_in",
      method: "in_app",
      by: "uh",
    });
    await request(app())
      .put("/api/octa/whatsapp/me/consent")
      .set(as("uh"))
      .send({ state: "opted_out", expectedVersion: 1 })
      .expect(200);
    expect(
      audits("whatsapp.consent").map((a) => [
        a.actor,
        (a.detail as { userId: string; via: string }).userId,
        (a.detail as { via: string }).via,
      ]),
    ).toEqual([
      ["uh", "uh", "self"],
      ["uh", "uh", "self"],
    ]);
    // A body naming someone else is refused; the caller's id is the only target.
    for (const body of [
      { state: "opted_in", expectedVersion: 2, userId: "ceo" },
      { state: "opted_in", expectedVersion: 2, method: "written_form" },
    ])
      await request(app())
        .put("/api/octa/whatsapp/me/consent")
        .set(as("uh"))
        .send(body)
        .expect(400);
    const ceo = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === WA_KEYS.consent("ceo"));
    expect(ceo).toHaveLength(0);
  });
  it("refuses self opt-in without a number and needs the mutation header", async () => {
    const r = await request(app())
      .put("/api/octa/whatsapp/me/consent")
      .set(as("boss2"))
      .send({ state: "opted_in", expectedVersion: 0 })
      .expect(400);
    expect(r.body.error).toBe("no_number");
    await request(app())
      .put("/api/octa/whatsapp/me/consent")
      .set(as("uh", false))
      .send({ state: "opted_in", expectedVersion: 0 })
      .expect(403);
    await request(app()).get("/api/octa/whatsapp/me/consent").expect(401);
  });
  it("never serves admin data under /me", async () => {
    for (const path of [
      "/api/octa/whatsapp/me",
      "/api/octa/whatsapp/me/recipients",
      "/api/octa/whatsapp/me/delivery",
      "/api/octa/whatsapp/me/test-send",
    ]) {
      const r = await request(app()).get(path).set(as("uh"));
      expect(r.status, path).toBe(404);
    }
  });
});

describe("W3.4 opt-out wins; check() gates sending", () => {
  it("checks active user, valid number and consent with reason codes", async () => {
    const check = waHooks.recipients.check;
    expect(await check("nobody")).toEqual({ ok: false, reasonCode: "no_user" });
    expect(await check("gone")).toEqual({ ok: false, reasonCode: "inactive" });
    expect(await check("boss2")).toEqual({
      ok: false,
      reasonCode: "no_number",
    });
    // Owner 2026-12-07: no opt-in blocker by default.
    expect(await check("uh")).toEqual({
      ok: true,
      phoneE164: "+918000011111",
      numberTail: "1111",
    });
    // With whatsapp.require_opt_in on, the opt-in is needed again.
    await setRequireOptIn("on");
    expect(await check("uh")).toEqual({ ok: false, reasonCode: "no_consent" });
    await optIn("uh").expect(200);
    expect(await check("uh")).toEqual({
      ok: true,
      phoneE164: "+918000011111",
      numberTail: "1111",
    });
  });
  it("reads whatsapp.require_opt_in as off by default, then as stored; unreadable counts as on", async () => {
    expect(await optInPolicy.requireOptIn()).toBe(false);
    await setRequireOptIn("on");
    expect(await optInPolicy.requireOptIn()).toBe(true);
    await setRequireOptIn("off");
    expect(await optInPolicy.requireOptIn()).toBe(false);
    const db = deps.db;
    deps.db = {
      ...db,
      query: async () => {
        throw new Error("down");
      },
    } as typeof db;
    try {
      expect(await optInPolicy.requireOptIn()).toBe(true);
    } finally {
      deps.db = db;
    }
  });
  it("an opted-out user is refused whether or not opt-in is required", async () => {
    await request(app())
      .put("/api/octa/whatsapp/recipients/uh/consent")
      .set(as("boss"))
      .send(consentBody({ state: "opted_out" }))
      .expect(200);
    expect(await waHooks.recipients.check("uh")).toMatchObject({
      reasonCode: "opted_out",
    });
    await setRequireOptIn("on");
    expect(await waHooks.recipients.check("uh")).toMatchObject({
      reasonCode: "opted_out",
    });
  });
  it("tells the pages whether opting in is required", async () => {
    let r = await request(app())
      .get("/api/octa/whatsapp/recipients")
      .set(as("boss"))
      .expect(200);
    expect(r.body.requireOptIn).toBe(false);
    r = await request(app())
      .get("/api/octa/whatsapp/me/consent")
      .set(as("uh", false))
      .expect(200);
    expect(r.body.requireOptIn).toBe(false);
    await setRequireOptIn("on");
    r = await request(app())
      .get("/api/octa/whatsapp/me/consent")
      .set(as("uh", false))
      .expect(200);
    expect(r.body.requireOptIn).toBe(true);
  });
  it("STOP opts the user out, START opts back in, unknown numbers are ignored", async () => {
    await optIn("uh").expect(200);
    await waHooks.recipients.onKeyword("+918000011111", "STOP");
    expect(await waHooks.recipients.check("uh")).toEqual({
      ok: false,
      reasonCode: "opted_out",
    });
    const current = await deps.db.get(
      deps.tables.config,
      WA_KEYS.consent("uh"),
      "CURRENT",
    );
    expect(current).toMatchObject({
      state: "opted_out",
      method: "whatsapp",
      by: "whatsapp",
    });
    // A repeated STOP (webhook retry) writes nothing new.
    await waHooks.recipients.onKeyword("+918000011111", "STOP");
    expect(audits("whatsapp.consent")).toHaveLength(2);
    expect(audits("whatsapp.consent")[1]).toMatchObject({
      actor: "whatsapp",
    });
    await waHooks.recipients.onKeyword("+918000011111", "START");
    expect((await waHooks.recipients.check("uh")).ok).toBe(true);
    const before = mem.items(deps.tables.config).length;
    await waHooks.recipients.onKeyword("+919999999999", "STOP");
    await waHooks.recipients.onKeyword("not a number", "STOP");
    expect(mem.items(deps.tables.config).length).toBe(before);
  });
  it("ignores a foreign number that only looks like an Indian mobile", async () => {
    await optIn("uh").expect(200);
    // +65 8000 011111-style ids and bare digits are not +91 numbers.
    await waHooks.recipients.onKeyword("+658000011111", "STOP");
    await waHooks.recipients.onKeyword("8000011111", "STOP");
    await waHooks.recipients.onKeyword("918000011111", "STOP");
    expect((await waHooks.recipients.check("uh")).ok).toBe(true);
  });
  it("acts on a STOP sent in the same second as the opt-in (Meta stamps whole seconds)", async () => {
    deps.now = () => new Date("2026-11-30T05:30:00.400Z");
    await optIn("uh").expect(200);
    await waHooks.recipients.onKeyword(
      "+918000011111",
      "STOP",
      "2026-11-30T05:30:00.000Z",
    );
    expect(await waHooks.recipients.check("uh")).toMatchObject({
      reasonCode: "opted_out",
    });
  });
  it("never lets an older message undo a newer choice, and START only undoes a STOP", async () => {
    // START from someone who never opted in does nothing: consent is given in the app.
    await setRequireOptIn("on");
    await waHooks.recipients.onKeyword("+918000011111", "START");
    expect(await waHooks.recipients.check("uh")).toMatchObject({
      reasonCode: "no_consent",
    });
    await optIn("uh").expect(200);
    await waHooks.recipients.onKeyword(
      "+918000011111",
      "STOP",
      "2026-11-30T05:30:00.000Z",
    );
    // A START sent before that STOP, arriving late (retry or replay), changes nothing.
    await waHooks.recipients.onKeyword(
      "+918000011111",
      "START",
      "2026-11-30T05:00:00.000Z",
    );
    expect(await waHooks.recipients.check("uh")).toMatchObject({
      reasonCode: "opted_out",
    });
  });
  it("an in-app withdrawal also stops sending", async () => {
    await optIn("uh").expect(200);
    await request(app())
      .put("/api/octa/whatsapp/me/consent")
      .set(as("uh"))
      .send({ state: "opted_out", expectedVersion: 1 })
      .expect(200);
    expect((await waHooks.recipients.check("uh")).ok).toBe(false);
  });
});

const version: TemplateVersion = {
  templateId: "unit-alert",
  version: 2,
  metaName: "unit_alert_v2",
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "{{unit}} conversion {{kpi_value}}",
  buttons: [],
  fields: ["unit", "kpi_value"],
  status: "approved",
  metaStatus: "APPROVED",
  madeBy: "boss2",
  madeAt: "2026-11-20T00:00:00Z",
};
function fakeSend() {
  const calls: SendRequest[] = [];
  waHooks.templates.sendable = async (id) =>
    id === version.templateId ? version : null;
  waHooks.send = async (req) => {
    calls.push(req);
    return { status: "sent", messageId: "wamid.1", deliveryId: "d1" };
  };
  return calls;
}

describe("W3.5 test send (admin, own number only)", () => {
  it("attaches the built-in placeholder PDF when the template has a document header", async () => {
    const calls = fakeSend();
    const plain = version;
    waHooks.templates.sendable = async () => ({
      ...plain,
      header: { type: "document" },
    });
    await request(app())
      .post("/api/octa/whatsapp/test-send")
      .set(as("boss"))
      .send({ templateId: "unit-alert" })
      .expect(200);
    expect(calls[0]!.document?.filename).toBe("sample.pdf");
    expect(
      Buffer.from(calls[0]!.document!.bytes).subarray(0, 5).toString(),
    ).toBe("%PDF-");
  });
  it("sends the chosen approved template to the caller's own record, with a test reason", async () => {
    const calls = fakeSend();
    const r = await request(app())
      .post("/api/octa/whatsapp/test-send")
      .set(as("boss"))
      .send({ templateId: "unit-alert" })
      .expect(200);
    expect(r.body).toEqual({
      outcome: { status: "sent", messageId: "wamid.1", deliveryId: "d1" },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      userId: "boss",
      templateId: "unit-alert",
      // The catalogue's samples, never anything typed.
      values: {
        unit: waSamples.unit,
        kpi_value: waSamples.kpi_value,
      },
      reason: { kind: "test", by: "boss" },
    });
    expect(calls[0]!.requestKey).toMatch(/^test-/);
    expect(audits("whatsapp.test_send")[0]).toMatchObject({
      actor: "boss",
      detail: {
        templateId: "unit-alert",
        templateVersion: 2,
        status: "sent",
      },
    });
    expect(JSON.stringify(audits("whatsapp.test_send"))).not.toContain(
      waSamples.unit,
    );
  });
  it("shows a refusal from the send path as it is", async () => {
    fakeSend();
    waHooks.send = async () => ({
      status: "refused",
      reasonCode: "no_consent",
    });
    const r = await request(app())
      .post("/api/octa/whatsapp/test-send")
      .set(as("boss"))
      .send({ templateId: "unit-alert" })
      .expect(200);
    expect(r.body.outcome).toEqual({
      status: "refused",
      reasonCode: "no_consent",
    });
  });
  it("refuses any body that names a target", async () => {
    const calls = fakeSend();
    for (const extra of [
      { userId: "uh" },
      { number: "8000011111" },
      { phone: "+918000011111" },
      { to: "uh" },
    ])
      await request(app())
        .post("/api/octa/whatsapp/test-send")
        .set(as("boss"))
        .send({ templateId: "unit-alert", ...extra })
        .expect(400);
    expect(calls).toHaveLength(0);
  });
  it("refuses a template that is not sendable and any typed values", async () => {
    const calls = fakeSend();
    const r = await request(app())
      .post("/api/octa/whatsapp/test-send")
      .set(as("boss"))
      .send({ templateId: "draft-one" })
      .expect(400);
    expect(r.body.error).toBe("template_not_sendable");
    for (const values of [
      { patient_name: "Ravi Kumar" },
      { unit: "Hitech" },
      {},
    ])
      await request(app())
        .post("/api/octa/whatsapp/test-send")
        .set(as("boss"))
        .send({ templateId: "unit-alert", values })
        .expect(400);
    expect(calls).toHaveLength(0);
  });
  it("is refused to a non-admin", async () => {
    const calls = fakeSend();
    await request(app())
      .post("/api/octa/whatsapp/test-send")
      .set(as("uh"))
      .send({ templateId: "unit-alert" })
      .expect(403);
    expect(calls).toHaveLength(0);
  });
  it("tells the picker which fields a sendable template has", async () => {
    fakeSend();
    const r = await request(app())
      .get("/api/octa/whatsapp/test-send/template?templateId=unit-alert")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toMatchObject({
      templateId: "unit-alert",
      version: 2,
      metaName: "unit_alert_v2",
      language: "en",
      fields: ["unit", "kpi_value"],
    });
    // One sample per field, from the templates lane's catalogue.
    expect(Object.keys(r.body.samples)).toEqual(["unit", "kpi_value"]);
    await request(app())
      .get("/api/octa/whatsapp/test-send/template?templateId=nope")
      .set(as("boss"))
      .expect(404);
  });
});

const rec = (over: Partial<DeliveryRecord> = {}): DeliveryRecord => ({
  id: "d1",
  requestKey: "test-1",
  at: "2026-11-30T05:00:00.000Z",
  userId: "uh",
  numberTail: "1111",
  templateId: "unit-alert",
  templateVersion: 2,
  reason: { kind: "test", by: "boss" },
  status: "sent",
  messageId: "wamid.1",
  trail: [{ status: "sent", at: "2026-11-30T05:00:00.000Z" }],
  ...over,
});
const logQuery = (q: string) =>
  request(app())
    .get("/api/octa/whatsapp/delivery?" + q)
    .set(as("boss"));

describe("W3.6 delivery log", () => {
  it("records under the IST day with a message-id index, keeping no text", async () => {
    await waHooks.delivery.record({
      ...rec(),
      // Anything beyond the record's fields is dropped, never stored.
      ...({ text: "Hitech 41%", values: { unit: "Hitech" } } as object),
    });
    const items = mem
      .items(deps.tables.config)
      .filter((i) => i.pk.startsWith("OCTA#WA#"));
    expect(items.map((i) => i.pk).sort()).toEqual([
      WA_KEYS.delivery("2026-11-30"),
      WA_KEYS.message("wamid.1"),
    ]);
    expect(JSON.stringify(items)).not.toContain("Hitech");
  });
  it("follows the status trail and never downgrades read to delivered", async () => {
    await waHooks.delivery.record(rec());
    const on = waHooks.delivery.onStatus;
    await on({
      messageId: "wamid.1",
      status: "read",
      at: "2026-11-30T05:02:00Z",
    });
    await on({
      messageId: "wamid.1",
      status: "delivered",
      at: "2026-11-30T05:01:00Z",
    });
    await on({ messageId: "wamid.unknown", status: "read", at: "x" });
    const r = await logQuery("from=2026-11-30&to=2026-11-30").expect(200);
    expect(r.body.records).toHaveLength(1);
    expect(r.body.records[0]).toMatchObject({
      status: "read",
      number: "******1111",
      name: "Unit <b>head</b>",
      templateId: "unit-alert",
      templateVersion: 2,
      reason: { kind: "test", by: "boss" },
    });
    expect(
      r.body.records[0].trail.map((t: { status: string }) => t.status),
    ).toEqual(["sent", "read", "delivered"]);
    expect(r.body.records[0]).not.toHaveProperty("numberTail");
  });
  it("marks a failure with its reason code", async () => {
    await waHooks.delivery.record(rec());
    await waHooks.delivery.onStatus({
      messageId: "wamid.1",
      status: "failed",
      at: "2026-11-30T05:01:00Z",
      reasonCode: "meta_131026",
    });
    const r = await logQuery("from=2026-11-30&to=2026-11-30").expect(200);
    expect(r.body.records[0]).toMatchObject({
      status: "failed",
      reasonCode: "meta_131026",
    });
  });
  it("filters by date, status, template and recipient; caps the range at 31 days", async () => {
    await waHooks.delivery.record(rec());
    await waHooks.delivery.record(
      rec({
        id: "d2",
        at: "2026-11-28T20:00:00.000Z", // 29 Nov in IST
        userId: "ceo",
        numberTail: "6789",
        templateId: "other",
        status: "refused",
        reasonCode: "no_consent",
        messageId: undefined,
        trail: [{ status: "refused", at: "2026-11-28T20:00:00.000Z" }],
      }),
    );
    const ids = async (q: string) =>
      (await logQuery(q).expect(200)).body.records.map(
        (x: { id: string }) => x.id,
      );
    expect(await ids("from=2026-11-01&to=2026-11-30")).toEqual(["d1", "d2"]);
    expect(await ids("from=2026-11-29&to=2026-11-29")).toEqual(["d2"]);
    expect(await ids("from=2026-11-01&to=2026-11-30&status=refused")).toEqual([
      "d2",
    ]);
    expect(
      await ids("from=2026-11-01&to=2026-11-30&templateId=unit-alert"),
    ).toEqual(["d1"]);
    expect(await ids("from=2026-11-01&to=2026-11-30&userId=ceo")).toEqual([
      "d2",
    ]);
    await logQuery("from=2026-10-30&to=2026-11-30").expect(400);
    await logQuery("from=2026-11-30&to=2026-11-01").expect(400);
    await logQuery("from=bad&to=2026-11-01").expect(400);
    await logQuery("from=2026-11-01&to=2026-11-30&status=nope").expect(400);
    await request(app())
      .get("/api/octa/whatsapp/delivery?from=2026-11-01&to=2026-11-30")
      .set(as("uh"))
      .expect(403);
  });
  it("counts a day's messages by status", async () => {
    await waHooks.delivery.record(rec());
    await waHooks.delivery.record(
      rec({ id: "d2", messageId: "wamid.2", at: "2026-11-30T06:00:00.000Z" }),
    );
    await waHooks.delivery.onStatus({
      messageId: "wamid.2",
      status: "delivered",
      at: "2026-11-30T06:01:00Z",
    });
    expect(await waHooks.delivery.countsForDay("2026-11-30")).toEqual({
      sent: 1,
      delivered: 1,
    });
    expect(await waHooks.delivery.countsForDay("2026-11-29")).toEqual({});
  });
});

describe("W3 screens", () => {
  const read = (p: string) =>
    readFileSync(
      new URL("../../web/public/octa/" + p, import.meta.url),
      "utf8",
    );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const boot = (admin: boolean) => {
    const asked: string[] = [];
    const ui = bootApp(undefined, {
      canAccessSettings: () => admin,
      request: async (path: string) => {
        if (path.startsWith("/api/octa/whatsapp")) asked.push(path);
        if (path.endsWith("/switch"))
          return { value: { enabled: false }, version: 0 };
        if (path.includes("/recipients"))
          return {
            recipients: [
              {
                userId: "uh",
                displayName: "<img src=x onerror=alert(1)>",
                role: "unit-head",
                units: ["hitech"],
                number: "******1111",
                numberValid: true,
                consent: { state: "opted_in", at: "2026-11-30T05:00:00Z" },
                version: 1,
              },
            ],
            me: "boss",
          };
        if (path.includes("/delivery"))
          return {
            records: [
              {
                id: "d1",
                at: "2026-11-30T05:00:00Z",
                name: "Unit head",
                number: "******1111",
                templateId: "unit-alert",
                templateVersion: 2,
                reason: { kind: "test", by: "boss" },
                status: "read",
                trail: [
                  { status: "sent", at: "2026-11-30T05:00:00Z" },
                  { status: "read", at: "2026-11-30T05:02:00Z" },
                ],
              },
            ],
            truncated: false,
          };
        if (path.includes("/me/consent"))
          return {
            number: "******1111",
            numberValid: true,
            active: true,
            consent: { state: "none" },
            version: 0,
          };
        return {};
      },
    });
    runInContext(read("wa-admin.js"), ui.context);
    runInContext(read("wa-recipients.js"), ui.context);
    ui.run("renderSettings()");
    return { ...ui, asked };
  };
  it("fills the Recipients tab for admins, escaped and masked", async () => {
    const { run, node } = boot(true);
    run("OCTA_WA.show('recipients')");
    await tick();
    await tick();
    const html = node("wa-panel").innerHTML as string;
    expect(html).toContain("******1111");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).toContain("Test send to me");
  });
  it("fills the Delivery log tab with the status trail", async () => {
    const { run, node, asked } = boot(true);
    run("OCTA_WA.show('log')");
    await tick();
    await tick();
    expect(
      asked.some((p) => p.startsWith("/api/octa/whatsapp/delivery?")),
    ).toBe(true);
    const html = node("wa-log-table").innerHTML as string;
    expect(html).toContain("sent");
    expect(html).toContain("read");
    expect(html).toContain("unit-alert v2");
  });
  it("renders nothing of the admin tabs for anyone else", async () => {
    const { run, asked } = boot(false);
    run(
      "var p = { innerHTML: 'x' }; OCTA_WA_RECIPIENTS.renderRecipients(p); OCTA_WA_RECIPIENTS.renderLog(p); globalThis.__p = p.innerHTML",
    );
    await tick();
    expect(run("__p")).toBe("");
    expect(asked).toEqual([]);
  });
  it("opens My WhatsApp for any signed-in user from their own record", async () => {
    const { run, node, asked } = boot(false);
    run("OCTA_WA_RECIPIENTS.openMine()");
    await tick();
    await tick();
    expect(asked).toEqual(["/api/octa/whatsapp/me/consent"]);
    expect(node("wa-mine-body").innerHTML).toContain("******1111");
  });
  it("puts My WhatsApp in the user menu", () => {
    expect(
      read("runtime.js").includes("window.OCTA_WA_RECIPIENTS?.openMine?.()"),
    ).toBe(true);
  });
});
