// Lane am-wa-push: C1 free text inside the reply window, C3 quick-reply payloads on a template send, and the
// webhook handing taps to the staff channel. Meta is the fake or an injected fetch, never Meta itself.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { notConfigured, wa, WaError } from "../src/octa/whatsapp/connector.js";
import { fakeMeta, type FakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import { graphConnector, metaHttp } from "../src/octa/whatsapp/meta-client.js";
import { setWaSecretsLoader } from "../src/octa/whatsapp/secrets.js";
import {
  checkText,
  sendLimits,
  sendTextWhatsApp,
  SESSION_TEXT_ID,
} from "../src/octa/whatsapp/send.js";
import { staffHooks } from "../src/octa/whatsapp/webhook.js";
import type {
  DeliveryRecord,
  SendRequest,
  TemplateVersion,
  TextSendRequest,
} from "../src/octa/whatsapp/types.js";
import { freshStore, waApp } from "./wa-harness.js";

const saved = {
  db: deps.db,
  now: deps.now,
  connector: wa.connector,
  fetch: metaHttp.fetch,
  templates: { ...waHooks.templates },
  recipients: { ...waHooks.recipients },
  delivery: { ...waHooks.delivery },
  hourlyMax: sendLimits.hourlyMax,
  inbound: staffHooks.inbound,
};
let mem: ReturnType<typeof freshStore>;
let meta: FakeMeta;
let records: DeliveryRecord[];
let recipient: "ok" | "opted_out" | "no_consent";
let sendable: TemplateVersion | null;

const template = (over: Partial<TemplateVersion> = {}): TemplateVersion => ({
  templateId: "tpl-staff",
  version: 1,
  metaName: "staff_new_action",
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "New action: {{kpi_name}}",
  buttons: [],
  fields: ["kpi_name"],
  status: "approved",
  metaStatus: "APPROVED",
  madeBy: "boss",
  madeAt: "2026-12-01T00:00:00Z",
  ...over,
});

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

beforeEach(() => {
  mem = freshStore();
  meta = fakeMeta();
  wa.connector = meta.connector;
  records = [];
  recipient = "ok";
  sendable = template();
  setWaSecretsLoader(async () => ({
    accessToken: "EAAG-token",
    appSecret: meta.appSecret,
    verifyToken: "v",
  }));
  Object.assign(waHooks.templates, {
    sendable: async (id: string) =>
      sendable?.templateId === id ? sendable : null,
  });
  Object.assign(waHooks.recipients, {
    check: async () =>
      recipient === "ok"
        ? { ok: true, phoneE164: "+919800000001", numberTail: "0001" }
        : { ok: false, reasonCode: recipient },
  });
  Object.assign(waHooks.delivery, {
    record: async (r: DeliveryRecord) => void records.push(structuredClone(r)),
  });
});
afterEach(() => {
  deps.db = saved.db;
  deps.now = saved.now;
  wa.connector = saved.connector;
  metaHttp.fetch = saved.fetch;
  Object.assign(waHooks.templates, saved.templates);
  Object.assign(waHooks.recipients, saved.recipients);
  Object.assign(waHooks.delivery, saved.delivery);
  sendLimits.hourlyMax = saved.hourlyMax;
  staffHooks.inbound = saved.inbound;
  setWaSecretsLoader();
});

const text = (over: Partial<TextSendRequest> = {}): TextSendRequest => ({
  userId: "slm1",
  body: "Accepted: Call back the 12 open leads.",
  reason: { kind: "trigger", triggerId: "staff-wa", version: 1 },
  requestKey: "staff:abc:t",
  ...over,
});

describe("C1 MetaConnector.sendText over the Graph API", () => {
  type Call = { url: string; init: RequestInit };
  let calls: Call[];
  let answers: Response[];
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  beforeEach(async () => {
    calls = [];
    answers = [];
    metaHttp.fetch = async (url, init) => {
      calls.push({ url, init });
      return answers.shift() ?? json(200, {});
    };
    await deps.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: WA_KEYS.connection,
          sk: "CURRENT",
          version: 1,
          value: {
            wabaId: "102000000000001",
            phoneNumberId: "103000000000002",
            appId: "104000000000003",
            graphVersion: "v21.0",
          },
        },
      },
    ]);
  });

  it("sends plain text as type text, with no link preview", async () => {
    answers.push(json(200, { messages: [{ id: "wamid.T1" }] }));
    const r = await graphConnector().sendText({
      to: "+919800000001",
      body: "Hello",
      requestKey: "k",
    });
    expect(r).toEqual({ messageId: "wamid.T1" });
    expect(calls[0]!.url).toBe(
      "https://graph.facebook.com/v21.0/103000000000002/messages",
    );
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919800000001",
      type: "text",
      text: { body: "Hello", preview_url: false },
    });
  });
  it("sends reply buttons as an interactive button message", async () => {
    answers.push(json(200, { messages: [{ id: "wamid.T2" }] }));
    await graphConnector().sendText({
      to: "+919800000001",
      body: "New action",
      buttons: [
        { id: "accept:A-1", title: "Accept" },
        { id: "discuss:A-1", title: "Discuss" },
      ],
      requestKey: "k",
    });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919800000001",
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "New action" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "accept:A-1", title: "Accept" } },
            { type: "reply", reply: { id: "discuss:A-1", title: "Discuss" } },
          ],
        },
      },
    });
  });
  it("C3: carries a payload per quick-reply button and the URL button's own index", async () => {
    answers.push(json(200, { messages: [{ id: "wamid.T3" }] }));
    await graphConnector().sendTemplate({
      to: "+919800000001",
      template: { name: "staff_new_action", language: "en" },
      params: ["x"],
      buttonSuffix: "abc",
      buttonSuffixIndex: 2,
      quickReplies: [
        { index: 0, payload: "accept:A-1" },
        { index: 1, payload: "discuss:A-1" },
      ],
      requestKey: "k",
    });
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.template.components.slice(1)).toEqual([
      {
        type: "button",
        sub_type: "url",
        index: "2",
        parameters: [{ type: "text", text: "abc" }],
      },
      {
        type: "button",
        sub_type: "quick_reply",
        index: "0",
        parameters: [{ type: "payload", payload: "accept:A-1" }],
      },
      {
        type: "button",
        sub_type: "quick_reply",
        index: "1",
        parameters: [{ type: "payload", payload: "discuss:A-1" }],
      },
    ]);
  });
  it("reads Meta's window-closed answer (131047) as a refusal code, and a 5xx on a text as uncertain", async () => {
    answers.push(
      json(400, { error: { code: 131047, message: "Re-engagement message" } }),
    );
    const e = await graphConnector()
      .sendText({ to: "+919800000001", body: "Hi", requestKey: "k" })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WaError);
    expect(e).toMatchObject({ code: "meta_rejected", metaCode: 131047 });
    answers.push(json(503, {}));
    expect(
      await graphConnector()
        .sendText({ to: "+919800000001", body: "Hi", requestKey: "k2" })
        .catch((x: WaError) => x.code),
    ).toBe("uncertain");
  });
  it("is refused by the not-configured connector", async () => {
    await expect(
      notConfigured.sendText({ to: "+91", body: "x", requestKey: "k" }),
    ).rejects.toMatchObject({ code: "not_configured" });
  });
});

