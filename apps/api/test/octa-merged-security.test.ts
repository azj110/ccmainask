import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountOctaData } from "../src/octa/data-routes.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext } from "../src/octa/context.js";

// Test-only seams: real platform/profile/audit and real SQL builders; no AWS,
// credential lookup, Redshift connection, patient rows or mail transport.
const fake = vi.hoisted(() => ({ aggregate: vi.fn(), drill: vi.fn() }));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw new Error("live source forbidden in integration test");
  },
}));
vi.mock("../src/octa/data/engine.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/engine.js")>();
  return { ...actual, loadMetrics: actual.createMetricsLoader(fake.aggregate) };
});
vi.mock("../src/octa/data/drill.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/drill.js")>();
  return { ...actual, loadDrill: actual.createDrillLoader(fake.drill) };
});
const originalDeps = { ...deps };
const records = new Map<string, Item>();
let writes: Item[];
let patientDetail = false;
let admin = false;
let failAudit = "";
const user = (value: Record<string, unknown>) =>
  records.set("OCTA#USERS|USER#test", {
    pk: "OCTA#USERS",
    sk: "USER#test",
    version: 1,
    user: {
      role: "unit-user",
      displayName: "Test only",
      unitKeys: ["hitech"],
      ...value,
    },
  });
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async (req, res) => {
      if (req.headers["x-test-auth"] !== "yes") {
        res.status(401).json({ error: "unauthenticated" });
        return null;
      }
      return {
        principal: {
          userId: "test",
          displayName: "Test only",
          roleId: admin ? "nonclinical-admin" : "nonclinical-viewer",
          permissions: ["dashboard.read"],
          scope: {
            authorizedUnits: [],
            admin,
            patientDetail,
            phiExport: false,
          },
        },
      };
    },
    protectedMutation: () => false,
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(a, ctx);
  mountOctaData(a, ctx);
  return a;
}
const get = (path: string) =>
  request(app()).get(`/api/octa/${path}`).set("x-test-auth", "yes");
beforeEach(() => {
  records.clear();
  writes = [];
  patientDetail = false;
  admin = false;
  failAudit = "";
  fake.aggregate.mockReset().mockResolvedValue([
    {
      billed: 10,
      conversion_billed: 10,
      // Billed rows with a capture on the recon key (owner decision 2026-12-01).
      matched: 7,
      conversion_matched: 7,
      captured: 8,
      advised: 4,
      admitted: 2,
      pipeline: 3,
      lost: 1,
      his_adm: 2,
    },
  ]);
  fake.drill.mockReset().mockResolvedValue([
    {
      date: "2026-03-01",
      unit: "Hitech City",
      uhid: "SYNTHETIC-ONLY",
      name: "SYNTHETIC-ONLY",
      reason: "SYNTHETIC-PRIVATE",
      extra: "must not escape",
    },
  ]);
  deps.tables = { config: "test-only-config", auth: "test-only-auth" };
  deps.db = {
    get: async (_table, pk, sk) => records.get(`${pk}|${sk}`),
    query: async () => ({ items: [] }),
    transact: async (puts) => {
      if (puts.some((p) => p.item.action === failAudit))
        throw new Error("test audit unavailable");
      writes.push(...puts.map((p) => p.item));
      return true;
    },
    delete: async () => {
      throw new Error("unused test operation");
    },
    bump: async () => {
      throw new Error("unused test operation");
    },
  };
  deps.sendMail = async () => {
    throw new Error("mail forbidden in integration test");
  };
  user({});
});
afterEach(() => Object.assign(deps, originalDeps));

