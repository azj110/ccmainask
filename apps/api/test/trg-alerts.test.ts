// Lane trg-alerts: in-app alert store, the caller's list, acknowledge, resolve (PRD-phase2 T5.6).
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import "../src/octa/whatsapp/triggers/alerts-routes.js";
import {
  alertUnits,
  SCAN_PER_UNIT,
} from "../src/octa/whatsapp/triggers/alerts.js";
import {
  trgHooks,
  type AlertRecord,
} from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import type { ScopeRef } from "../src/octa/whatsapp/triggers/schema.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

const admins = new Set(["boss"]);
const app = () => waApp(admins);
const saved = { now: deps.now, db: deps.db };
let mem: ReturnType<typeof freshStore>;

beforeEach(async () => {
  mem = freshStore();
  await seed("boss", { role: "admin", displayName: "Boss" });
  await seed("ceo", { role: "cxo", displayName: "CEO" });
  await seed("uh", {
    role: "unit-head",
    displayName: "Hitech head",
    unitKeys: ["hitech"],
  });
  await seed("bh", {
    role: "unit-head",
    displayName: "Banjara head",
    unitKeys: ["banjara"],
  });
  await seed("ch", {
    role: "cluster-head",
    displayName: "Hyderabad head",
    clusterKey: "hyderabad",
  });
  await seed("och", {
    role: "cluster-head",
    displayName: "Odisha head",
    clusterKey: "odisha",
  });
  await seed("doc", {
    role: "doctor",
    displayName: "Doctor A",
    unitKeys: ["hitech"],
    doctorName: "Dr A",
  });
  await seed("slm", {
    role: "slm",
    displayName: "SLM",
    unitKeys: ["hitech"],
    slmName: "S1",
  });
});
afterEach(() => {
  deps.now = saved.now;
  deps.db = saved.db;
});

const unitScope = (unitKey: string): ScopeRef => ({
  level: "unit",
  key: "unit:" + unitKey,
  label: unitKey,
  unitKey,
  clusterKey: "hyderabad",
});
const alert = (over: Partial<AlertRecord> = {}): AlertRecord => ({
  alertId: "a1",
  triggerId: "g_0123456789abcdef",
  triggerVersion: 1,
  triggerName: "Advised to IP fell this quarter",
  priority: "high",
  runId: "r1",
  at: "2026-11-30T05:00:00.000Z",
  scope: unitScope("hitech"),
  summary: ["Advised → IP 41% vs 48% last quarter (−7 pts)"],
  status: "open",
  step: 0,
  ...over,
});
const audits = (action: string) =>
  mem.items(deps.tables.config).filter((i) => i.action === action);
const list = (user: string, query = "") =>
  request(app())
    .get("/api/octa/whatsapp/me/alerts" + query)
    .set(as(user));
const ids = async (user: string, query = "") =>
  ((await list(user, query).expect(200)).body.alerts as AlertRecord[]).map(
    (a) => a.alertId,
  );
const ack = (user: string, id: string, reason: unknown = "Called the unit") =>
  request(app())
    .post(`/api/octa/whatsapp/me/alerts/${id}/acknowledge`)
    .set(as(user))
    .send({ reason });
const resolve = (user: string, id: string, body: object = {}) =>
  request(app())
    .post(`/api/octa/whatsapp/me/alerts/${id}/resolve`)
    .set(as(user))
    .send(body);

