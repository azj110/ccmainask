import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountOctaData } from "../src/octa/data-routes.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import { UNITS } from "../src/octa/units.js";
import { loadMetrics } from "../src/octa/data/engine.js";
vi.mock("../src/octa/data/engine.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(),
}));
const original = { ...deps };
const rows = new Map<string, Item>();
const get = vi.fn(async (_table: string, pk: string, sk: string) =>
  structuredClone(rows.get(pk + sk)),
);
const user = (id: string, value: object) =>
  rows.set("OCTA#USERSUSER#" + id, {
    pk: "OCTA#USERS",
    sk: "USER#" + id,
    user: value,
    version: 1,
  });
const setting = (key: string, value: unknown, version = 1) =>
  rows.set(`OCTA#SETTING#${key}CURRENT`, {
    pk: `OCTA#SETTING#${key}`,
    sk: "CURRENT",
    value,
    version,
    updatedBy: "admin",
    updatedAt: "2026-11-02T00:00:00Z",
  });
const app = express();
mountOctaData(app, {
  session: async (req) => ({
    principal: {
      userId: String(req.headers["x-user"] ?? "leader"),
      displayName: "Synthetic",
      roleId: "nonclinical-viewer",
      permissions: ["dashboard.read"],
      scope: {
        authorizedUnits: [],
        admin: false,
        patientDetail: false,
        phiExport: false,
      },
    },
  }),
  protectedMutation: () => false,
  guarded: (handler) => async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch {
      res.sendStatus(503);
    }
  },
});
const payload = (id = "leader") =>
  request(app)
    .get("/api/octa/payload?from=2026-03-01&to=2026-03-31")
    .set("x-user", id);
const settingReads = () =>
  get.mock.calls.filter(([, pk]) => pk.startsWith("OCTA#SETTING#"));
beforeEach(() => {
  rows.clear();
  get.mockClear();
  get.mockImplementation(async (_table, pk, sk) =>
    structuredClone(rows.get(pk + sk)),
  );
  deps.tables = { config: "config", auth: "auth" };
  deps.db = {
    get,
    query: async () => ({ items: [] }),
    transact: async () => true,
    delete: async () => {},
    bump: async () => false,
  };
  user("leader", { role: "cxo", displayName: "Leader" });
  user("narrow", {
    role: "unit-user",
    displayName: "Narrow",
    unitKeys: ["hitech"],
    pages: ["pipeline"],
  });
  setting("targets", {
    COMPLIANCE_TARGET: 0.85,
    T_STALE: { hitech: 3, indore: 77 },
  });
  vi.mocked(loadMetrics)
    .mockReset()
    .mockResolvedValue({
      generatedAt: "2026-03-31T00:00:00Z",
      units: UNITS.map((u) => ({
        key: u.key,
        label: u.label,
        facts: {},
        metrics: {},
      })),
    });
});
afterEach(() => Object.assign(deps, original));
it("reads seven namespaces once for eleven units/eight pages, with fresh authorization for every projection", async () => {
  const response = await payload().expect(200);
  expect(UNITS).toHaveLength(11);
  expect(Object.keys(response.body.config.effective)).toHaveLength(11);
  console.log(
    JSON.stringify({
      units: UNITS.length,
      settingsReads: settingReads().length,
      profileReads: get.mock.calls.filter(([, pk]) => pk === "OCTA#USERS")
        .length,
    }),
  );
  expect(settingReads()).toHaveLength(7);
  expect(get.mock.calls.filter(([, pk]) => pk === "OCTA#USERS")).toHaveLength(
    89,
  );
  for (const unit of UNITS) {
    const pages = response.body.config.effective[unit.key];
    expect(Object.keys(pages)).toHaveLength(8);
    for (const page of ["command-center", "compliance"])
      expect(pages[page].targets.COMPLIANCE_TARGET).toMatchObject({
        value: 0.85,
        version: 1,
        approval: "not_recorded",
      });
    expect(pages["command-center"].targetApproved).toBe(false);
  }
});
it("keeps a namespace version stable in one request and refreshes updates and revocation in the next", async () => {
  get.mockImplementation(async (_table, pk, sk) => {
    const result = structuredClone(rows.get(pk + sk));
    if (pk === "OCTA#SETTING#targets")
      setting("targets", { COMPLIANCE_TARGET: 0.9 }, 2);
    return result;
  });
  const first = (await payload().expect(200)).body;
  for (const unit of UNITS)
    for (const page of ["command-center", "compliance"])
      expect(
        first.config.effective[unit.key][page].targets.COMPLIANCE_TARGET,
      ).toMatchObject({ value: 0.85, version: 1 });
  const second = (await payload().expect(200)).body;
  expect(
    second.config.effective.hitech.compliance.targets.COMPLIANCE_TARGET,
  ).toMatchObject({ value: 0.9, version: 2 });
  user("leader", { role: "cxo", displayName: "Leader", disabled: true });
  get.mockClear();
  vi.mocked(loadMetrics).mockClear();
  await payload().expect(403);
  expect(settingReads()).toHaveLength(0);
  expect(loadMetrics).not.toHaveBeenCalled();
});
it("does not reuse authorized fields across actors or pages", async () => {
  await payload().expect(200);
  get.mockClear();
  const narrow = (await payload("narrow").expect(200)).body;
  expect(Object.keys(narrow.config.effective)).toEqual(["hitech"]);
  expect(Object.keys(narrow.config.effective.hitech)).toEqual(["pipeline"]);
  expect(narrow.config.effective.hitech.pipeline.targets.T_STALE.value).toBe(3);
  expect(JSON.stringify(narrow.config)).not.toContain("COMPLIANCE_TARGET");
  expect(settingReads().some(([, pk]) => pk.endsWith("capabilities"))).toBe(
    false,
  );
});
it("still rechecks authorization after a namespace has been reused", async () => {
  let profiles = 0;
  get.mockImplementation(async (_table, pk, sk) => {
    if (pk === "OCTA#USERS" && ++profiles === 4)
      user("leader", {
        role: "cxo",
        displayName: "Leader",
        pages: ["pipeline"],
      });
    return structuredClone(rows.get(pk + sk));
  });
  await payload().expect(403);
  expect(loadMetrics).not.toHaveBeenCalled();
});
it("validates cached records for later units and never loads source after corruption", async () => {
  setting("targets", { COMPLIANCE_TARGET: { group: 0.85, indore: 85 } });
  await payload().expect(503);
  expect(loadMetrics).not.toHaveBeenCalled();
  setting("targets", { COMPLIANCE_TARGET: 0.85 });
  rows.get("OCTA#SETTING#targetsCURRENT")!.version = 0;
  await payload().expect(503);
  expect(loadMetrics).not.toHaveBeenCalled();
});
