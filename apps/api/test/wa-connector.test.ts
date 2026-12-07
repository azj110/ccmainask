// Lane wa-connector: connection, Test connection, webhook, send, health (docs/whatsapp/PRD.md W1.1–W1.6).
// Meta is always the fake; secrets come from an injected loader, never AWS.
import { createHmac } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { notConfigured, wa } from "../src/octa/whatsapp/connector.js";
import { fakeMeta, type FakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { WA_CONNECTOR_KEYS } from "../src/octa/whatsapp/health.js";
import { waHooks, type WaHooks } from "../src/octa/whatsapp/hooks.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import { setWaSecretsLoader } from "../src/octa/whatsapp/secrets.js";
import { checkValues, sendLimits } from "../src/octa/whatsapp/send.js";
import type {
  DeliveryRecord,
  SendRequest,
  TemplateVersion,
} from "../src/octa/whatsapp/types.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["boss", "boss2"]);
const app = () => waApp(admins);
const saved = {
  now: deps.now,
  db: deps.db,
  connector: wa.connector,
  templates: { ...waHooks.templates },
  recipients: { ...waHooks.recipients },
  delivery: { ...waHooks.delivery },
  hourlyMax: sendLimits.hourlyMax,
};
const TOKEN = "EAAG-test-token-never-shown";
let mem: ReturnType<typeof freshStore>;
let meta: FakeMeta;

const template = (over: Partial<TemplateVersion> = {}): TemplateVersion => ({
  templateId: "tpl1",
  version: 2,
  metaName: "unit_alert_v2",
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "Hello {{unit.name}}, conversion {{unit.rate}}",
  buttons: [],
  fields: ["unit.name", "unit.rate"],
  status: "approved",
  metaStatus: "APPROVED",
  madeBy: "boss",
  madeAt: "2026-11-29T00:00:00Z",
  ...over,
});

/** What the other lanes' hooks saw. */
let seen: {
  records: DeliveryRecord[];
  statuses: unknown[];
  keywords: [string, string][];
  templateStatus: unknown[];
  templateQuality: unknown[];
};
let sendable: TemplateVersion | null;
let recipientOk = true;

function installHooks() {
  seen = {
    records: [],
    statuses: [],
    keywords: [],
    templateStatus: [],
    templateQuality: [],
  };
  sendable = template();
  recipientOk = true;
  const h: Pick<WaHooks, "templates" | "recipients" | "delivery"> = {
    templates: {
      sendable: async (id) => (sendable?.templateId === id ? sendable : null),
      onMetaStatus: async (e) => void seen.templateStatus.push(e),
      onMetaQuality: async (e) => void seen.templateQuality.push(e),
      countsByStatus: async () => ({ approved: 2, with_meta: 1 }),
    },
    recipients: {
      check: async () =>
        recipientOk
          ? { ok: true, phoneE164: "+919800000001", numberTail: "0001" }
          : { ok: false, reasonCode: "opted_out" },
      onKeyword: async (phone, kw) => void seen.keywords.push([phone, kw]),
    },
    delivery: {
      record: async (r) => void seen.records.push(structuredClone(r)),
      onStatus: async (e) => void seen.statuses.push(e),
      countsForDay: async () => ({ sent: 3, delivered: 2, failed: 1 }),
    },
  };
  Object.assign(waHooks.templates, h.templates);
  Object.assign(waHooks.recipients, h.recipients);
  Object.assign(waHooks.delivery, h.delivery);
}

const secrets = (over: Record<string, string | undefined> = {}) =>
  setWaSecretsLoader(async () => ({
    accessToken: TOKEN,
    appSecret: meta.appSecret,
    verifyToken: "verify-me",
    ...over,
  }));

async function switchOn(enabled = true) {
  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: WA_KEYS.switch,
        sk: "CURRENT",
        value: { enabled },
        version: 1,
      },
    },
  ]);
}
const goodConnection = {
  wabaId: "102000000000001",
  phoneNumberId: "103000000000002",
  appId: "104000000000003",
  graphVersion: "v21.0",
};
async function saveConnection() {
  await request(app())
    .put("/api/octa/whatsapp/connection")
    .set(as("boss"))
    .send({ value: goodConnection, expectedVersion: 0 })
    .expect(200);
}
const audits = (action: string) =>
  mem.items(deps.tables.config).filter((i) => i.action === action);