describe("store (trgHooks.alerts)", () => {
  it("is installed when the routes file loads", () => {
    expect(trgHooks.alerts.record.name).not.toBe("nothing");
  });
  it("records an alert with history, an index row per unit and an audit row", async () => {
    await trgHooks.alerts.record(alert());
    const got = await trgHooks.alerts.get("a1");
    expect(got).toMatchObject({ alertId: "a1", status: "open", step: 0 });
    expect(got).not.toHaveProperty("version");
    expect(got).not.toHaveProperty("pk");
    const rows = mem.items(deps.tables.config);
    expect(
      rows.filter((r) => r.pk === TRG_KEYS.alert("a1")).map((r) => r.sk),
    ).toEqual(["CURRENT", "H#2026-11-30T05:30:00.000Z#0000000001"]);
    expect(rows.filter((r) => r.pk === TRG_KEYS.alerts("hitech"))).toHaveLength(
      1,
    );
    expect(audits("whatsapp.alert.record")).toHaveLength(1);
  });
  it("is idempotent by alertId", async () => {
    await trgHooks.alerts.record(alert());
    await trgHooks.alerts.record(alert({ triggerName: "changed" }));
    expect((await trgHooks.alerts.get("a1"))?.triggerName).toBe(
      "Advised to IP fell this quarter",
    );
    expect(audits("whatsapp.alert.record")).toHaveLength(1);
  });
  it("always starts a new alert open", async () => {
    await trgHooks.alerts.record(alert({ status: "resolved" }));
    expect((await trgHooks.alerts.get("a1"))?.status).toBe("open");
  });
  it("refuses an unsafe id", async () => {
    await expect(
      trgHooks.alerts.record(alert({ alertId: "../x" })),
    ).rejects.toThrow();
  });
  it("returns null for an unknown alert", async () => {
    expect(await trgHooks.alerts.get("nope")).toBeNull();
  });
  it("escalates forward only, with history and audit", async () => {
    await trgHooks.alerts.record(alert());
    await trgHooks.alerts.escalated("a1", 1);
    await trgHooks.alerts.escalated("a1", 1);
    await trgHooks.alerts.escalated("a1", 0);
    expect((await trgHooks.alerts.get("a1"))?.step).toBe(1);
    expect(audits("whatsapp.alert.escalated")).toHaveLength(1);
    const index = mem
      .items(deps.tables.config)
      .find((r) => r.pk === TRG_KEYS.alerts("hitech"));
    expect(index?.step).toBe(1);
  });
  it("never escalates an acknowledged alert (acknowledgement stops escalation)", async () => {
    await trgHooks.alerts.record(alert());
    await ack("uh", "a1").expect(200);
    await trgHooks.alerts.escalated("a1", 1);
    expect(await trgHooks.alerts.get("a1")).toMatchObject({
      step: 0,
      status: "acknowledged",
    });
  });
  it("places scopes on units, clusters and the group", () => {
    expect(alertUnits(unitScope("hitech"))).toEqual(["hitech"]);
    expect(
      alertUnits({
        level: "doctor",
        key: "doctor:hitech:dr a",
        label: "Dr A",
        unitKey: "hitech",
        doctor: "Dr A",
      }),
    ).toEqual(["hitech"]);
    expect(
      alertUnits({
        level: "cluster",
        key: "cluster:hyderabad",
        label: "Hyderabad",
        clusterKey: "hyderabad",
      }),
    ).toEqual(["_cluster_hyderabad"]);
    expect(
      alertUnits({ level: "group", key: "group", label: "Group" }),
    ).toEqual(["_group"]);
    // A combined scope with no single unit is shown to admins and CXO only.
    expect(
      alertUnits({
        level: "department",
        key: "combined:department:cardiology",
        label: "Cardiology (2 hospitals)",
      }),
    ).toEqual(["_group"]);
    expect(
      alertUnits({ level: "unit", key: "unit:x", label: "x", unitKey: "x" }),
    ).toEqual(["_group"]);
  });
});

describe("GET /me/alerts", () => {
  beforeEach(async () => {
    await trgHooks.alerts.record(alert({ alertId: "h1" }));
    await trgHooks.alerts.record(
      alert({
        alertId: "b1",
        at: "2026-11-30T06:00:00.000Z",
        scope: unitScope("banjara"),
      }),
    );
    await trgHooks.alerts.record(
      alert({
        alertId: "c1",
        at: "2026-11-29T06:00:00.000Z",
        scope: {
          level: "cluster",
          key: "cluster:hyderabad",
          label: "Hyderabad",
          clusterKey: "hyderabad",
        },
      }),
    );
    await trgHooks.alerts.record(
      alert({
        alertId: "g1",
        at: "2026-11-28T06:00:00.000Z",
        scope: { level: "group", key: "group", label: "Group" },
      }),
    );
    await trgHooks.alerts.record(
      alert({
        alertId: "d1",
        at: "2026-11-27T06:00:00.000Z",
        scope: {
          level: "doctor",
          key: "doctor:hitech:dr a",
          label: "Dr A",
          unitKey: "hitech",
          doctor: "Dr A",
        },
      }),
    );
    await trgHooks.alerts.record(
      alert({
        alertId: "d2",
        at: "2026-11-26T06:00:00.000Z",
        scope: {
          level: "doctor",
          key: "doctor:hitech:dr b",
          label: "Dr B",
          unitKey: "hitech",
          doctor: "Dr B",
        },
      }),
    );
  });
  it("gives admins and CXO everything, newest first", async () => {
    const all = ["b1", "h1", "c1", "g1", "d1", "d2"];
    expect(await ids("boss")).toEqual(all);
    expect(await ids("ceo")).toEqual(all);
  });
  it("gives a unit head their unit only", async () => {
    expect(await ids("uh")).toEqual(["h1", "d1", "d2"]);
    expect(await ids("bh")).toEqual(["b1"]);
  });
  it("gives a cluster head their cluster's units and the cluster alert, never the group", async () => {
    expect(await ids("ch")).toEqual(["b1", "h1", "c1", "d1", "d2"]);
    expect(await ids("och")).toEqual([]);
  });
  it("gives a doctor only their own doctor alerts", async () => {
    expect(await ids("doc")).toEqual(["d1"]);
  });
  it("gives an SLM nothing while unit totals are off", async () => {
    expect(await ids("slm")).toEqual([]);
  });
  it("filters by unit and status", async () => {
    expect(await ids("boss", "?unit=banjara")).toEqual(["b1"]);
    expect(await ids("uh", "?unit=banjara")).toEqual([]);
    await ack("uh", "h1").expect(200);
    expect(await ids("uh", "?status=open")).toEqual(["d1", "d2"]);
    expect(await ids("uh", "?status=acknowledged")).toEqual(["h1"]);
  });
  it("refuses a bad query", async () => {
    await list("uh", "?status=closed").expect(400);
    await list("uh", "?unit=%3Cb%3E").expect(400);
    await list("uh", "?other=1").expect(400);
  });
  it("counts open alerts for the badge", async () => {
    const r = await request(app())
      .get("/api/octa/whatsapp/me/alerts/count")
      .set(as("uh"))
      .expect(200);
    expect(r.body).toEqual({ open: 3 });
  });
  it("needs a signed-in user", async () => {
    await request(app()).get("/api/octa/whatsapp/me/alerts").expect(401);
  });
});

