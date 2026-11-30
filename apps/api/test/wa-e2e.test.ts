// Phase 1 end to end (docs/whatsapp/lanes/wa-phase1-prove.md): all three lanes together, real
// hooks, fake Meta. Maker drafts → another admin approves → Meta approves by webhook → a user opts
// in → admin test-sends to self → statuses arrive by webhook → the delivery log shows the trail;
// STOP opts out and the next send is refused.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { wa } from "../src/octa/whatsapp/connector.js";
import { fakeMeta, type FakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { setWaSecretsLoader } from "../src/octa/whatsapp/secrets.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["maker", "checker"]);
const app = waApp(admins);
const W = "/api/octa/whatsapp";
const saved = { now: deps.now, db: deps.db, connector: wa.connector };
let mem: ReturnType<typeof freshStore>;
let meta: FakeMeta;

beforeEach(async () => {
  mem = freshStore();
  meta = fakeMeta();
  wa.connector = meta.connector;
  setWaSecretsLoader(async () => ({
    accessToken: "EAAG-e2e-token",
    appSecret: meta.appSecret,
    verifyToken: "verify-e2e",
  }));
  await seed("maker", { role: "admin", displayName: "Maker" });
  await seed("checker", {
    role: "admin",
    displayName: "Checker",
    phone: "9876543210",
  });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
  wa.connector = saved.connector;
  setWaSecretsLoader();
});

const hook = (h: { body: string; signature: string }) =>
  request(app)
    .post(W + "/webhook")
    .set("content-type", "application/json")
    .set("x-hub-signature-256", h.signature)
    .send(h.body);

describe("WhatsApp phase 1, end to end", () => {
  it("drafts, approves twice, opts in, test-sends, tracks delivery, and stops on STOP", async () => {
    // 1. The maker drafts and submits.
    const created = await request(app)
      .post(W + "/templates")
      .set(as("maker"))
      .send({
        name: "unit_daily",
        language: "en",
        category: "utility",
        header: { type: "none" },
        body: "Hi {{first_name}}, {{kpi_name}} at {{unit}} is {{kpi_value}} today.",
        buttons: [],
      })
      .expect(201);
    const id = created.body.template.id as string;
    const submitted = await request(app)
      .post(`${W}/templates/${id}/submit`)
      .set(as("maker"))
      .send({ expectedVersion: created.body.version })
      .expect(200);

    // 2. The maker cannot approve their own; another admin does, and it goes to Meta.
    const own = await request(app)
      .post(`${W}/templates/${id}/approve`)
      .set(as("maker"))
      .send({ expectedVersion: submitted.body.version });
    expect(own.status).toBeGreaterThanOrEqual(400);
    await request(app)
      .post(`${W}/templates/${id}/approve`)
      .set(as("checker"))
      .send({ expectedVersion: submitted.body.version })
      .expect(200);
    expect(meta.calls.filter((c) => c.op === "createTemplate")).toHaveLength(1);
    let picker = await request(app)
      .get(W + "/test-send/templates")
      .set(as("checker"))
      .expect(200);
    expect(picker.body.templates).toEqual([]);

    // 3. Meta approves, by signed webhook.
    meta.approve("unit_daily");
    await hook(meta.templateWebhook("unit_daily", "APPROVED")).expect(200);
    picker = await request(app)
      .get(W + "/test-send/templates")
      .set(as("checker"))
      .expect(200);
    expect(picker.body.templates).toMatchObject([
      { templateId: id, metaName: "unit_daily" },
    ]);

    // 4. The checker opts in for themself; sending is switched on.
    await request(app)
      .put(W + "/me/consent")
      .set(as("checker"))
      .send({ state: "opted_in", expectedVersion: 0 })
      .expect(200);
    await request(app)
      .put(W + "/switch")
      .set(as("checker"))
      .send({ value: { enabled: true }, expectedVersion: 0 })
      .expect(200);

    // 5. Test send to self, with the catalogue's samples.
    const fields = await request(app)
      .get(`${W}/test-send/template?templateId=${id}`)
      .set(as("checker"))
      .expect(200);
    const sent = await request(app)
      .post(W + "/test-send")
      .set(as("checker"))
      .send({ templateId: id, values: fields.body.samples })
      .expect(200);
    expect(sent.body.outcome.status).toBe("sent");
    const messageId = sent.body.outcome.messageId as string;
    expect(meta.sent).toHaveLength(1);
    expect(meta.sent[0]!.input).toMatchObject({
      to: "+919876543210",
      template: { name: "unit_daily", language: "en" },
    });

    // 6. Statuses arrive by webhook; the log shows the trail with a masked number.
    await hook(meta.statusWebhook(messageId, "delivered")).expect(200);
    await hook(meta.statusWebhook(messageId, "read")).expect(200);
    let log = await request(app)
      .get(W + "/delivery?from=2026-11-30&to=2026-11-30")
      .set(as("checker"))
      .expect(200);
    expect(log.body.records).toHaveLength(1);
    expect(log.body.records[0]).toMatchObject({
      userId: "checker",
      templateId: id,
      status: "read",
      number: "******3210",
      reason: { kind: "test", by: "checker" },
    });
    expect(
      log.body.records[0].trail.map((t: { status: string }) => t.status),
    ).toEqual(["sent", "delivered", "read"]);

    // Totals and rates only: nothing stored carries the full number or a value sent.
    // (The user profile holds the number by design; WhatsApp and audit rows must not.)
    const stored = JSON.stringify(
      mem
        .items(deps.tables.config)
        .filter(
          (i) => i.pk.startsWith("OCTA#WA#") || i.pk.startsWith("OCTA#AUDIT#"),
        ),
    );
    expect(stored).not.toContain("9876543210");
    for (const value of Object.values(fields.body.samples as object))
      expect(stored).not.toContain(`"${value}"`);

    // 7. STOP from WhatsApp opts out; the next send is refused and logged.
    await hook(meta.inboundText("+919876543210", "Stop")).expect(200);
    const mine = await request(app)
      .get(W + "/me/consent")
      .set(as("checker"))
      .expect(200);
    expect(mine.body.consent.state).toBe("opted_out");
    const refused = await request(app)
      .post(W + "/test-send")
      .set(as("checker"))
      .send({ templateId: id, values: fields.body.samples })
      .expect(200);
    expect(refused.body.outcome).toMatchObject({
      status: "refused",
      reasonCode: "opted_out",
    });
    expect(meta.sent).toHaveLength(1);
    log = await request(app)
      .get(W + "/delivery?from=2026-11-30&to=2026-11-30&status=refused")
      .set(as("checker"))
      .expect(200);
    expect(log.body.records).toMatchObject([{ reasonCode: "opted_out" }]);

    // 8. A webhook that is not Meta's changes nothing.
    const forged = meta.inboundText("+919876543210", "START");
    await request(app)
      .post(W + "/webhook")
      .set("content-type", "application/json")
      .set("x-hub-signature-256", "sha256=" + "0".repeat(64))
      .send(forged.body)
      .expect(401);
    const still = await request(app)
      .get(W + "/me/consent")
      .set(as("checker"))
      .expect(200);
    expect(still.body.consent.state).toBe("opted_out");
  });
});