const everything = () => JSON.stringify(mem.items(deps.tables.config));

beforeEach(async () => {
  mem = freshStore();
  meta = fakeMeta();
  wa.connector = meta.connector;
  installHooks();
  secrets();
  sendLimits.hourlyMax = saved.hourlyMax;
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("boss2", { role: "admin", displayName: "Second admin" });
  await seed("ceo", { role: "cxo", displayName: "CEO" });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  wa.connector = saved.connector;
  Object.assign(waHooks.templates, saved.templates);
  Object.assign(waHooks.recipients, saved.recipients);
  Object.assign(waHooks.delivery, saved.delivery);
  sendLimits.hourlyMax = saved.hourlyMax;
  setWaSecretsLoader();
});

describe("W1.1 connection settings", () => {
  it("starts empty and shows only whether each secret is present", async () => {
    const r = await request(app())
      .get("/api/octa/whatsapp/connection")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toEqual({
      value: null,
      version: 0,
      secrets: { accessToken: true, appSecret: true, verifyToken: true },
      lastTestOkAt: null,
    });
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    secrets({ accessToken: undefined });
    const missing = await request(app())
      .get("/api/octa/whatsapp/connection")
      .set(as("boss"))
      .expect(200);
    expect(missing.body.secrets.accessToken).toBe(false);
  });
  it("saves versioned and audited, and refuses stale versions and bad bodies", async () => {
    await saveConnection();
    const r = await request(app())
      .get("/api/octa/whatsapp/connection")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toMatchObject({ value: goodConnection, version: 1 });
    await request(app())
      .put("/api/octa/whatsapp/connection")
      .set(as("boss2"))
      .send({
        value: { ...goodConnection, graphVersion: "v22.0" },
        expectedVersion: 0,
      })
      .expect(409);
    await request(app())
      .put("/api/octa/whatsapp/connection")
      .set(as("boss2"))
      .send({
        value: { ...goodConnection, graphVersion: "v22.0" },
        expectedVersion: 1,
      })
      .expect(200);
    expect(
      audits("whatsapp.connection").map((a) => [a.actor, a.detail]),
    ).toEqual([
      [
        "boss",
        {
          version: 1,
          changed: ["wabaId", "phoneNumberId", "appId", "graphVersion"],
        },
      ],
      ["boss2", { version: 2, changed: ["graphVersion"] }],
    ]);
    const stored = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === WA_KEYS.connection)
      .map((i) => i.sk)
      .sort();
    expect(stored).toEqual(["CURRENT", "V#0000000001", "V#0000000002"]);
    for (const value of [
      { ...goodConnection, wabaId: "abc" },
      { ...goodConnection, graphVersion: "21" },
      { ...goodConnection, accessToken: "x" },
      { wabaId: goodConnection.wabaId },
    ])
      await request(app())
        .put("/api/octa/whatsapp/connection")
        .set(as("boss"))
        .send({ value, expectedVersion: 2 })
        .expect(400);
  });
  it("is admin-only and needs the mutation header to save", async () => {
    await request(app())
      .get("/api/octa/whatsapp/connection")
      .set(as("ceo"))
      .expect(403);
    await request(app())
      .put("/api/octa/whatsapp/connection")
      .set(as("boss", false))
      .send({ value: goodConnection, expectedVersion: 0 })
      .expect(403);
    await request(app())
      .get("/api/octa/whatsapp/health")
      .set(as("ceo"))
      .expect(403);
    await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("ceo"))
      .send({})
      .expect(403);
  });
});

