// Lane wa-templates: template builder, maker-checker, Meta approval, versions (PRD W2.1–W2.7).
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { CATALOGUE } from "../src/octa/whatsapp/catalogue.js";
import { wa } from "../src/octa/whatsapp/connector.js";
import { fakeMeta, type FakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import { WA_KEYS } from "../src/octa/whatsapp/keys.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const BASE = "https://cc.example.com";
const admins = new Set(["boss", "boss2", "boss3"]);
const app = waApp(admins);
const saved = {
  now: deps.now,
  db: deps.db,
  appUrl: deps.appUrl,
  connector: wa.connector,
};
let mem: ReturnType<typeof freshStore>;
let meta: FakeMeta;

beforeEach(async () => {
  mem = freshStore();
  deps.appUrl = BASE + "/";
  meta = fakeMeta();
  wa.connector = meta.connector;
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("boss2", { role: "admin", displayName: "Second admin" });
  await seed("boss3", { role: "admin", displayName: "Third admin" });
  await seed("ceo", { role: "cxo", displayName: "CEO" });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  deps.appUrl = saved.appUrl;
  wa.connector = saved.connector;
});

const T = "/api/octa/whatsapp/templates";
const good = (over: Record<string, unknown> = {}) => ({
  name: "unit_alert",
  language: "en",
  category: "utility",
  header: { type: "text", text: "Daily alert" },
  body: "Hi {{first_name}}, {{kpi_name}} at {{unit}} is {{kpi_value}} against {{target}} for {{unit}} today.",
  footer: "CARE Command Center",
  buttons: [
    {
      type: "url",
      text: "Open unit",
      url: BASE + "/octa/unit/",
      suffixField: "unit",
    },
    { type: "phone", text: "Call desk", phone: "+914012345678" },
  ],
  ...over,
});
const content = (over: Record<string, unknown> = {}) => {
  const { name: _n, ...rest } = good(over);
  void _n;
  return rest;
};
const post = (user: string, path: string, body: unknown = {}) =>
  request(app)
    .post(path)
    .set(as(user))
    .send(body as object);
const create = (user = "boss", over: Record<string, unknown> = {}) =>
  post(user, T, good(over));
const get = (user: string, id: string) =>
  request(app).get(`${T}/${id}`).set(as(user));

/** Created by boss, submitted, approved by boss2: with Meta, pending. */
async function withMeta(over: Record<string, unknown> = {}) {
  const c = await create("boss", over).expect(201);
  const id = c.body.template.id as string;
  const s = await post("boss", `${T}/${id}/submit`, {
    expectedVersion: c.body.version,
  }).expect(200);
  const a = await post("boss2", `${T}/${id}/approve`, {
    expectedVersion: s.body.version,
  }).expect(200);
  return { id, body: a.body };
}
async function approvedByBoth(over: Record<string, unknown> = {}) {
  const r = await withMeta(over);
  await waHooks.templates.onMetaStatus({
    metaName: (over.name as string) ?? "unit_alert",
    status: "APPROVED",
  });
  return r;
}
const audits = (action: string) =>
  mem
    .items(deps.tables.config)
    .filter((i) => i.action === "whatsapp.template." + action);

describe("W2.2 variables come from a catalogue with no patient field", () => {
  it("lists the ten agreed fields, each with a label and a sample", () => {
    expect(CATALOGUE.map((f) => f.key)).toEqual([
      "unit",
      "cluster",
      "kpi_name",
      "kpi_value",
      "target",
      "change",
      "period",
      "date",
      "cc_link",
      "first_name",
    ]);
    for (const f of CATALOGUE) {
      expect(f.label.length, f.key).toBeGreaterThan(0);
      expect(f.sample.length, f.key).toBeGreaterThan(0);
    }
  });
  it("has nothing that could identify a patient", () => {
    const patientish =
      /uhid|patient|mrn|mobile|phone|dob|birth|age\b|gender|diagnos|ip_?(no|num)|ip number|admission|aadhaar|address|email|bed|doctor_name|remark/i;
    for (const f of CATALOGUE) {
      expect(f.key, f.key).not.toMatch(patientish);
      expect(f.label, f.key).not.toMatch(patientish);
      expect(f.sample, f.key).not.toMatch(patientish);
    }
    // The only name is the recipient's own first name (a staff member).
    const named = CATALOGUE.filter((f) => /name/i.test(f.key + f.label));
    expect(named.map((f) => f.key).sort()).toEqual(["first_name", "kpi_name"]);
    expect(CATALOGUE.find((f) => f.key === "first_name")!.label).toMatch(
      /recipient/i,
    );
  });
  it("refuses a body that brings its own placeholder", async () => {
    for (const [body, words] of [
      ["Patient {{uhid}} at {{unit}} waits.", "not in the catalogue"],
      ["Patient {{patient_name}} waits here.", "not in the catalogue"],
      ["Value {{1}} at {{unit}} today.", "Don't type {{1}}"],
      ["Value {{ unit } today.", "Braces"],
      ["{{unit}} is down today.", "can't start or end"],
    ] as const) {
      const r = await create("boss", { body }).expect(400);
      expect(r.body.error).toBe("invalid");
      expect(r.body.fields.body, body).toContain(words);
    }
    expect(
      mem.items(deps.tables.config).filter((i) => i.pk === WA_KEYS.templates),
    ).toEqual([]);
  });
  it("serves the catalogue and the link base to the builder", async () => {
    const r = await request(app)
      .get("/api/octa/whatsapp/catalogue")
      .set(as("boss"))
      .expect(200);
    expect(r.body.fields).toHaveLength(10);
    expect(r.body.linkBase).toBe(BASE);
    expect(r.body.limits).toMatchObject({ body: 1024, footer: 60 });
    await request(app)
      .get("/api/octa/whatsapp/catalogue")
      .set(as("ceo"))
      .expect(403);
  });
});

describe("W2.1 drafts within Meta's limits", () => {
  it("creates a draft with fields in the order Meta numbers them, versioned and audited", async () => {
    const r = await create().expect(201);
    const v = r.body.template.versions[0];
    expect(v).toMatchObject({
      version: 1,
      metaName: "unit_alert",
      status: "draft",
      madeBy: "boss",
      fields: ["first_name", "kpi_name", "unit", "kpi_value", "target"],
    });
    expect(r.body.version).toBe(1);
    expect(r.body.trail.map((t: { action: string }) => t.action)).toEqual([
      "created",
    ]);
    expect(audits("create")).toHaveLength(1);
    const pk = WA_KEYS.template(r.body.template.id);
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.pk === pk && !i.sk.startsWith("TRAIL#"))
        .map((i) => i.sk)
        .sort(),
    ).toEqual(["CURRENT", "V#0000000001"]);
  });
  it("keeps names unique", async () => {
    await create().expect(201);
    const r = await create("boss2").expect(409);
    expect(r.body.error).toBe("name_taken");
    expect(r.body.fields.name).toMatch(/already exists/);
  });
  it("says plainly, field by field, what breaks Meta's limits", async () => {
    const r = await create("boss", {
      name: "Unit Alert",
      language: "english",
      category: "promo",
      header: { type: "text", text: "x".repeat(61) },
      body: "Hello " + "x".repeat(1024),
      footer: "f".repeat(61),
      buttons: [
        { type: "url", text: "b".repeat(26), url: BASE + "/a" },
        { type: "url", text: "Two", url: "https://evil.example/a" },
        { type: "url", text: "Three", url: BASE + "/c", suffixField: "uhid" },
      ],
    }).expect(400);
    expect(Object.keys(r.body.fields).sort()).toEqual([
      "body",
      "buttons",
      "buttons.0.text",
      "buttons.1.url",
      "buttons.2.suffixField",
      "category",
      "footer",
      "header.text",
      "language",
      "name",
    ]);
    expect(r.body.fields.body).toBe(
      "The message is 1030 characters; WhatsApp allows 1024.",
    );
    expect(r.body.fields["header.text"]).toMatch(/61 characters.*60/);
    expect(r.body.fields["buttons.0.text"]).toMatch(/26 characters.*25/);
    expect(r.body.fields["buttons.1.url"]).toContain(BASE + "/");
    const phones = await create("boss", {
      buttons: [
        { type: "phone", text: "A", phone: "+914012345678" },
        { type: "phone", text: "B", phone: "040 1234" },
      ],
    }).expect(400);
    expect(phones.body.fields.buttons).toMatch(/one phone button/);
    expect(phones.body.fields["buttons.1.phone"]).toMatch(/country code/);
  });
  it("refuses link buttons while the Command Center address is unknown", async () => {
    deps.appUrl = "";
    const r = await create().expect(400);
    expect(r.body.fields["buttons.0.url"]).toMatch(/not configured/);
    await create("boss", { buttons: [] }).expect(201);
  });
  it("refuses values in the header, footer and buttons, and malformed bodies", async () => {
    const r = await create("boss", {
      header: { type: "text", text: "{{unit}}" },
      footer: "{{unit}} team",
    }).expect(400);
    expect(Object.keys(r.body.fields).sort()).toEqual([
      "footer",
      "header.text",
    ]);
    await create("boss", { extra: 1 }).expect(400);
    await create("boss", { header: { type: "video" } }).expect(400);
  });
});

