// Lane wa-contracts: WhatsApp foundations (docs/whatsapp/PRD.md W0.1–W0.3).
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import {
  notConfigured,
  wa,
  WaError,
  type MetaConnector,
} from "../src/octa/whatsapp/connector.js";
import { fakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import { whatsappSendingOn } from "../src/octa/whatsapp/switch.js";
import { bootApp } from "./octa-interactions-harness.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["boss", "boss2"]);
const app = () => waApp(admins);
const saved = { now: deps.now, db: deps.db, connector: wa.connector };
let mem: ReturnType<typeof freshStore>;

beforeEach(async () => {
  mem = freshStore();
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("boss2", { role: "admin", displayName: "Second admin" });
  await seed("ceo", { role: "cxo", displayName: "CEO" });
  await seed("uh", {
    role: "unit-head",
    displayName: "Unit head",
    unitKeys: ["hitech"],
  });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  wa.connector = saved.connector;
});

describe("W0.1 WhatsApp is admin-only, except Meta's webhook", () => {
  const paths: [string, string][] = [
    ["get", "/api/octa/whatsapp/switch"],
    ["put", "/api/octa/whatsapp/switch"],
    ["get", "/api/octa/whatsapp/connection"],
    ["get", "/api/octa/whatsapp/templates"],
    ["post", "/api/octa/whatsapp/templates"],
    ["get", "/api/octa/whatsapp/recipients"],
    ["get", "/api/octa/whatsapp/anything-later"],
  ];
  it("refuses every non-admin on every WhatsApp path", async () => {
    for (const user of ["ceo", "uh"])
      for (const [method, path] of paths) {
        const r = await (
          request(app()) as unknown as Record<
            string,
            (p: string) => request.Test
          >
        )[method]!(path)
          .set(as(user))
          .send({});
        expect(r.status, `${user} ${method} ${path}`).toBe(403);
      }
  });
  it("asks for a session first", async () => {
    await request(app()).get("/api/octa/whatsapp/switch").expect(401);
  });
  it("refuses an admin's write without the mutation header", async () => {
    await request(app())
      .put("/api/octa/whatsapp/switch")
      .set(as("boss", false))
      .send({ value: { enabled: true }, expectedVersion: 0 })
      .expect(403);
  });
  it("lets an admin reach a path no lane has built yet only as not found", async () => {
    await request(app())
      .get("/api/octa/whatsapp/anything-later")
      .set(as("boss"))
      .expect(404);
  });
  it("leaves the webhook reachable without a session, and says it is not built yet", async () => {
    const get = await request(app()).get(
      "/api/octa/whatsapp/webhook?hub.mode=subscribe&hub.challenge=1&hub.verify_token=x",
    );
    expect(get.status).toBe(501);
    const post = await request(app())
      .post("/api/octa/whatsapp/webhook")
      .set("content-type", "application/json")
      .send('{"object":"whatsapp_business_account"}');
    expect(post.status).toBe(501);
  });
  it("lets any signed-in user past the gate on their own My WhatsApp path", async () => {
    // The recipients lane builds it; until then it is simply not there.
    await request(app()).get("/api/octa/whatsapp/me").set(as("uh")).expect(404);
    await request(app()).get("/api/octa/whatsapp/me").expect(401);
  });
});

describe("W0.2 master switch", () => {
  it("is off until an admin turns it on", async () => {
    expect(await whatsappSendingOn()).toBe(false);
    const r = await request(app())
      .get("/api/octa/whatsapp/switch")
      .set(as("boss"))
      .expect(200);
    expect(r.body).toEqual({ value: { enabled: false }, version: 0 });
  });
  it("saves on and off with versions, and audits who and when", async () => {
    const on = await request(app())
      .put("/api/octa/whatsapp/switch")
      .set(as("boss"))
      .send({ value: { enabled: true }, expectedVersion: 0 })
      .expect(200);
    expect(on.body).toMatchObject({ value: { enabled: true }, version: 1 });
    expect(await whatsappSendingOn()).toBe(true);
    await request(app())
      .put("/api/octa/whatsapp/switch")
      .set(as("boss2"))
      .send({ value: { enabled: false }, expectedVersion: 1 })
      .expect(200);
    expect(await whatsappSendingOn()).toBe(false);
    const audits = mem
      .items(deps.tables.config)
      .filter((i) => i.action === "whatsapp.switch");
    expect(audits.map((a) => [a.actor, a.detail])).toEqual([
      ["boss", { version: 1, before: false, after: true }],
      ["boss2", { version: 2, before: true, after: false }],
    ]);
    const stored = mem
      .items(deps.tables.config)
      .filter((i) => i.pk === WA_KEYS.switch);
    expect(stored.map((i) => i.sk).sort()).toEqual([
      "CURRENT",
      "V#0000000001",
      "V#0000000002",
    ]);
  });
  it("refuses a stale version and a malformed body", async () => {
    await request(app())
      .put("/api/octa/whatsapp/switch")
      .set(as("boss"))
      .send({ value: { enabled: true }, expectedVersion: 0 })
      .expect(200);
    await request(app())
      .put("/api/octa/whatsapp/switch")
      .set(as("boss2"))
      .send({ value: { enabled: false }, expectedVersion: 0 })
      .expect(409);
    for (const body of [
      { value: { enabled: "yes" }, expectedVersion: 1 },
      { value: { enabled: true } },
      { value: { enabled: true, extra: 1 }, expectedVersion: 1 },
    ])
      await request(app())
        .put("/api/octa/whatsapp/switch")
        .set(as("boss"))
        .send(body)
        .expect(400);
    expect(await whatsappSendingOn()).toBe(true);
  });
  it("reads as off when the table cannot be read", async () => {
    deps.db = {
      ...deps.db,
      get: async () => {
        throw new Error("table unavailable");
      },
    };
    expect(await whatsappSendingOn()).toBe(false);
  });
});

describe("W0.3 connector contract and the fake Meta", () => {
  it("defaults to a connector that refuses with not_configured", async () => {
    expect(wa.connector).toBe(notConfigured);
    await expect(wa.connector.getPhoneHealth()).rejects.toMatchObject({
      code: "not_configured",
    });
    await expect(
      wa.connector.sendTemplate({
        to: "+919800000000",
        template: { name: "t", language: "en" },
        params: [],
        requestKey: "k1",
      }),
    ).rejects.toBeInstanceOf(WaError);
  });

  it("records calls, fails on demand and approves or rejects templates", async () => {
    const meta = fakeMeta();
    const c: MetaConnector = meta.connector;
    const created = await c.createTemplate({
      name: "unit_alert_v1",
      language: "en",
      category: "utility",
      components: [{ type: "body", text: "Hello {{1}}", examples: ["Hitech"] }],
    });
    expect(created.status).toBe("PENDING");
    expect((await c.getTemplateStatus(created.id)).status).toBe("PENDING");
    meta.approve("unit_alert_v1");
    expect((await c.getTemplateStatus(created.id)).status).toBe("APPROVED");
    meta.reject("unit_alert_v1", "INVALID_FORMAT");
    expect(await c.getTemplateStatus(created.id)).toMatchObject({
      status: "REJECTED",
      reason: "INVALID_FORMAT",
    });

    meta.failNext("sendTemplate", "uncertain");
    await expect(
      c.sendTemplate({
        to: "+919800000000",
        template: { name: "unit_alert_v1", language: "en" },
        params: ["Hitech"],
        requestKey: "k1",
      }),
    ).rejects.toMatchObject({ code: "uncertain" });
    const sent = await c.sendTemplate({
      to: "+919800000000",
      template: { name: "unit_alert_v1", language: "en" },
      params: ["Hitech"],
      requestKey: "k2",
    });
    expect(sent.messageId).toMatch(/^wamid\./);
    expect(meta.calls.map((x) => x.op)).toEqual([
      "createTemplate",
      "getTemplateStatus",
      "getTemplateStatus",
      "getTemplateStatus",
      "sendTemplate",
      "sendTemplate",
    ]);
  });

  it("signs webhook bodies the way Meta does", () => {
    const meta = fakeMeta({ appSecret: "test-secret" });
    const hook = meta.statusWebhook("wamid.1", "delivered");
    const expected =
      "sha256=" +
      createHmac("sha256", "test-secret").update(hook.body).digest("hex");
    expect(hook.signature).toBe(expected);
    const parsed = JSON.parse(hook.body);
    expect(parsed.object).toBe("whatsapp_business_account");
    expect(parsed.entry[0].changes[0].value.statuses[0]).toMatchObject({
      id: "wamid.1",
      status: "delivered",
    });
    const tpl = JSON.parse(
      meta.templateWebhook("unit_alert_v1", "REJECTED", "INVALID_FORMAT").body,
    );
    expect(tpl.entry[0].changes[0]).toMatchObject({
      field: "message_template_status_update",
      value: { event: "REJECTED", reason: "INVALID_FORMAT" },
    });
    const stop = JSON.parse(meta.inboundText("+919800000000", "STOP").body);
    expect(stop.entry[0].changes[0].value.messages[0]).toMatchObject({
      from: "919800000000",
      type: "text",
      text: { body: "STOP" },
    });
  });
});

describe("W0.1 Settings → WhatsApp screen", () => {
  const waSource = readFileSync(
    new URL("../../web/public/octa/wa-admin.js", import.meta.url),
    "utf8",
  );
  const boot = (admin: boolean) => {
    const ui = bootApp(undefined, {
      canAccessSettings: () => admin,
      request: async () => ({ value: { enabled: false }, version: 0 }),
    });
    runInContext(waSource, ui.context);
    ui.run("renderSettings()");
    return ui;
  };
  it("shows admins the WhatsApp section with its four tabs and the switch", () => {
    const { node } = boot(true);
    const html = node("view-settings").innerHTML as string;
    expect(html).toContain("<h2>WhatsApp</h2>");
    for (const tab of ["Connection", "Templates", "Recipients", "Delivery log"])
      expect(html).toContain(">" + tab + "<");
    expect(html).toContain('id="wa-switch"');
  });
  it("shows nothing of it to anyone else", () => {
    const { node } = boot(false);
    expect(node("view-settings").innerHTML).not.toContain("WhatsApp");
  });
  it("files the section under its own Settings group", () => {
    const { run } = boot(true);
    expect(
      run("JSON.stringify(SETTINGS_GROUPS.find(g => g[0] === 'WhatsApp'))"),
    ).toBe(JSON.stringify(["WhatsApp", ["WhatsApp"]]));
  });
  it("lets a lane fill a tab through registerWaTab", () => {
    const { run, node } = boot(true);
    run(
      "OCTA_WA.registerWaTab('templates', (panel) => { panel.innerHTML = 'templates here'; }); OCTA_WA.show('templates')",
    );
    expect(node("wa-panel").innerHTML).toBe("templates here");
    run("OCTA_WA.show('recipients')");
    expect(node("wa-panel").innerHTML).toContain("Not built yet");
  });
  it("never lets a tab that answers late write over the tab now showing", () => {
    const { run, node } = boot(true);
    run(
      "OCTA_WA.registerWaTab('templates', (panel) => { window.lateTemplates = panel; panel.innerHTML = 'loading templates'; });" +
        "OCTA_WA.registerWaTab('log', (panel) => { panel.innerHTML = 'the log'; });" +
        "OCTA_WA.show('templates'); OCTA_WA.show('log');" +
        "window.lateTemplates.innerHTML = 'templates arrived late';",
    );
    expect(node("wa-panel").innerHTML).toBe("the log");
  });
});

describe("W0.1 /me routes never reach an admin route", () => {
  it("answers unknown /me paths itself, and keeps admin paths admin-only behind it", async () => {
    for (const path of [
      "/api/octa/whatsapp/me/anything",
      "/api/octa/whatsapp/me/../switch",
      "/api/octa/whatsapp/me/%2e%2e/switch",
    ]) {
      const r = await request(app()).get(path).set(as("uh"));
      expect([403, 404], path).toContain(r.status);
      expect(r.body?.value, path).toBeUndefined();
    }
  });
});

describe("W0.1 lane screens escape what they show", () => {
  it("never builds innerHTML from a template literal in a wa-*.js file", () => {
    const dir = new URL("../../web/public/octa/", import.meta.url);
    for (const name of readdirSync(dir).filter((f) => /^wa-.*\.js$/.test(f))) {
      const source = readFileSync(new URL(name, dir), "utf8");
      expect(source, name).not.toMatch(/innerHTML\s*[+]?=\s*`/);
    }
  });
});

describe("W0.1 the WhatsApp files reach the browser", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  it("loads them after octa-app.js, before the first render", () => {
    const runtime = read("../../web/public/octa/runtime.js");
    const app = runtime.indexOf('src: base + "/octa/octa-app.js"');
    const waFiles = runtime.indexOf("WA_SCRIPTS");
    const render = runtime.indexOf("await window.OCTA_RENDER(payload", app);
    expect(app).toBeGreaterThan(0);
    expect(waFiles).toBeGreaterThan(app);
    expect(waFiles).toBeLessThan(render);
    for (const f of [
      "wa-admin.js",
      "wa-connection.js",
      "wa-templates.js",
      "wa-recipients.js",
      "wa-triggers.js",
      "wa-alerts.js",
      "wa.css",
    ])
      expect(runtime).toContain(f);
  });
  it("lets the REST Lambda serve them", () => {
    const rest = read("../src/nonclinical-rest.ts");
    expect(rest).toMatch(
      /wa-\(\?:admin\|connection\|templates\|recipients\|triggers\|alerts\)\\\.js/,
    );
    expect(rest).toContain("wa\\.css");
  });
});