describe("W1.2 Test connection", () => {
  it("shows the number's health and stores the last success", async () => {
    const r = await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    expect(r.body).toMatchObject({
      ok: true,
      health: {
        displayName: "Prodigy Health CarePro",
        verifiedNameStatus: "APPROVED",
        quality: "GREEN",
        messagingLimit: "TIER_250",
      },
      testedAt: "2026-11-30T05:30:00.000Z",
    });
    const c = await request(app())
      .get("/api/octa/whatsapp/connection")
      .set(as("boss"))
      .expect(200);
    expect(c.body.lastTestOkAt).toBe("2026-11-30T05:30:00.000Z");
    expect(audits("whatsapp.connection_test").map((a) => a.detail)).toEqual([
      { ok: true },
    ]);
  });
  it("gives a plain reason for each failure and never the token", async () => {
    for (const code of [
      "token_rejected",
      "wrong_id",
      "meta_unreachable",
    ] as const) {
      meta.failNext("getPhoneHealth", code);
      const r = await request(app())
        .post("/api/octa/whatsapp/connection/test")
        .set(as("boss"))
        .send({})
        .expect(200);
      expect(r.body).toMatchObject({ ok: false, reason: code });
      expect(r.text).not.toContain(TOKEN);
    }
    expect(everything()).not.toContain(TOKEN);
  });
  it("says no settings, then no token, when the real connector cannot be set up", async () => {
    wa.connector = notConfigured;
    const none = await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    expect(none.body).toMatchObject({ ok: false, reason: "not_configured" });
    await saveConnection();
    secrets({ accessToken: undefined });
    const noToken = await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    expect(noToken.body).toMatchObject({ ok: false, reason: "token_missing" });
    expect(wa.connector).toBe(notConfigured);
  });
  it("keeps the last success when a later test fails", async () => {
    await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    meta.failNext("getPhoneHealth", "token_rejected");
    await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    const h = await request(app())
      .get("/api/octa/whatsapp/health")
      .set(as("boss"))
      .expect(200);
    expect(h.body.lastTest).toEqual({
      okAt: "2026-11-30T05:30:00.000Z",
      failedAt: "2026-11-30T05:30:00.000Z",
      reason: "token_rejected",
    });
    expect(h.body.phone.quality).toBe("GREEN");
  });
});

describe("W1.3 webhook verification", () => {
  const verify = (q: string) =>
    request(app()).get(`/api/octa/whatsapp/webhook?${q}`);
  it("returns the challenge as text for the right verify token", async () => {
    const r = await verify(
      "hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=verify-me",
    ).expect(200);
    expect(r.text).toBe("1158201444");
    expect(r.headers["content-type"]).toMatch(/^text\/plain/);
  });
  it("refuses a wrong token, a wrong mode, a missing or odd challenge", async () => {
    for (const q of [
      "hub.mode=subscribe&hub.challenge=1&hub.verify_token=wrong",
      "hub.mode=subscribe&hub.challenge=1&hub.verify_token=verify-mee",
      "hub.mode=unsubscribe&hub.challenge=1&hub.verify_token=verify-me",
      "hub.mode=subscribe&hub.verify_token=verify-me",
      "hub.mode=subscribe&hub.challenge=%3Cscript%3E&hub.verify_token=verify-me",
      "hub.mode=subscribe&hub.challenge=1&hub.verify_token=verify-me&hub.verify_token=x",
      "",
    ])
      expect((await verify(q)).status, q).toBe(403);
  });
  it("answers not configured while the verify token is missing", async () => {
    secrets({ verifyToken: undefined });
    await verify(
      "hub.mode=subscribe&hub.challenge=1&hub.verify_token=verify-me",
    ).expect(501);
  });
});