describe("W2.4 admin approval (one admin is enough)", () => {
  it("locks the maker out of editing once submitted; an admin decides", async () => {
    const c = await create().expect(201);
    const id = c.body.template.id;
    // Only the maker sends their draft for approval.
    await post("boss2", `${T}/${id}/submit`, { expectedVersion: 1 }).expect(
      403,
    );
    const s = await post("boss", `${T}/${id}/submit`, {
      expectedVersion: 1,
    }).expect(200);
    expect(s.body.template.versions[0].status).toBe("awaiting_admin");
    // Owner decision 7 Dec 2026: the maker may decide their own template too.
    expect(s.body.you).toMatchObject({ canDecide: true, canEdit: false });
    expect((await get("boss2", id)).body.you).toMatchObject({
      canDecide: true,
    });

    const edit = await request(app)
      .put(`${T}/${id}`)
      .set(as("boss"))
      .send({
        value: content({ body: "Changed {{unit}} now." }),
        expectedVersion: 2,
      })
      .expect(409);
    expect(edit.body.error).toBe("locked");

    const noWhy = await post("boss2", `${T}/${id}/reject`, {
      expectedVersion: 2,
    }).expect(400);
    expect(noWhy.body.fields.comment).toMatch(/why/);
    const rej = await post("boss2", `${T}/${id}/reject`, {
      expectedVersion: 2,
      comment: "Say which unit in the header",
    }).expect(200);
    expect(rej.body.template.versions[0]).toMatchObject({
      status: "rejected_by_admin",
      decidedBy: "boss2",
      decisionComment: "Say which unit in the header",
    });
    expect(rej.body.trail.at(-1)).toMatchObject({
      action: "rejected",
      by: "boss2",
      comment: "Say which unit in the header",
    });
    // The audit row records that a comment was given, not its words.
    expect(audits("reject").map((a) => [a.actor, a.detail])).toEqual([
      [
        "boss2",
        { templateId: id, name: "unit_alert", version: 1, comment: true },
      ],
    ]);
    expect(audits("submit")).toHaveLength(1);
    expect(meta.calls).toEqual([]);

    // Only its maker fixes it; it goes back to draft.
    await request(app)
      .put(`${T}/${id}`)
      .set(as("boss2"))
      .send({ value: content(), expectedVersion: 3 })
      .expect(403);
    const fixed = await request(app)
      .put(`${T}/${id}`)
      .set(as("boss"))
      .send({ value: content(), expectedVersion: 3 })
      .expect(200);
    expect(fixed.body.template.versions[0]).toMatchObject({
      status: "draft",
      version: 1,
    });
    expect(fixed.body.template.versions[0].decidedBy).toBeUndefined();
  });
  it("refuses a stale version", async () => {
    const c = await create().expect(201);
    const id = c.body.template.id;
    await post("boss", `${T}/${id}/submit`, { expectedVersion: 1 }).expect(200);
    await post("boss2", `${T}/${id}/approve`, { expectedVersion: 1 }).expect(
      409,
    );
  });
  it("is admin-only", async () => {
    const c = await create().expect(201);
    await get("ceo", c.body.template.id).expect(403);
    await post("ceo", T, good({ name: "other" })).expect(403);
  });
});

