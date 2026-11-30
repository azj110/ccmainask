// Lane wa-connector: the real Graph API connector, against an injected fetch (never Meta itself).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { notConfigured, wa, WaError } from "../src/octa/whatsapp/connector.js";
import { fakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import {
  configureConnector,
  graphConnector,
  metaFailure,
  metaHttp,
} from "../src/octa/whatsapp/meta-client.js";
import {
  checkedSecrets,
  loadWaSecretsFromSsm,
  setWaSecretsLoader,
  waSecrets,
} from "../src/octa/whatsapp/secrets.js";
import { freshStore } from "./wa-harness.js";

const TOKEN = "EAAG-secret-token";
const saved = {
  db: deps.db,
  now: deps.now,
  connector: wa.connector,
  fetch: metaHttp.fetch,
};
type Call = { url: string; init: RequestInit };
let calls: Call[];
let answers: (Response | Error)[];
let loads: number;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

async function saveConnection() {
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
}

beforeEach(async () => {
  freshStore();
  wa.connector = notConfigured;
  calls = [];
  answers = [];
  loads = 0;
  metaHttp.fetch = async (url, init) => {
    calls.push({ url, init });
    const next = answers.shift() ?? json(200, {});
    if (next instanceof Error) throw next;
    return next;
  };
  setWaSecretsLoader(async () => {
    loads++;
    return { accessToken: TOKEN, appSecret: "s", verifyToken: "v" };
  });
});
afterEach(() => {
  deps.db = saved.db;
  deps.now = saved.now;
  wa.connector = saved.connector;
  metaHttp.fetch = saved.fetch;
  setWaSecretsLoader();
});

describe("configureConnector", () => {
  it("installs the Graph connector only once settings and the token exist", async () => {
    expect(await configureConnector()).toMatchObject({
      missing: "not_configured",
    });
    expect(wa.connector).toBe(notConfigured);
    await saveConnection();
    setWaSecretsLoader(async () => ({ appSecret: "s" }));
    expect(await configureConnector()).toMatchObject({
      missing: "token_missing",
    });
    expect(wa.connector).toBe(notConfigured);
    setWaSecretsLoader(async () => ({ accessToken: TOKEN }));
    const ready = await configureConnector();
    expect(ready.missing).toBeUndefined();
    expect(wa.connector).not.toBe(notConfigured);
    // Token gone again: taken back out.
    setWaSecretsLoader(async () => ({}));
    await configureConnector();
    expect(wa.connector).toBe(notConfigured);
  });
  it("leaves an injected connector (the fake Meta) alone", async () => {
    const fake = fakeMeta().connector;
    wa.connector = fake;
    await saveConnection();
    expect((await configureConnector()).connector).toBe(fake);
    expect(wa.connector).toBe(fake);
  });
});

describe("Graph API calls", () => {
  beforeEach(saveConnection);

  it("reads phone health with the bearer token and the saved version and id", async () => {
    answers.push(
      json(200, {
        verified_name: "CARE Hospitals",
        name_status: "APPROVED",
        quality_rating: "GREEN",
        messaging_limit_tier: "TIER_1K",
        id: "103000000000002",
      }),
    );
    const health = await graphConnector().getPhoneHealth();
    expect(health).toEqual({
      displayName: "CARE Hospitals",
      verifiedNameStatus: "APPROVED",
      quality: "GREEN",
      messagingLimit: "TIER_1K",
    });
    expect(calls[0]!.url).toBe(
      "https://graph.facebook.com/v21.0/103000000000002?fields=verified_name,name_status,quality_rating,messaging_limit_tier",
    );
    expect(
      (calls[0]!.init.headers as Record<string, string>).authorization,
    ).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.init.redirect).toBe("error");
  });
  it("sends a template with document header, body params and URL suffix", async () => {
    answers.push(json(200, { messages: [{ id: "wamid.ABC" }] }));
    const r = await graphConnector().sendTemplate({
      to: "+919800000001",
      template: { name: "unit_alert_v2", language: "en" },
      params: ["Hitech", "41%"],
      headerMediaId: "777",
      headerFilename: "report.pdf",
      buttonSuffix: "abc",
      requestKey: "k1",
    });
    expect(r).toEqual({ messageId: "wamid.ABC" });
    expect(calls[0]!.url).toBe(
      "https://graph.facebook.com/v21.0/103000000000002/messages",
    );
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919800000001",
      type: "template",
      template: {
        name: "unit_alert_v2",
        language: { code: "en" },
        components: [
          {
            type: "header",
            parameters: [
              {
                type: "document",
                document: { id: "777", filename: "report.pdf" },
              },
            ],
          },
          {
            type: "body",
            parameters: [
              { type: "text", text: "Hitech" },
              { type: "text", text: "41%" },
            ],
          },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: "abc" }],
          },
        ],
      },
    });
  });
  it("creates templates on the business account in Meta's shape", async () => {
    answers.push(
      json(200, { id: "998877", status: "PENDING", category: "UTILITY" }),
    );
    const r = await graphConnector().createTemplate({
      name: "unit_alert_v1",
      language: "en",
      category: "utility",
      components: [
        {
          type: "header",
          format: "text",
          text: "Daily {{1}}",
          examples: ["Hitech"],
        },
        { type: "body", text: "Hello {{1}}", examples: ["Hitech"] },
        { type: "footer", text: "CARE" },
        {
          type: "buttons",
          buttons: [
            {
              type: "url",
              text: "Open",
              url: "https://x/{{1}}",
              example: "https://x/a",
            },
            { type: "phone", text: "Call", phone: "+914000000000" },
          ],
        },
      ],
    });
    expect(r).toEqual({ id: "998877", status: "PENDING" });
    expect(calls[0]!.url).toBe(
      "https://graph.facebook.com/v21.0/102000000000001/message_templates",
    );
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      name: "unit_alert_v1",
      language: "en",
      category: "UTILITY",
      components: [
        {
          type: "HEADER",
          format: "TEXT",
          text: "Daily {{1}}",
          example: { header_text: ["Hitech"] },
        },
        {
          type: "BODY",
          text: "Hello {{1}}",
          example: { body_text: [["Hitech"]] },
        },
        { type: "FOOTER", text: "CARE" },
        {
          type: "BUTTONS",
          buttons: [
            {
              type: "URL",
              text: "Open",
              url: "https://x/{{1}}",
              example: ["https://x/a"],
            },
            {
              type: "PHONE_NUMBER",
              text: "Call",
              phone_number: "+914000000000",
            },
          ],
        },
      ],
    });
  });
  it("uploads a built-in sample for a document or image header and sends its handle", async () => {
    answers.push(
      json(200, { id: "upload:MTphdHRhY2g?sig=ARZ" }),
      json(200, { h: "4::aGFuZGxl" }),
      json(200, { id: "998878", status: "PENDING" }),
    );
    await graphConnector().createTemplate({
      name: "daily_report_v1",
      language: "en",
      category: "utility",
      components: [
        { type: "header", format: "document" },
        { type: "body", text: "Report for {{1}}", examples: ["Hitech"] },
      ],
    });
    expect(calls.map((c) => c.url)).toEqual([
      "https://graph.facebook.com/v21.0/104000000000003/uploads?file_name=sample.pdf&file_length=" +
        String((calls[1]!.init.body as Uint8Array).length) +
        "&file_type=application%2Fpdf",
      "https://graph.facebook.com/v21.0/upload:MTphdHRhY2g?sig=ARZ",
      "https://graph.facebook.com/v21.0/102000000000001/message_templates",
    ]);
    const upload = calls[1]!.init;
    expect((upload.headers as Record<string, string>).authorization).toBe(
      `OAuth ${TOKEN}`,
    );
    expect((upload.headers as Record<string, string>).file_offset).toBe("0");
    expect(Buffer.from(upload.body as Uint8Array).toString("latin1")).toMatch(
      /^%PDF-/,
    );
    expect(JSON.parse(String(calls[2]!.init.body)).components[0]).toEqual({
      type: "HEADER",
      format: "DOCUMENT",
      example: { header_handle: ["4::aGFuZGxl"] },
    });
  });
  it("refuses a template when Meta gives no upload session", async () => {
    answers.push(json(200, { id: "../../me" }));
    await expect(
      graphConnector().createTemplate({
        name: "img_v1",
        language: "en",
        category: "utility",
        components: [{ type: "header", format: "image" }],
      }),
    ).rejects.toMatchObject({ code: "meta_rejected" });
    expect(calls).toHaveLength(1);
  });
  it("reads template status, reason and quality", async () => {
    answers.push(
      json(200, {
        status: "REJECTED",
        rejected_reason: "INVALID_FORMAT",
        quality_score: { score: "yellow" },
      }),
    );
    expect(await graphConnector().getTemplateStatus("998877")).toEqual({
      status: "REJECTED",
      reason: "INVALID_FORMAT",
      quality: "YELLOW",
    });
    await expect(
      graphConnector().getTemplateStatus("../me"),
    ).rejects.toMatchObject({
      code: "wrong_id",
    });
  });
  it("uploads media as multipart", async () => {
    answers.push(json(200, { id: "555" }));
    const r = await graphConnector().uploadMedia({
      filename: "r.pdf",
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.7"),
    });
    expect(r).toEqual({ mediaId: "555" });
    expect(calls[0]!.url).toMatch(/\/103000000000002\/media$/);
    expect(calls[0]!.init.body).toBeInstanceOf(FormData);
  });
});