describe("W1.4 webhook events", () => {
  const post = (hook: { body: string; signature: string }, sig?: string) =>
    request(app())
      .post("/api/octa/whatsapp/webhook")
      .set("content-type", "application/json")
      .set("x-hub-signature-256", sig ?? hook.signature)
      .send(hook.body);
  const webhookItems = () =>
    mem.items(deps.tables.config).filter((i) => i.pk === WA_KEYS.webhook);

  it("refuses no signature, a wrong one, or a body changed after signing, and stores nothing", async () => {
    const hook = meta.inboundText("+919800000001", "STOP");
    const before = everything();
    await request(app())
      .post("/api/octa/whatsapp/webhook")
      .set("content-type", "application/json")
      .send(hook.body)
      .expect(401);
    await post(hook, "sha256=" + "0".repeat(64)).expect(401);
    await post(hook, hook.signature.replace("sha256=", "sha1=")).expect(401);
    await post({
      body: hook.body.replace("STOP", "START"),
      signature: hook.signature,
    }).expect(401);
    const other = fakeMeta({ appSecret: "someone-else" });
    await post(other.inboundText("+919800000001", "STOP")).expect(401);
    expect(everything()).toBe(before);
    expect(seen.keywords).toEqual([]);
  });
  it("answers not configured while the app secret is missing", async () => {
    secrets({ appSecret: undefined });
    await post(meta.statusWebhook("wamid.1", "read")).expect(501);
    expect(webhookItems()).toEqual([]);
  });
  it("passes delivery statuses to the delivery log, with Meta's code on failure", async () => {
    await post(meta.statusWebhook("wamid.1", "delivered")).expect(200);
    await post(meta.statusWebhook("wamid.1", "failed", 131026)).expect(200);
    expect(seen.statuses).toEqual([
      {
        messageId: "wamid.1",
        status: "delivered",
        at: "2025-11-30T05:20:00.000Z",
      },
      {
        messageId: "wamid.1",
        status: "failed",
        at: "2025-11-30T05:20:00.000Z",
        reasonCode: "meta_131026",
      },
    ]);
    expect(
      webhookItems().find((i) => i.sk === WA_CONNECTOR_KEYS.webhookLastSk)?.at,
    ).toBe("2026-11-30T05:30:00.000Z");
  });
  it("passes template status and quality changes to the templates lane", async () => {
    await meta.connector.createTemplate({
      name: "unit_alert_v2",
      language: "en",
      category: "utility",
      components: [],
    });
    await post(
      meta.templateWebhook("unit_alert_v2", "REJECTED", "INVALID_FORMAT"),
    ).expect(200);
    await post(meta.templateWebhook("unit_alert_v2", "APPROVED")).expect(200);
    expect(seen.templateStatus).toEqual([
      expect.objectContaining({
        metaName: "unit_alert_v2",
        status: "REJECTED",
        reason: "INVALID_FORMAT",
      }),
      expect.not.objectContaining({ reason: expect.anything() }),
    ]);
    expect((seen.templateStatus[0] as { metaId: string }).metaId).toMatch(
      /^tpl\./,
    );
    const quality = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "w",
          changes: [
            {
              field: "message_template_quality_update",
              value: {
                previous_quality_score: "GREEN",
                new_quality_score: "YELLOW",
                message_template_id: 12345,
                message_template_name: "unit_alert_v2",
              },
            },
          ],
        },
      ],
    };
    await post(signed(quality)).expect(200);
    expect(seen.templateQuality).toEqual([
      { metaId: "12345", metaName: "unit_alert_v2", quality: "YELLOW" },
    ]);
  });
  it("acts on exactly STOP or START in any case, and only counts anything else, never storing text", async () => {
    for (const text of [
      "STOP",
      " stop ",
      "Start",
      "stop please",
      "Hi, my UHID is 123",
    ])
      await post(meta.inboundText("+919800000001", text)).expect(200);
    expect(seen.keywords).toEqual([
      ["+919800000001", "STOP"],
      ["+919800000001", "STOP"],
      ["+919800000001", "START"],
    ]);
    const counts = webhookItems().filter((i) => i.sk.startsWith("IN#"));
    expect(counts.map((i) => [i.sk, i.count])).toEqual([
      ["IN#2026-11-30#text", 2],
    ]);
    expect(everything()).not.toContain("UHID");
    expect(everything()).not.toContain("please");
    expect(everything()).not.toContain("919800000001");
  });
  it("counts other message types by type", async () => {
    const image = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "w",
          changes: [
            {
              field: "messages",
              value: {
                messages: [
                  { from: "919800000001", type: "image", image: { id: "m" } },
                  { from: "919800000001", type: "Weird Type!" },
                ],
              },
            },
          ],
        },
      ],
    };
    await post(signed(image)).expect(200);
    expect(
      webhookItems()
        .filter((i) => i.sk.startsWith("IN#"))
        .map((i) => i.sk)
        .sort(),
    ).toEqual(["IN#2026-11-30#image", "IN#2026-11-30#other"]);
  });
  it("refuses a signed body that is not JSON", async () => {
    await post(signedRaw("not json")).expect(400);
  });
});

function signedRaw(body: string) {
  return {
    body,
    signature:
      "sha256=" +
      createHmac("sha256", meta.appSecret).update(body).digest("hex"),
  };
}
function signed(payload: unknown) {
  return signedRaw(JSON.stringify(payload));
}