describe("W2.5 Meta approval", () => {
  it("sends the approved template to Meta with the catalogue's samples", async () => {
    const { body } = await withMeta();
    const v = body.template.versions[0];
    expect(v).toMatchObject({
      status: "with_meta",
      metaStatus: "PENDING",
      decidedBy: "boss2",
    });
    expect(v.metaId).toMatch(/^tpl\./);
    const call = meta.calls.find((c) => c.op === "createTemplate")!;
    expect(call.input).toEqual({
      name: "unit_alert",
      language: "en",
      category: "utility",
      components: [
        { type: "header", format: "text", text: "Daily alert" },
        {
          type: "body",
          text: "Hi {{1}}, {{2}} at {{3}} is {{4}} against {{5}} for {{3}} today.",
          examples: [
            "Ravi",
            "OP to IP conversion",
            "Hitech City",
            "18.4%",
            "22%",
          ],
        },
        { type: "footer", text: "CARE Command Center" },
        {
          type: "buttons",
          buttons: [
            {
              type: "url",
              text: "Open unit",
              url: BASE + "/octa/unit/{{1}}",
              example: BASE + "/octa/unit/Hitech City",
            },
            { type: "phone", text: "Call desk", phone: "+914012345678" },
          ],
        },
      ],
    });
    expect(body.trail.map((t: { action: string }) => t.action)).toEqual([
      "created",
      "submitted",
      "approved",
      "sent_to_meta",
    ]);
    expect(await waHooks.templates.sendable(body.template.id)).toBeNull();
  });
  it("C3: sends quick-reply buttons to Meta and keeps them on the sendable version", async () => {
    const quick = [
      { type: "quick_reply", text: "Accept" },
      { type: "quick_reply", text: "Discuss" },
      { type: "phone", text: "Call desk", phone: "+914012345678" },
    ];
    const { body } = await approvedByBoth({
      name: "staff_new_action",
      buttons: quick,
    });
    const call = meta.calls.find((c) => c.op === "createTemplate")!;
    expect(
      (call.input as { components: { type: string }[] }).components.at(-1),
    ).toEqual({
      type: "buttons",
      buttons: [
        { type: "quick_reply", text: "Accept" },
        { type: "quick_reply", text: "Discuss" },
        { type: "phone", text: "Call desk", phone: "+914012345678" },
      ],
    });
    const v = await waHooks.templates.sendable(body.template.id);
    expect(v?.buttons).toEqual(quick);
  });
  it("C3: refuses reply buttons that are split up, repeated or too many", async () => {
    const split = await create("boss", {
      buttons: [
        { type: "quick_reply", text: "Yes" },
        { type: "phone", text: "Call desk", phone: "+914012345678" },
        { type: "quick_reply", text: "No" },
      ],
    }).expect(400);
    expect(split.body.fields.buttons).toMatch(/together/);
    const twice = await create("boss", {
      buttons: [
        { type: "quick_reply", text: "Yes" },
        { type: "quick_reply", text: "yes" },
      ],
    }).expect(400);
    expect(twice.body.fields.buttons).toMatch(/different text/);
    const many = await create("boss", {
      buttons: Array.from({ length: 11 }, (_, i) => ({
        type: "quick_reply",
        text: `Option ${i}`,
      })),
    }).expect(400);
    expect(many.body.error).toBe("invalid_request");
    const long = await create("boss", {
      buttons: [{ type: "quick_reply", text: "x".repeat(26) }],
    }).expect(400);
    expect(long.body.fields["buttons.0.text"]).toMatch(/26 characters.*25/);
  });
  it("keeps it waiting for approval when Meta does not take it, and lets an admin retry", async () => {
    const c = await create().expect(201);
    const id = c.body.template.id;
    await post("boss", `${T}/${id}/submit`, { expectedVersion: 1 }).expect(200);
    meta.failNext("createTemplate", "meta_rejected");
    const r = await post("boss2", `${T}/${id}/approve`, {
      expectedVersion: 2,
    }).expect(502);
    expect(r.body).toMatchObject({
      error: "meta_submit_failed",
      reason: "meta_rejected",
    });
    const after = await get("boss3", id).expect(200);
    expect(after.body.template.versions[0]).toMatchObject({
      status: "awaiting_admin",
      submitError: "meta_rejected",
    });
    expect(after.body.template.versions[0].decidedBy).toBeUndefined();
    expect(audits("approve")).toHaveLength(1);
    expect(audits("meta_submit_failed")).toHaveLength(1);
    const retry = await post("boss3", `${T}/${id}/approve`, {
      expectedVersion: after.body.version,
    }).expect(200);
    expect(retry.body.template.versions[0]).toMatchObject({
      status: "with_meta",
      decidedBy: "boss3",
    });
    expect(retry.body.template.versions[0].submitError).toBeUndefined();
  });
  it("takes Meta's approval, rejection with reason, pause, disable and quality from the webhook", async () => {
    const { id, body } = await withMeta();
    const metaId = body.template.versions[0].metaId;
    await waHooks.templates.onMetaStatus({ metaId, status: "APPROVED" });
    expect((await waHooks.templates.sendable(id))?.version).toBe(1);
    await waHooks.templates.onMetaQuality({ metaId, quality: "YELLOW" });
    await waHooks.templates.onMetaStatus({ metaId, status: "PAUSED" });
    expect(await waHooks.templates.sendable(id)).toBeNull();
    let v = (await get("boss", id)).body.template.versions[0];
    expect(v).toMatchObject({ status: "paused", quality: "YELLOW" });
    await waHooks.templates.onMetaStatus({ metaId, status: "DISABLED" });
    await waHooks.templates.onMetaStatus({
      metaName: "unit_alert",
      status: "REJECTED",
      reason: "INVALID_FORMAT",
    });
    v = (await get("boss", id)).body.template.versions[0];
    expect(v).toMatchObject({
      status: "rejected_by_meta",
      metaStatus: "REJECTED",
      metaReason: "INVALID_FORMAT",
    });
    // The same event twice writes once; unknown templates are ignored.
    const before = mem.items(deps.tables.config).length;
    await waHooks.templates.onMetaStatus({
      metaId,
      status: "REJECTED",
      reason: "INVALID_FORMAT",
    });
    await waHooks.templates.onMetaStatus({
      metaName: "nobody",
      status: "APPROVED",
    });
    expect(mem.items(deps.tables.config).length).toBe(before);
    expect(audits("meta_status").every((a) => a.actor === "meta")).toBe(true);
    expect(await waHooks.templates.countsByStatus()).toEqual({
      rejected_by_meta: 1,
    });
  });
  it("never takes Meta's approval for a draft that no admin approved", async () => {
    const c = await create().expect(201);
    await waHooks.templates.onMetaStatus({
      metaName: "unit_alert",
      status: "APPROVED",
    });
    expect(await waHooks.templates.sendable(c.body.template.id)).toBeNull();
    expect(
      (await get("boss", c.body.template.id)).body.template.versions[0].status,
    ).toBe("draft");
  });
  it("refreshes the status from Meta by hand", async () => {
    const { id, body } = await withMeta();
    meta.reject("unit_alert", "TAG_CONTENT_MISMATCH");
    const r = await post("boss3", `${T}/${id}/refresh`).expect(200);
    expect(r.body.template.versions[0]).toMatchObject({
      status: "rejected_by_meta",
      metaReason: "TAG_CONTENT_MISMATCH",
    });
    meta.approve("unit_alert", "GREEN");
    const ok = await post("boss3", `${T}/${id}/refresh`).expect(200);
    expect(ok.body.template.versions[0]).toMatchObject({
      status: "approved",
      quality: "GREEN",
    });
    expect(audits("meta_status").at(-1)!.actor).toBe("boss3");
    meta.failNext("getTemplateStatus", "meta_unreachable");
    const down = await post("boss3", `${T}/${id}/refresh`).expect(502);
    expect(down.body.reason).toBe("meta_unreachable");
    void body;
  });
});