describe("errors become reason codes, never text", () => {
  beforeEach(saveConnection);
  const err = (code: number, sub?: number, message = "secret echo") => ({
    error: { message, type: "OAuthException", code, error_subcode: sub },
  });

  it("maps Meta's answers", () => {
    expect(metaFailure(401, err(190), false).code).toBe("token_rejected");
    expect(metaFailure(400, err(190), false).code).toBe("token_rejected");
    expect(metaFailure(400, err(100, 33), false).code).toBe("wrong_id");
    expect(metaFailure(404, null, false).code).toBe("wrong_id");
    expect(metaFailure(429, null, true).code).toBe("rate_limited");
    expect(metaFailure(400, err(131056), true).code).toBe("rate_limited");
    expect(metaFailure(500, null, false).code).toBe("meta_unreachable");
    expect(metaFailure(500, null, true).code).toBe("uncertain");
    const rejected = metaFailure(400, err(131009), true);
    expect([rejected.code, rejected.metaCode]).toEqual([
      "meta_rejected",
      131009,
    ]);
    expect(rejected.message).toBe("meta_rejected");
  });
  it("forgets the token after a rejection, so the next call reads it again", async () => {
    answers.push(json(401, err(190)), json(200, { verified_name: "x" }));
    const c = graphConnector();
    await expect(c.getPhoneHealth()).rejects.toMatchObject({
      code: "token_rejected",
    });
    expect(loads).toBe(1);
    await c.getPhoneHealth();
    expect(loads).toBe(2);
  });
  it("treats a send that met a network error as uncertain, but not one that never left", async () => {
    answers.push(new TypeError("fetch failed"));
    const c = graphConnector();
    const input = {
      to: "+919800000001",
      template: { name: "t", language: "en" },
      params: [],
      requestKey: "k",
    };
    await expect(c.sendTemplate(input)).rejects.toMatchObject({
      code: "uncertain",
    });
    answers.push(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      }),
    );
    await expect(c.sendTemplate(input)).rejects.toMatchObject({
      code: "meta_unreachable",
    });
    answers.push(json(200, { messages: [] }));
    await expect(c.sendTemplate(input)).rejects.toMatchObject({
      code: "uncertain",
    });
    answers.push(new TypeError("fetch failed"));
    await expect(c.getPhoneHealth()).rejects.toMatchObject({
      code: "meta_unreachable",
    });
  });
  it("never logs a body, a token or a number", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answers.push(
      json(400, err(131009, undefined, "bad +919800000001 " + TOKEN)),
    );
    await expect(
      graphConnector().sendTemplate({
        to: "+919800000001",
        template: { name: "t", language: "en" },
        params: ["Hitech"],
        requestKey: "k",
      }),
    ).rejects.toBeInstanceOf(WaError);
    const logged = JSON.stringify(warn.mock.calls);
    warn.mockRestore();
    expect(logged).toContain("meta_rejected");
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("9800000001");
    expect(logged).not.toContain("Hitech");
  });
  it("refuses before calling Meta when settings or token are missing", async () => {
    await deps.db.delete(deps.tables.config, WA_KEYS.connection, "CURRENT");
    await expect(graphConnector().getPhoneHealth()).rejects.toMatchObject({
      code: "not_configured",
    });
    await saveConnection();
    setWaSecretsLoader(async () => ({}));
    await expect(graphConnector().getPhoneHealth()).rejects.toMatchObject({
      code: "token_missing",
    });
    expect(calls).toEqual([]);
  });
});

