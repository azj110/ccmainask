// Phase 2 end to end (docs/whatsapp/PRD-phase2.md): every lane together with phase 1, fake
// figures and fake Meta. Maker builds "Advised → IP fell 5+ points this quarter vs last" →
// another admin approves → it is activated → a data refresh lands → the 15-minute tick fires it
// for Hitech only → the unit head gets WhatsApp and an in-app alert → the firing log shows it →
// acknowledging stops the escalation to the cluster head → the same data never fires twice.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { wa } from "../src/octa/whatsapp/connector.js";
import { fakeMeta, type FakeMeta } from "../src/octa/whatsapp/fake-meta.js";
import { setWaSecretsLoader } from "../src/octa/whatsapp/secrets.js";
import { recordDataRefresh } from "../src/octa/whatsapp/triggers/engine-refresh.js";
import { engineDeps } from "../src/octa/whatsapp/triggers/engine.js";
import { runTick } from "../src/octa/whatsapp/triggers/runner.js";
import {
  fakeSource,
  fakeSystem,
  fixedTargets,
  type Counts,
} from "./trg-engine-fakes.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const W = "/api/octa/whatsapp";
const admins = new Set(["maker", "checker"]);
const app = waApp(admins);
const saved = {
  config: deps.tables.config,
  now: deps.now,
  db: deps.db,
  connector: wa.connector,
  source: engineDeps.source,
  targets: engineDeps.targets,
  system: engineDeps.system,
};
let meta: FakeMeta;
let clock: Date;
const at = (iso: string) => {
  clock = new Date(iso);
};

// Hospital figures: this quarter so far (from 1 Oct) vs the same days of last quarter (from 1 Jul).
// Hitech falls from 50% to 40% Advised → IP; every other hospital holds steady.
const steady: Counts = {
  billed: 2000,
  captured: 1500,
  advised: 200,
  admitted: 90,
};
function figures(from: string): Record<string, Counts> {
  const thisQuarter = from >= "2026-10-01";
  return {
    hitech: {
      billed: 2000,
      captured: 1500,
      advised: 200,
      admitted: thisQuarter ? 80 : 100,
    },
    banjara: steady,
    secunderabad: steady,
  };
}

const post = (user: string, path: string, body: unknown = {}) =>
  request(app)
    .post(W + path)
    .set(as(user))
    .send(body as object);

beforeEach(async () => {
  freshStore();
  // The data-refresh record needs a named table (it is off when none is configured).
  deps.tables.config = "octa-config-e2e";
  at("2026-11-20T04:30:00.000Z"); // 10:00 IST
  deps.now = () => clock;
  meta = fakeMeta();
  wa.connector = meta.connector;
  setWaSecretsLoader(async () => ({
    accessToken: "EAAG-e2e",
    appSecret: meta.appSecret,
    verifyToken: "v",
  }));
  engineDeps.source = fakeSource({ units: (w) => figures(w.from) }).source;
  engineDeps.targets = () => fixedTargets();
  engineDeps.system = fakeSystem();
  await seed("maker", { role: "admin", displayName: "Maker" });
  await seed("checker", {
    role: "admin",
    displayName: "Checker",
    phone: "9876543210",
  });
  await seed("uh", {
    role: "unit-head",
    displayName: "Hitech unit head",
    unitKeys: ["hitech"],
    phone: "8000011111",
  });
  await seed("bh", {
    role: "unit-head",
    displayName: "Banjara unit head",
    unitKeys: ["banjara"],
    phone: "8000022222",
  });
  await seed("ch", {
    role: "cluster-head",
    displayName: "Hyderabad cluster head",
    clusterKey: "hyderabad",
    phone: "8000033333",
  });
});
afterEach(() => {
  deps.tables.config = saved.config;
  deps.now = saved.now;
  deps.db = saved.db;
  wa.connector = saved.connector;
  engineDeps.source = saved.source;
  engineDeps.targets = saved.targets;
  engineDeps.system = saved.system;
  setWaSecretsLoader();
});

/** Phase 1: an approved template, consent for everyone, sending on. */
async function phase1Ready(): Promise<string> {
  const t = await post("maker", "/templates", {
    name: "unit_kpi_alert",
    language: "en",
    category: "utility",
    header: { type: "none" },
    body: "Hi, {{kpi_name}} at {{unit}} is {{kpi_value}} ({{change}} vs {{period}}).",
    buttons: [],
  }).expect(201);
  const id = t.body.template.id as string;
  const s = await post("maker", `/templates/${id}/submit`, {
    expectedVersion: t.body.version,
  }).expect(200);
  await post("checker", `/templates/${id}/approve`, {
    expectedVersion: s.body.version,
  }).expect(200);
  meta.approve("unit_kpi_alert");
  const hook = meta.templateWebhook("unit_kpi_alert", "APPROVED");
  await request(app)
    .post(W + "/webhook")
    .set("content-type", "application/json")
    .set("x-hub-signature-256", hook.signature)
    .send(hook.body)
    .expect(200);
  for (const u of ["uh", "bh", "ch", "checker"])
    await request(app)
      .put(`${W}/recipients/${u}/consent`)
      .set(as("checker"))
      .send({
        state: "opted_in",
        givenOn: "2026-11-19",
        method: "written_form",
        expectedVersion: 0,
      })
      .expect(200);
  await request(app)
    .put(W + "/switch")
    .set(as("checker"))
    .send({ value: { enabled: true }, expectedVersion: 0 })
    .expect(200);
  return id;
}