describe("W1.6 send", () => {
  const req = (over: Partial<SendRequest> = {}): SendRequest => ({
    userId: "uh",
    templateId: "tpl1",
    values: { "unit.name": "Hitech", "unit.rate": "41%" },
    reason: { kind: "test", by: "boss" },
    requestKey: "test:boss:1",
    ...over,
  });
  const send = (over: Partial<SendRequest> = {}) => waHooks.send(req(over));

  it("is the connector lane's send path", async () => {
    // Integrator 2026-12-07: the staff share guard (am-staff-wa) may wrap it; the chain ends in sendWhatsApp.
    let send: { name: string; wraps?: unknown } = waHooks.send;
    while (typeof send.wraps === "function") send = send.wraps as typeof send;
    expect(send.name).toBe("sendWhatsApp");
  });
  it("sends nothing while switched off, and does not use up the key", async () => {
    const r = await send();
    expect(r).toMatchObject({
      status: "switched_off",
      reasonCode: "switched_off",
    });
    expect(meta.sent).toEqual([]);
    expect(seen.records.map((x) => x.status)).toEqual(["switched_off"]);
    await switchOn();
    expect((await send()).status).toBe("sent");
  });
  it("refuses an image-header template plainly instead of letting Meta fail it", async () => {
    await switchOn();
    sendable = template({ header: { type: "image" } });
    expect(await send()).toMatchObject({
      status: "refused",
      reasonCode: "image_header_unsupported",
    });
    expect(meta.sent).toEqual([]);
  });
  it("sends an approved template with its values in order, and records it", async () => {
    await switchOn();
    const r = await send();
    expect(r).toMatchObject({
      status: "sent",
      messageId: expect.stringMatching(/^wamid\./),
    });
    expect(meta.sent).toHaveLength(1);
    expect(meta.sent[0]!.input).toMatchObject({
      to: "+919800000001",
      template: { name: "unit_alert_v2", language: "en" },
      params: ["Hitech", "41%"],
      requestKey: "test:boss:1",
    });
    expect(seen.records).toEqual([
      expect.objectContaining({
        requestKey: "test:boss:1",
        userId: "uh",
        numberTail: "0001",
        templateId: "tpl1",
        templateVersion: 2,
        status: "sent",
        messageId: (r as { messageId: string }).messageId,
      }),
    ]);
    const audit = audits("whatsapp.send");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toBe("boss");
    expect(JSON.stringify(audit)).not.toContain("Hitech");
    expect(JSON.stringify(audit)).not.toContain("9800000001");
  });
  it("never sends twice for the same request key", async () => {
    await switchOn();
    const first = await send();
    const again = await send();
    expect(again).toEqual(first);
    expect(meta.sent).toHaveLength(1);
    expect(seen.records).toHaveLength(1);
  });
  it("records uncertain and never resends it on retry", async () => {
    await switchOn();
    meta.failNext("sendTemplate", "uncertain");
    const r = await send();
    expect(r).toMatchObject({ status: "uncertain", reasonCode: "uncertain" });
    expect(await send()).toEqual(r);
    expect(meta.calls.filter((c) => c.op === "sendTemplate")).toHaveLength(1);
  });
  it("records Meta's refusal as failed with its code", async () => {
    await switchOn();
    meta.failNext("sendTemplate", "meta_rejected");
    expect(await send()).toMatchObject({
      status: "failed",
      reasonCode: "meta_100",
    });
    meta.failNext("sendTemplate", "token_rejected");
    expect(await send({ requestKey: "k2" })).toMatchObject({
      status: "failed",
      reasonCode: "token_rejected",
    });
  });
  it("refuses a recipient without consent and a template that is not sendable", async () => {
    await switchOn();
    recipientOk = false;
    expect(await send()).toMatchObject({
      status: "refused",
      reasonCode: "opted_out",
    });
    recipientOk = true;
    sendable = null;
    expect(await send({ requestKey: "k2" })).toMatchObject({
      status: "refused",
      reasonCode: "template_not_sendable",
    });
    expect(meta.sent).toEqual([]);
  });
  it("refuses values Meta would reject or that are not the template's (LOW-3)", async () => {
    await switchOn();
    const bad: [Record<string, string>, string][] = [
      [{ "unit.name": "Hitech" }, "value_missing"],
      [{ "unit.name": "Hitech", "unit.rate": " " }, "value_missing"],
      [
        { "unit.name": "Hitech", "unit.rate": "41%", "patient.name": "X" },
        "value_unknown_field",
      ],
      [{ "unit.name": "x".repeat(201), "unit.rate": "41%" }, "value_too_long"],
      [{ "unit.name": "Hi\ntech", "unit.rate": "41%" }, "value_bad_characters"],
      [{ "unit.name": "Hi\ttech", "unit.rate": "41%" }, "value_bad_characters"],
      [
        { "unit.name": "Hi     tech", "unit.rate": "41%" },
        "value_bad_characters",
      ],
    ];
    let n = 0;
    for (const [values, code] of bad)
      expect(
        await send({ values, requestKey: `bad${++n}` }),
        code,
      ).toMatchObject({
        status: "refused",
        reasonCode: code,
      });
    expect(meta.sent).toEqual([]);
    expect(
      checkValues(template(), {
        "unit.name": "x".repeat(200),
        "unit.rate": "1",
      }).ok,
    ).toBe(true);
  });
  it("fills a URL button suffix from its field", async () => {
    await switchOn();
    sendable = template({
      buttons: [
        {
          type: "url",
          text: "Open",
          url: "https://x/{{1}}",
          suffixField: "link.id",
        },
      ],
    });
    await send({
      values: { "unit.name": "Hitech", "unit.rate": "41%", "link.id": "abc" },
    });
    expect(meta.sent[0]!.input).toMatchObject({ buttonSuffix: "abc" });
  });
  it("uploads a PDF first for a document header, and refuses a missing or fake one", async () => {
    await switchOn();
    sendable = template({ header: { type: "document" } });
    expect(await send()).toMatchObject({
      status: "refused",
      reasonCode: "document_missing",
    });
    expect(
      await send({
        requestKey: "k2",
        document: {
          filename: "report.pdf",
          bytes: new TextEncoder().encode("hello"),
        },
      }),
    ).toMatchObject({ status: "refused", reasonCode: "document_invalid" });
    const r = await send({
      requestKey: "k3",
      document: {
        filename: "report.pdf",
        bytes: new TextEncoder().encode("%PDF-1.7 x"),
      },
    });
    expect(r.status).toBe("sent");
    expect(meta.calls.map((c) => c.op)).toEqual([
      "uploadMedia",
      "sendTemplate",
    ]);
    expect(meta.sent[0]!.input).toMatchObject({
      headerMediaId: expect.stringMatching(/^media\./),
      headerFilename: "report.pdf",
    });
    sendable = template();
    expect(
      await send({
        requestKey: "k4",
        document: {
          filename: "report.pdf",
          bytes: new TextEncoder().encode("%PDF-1.7 x"),
        },
      }),
    ).toMatchObject({ status: "refused", reasonCode: "document_unexpected" });
  });
  it("records a failed upload as failed and sends nothing", async () => {
    await switchOn();
    sendable = template({ header: { type: "document" } });
    meta.failNext("uploadMedia", "meta_unreachable");
    expect(
      await send({
        document: {
          filename: "r.pdf",
          bytes: new TextEncoder().encode("%PDF-1.7"),
        },
      }),
    ).toMatchObject({
      status: "failed",
      reasonCode: "upload_meta_unreachable",
    });
    expect(meta.sent).toEqual([]);
  });
  it("stops at the hourly budget", async () => {
    await switchOn();
    sendLimits.hourlyMax = 2;
    expect((await send({ requestKey: "a" })).status).toBe("sent");
    expect((await send({ requestKey: "b" })).status).toBe("sent");
    expect(await send({ requestKey: "c" })).toMatchObject({
      status: "refused",
      reasonCode: "hourly_budget_reached",
    });
    expect(meta.sent).toHaveLength(2);
  });
  it("refuses a malformed request without recording anything", async () => {
    await switchOn();
    expect(await send({ requestKey: "has space" })).toMatchObject({
      status: "refused",
      reasonCode: "invalid_request",
    });
    expect(seen.records).toEqual([]);
  });
  it("refuses with not_configured when no connector can be set up", async () => {
    await switchOn();
    wa.connector = notConfigured;
    expect(await send()).toMatchObject({
      status: "refused",
      reasonCode: "not_configured",
    });
  });
});