describe("secrets", () => {
  it("keeps only well-formed values and caches a completed read", async () => {
    expect(
      checkedSecrets({
        accessToken: "a b",
        appSecret: 5,
        verifyToken: "v",
        other: "x",
      }),
    ).toEqual({ verifyToken: "v" });
    expect(checkedSecrets("nope")).toEqual({});
    await waSecrets();
    await waSecrets();
    expect(loads).toBe(1);
  });
  it("reads nothing outside Lambda without touching AWS", async () => {
    setWaSecretsLoader();
    const before = process.env.AWS_LAMBDA_FUNCTION_NAME;
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    expect(await waSecrets()).toEqual({});
    if (before !== undefined) process.env.AWS_LAMBDA_FUNCTION_NAME = before;
  });
  it("reads the SecureString with decryption through the given client, and hides parse errors", async () => {
    const send = vi.fn(async (command: { input: unknown }) => {
      expect(command.input).toEqual({
        Name: "/aster/stage1/nonclinical/rest/whatsapp",
        WithDecryption: true,
      });
      return {
        Parameter: {
          Value: JSON.stringify({
            accessToken: "t",
            appSecret: "a",
            verifyToken: "v",
          }),
        },
      };
    });
    expect(await loadWaSecretsFromSsm({ send } as never)).toEqual({
      accessToken: "t",
      appSecret: "a",
      verifyToken: "v",
    });
    const bad = {
      send: async () => ({ Parameter: { Value: "{oops " + TOKEN } }),
    };
    await expect(loadWaSecretsFromSsm(bad as never)).rejects.toThrow(
      "WhatsApp secrets unavailable",
    );
  });
});