describe("list limits", () => {
  it("returns at most 200", async () => {
    for (let i = 0; i < 205; i++)
      await trgHooks.alerts.record(
        alert({
          alertId: "x" + i,
          at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
        }),
      );
    const r = await list("uh").expect(200);
    expect(r.body.alerts).toHaveLength(200);
    expect(r.body.alerts[0].alertId).toBe("x204");
    expect(SCAN_PER_UNIT).toBeGreaterThanOrEqual(200);
  });
});

describe("POST /me/alerts/:id/acknowledge", () => {
  beforeEach(async () => {
    await trgHooks.alerts.record(alert());
  });
  it("moves open to acknowledged with who, when and why; audited without the reason", async () => {
    const r = await ack("uh", "a1", "  Spoke to the unit head  ").expect(200);
    expect(r.body).toMatchObject({
      status: "acknowledged",
      acknowledgedBy: "uh",
      acknowledgedAt: "2026-11-30T05:30:00.000Z",
      reason: "Spoke to the unit head",
    });
    const audit = audits("whatsapp.alert.acknowledge");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor: "uh" });
    expect(JSON.stringify(audit[0])).not.toContain("Spoke");
    // The index copy follows.
    const index = mem
      .items(deps.tables.config)
      .find((x) => x.pk === TRG_KEYS.alerts("hitech"));
    expect(index?.status).toBe("acknowledged");
    expect(
      mem
        .items(deps.tables.config)
        .filter((x) => x.pk === TRG_KEYS.alert("a1") && x.sk.startsWith("H#")),
    ).toHaveLength(2);
  });
  it("needs a one-line reason of 1 to 300 characters", async () => {
    await ack("uh", "a1", "").expect(400);
    await ack("uh", "a1", "   ").expect(400);
    await ack("uh", "a1", "x".repeat(301)).expect(400);
    await ack("uh", "a1", "two\nlines").expect(400);
    await ack("uh", "a1", 5).expect(400);
    await request(app())
      .post("/api/octa/whatsapp/me/alerts/a1/acknowledge")
      .set(as("uh"))
      .send({ reason: "ok", extra: 1 })
      .expect(400);
    await ack("uh", "a1", "x".repeat(300)).expect(200);
  });
  it("answers 404 for an alert the caller cannot see, and for unknown ids", async () => {
    await ack("bh", "a1").expect(404);
    await ack("doc", "a1").expect(404);
    await ack("uh", "missing").expect(404);
    await ack("uh", "..%2Fx").expect(404);
    expect((await trgHooks.alerts.get("a1"))?.status).toBe("open");
  });
  it("refuses a second acknowledgement", async () => {
    await ack("uh", "a1").expect(200);
    const r = await ack("ch", "a1").expect(409);
    expect(r.body).toEqual({ error: "not_open" });
  });
  it("needs the CSRF header", async () => {
    await request(app())
      .post("/api/octa/whatsapp/me/alerts/a1/acknowledge")
      .set(as("uh", false))
      .send({ reason: "x" })
      .expect(403);
  });
});

describe("POST /me/alerts/:id/resolve", () => {
  beforeEach(async () => {
    await trgHooks.alerts.record(alert());
  });
  it("resolves an acknowledged alert", async () => {
    await ack("uh", "a1").expect(200);
    const r = await resolve("uh", "a1", { note: "Back on target" }).expect(200);
    expect(r.body).toMatchObject({
      status: "resolved",
      resolvedBy: "uh",
      resolveNote: "Back on target",
      reason: "Called the unit",
    });
    const audit = audits("whatsapp.alert.resolve");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain("Back on target");
  });
  it("resolves an open alert without a note", async () => {
    const r = await resolve("uh", "a1").expect(200);
    expect(r.body.status).toBe("resolved");
    expect(r.body).not.toHaveProperty("resolveNote");
  });
  it("refuses resolving twice, a long note, and unseen alerts", async () => {
    await resolve("uh", "a1", { note: "x".repeat(301) }).expect(400);
    await resolve("bh", "a1").expect(404);
    await resolve("uh", "a1").expect(200);
    expect((await resolve("uh", "a1").expect(409)).body).toEqual({
      error: "already_resolved",
    });
    await ack("uh", "a1").expect(409);
  });
  it("never escalates a resolved alert", async () => {
    await resolve("uh", "a1").expect(200);
    await trgHooks.alerts.escalated("a1", 2);
    expect((await trgHooks.alerts.get("a1"))?.step).toBe(0);
  });
});