describe("W2.6 versions and retirement", () => {
  it("edits an approved template as a new version; sends keep the approved one until the new one is approved", async () => {
    const { id } = await approvedByBoth();
    const cur = await get("boss3", id);
    const e = await request(app)
      .put(`${T}/${id}`)
      .set(as("boss3"))
      .send({
        value: content({
          body: "Hello {{first_name}}, {{unit}} needs a look today.",
        }),
        expectedVersion: cur.body.version,
      })
      .expect(200);
    const v2 = e.body.template.versions[1];
    expect(v2).toMatchObject({
      version: 2,
      metaName: "unit_alert_v2",
      status: "draft",
      madeBy: "boss3",
    });
    expect((await waHooks.templates.sendable(id))?.version).toBe(1);

    const s = await post("boss3", `${T}/${id}/submit`, {
      expectedVersion: e.body.version,
    }).expect(200);
    // boss3 made v2 and may approve it (one admin is enough, owner decision 7 Dec 2026).
    await post("boss3", `${T}/${id}/approve`, {
      expectedVersion: s.body.version,
    }).expect(200);
    expect(
      meta.calls
        .filter((c) => c.op === "createTemplate")
        .map((c) => (c.input as { name: string }).name),
    ).toEqual(["unit_alert", "unit_alert_v2"]);
    expect((await waHooks.templates.sendable(id))?.version).toBe(1);

    await waHooks.templates.onMetaStatus({
      metaName: "unit_alert_v2",
      status: "APPROVED",
    });
    const live = await waHooks.templates.sendable(id);
    expect(live).toMatchObject({ version: 2, metaName: "unit_alert_v2" });
    expect(live).not.toHaveProperty("submitError");
    const after = (await get("boss", id)).body;
    expect(
      after.template.versions.map((v: { status: string }) => v.status),
    ).toEqual(["retired", "approved"]);
    expect(after.trail.at(-1)).toMatchObject({
      action: "superseded",
      version: 1,
    });
  });
  it("starts a new version from the approved one on request", async () => {
    const { id } = await approvedByBoth();
    const cur = await get("boss2", id);
    const r = await post("boss2", `${T}/${id}/versions`, {
      expectedVersion: cur.body.version,
    }).expect(200);
    expect(r.body.template.versions[1]).toMatchObject({
      version: 2,
      metaName: "unit_alert_v2",
      body: r.body.template.versions[0].body,
      status: "draft",
      madeBy: "boss2",
    });
    expect(r.body.template.versions[1].metaId).toBeUndefined();
    // Only one new draft at a time.
    await post("boss2", `${T}/${id}/versions`, {
      expectedVersion: r.body.version,
    }).expect(409);
  });
  it("retires a template so nothing can send it again", async () => {
    const { id } = await approvedByBoth();
    expect(await waHooks.templates.sendable(id)).not.toBeNull();
    const cur = await get("boss2", id);
    const r = await post("boss2", `${T}/${id}/retire`, {
      expectedVersion: cur.body.version,
    }).expect(200);
    expect(r.body.template.retiredBy).toBe("boss2");
    expect(r.body.you).toMatchObject({ canRetire: false, canEdit: false });
    expect(await waHooks.templates.sendable(id)).toBeNull();
    await waHooks.templates.onMetaStatus({
      metaName: "unit_alert",
      status: "REINSTATED",
    });
    expect(await waHooks.templates.sendable(id)).toBeNull();
    await request(app)
      .put(`${T}/${id}`)
      .set(as("boss"))
      .send({ value: content(), expectedVersion: r.body.version })
      .expect(409);
    expect(audits("retire")).toHaveLength(1);
  });
});

describe("W2.7 list and history", () => {
  it("lists templates with their statuses and filters by status", async () => {
    await approvedByBoth();
    await create("boss2", { name: "weekly_digest" }).expect(201);
    const all = await request(app).get(T).set(as("boss")).expect(200);
    expect(all.body.templates).toHaveLength(2);
    const approved = await request(app)
      .get(`${T}?status=approved`)
      .set(as("boss"))
      .expect(200);
    expect(approved.body.templates).toEqual([
      expect.objectContaining({
        name: "unit_alert",
        version: 1,
        category: "utility",
        language: "en",
        status: "approved",
        metaStatus: "APPROVED",
        liveVersion: 1,
        updatedBy: "meta",
      }),
    ]);
    const drafts = await request(app)
      .get(`${T}?status=draft`)
      .set(as("boss"))
      .expect(200);
    expect(drafts.body.templates.map((t: { name: string }) => t.name)).toEqual([
      "weekly_digest",
    ]);
    await request(app).get(`${T}?status=nope`).set(as("boss")).expect(400);
    await request(app)
      .get(`${T}/t_0000000000000000`)
      .set(as("boss"))
      .expect(404);
    await request(app).get(`${T}/not-an-id`).set(as("boss")).expect(404);
  });
});