describe("W1.5 health panel", () => {
  it("shows token presence, last test, quality, tier, today's counts, templates and last webhook", async () => {
    await request(app())
      .post("/api/octa/whatsapp/connection/test")
      .set(as("boss"))
      .send({})
      .expect(200);
    await request(app())
      .post("/api/octa/whatsapp/webhook")
      .set("content-type", "application/json")
      .set(
        "x-hub-signature-256",
        meta.statusWebhook("wamid.9", "read").signature,
      )
      .send(meta.statusWebhook("wamid.9", "read").body)
      .expect(200);
    const r = await request(app())
      .get("/api/octa/whatsapp/health")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toMatchObject({
      day: "2026-11-30",
      connectionSaved: false,
      secrets: { accessToken: true, appSecret: true, verifyToken: true },
      lastTest: { okAt: "2026-11-30T05:30:00.000Z" },
      phone: { quality: "GREEN", messagingLimit: "TIER_250" },
      deliveriesToday: { sent: 3, delivered: 2, failed: 1 },
      templatesByStatus: { approved: 2, with_meta: 1 },
      lastWebhookAt: "2026-11-30T05:30:00.000Z",
      unavailable: [],
    });
    expect(r.text).not.toContain(TOKEN);
  });
  it("says unavailable instead of 0 when a lane cannot answer", async () => {
    waHooks.delivery.countsForDay = async () => {
      throw new Error("down");
    };
    const r = await request(app())
      .get("/api/octa/whatsapp/health")
      .set(as("boss"))
      .expect(200);
    expect(r.body.deliveriesToday).toBeNull();
    expect(r.body.unavailable).toEqual(["deliveries"]);
    expect(r.body.lastTest).toEqual({
      okAt: null,
      failedAt: null,
      reason: null,
    });
  });
});