describe("C1 sendTextWhatsApp: the platform's free-text send", () => {
  it("is installed as waHooks.sendText by the connector routes", async () => {
    await import("../src/octa/whatsapp/connector-routes.js");
    expect(waHooks.sendText).toBe(sendTextWhatsApp);
  });
  it("sends nothing while WhatsApp is switched off, and keeps the key", async () => {
    expect(await sendTextWhatsApp(text())).toMatchObject({
      status: "switched_off",
    });
    expect(meta.sent).toEqual([]);
    await switchOn();
    expect(await sendTextWhatsApp(text())).toMatchObject({ status: "sent" });
  });
  it("sends text with buttons once per key; the log holds no body", async () => {
    await switchOn();
    const r = await sendTextWhatsApp(
      text({ buttons: [{ id: "accept:A-1", title: "Accept" }] }),
    );
    expect(r).toMatchObject({ status: "sent" });
    expect(meta.calls.map((c) => c.op)).toEqual(["sendText"]);
    expect(meta.sent[0]!.input).toMatchObject({
      to: "+919800000001",
      buttons: [{ id: "accept:A-1", title: "Accept" }],
    });
    expect(await sendTextWhatsApp(text())).toEqual(r);
    expect(meta.sent).toHaveLength(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      templateId: SESSION_TEXT_ID,
      status: "sent",
      numberTail: "0001",
    });
    const stored = JSON.stringify(mem.items(deps.tables.config));
    expect(stored).not.toContain("open leads");
    expect(stored).not.toContain("9800000001");
  });
  it("never messages someone who opted out (or, while required, has not opted in)", async () => {
    await switchOn();
    recipient = "opted_out";
    expect(await sendTextWhatsApp(text())).toMatchObject({
      status: "refused",
      reasonCode: "opted_out",
    });
    recipient = "no_consent";
    expect(
      await sendTextWhatsApp(text({ requestKey: "staff:abc:t2" })),
    ).toMatchObject({ status: "refused", reasonCode: "no_consent" });
    expect(meta.sent).toEqual([]);
  });
  it("refuses a window Meta says is closed, with window_closed", async () => {
    await switchOn();
    meta.connector.sendText = async () => {
      throw new WaError("meta_rejected", 131047);
    };
    expect(await sendTextWhatsApp(text())).toMatchObject({
      status: "refused",
      reasonCode: "window_closed",
    });
  });
  it("draws on the hour's budget", async () => {
    await switchOn();
    sendLimits.hourlyMax = 1;
    expect(await sendTextWhatsApp(text())).toMatchObject({ status: "sent" });
    expect(
      await sendTextWhatsApp(text({ requestKey: "staff:abc:t2" })),
    ).toMatchObject({ status: "refused", reasonCode: "hourly_budget_reached" });
  });
  it("refuses bodies and buttons Meta would refuse", async () => {
    expect(checkText("  ", undefined)).toBe("text_missing");
    expect(checkText("x".repeat(4097), undefined)).toBe("text_too_long");
    expect(checkText("x".repeat(1025), [{ id: "a", title: "A" }])).toBe(
      "text_too_long",
    );
    expect(checkText("ok\nfine", undefined)).toBeNull();
    const b = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `b${i}`, title: `B${i}` }));
    expect(checkText("ok", b(4))).toBe("too_many_buttons");
    expect(checkText("ok", [{ id: "a", title: "x".repeat(21) }])).toBe(
      "button_invalid",
    );
    expect(checkText("ok", [{ id: "x".repeat(257), title: "A" }])).toBe(
      "button_invalid",
    );
    expect(
      checkText("ok", [
        { id: "a", title: "A" },
        { id: "a", title: "B" },
      ]),
    ).toBe("button_invalid");
    await switchOn();
    expect(await sendTextWhatsApp(text({ buttons: b(4) }))).toMatchObject({
      status: "refused",
      reasonCode: "too_many_buttons",
    });
    expect(
      await sendTextWhatsApp({ ...text(), reason: { kind: "other" } } as never),
    ).toEqual({ status: "refused", reasonCode: "invalid_request" });
  });
});