it("enforces additive page narrowing on payload, doctor and every sibling drill before source access", async () => {
  user({ pages: [] });
  expect((await get("me")).body.pages).toEqual([]);
  for (const path of [
    "payload",
    "doctor?name=Test",
    "drill/lost",
    "drill/pipeline",
    "drill/recon",
    "drill/calls",
    "drill/neverCalled",
    "drill/converted",
  ]) {
    const response = await get(path);
    expect(response.status, path).toBe(403);
    expect(response.body.error).toBe("page_scope_denied");
  }
  expect(fake.aggregate).not.toHaveBeenCalled();
  expect(fake.drill).not.toHaveBeenCalled();
  user({ pages: ["pipeline"] });
  expect((await get("drill/pipeline")).status).toBe(200);
  expect((await get("drill/lost")).status).toBe(403);
  const response = await get("payload");
  expect(response.status).toBe(200);
  expect(response.headers["cache-control"]).toBe("private, no-store");
  const p = response.body;
  expect(p.db.pipeline.vol).toBe(3);
  expect(p.db.pipeline.slmTotal.vol).toBe(3);
  expect(p.meta.metrics).toEqual({});
  expect(p.units).toEqual({
    "Hitech City": { metrics: {}, matrix: {}, staleLeads: [] },
  });
  expect(p.db.compliance).toMatchObject({
    billed: null,
    captured: null,
    rate: null,
  });
  expect(Object.values(p.db.conversion.cards).every((v) => v === null)).toBe(
    true,
  );
  expect(Object.values(p.db.slm.cards).every((v) => v === null)).toBe(true);
  expect(p.db.conversion.leadLost.vol).toBeNull();
  expect(p.db.conversion.leadLost.reasons).toEqual([]);
  expect(p.advised.detail.opip.funnel).toEqual({
    captured: null,
    advised: null,
    fulfilled: null,
  });
  expect(p.focus).toEqual({});
  expect(p.diag).toEqual({});
  expect(p.reports).toEqual({ momHeaders: [], momData: [], flash: [] });
  expect(p.db.pipeline.fullDetail).toEqual([]);
  expect(p.db.pipeline.staleHot).toEqual([]);
  expect(JSON.stringify(p)).not.toContain("SYNTHETIC");
  expect(writes.at(-1)?.action).toBe("octa.payload.read");
});

it("uses the actual profile unit scope and shows patient identifiers only after audit, never into audit details", async () => {
  expect((await get("payload?unit=raipur")).status).toBe(403);
  expect(fake.aggregate).not.toHaveBeenCalled();
  const response = await get("drill/lost?page=1&pageSize=1");
  expect(response.status).toBe(200);
  expect(response.body.rows[0].uhid).toEqual(expect.any(String));
  expect(response.body.rows[0]).not.toHaveProperty("extra");
  expect(writes.map((w) => w.action)).toEqual([
    "octa.drill.read",
    "octa.drill.result",
  ]);
  expect(JSON.stringify(writes)).not.toContain("SYNTHETIC");
  const [sql, params] = fake.drill.mock.calls[0];
  expect(sql).toContain("c.uhid::varchar AS uhid");
  expect(sql).toContain("c.name AS name");
  expect(params).not.toContain("raipur");
});

it("binds doctor identity through the real profile on payload, doctor and drill", async () => {
  user({ role: "doctor", doctorName: "TEST DOCTOR" });
  expect((await get("doctor?name=OTHER")).status).toBe(403);
  expect(fake.aggregate).not.toHaveBeenCalled();
  expect((await get("doctor")).status).toBe(200);
  expect((await get("payload")).status).toBe(200);
  expect((await get("drill/pipeline")).status).toBe(200);
  expect(
    fake.aggregate.mock.calls
      .filter(
        ([sql]) =>
          !sql.includes("label_profile") && !sql.includes("first_billing"),
      )
      .every(([, params]) => params.includes("TEST DOCTOR")),
  ).toBe(true);
  expect(
    fake.drill.mock.calls.every(([, params]) => params.includes("TEST DOCTOR")),
  ).toBe(true);
  user({ role: "doctor", doctorName: "TEST DOCTOR", pages: [] });
  expect((await get("drill/pipeline")).status).toBe(403);
});

it("fails closed before source access or disclosure when durable audit fails", async () => {
  failAudit = "octa.drill.read";
  expect((await get("drill/lost")).status).toBe(503);
  expect(fake.drill).not.toHaveBeenCalled();
  failAudit = "octa.drill.result";
  const response = await get("drill/lost");
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ error: "service_unavailable" });
  expect(fake.drill).toHaveBeenCalledOnce();
});