describe("W1.3/W1.4 through the REST gate, end to end", () => {
  const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
  const rest = async (
    method: "GET" | "POST",
    query: Record<string, string[]> | null,
    body?: { body: string; signature: string },
  ) => {
    const { adaptRest, checkedAssets } = await import(
      "../src/nonclinical-rest.js"
    );
    const { createNonclinicalLambdaHandler } = await import(
      "../src/nonclinical-lambda.js"
    );
    const { createHash } = await import("node:crypto");
    const page = Buffer.from("<html></html>");
    const assets = checkedAssets({
      "/index.html": {
        body: page.toString("base64"),
        size: page.length,
        sha256: createHash("sha256").update(page).digest("hex"),
        mime: "text/html; charset=utf-8",
      },
    });
    const headers: Record<string, string> = { Host: host };
    if (body) {
      headers["Content-Type"] = "application/json";
      headers["X-Hub-Signature-256"] = body.signature;
    }
    return adaptRest(
      {
        httpMethod: method,
        path: "/api/octa/whatsapp/webhook",
        resource: "/{proxy+}",
        requestContext: {
          apiId: "abcdefghij",
          stage: "uat",
          domainName: host,
          httpMethod: method,
          identity: { sourceIp: "203.0.113.7" },
        },
        headers,
        multiValueHeaders: Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k, [v]]),
        ),
        multiValueQueryStringParameters: query,
        queryStringParameters: query
          ? Object.fromEntries(Object.entries(query).map(([k, v]) => [k, v[0]]))
          : null,
        body: body?.body ?? null,
        isBase64Encoded: false,
      },
      createNonclinicalLambdaHandler(() => waApp(admins), {
        allowedHost: host,
      }),
      {
        apiId: "abcdefghij",
        digests: [Buffer.alloc(32), Buffer.alloc(32)] as const,
        assets,
      },
    );
  };
  it("verifies Meta's subscription without Basic", async () => {
    const r = await rest("GET", {
      "hub.mode": ["subscribe"],
      "hub.challenge": ["424242"],
      "hub.verify_token": ["verify-me"],
    });
    expect([r.statusCode, r.body]).toEqual([200, "424242"]);
    const wrong = await rest("GET", {
      "hub.mode": ["subscribe"],
      "hub.challenge": ["424242"],
      "hub.verify_token": ["nope"],
    });
    expect(wrong.statusCode).toBe(403);
  });
  it("accepts a signed event and refuses an unsigned one", async () => {
    const hook = meta.inboundText("+919800000001", "STOP");
    expect((await rest("POST", null, hook)).statusCode).toBe(200);
    expect(seen.keywords).toEqual([["+919800000001", "STOP"]]);
    const forged = { body: hook.body, signature: "sha256=" + "a".repeat(64) };
    expect((await rest("POST", null, forged)).statusCode).toBe(401);
    expect(seen.keywords).toHaveLength(1);
  });
});