describe("C3 template sends with quick-reply payloads", () => {
  const req = (over: Partial<SendRequest> = {}): SendRequest => ({
    userId: "slm1",
    templateId: "tpl-staff",
    values: { kpi_name: "Call back the open leads" },
    reason: { kind: "trigger", triggerId: "staff-wa", version: 1 },
    requestKey: "staff:q1",
    ...over,
  });
  it("maps payloads to the quick-reply buttons' indexes", async () => {
    await switchOn();
    const { sendWhatsApp } = await import("../src/octa/whatsapp/send.js");
    sendable = template({
      buttons: [
        { type: "phone", text: "Call desk", phone: "+914012345678" },
        { type: "quick_reply", text: "Accept" },
        { type: "quick_reply", text: "Discuss" },
      ],
    });
    expect(
      await sendWhatsApp(
        req({ quickReplyPayloads: ["accept:A-1", "discuss:A-1"] }),
      ),
    ).toMatchObject({ status: "sent" });
    expect(meta.sent[0]!.input).toMatchObject({
      quickReplies: [
        { index: 1, payload: "accept:A-1" },
        { index: 2, payload: "discuss:A-1" },
      ],
    });
    expect(
      await sendWhatsApp(
        req({ requestKey: "staff:q2", quickReplyPayloads: ["a", "b", "c"] }),
      ),
    ).toMatchObject({
      status: "refused",
      reasonCode: "quick_reply_payload_invalid",
    });
    // Without payloads Meta returns the button text: still sendable.
    expect(await sendWhatsApp(req({ requestKey: "staff:q3" }))).toMatchObject({
      status: "sent",
    });
    expect(meta.sent[1]!.input).not.toHaveProperty("quickReplies");
  });
});

describe("taps reach the staff channel through the webhook", () => {
  it("hands an interactive button_reply id and a template button payload over as the tap", async () => {
    const got: { button?: string; type: string; contextId?: string }[] = [];
    staffHooks.inbound = async (m) => {
      got.push({
        type: m.type,
        ...(m.button ? { button: m.button } : {}),
        ...(m.contextId ? { contextId: m.contextId } : {}),
      });
      return true;
    };
    const app = waApp(new Set(["boss"]));
    const post = (hook: { body: string; signature: string }) =>
      request(app)
        .post("/api/octa/whatsapp/webhook")
        .set("content-type", "application/json")
        .set("x-hub-signature-256", hook.signature)
        .send(hook.body)
        .expect(200);
    await post(
      meta.inboundButtonReply(
        "+919800000001",
        "accept:A-1",
        "Accept",
        "wamid.ctx",
      ),
    );
    await post(
      meta.inboundTemplateButton("+919800000001", "confirm:A-2", "Confirm"),
    );
    expect(got).toEqual([
      { type: "interactive", button: "accept:A-1", contextId: "wamid.ctx" },
      { type: "button", button: "confirm:A-2" },
    ]);
  });
});