it("denies absent, disabled and corrupt profiles, and authentication failure", async () => {
  expect((await request(app()).get("/api/octa/payload")).status).toBe(401);
  for (const value of [{ disabled: true }, { role: "bogus" }]) {
    user(value);
    expect((await get("payload")).status).toBe(403);
  }
  records.clear();
  expect((await get("payload")).status).toBe(403);
  expect(fake.aggregate).not.toHaveBeenCalled();
});

it("uses matrix fractions and the pharmacy UI key without inventing approved targets", async () => {
  user({ role: "unit-head" });
  const response = await get(
    "payload?base=advised&from=2026-03-01&to=2026-03-31",
  );
  expect(response.status).toBe(200);
  const p = response.body;
  // Compliance = matched ÷ billed = 7 / 10, not captured 8 / 10.
  expect(p.units["Hitech City"].matrix.compliance.adv).toBe(0.7);
  expect(p.units["Hitech City"].matrix.opip.adv).toBe(0.5);
  expect(p.units["Hitech City"].matrix).toHaveProperty("oppharm");
  expect(p.db.compliance.rate).toBe(70);
  expect(p.meta.metrics).toEqual({});
  expect(p.config.targetApproved).toBe(false);
  expect(p.meta.unavailable.targets.status).toBe("source_unavailable");
  expect(p.config.admPctTarget).toBeNull();
});

it("preserves unavailable drill and doctor semantics with synthetic missing sources", async () => {
  const drill = await get("drill/billed");
  expect(drill.status).toBe(200);
  expect(drill.body).toMatchObject({
    status: "source_unavailable",
    rows: [],
    hasMore: false,
  });
  expect(drill.body.reason).toBeTruthy();
  fake.aggregate.mockResolvedValue([]);
  const doctor = await get("doctor?name=TEST");
  expect(doctor.status).toBe(200);
  expect(doctor.body.status).toBe("source_unavailable");
  expect(doctor.body.units[0].metrics.D1.value).toBeNull();
});

it.each([false, true])(
  "denies missing, malformed and disabled OCTA assignments across routes (admin=%s)",
  async (isAdmin) => {
    admin = isAdmin;
    for (const state of ["missing", "malformed", "disabled"] as const) {
      if (state === "missing") records.clear();
      else
        user(
          state === "malformed"
            ? { role: "bogus" }
            : { role: "admin", disabled: true },
        );
      const me = await get("me").expect(200);
      expect(me.body).toMatchObject({
        profile: {
          role: "none",
          unitKeys: [],
          admin: false,
          patientDetail: false,
          exportAndEmail: false,
        },
        pages: [],
        units: [],
        clusters: [],
        landing: "no-access",
      });
      for (const path of [
        "payload?unit=hitech",
        "doctor?name=SYNTHETIC&unit=hitech",
        "drill/pipeline?unit=hitech",
        "configuration?unitKey=hitech&page=pipeline",
        "settings/targets",
        "users",
        "reports",
        "audit",
        "recipients?unitKey=hitech",
      ])
        expect((await get(path)).status, `${state}: ${path}`).toBe(403);
    }
    expect(fake.aggregate).not.toHaveBeenCalled();
    expect(fake.drill).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  },
);

it("preserves explicitly assigned admin access and its patient detail", async () => {
  admin = true;
  user({ role: "admin" });
  const me = await get("me").expect(200);
  expect(me.body.profile).toMatchObject({
    role: "admin",
    admin: true,
    patientDetail: true,
    exportAndEmail: true,
  });
  expect(me.body.units).toHaveLength(11);
  await get("settings/targets").expect(200);
  await get("configuration?unitKey=hitech&page=pipeline").expect(200);
  await get("payload?unit=hitech").expect(200);
  const drill = await get("drill/pipeline?unit=hitech").expect(200);
  expect(drill.body.rows[0].uhid).toEqual(expect.any(String));
});

it("revokes an assigned admin before drill disclosure when its OCTA record disappears", async () => {
  admin = true;
  user({ role: "admin" });
  fake.drill.mockImplementationOnce(async () => {
    records.clear();
    return [];
  });
  await get("drill/pipeline?unit=hitech").expect(403, {
    error: "drill_scope_revoked",
  });
});