const quarterTrigger = (templateId: string) => ({
  name: "Advised to IP fell this quarter",
  priority: "high",
  when: { kind: "data_refreshed" },
  conditions: {
    join: "and",
    items: [
      {
        id: "c1",
        kpi: "advip",
        form: "pct",
        filters: { basis: "advised" },
        period: { kind: "quarter_to_date" },
        compare: { kind: "period", which: "previous", likeForLike: true },
        operator: { op: "fell_by", amount: 5, unit: "points" },
      },
    ],
  },
  scope: { level: "unit", ids: ["hitech", "banjara", "secunderabad"] },
  actions: [
    {
      kind: "whatsapp",
      templateId,
      fields: {
        kpi_name: "kpi_name",
        unit: "scope_name",
        kpi_value: "kpi_value",
        change: "change",
        period: "period",
      },
    },
  ],
  recipients: { roles: ["unit_head"] },
  escalation: {
    steps: [{ afterHours: 4, recipients: { roles: ["cluster_head"] } }],
  },
});

describe("WhatsApp phase 2, end to end", () => {
  it("builds, approves, fires on new data for the hospital that fell, and stops escalating once acknowledged", async () => {
    const templateId = await phase1Ready();

    // 1. Maker builds it; the plain-English summary reads back the quarter comparison.
    const v = await post(
      "maker",
      "/triggers/validate",
      quarterTrigger(templateId),
    ).expect(200);
    expect(v.body.ok).toBe(true);
    expect(v.body.summary.join(" ")).toMatch(/quarter/i);
    const created = await post(
      "maker",
      "/triggers",
      quarterTrigger(templateId),
    ).expect(201);
    const id = created.body.trigger.id as string;

    // 2. Maker-checker, then activate.
    const sub = await post("maker", `/triggers/${id}/submit`, {
      expectedVersion: created.body.version,
    }).expect(200);
    const own = await post("maker", `/triggers/${id}/approve`, {
      expectedVersion: sub.body.version,
    });
    expect(own.status).toBeGreaterThanOrEqual(400);
    const ok = await post("checker", `/triggers/${id}/approve`, {
      expectedVersion: sub.body.version,
      comment: "Totals only, fine",
    }).expect(200);
    await post("checker", `/triggers/${id}/activate`, {
      expectedVersion: ok.body.version,
    }).expect(200);

    // 3. Test now reaches only the admin who pressed it.
    const test = await post("checker", `/triggers/${id}/test`).expect(200);
    expect(
      test.body.run.verdicts
        .filter((x: { verdict: string }) => x.verdict === "fired")
        .map((x: { scope: { key: string } }) => x.scope.key),
    ).toEqual([expect.stringContaining("hitech")]);
    expect(meta.sent.map((m) => m.input.to)).toEqual(["+919876543210"]);

    // 4. New data lands; the tick fires for Hitech only, to its unit head.
    expect(await recordDataRefresh("stamp-1", clock)).toBe(true);
    const tick = await runTick(clock, { timeLeft: () => 600_000 });
    expect(tick).toMatchObject({ ran: 1, fired: 1, failed: 0 });
    const live = meta.sent.slice(1);
    expect(live.map((m) => m.input.to)).toEqual(["+918000011111"]);
    expect(live[0]!.input.params.join(" | ")).toMatch(/Hitech/);
    expect(live[0]!.input.params.join(" | ")).toMatch(/40/);

    // 5. The unit head sees the alert in the app; Banjara's head sees nothing.
    const mine = await request(app)
      .get(W + "/me/alerts")
      .set(as("uh"))
      .expect(200);
    expect(mine.body.alerts).toHaveLength(1);
    expect(mine.body.alerts[0]).toMatchObject({
      status: "open",
      triggerName: "Advised to IP fell this quarter",
    });
    const theirs = await request(app)
      .get(W + "/me/alerts")
      .set(as("bh"))
      .expect(200);
    expect(theirs.body.alerts).toHaveLength(0);

    // 6. The firing log has the run.
    const runs = await request(app)
      .get(W + "/trigger-runs?from=2026-11-20&to=2026-11-20")
      .set(as("checker"))
      .expect(200);
    expect(runs.body.runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ triggerId: id, cause: "data_refreshed" }),
      ]),
    );

    // 7. The same data never fires twice.
    at("2026-11-20T04:45:00.000Z");
    expect(await runTick(clock, { timeLeft: () => 600_000 })).toMatchObject({
      ran: 0,
    });

    // 8. Acknowledged within 4 hours: no escalation to the cluster head.
    await post("uh", `/me/alerts/${mine.body.alerts[0].alertId}/acknowledge`, {
      reason: "Two surgeons on leave; recovering next week",
    }).expect(200);
    at("2026-11-20T09:00:00.000Z"); // 14:30 IST, 4.5 hours later
    await runTick(clock, { timeLeft: () => 600_000 });
    expect(meta.sent.map((m) => m.input.to)).not.toContain("+918000033333");
  });

  it("escalates to the cluster head when nobody acknowledges", async () => {
    const templateId = await phase1Ready();
    const created = await post(
      "maker",
      "/triggers",
      quarterTrigger(templateId),
    ).expect(201);
    const id = created.body.trigger.id as string;
    const sub = await post("maker", `/triggers/${id}/submit`, {
      expectedVersion: created.body.version,
    }).expect(200);
    const ok = await post("checker", `/triggers/${id}/approve`, {
      expectedVersion: sub.body.version,
    }).expect(200);
    await post("checker", `/triggers/${id}/activate`, {
      expectedVersion: ok.body.version,
    }).expect(200);
    await recordDataRefresh("stamp-1", clock);
    await runTick(clock, { timeLeft: () => 600_000 });
    at("2026-11-20T09:00:00.000Z");
    await runTick(clock, { timeLeft: () => 600_000 });
    expect(meta.sent.map((m) => m.input.to)).toEqual([
      "+918000011111",
      "+918000033333",
    ]);
  });
});
