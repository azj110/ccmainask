import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import { loadMetrics } from "../src/octa/data/engine.js";
vi.mock("../src/octa/data/engine.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(),
}));

const originalDeps = { ...deps, tables: { ...deps.tables } };
afterEach(() => {
  Object.assign(deps, originalDeps);
});
const rows = new Map<string, Item>();
const principal = (userId: string): OctaPrincipal => ({
  userId,
  displayName: userId,
  roleId: "nonclinical-viewer",
  permissions: ["dashboard.read"],
  scope: {
    authorizedUnits: [],
    admin: userId === "admin",
    patientDetail: false,
    phiExport: false,
  },
});
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async (req, res) => {
      const id = req.headers["x-user"];
      if (typeof id !== "string") {
        res.sendStatus(401);
        return null;
      }
      return { principal: principal(id) };
    },
    protectedMutation: (req) => req.headers["x-aster-csrf"] === "yes",
    guarded: (handler) => async (req, res, next) => {
      try {
        await handler(req, res, next);
      } catch {
        res.sendStatus(503);
      }
    },
  };
  mountOctaPlatform(a, ctx);
  mountOctaData(a, ctx);
  return a;
}
beforeEach(() => {
  rows.clear();
  deps.tables = { config: "config", auth: "auth" };
  deps.db = {
    get: async (_t, pk, sk) => structuredClone(rows.get(pk + sk)),
    query: async (_t, pk) => ({
      items: [...rows.values()].filter((r) => r.pk === pk),
    }),
    transact: async (puts) => {
      if (
        puts.some((p) => {
          const old = rows.get(p.item.pk + p.item.sk);
          return (
            ((p.ifNew || p.ifVersion === 0) && !!old) ||
            (p.ifVersion !== undefined &&
              p.ifVersion > 0 &&
              old?.version !== p.ifVersion)
          );
        })
      )
        return false;
      puts.forEach((p) =>
        rows.set(p.item.pk + p.item.sk, structuredClone(p.item)),
      );
      return true;
    },
    delete: async () => {},
    bump: async () => false,
  };
  for (const [id, user] of Object.entries({
    admin: { role: "admin", displayName: "Admin" },
    viewer: { role: "unit-head", displayName: "Viewer", unitKeys: ["hitech"] },
    narrow: {
      role: "unit-user",
      displayName: "Narrow",
      unitKeys: ["hitech"],
      pages: ["pipeline"],
    },
    doctor: {
      role: "doctor",
      displayName: "Doctor",
      unitKeys: ["hitech"],
      doctorName: "SYNTHETIC",
    },
  }))
    rows.set("OCTA#USERSUSER#" + id, {
      pk: "OCTA#USERS",
      sk: "USER#" + id,
      user,
      version: 1,
    });
});
const payload = (user = "viewer", unit = "hitech") =>
  request(app())
    .get("/api/octa/payload")
    .query({ unit, from: "2026-03-01", to: "2026-03-31" })
    .set("x-user", user);
function source() {
  vi.mocked(loadMetrics)
    .mockReset()
    .mockResolvedValue({
      generatedAt: "2026-03-31T00:00:00Z",
      units: [
        {
          key: "hitech",
          label: "Hitech City",
          facts: { billed: 100, captured: 80 },
          metrics: {
            U4: {
              status: "available",
              value: 80,
              numerator: 80,
              denominator: 100,
            },
          },
        },
      ],
    });
}
function renderPayload(p: unknown) {
  const nodes = new Map<
    string,
    {
      innerHTML: string;
      textContent: string;
      value: string;
      classList: object;
      replaceChildren(): void;
    }
  >();
  const document = {
    addEventListener() {},
    dispatchEvent() {},
    querySelectorAll() {
      return [];
    },
    getElementById(id: string) {
      if (!nodes.has(id))
        nodes.set(id, {
          innerHTML: "",
          textContent: "",
          value: "",
          replaceChildren() {
            this.innerHTML = "";
          },
          classList: { add() {}, remove() {}, toggle() {} },
        });
      return nodes.get(id)!;
    },
  };
  const evaluate = vi.fn(() => ({
    priorities: [],
    fired: [],
    version: "test",
  }));
  const context = createContext({
    document,
    console,
    CustomEvent,
    OCTA_PAYLOAD: p,
    OCTA_PROFILE: { admin: true },
    OCTARules: { evaluate, evaluateGroup: evaluate },
  });
  context.window = context;
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  runInContext("renderCommand();buildPriorities();", context);
  return { document, context, evaluate };
}
it("takes persisted configuration through the scoped payload to the actual renderer without operational approval", async () => {
  source();
  await put("targets", {
    COMPLIANCE_TARGET: { group: 0.85, hitech: 0 },
    PRIVATE_UNKNOWN: 99,
  }).expect(200);
  delete rows.get("OCTA#SETTING#targetsCURRENT")!.approval;
  await put("serviceWindows", { group: { ct: 7 } }).expect(200);
  await put("capabilities", {
    group: { pet: true },
    hitech: { pet: false, linac: true },
  }).expect(200);
  const p = (await payload().expect(200)).body;
  const config = p.config.effective.hitech["command-center"];
  expect(config.targets.COMPLIANCE_TARGET).toMatchObject({
    value: 0,
    unit: "fraction",
    scope: "hitech",
    version: 1,
    approval: "not_recorded",
  });
  expect(config.serviceWindows.ct).toMatchObject({ value: 7, unit: "days" });
  expect(config.capabilities.pet.value).toBe(false);
  expect(config.capabilities.linac.value).toBe(true);
  expect(config.targets.COMPLIANCE_RED.value).toBeNull();
  expect(p.config.targetApproved).toBe(false);
  expect(p.config.engine).toEqual({
    approvedOnly: true,
    COMPLIANCE_TARGET: null,
  });
  expect(p.config.statusBands).toEqual({ on: null, watch: null });
  // Capability is governed configuration, separate from target approval.
  expect(p.scope.units[0].services).toEqual(["LINAC"]);
  expect(JSON.stringify(p)).not.toContain("PRIVATE_UNKNOWN");
  const { document, context, evaluate } = renderPayload(p);
  const html = document.getElementById("view-command").innerHTML;
  // Admin-only since the look fix; this renderer signs in as Admin.
  expect(html).toContain("Configuration provenance");
  expect(html).toContain("0 fraction");
  expect(html).toContain("s-neutral");
  expect(html).not.toContain('class="k-k">Target');
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 1).expect(200);
  delete rows.get("OCTA#SETTING#targetsCURRENT")!.approval;
  const updated = (await payload().expect(200)).body;
  expect(
    updated.config.effective.hitech["command-center"].targets.COMPLIANCE_TARGET,
  ).toMatchObject({ value: 0.9, version: 2 });
  await context.OCTA_RENDER(updated, { render: false });
  runInContext(
    "renderCommand();renderGroup();renderCluster();buildPriorities();",
    context,
  );
  for (const id of ["view-command", "view-group", "view-cluster"])
    expect(document.getElementById(id).innerHTML).toContain("0.9 fraction");
  expect(document.getElementById("view-command").innerHTML).not.toContain(
    "0 fraction",
  );
  expect(evaluate).not.toHaveBeenCalled();
});

it("denies page/role/unit/revocation before settings or source access and projects no hidden fields", async () => {
  source();
  await put("targets", {
    COMPLIANCE_TARGET: 0.85,
    T_STALE: 0,
    PRIVATE_UNKNOWN: 99,
  }).expect(200);
  const originalGet = deps.db.get;
  const get = vi.spyOn(deps.db, "get");
  const p = (await payload("narrow").expect(200)).body;
  expect(Object.keys(p.config.effective.hitech)).toEqual(["pipeline"]);
  expect(p.config.effective.hitech.pipeline.targets.T_STALE.value).toBe(0);
  expect(JSON.stringify(p.config)).not.toContain("COMPLIANCE_TARGET");
  expect(JSON.stringify(p.config)).not.toContain("PRIVATE_UNKNOWN");
  expect(p.units["Hitech City"].cmdKpis).toBeUndefined();
  expect(
    get.mock.calls.some(([, pk]) => pk === "OCTA#SETTING#capabilities"),
  ).toBe(false);
  for (const [user, unit] of [
    ["viewer", "indore"],
    ["unknown", "hitech"],
  ]) {
    get.mockClear();
    vi.mocked(loadMetrics).mockClear();
    await payload(user, unit).expect(403);
    expect(
      get.mock.calls.some(([, pk]) => pk.startsWith("OCTA#SETTING#")),
    ).toBe(false);
    expect(loadMetrics).not.toHaveBeenCalled();
  }
  let profiles = 0;
  get.mockImplementation(async (table, pk, sk) => {
    if (pk === "OCTA#USERS" && sk === "USER#viewer" && ++profiles > 1)
      return {
        ...rows.get(pk + sk)!,
        user: {
          role: "unit-head",
          displayName: "Viewer",
          unitKeys: ["hitech"],
          disabled: true,
        },
      };
    return originalGet(table, pk, sk);
  });
  get.mockClear();
  vi.mocked(loadMetrics).mockClear();
  await payload().expect(403);
  expect(get.mock.calls.some(([, pk]) => pk.startsWith("OCTA#SETTING#"))).toBe(
    false,
  );
  expect(loadMetrics).not.toHaveBeenCalled();
  get.mockRestore();
});

it("fails the payload closed before source reads on corrupt effective values", async () => {
  source();
  await put("targets", {
    COMPLIANCE_TARGET: { group: 0.85, hitech: 0.85 },
  }).expect(200);
  rows.get("OCTA#SETTING#targetsCURRENT")!.value = { COMPLIANCE_TARGET: 85 };
  await payload().expect(503);
  expect(loadMetrics).not.toHaveBeenCalled();
  await put("targets", { COMPLIANCE_TARGET: 0.85 }, 1).expect(200);
  delete rows.get("OCTA#SETTING#targetsCURRENT")!.version;
  await payload().expect(503);
  expect(loadMetrics).not.toHaveBeenCalled();
});

const read = (user = "viewer", page = "compliance", unitKey = "hitech") =>
  request(app())
    .get("/api/octa/configuration")
    .query({ page, unitKey })
    .set("x-user", user);
const put = (
  key: string,
  value: unknown,
  expectedVersion = 0,
  user = "admin",
) =>
  request(app())
    .put("/api/octa/settings/" + key)
    .set({ "x-user": user, "x-aster-csrf": "yes" })
    .send({ value, expectedVersion });

it("reloads Admin-approved fractions with version-bound audit provenance", async () => {
  await put("targets", { COMPLIANCE_TARGET: 0.85 }).expect(200);
  const result = (await read().expect(200)).body;
  expect(result.targets.COMPLIANCE_TARGET).toMatchObject({
    value: 0.85,
    unit: "fraction",
    version: 1,
    scope: "group",
    state: "configured",
    approval: "approved",
  });
  expect(result.targetApproved).toBe(true);
  expect(result.targets.COMPLIANCE_RED.value).toBeNull();
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 0).expect(409);
  expect((await read().expect(200)).body.targets.COMPLIANCE_TARGET.value).toBe(
    0.85,
  );
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 1).expect(200);
  expect(
    (await read().expect(200)).body.targets.COMPLIANCE_TARGET,
  ).toMatchObject({ value: 0.9, version: 2 });
  expect([...rows.values()].some((r) => r.action === "settings.update")).toBe(
    true,
  );
});

it("uses unit then assigned cluster then group precedence, per field", async () => {
  await put("clusters", { hitech: "central" }).expect(200);
  await put("targets", {
    COMPLIANCE_TARGET: { group: 0.8, hyderabad: 0.81, central: 0.9, hitech: 0 },
    COMPLIANCE_RED: { group: 0.4, central: 0.5 },
    COMPLIANCE_EXCELLENT: { group: 0.98 },
  }).expect(200);
  const result = (await read().expect(200)).body;
  expect(result.clusterKey).toBe("central");
  expect(result.targets.COMPLIANCE_TARGET).toMatchObject({
    value: 0,
    scope: "hitech",
  });
  expect(result.targets.COMPLIANCE_RED).toMatchObject({
    value: 0.5,
    scope: "central",
  });
  expect(result.targets.COMPLIANCE_EXCELLENT).toMatchObject({
    value: 0.98,
    scope: "group",
  });
  expect(result.versions.clusters).toBe(1);
});

it("projects only authorized page fields and rechecks role, page and unit", async () => {
  await put("targets", {
    COMPLIANCE_TARGET: 0.85,
    T_STALE: 14,
    PRIVATE_UNKNOWN: 17,
  }).expect(200);
  await read("narrow").expect(403);
  await read("viewer", "compliance", "indore").expect(403);
  await read("doctor", "compliance").expect(403);
  await read("unknown").expect(403);
  await request(app())
    .get("/api/octa/configuration?page=compliance&unitKey=hitech")
    .expect(401);
  const result = (await read("narrow", "pipeline").expect(200)).body;
  expect(result.targets.T_STALE.value).toBe(14);
  expect(result.targets.COMPLIANCE_TARGET).toBeUndefined();
  expect(result.targets.PRIVATE_UNKNOWN).toBeUndefined();
  await put("targets", {}, 1, "viewer").expect(403);
  await request(app())
    .get("/api/octa/settings/targets")
    .set("x-user", "viewer")
    .expect(403);
  await request(app())
    .get("/api/octa/configuration")
    .query({ page: "pipeline", unitKey: "hitech", fields: "users" })
    .set("x-user", "narrow")
    .expect(400);
});

it("normalizes bands once and resolves scoped windows, capabilities, ARPD and owners", async () => {
  await put("octaStatusBands", {
    on: 100,
    watch: 90,
    hitech: { watch: 80 },
  }).expect(200);
  await put("serviceWindows", {
    group: { ct: 7, mri: 7 },
    hyderabad: { ct: 10 },
    hitech: { ct: 14 },
  }).expect(200);
  await put("capabilities", {
    group: { pet: true, linac: true },
    hitech: { pet: false, oppServiceIds: [] },
  }).expect(200);
  await put("arpd", {
    group: { Cardiology: 100000 },
    hitech: { Cardiology: 0 },
    indore: { Private: 999 },
  }).expect(200);
  await put("octaMetricOwners", {
    capture: {
      name: "Synthetic",
      role: "Owner",
      email: "owner@example.test",
      unexpected: "secret",
    },
    hitech: { capture: { name: "Local", role: "Lead" } },
  }).expect(200);
  const result = (await read("viewer", "command-center").expect(200)).body;
  expect(result.statusBands.on).toMatchObject({
    value: 1,
    unit: "fraction-of-target",
    version: 1,
    scope: "group",
  });
  expect(result.statusBands.watch).toMatchObject({
    value: 0.8,
    scope: "hitech",
  });
  expect(result.serviceWindows.ct).toMatchObject({
    value: 14,
    unit: "days",
    scope: "hitech",
  });
  expect(result.serviceWindows.mri.value).toBe(7);
  expect(result.serviceWindows.pet.value).toBeNull();
  expect(result.capabilities.pet.value).toBe(false);
  expect(result.capabilities.linac.value).toBe(true);
  expect(result.capabilities.oppServiceIds.value).toEqual([]);
  expect(result.arpd.Cardiology).toMatchObject({
    value: 0,
    unit: "INR",
    scope: "hitech",
  });
  expect(result.arpd.Private).toBeUndefined();
  expect(result.owners.capture.value).toEqual({ name: "Local", role: "Lead" });
  expect(JSON.stringify(result)).not.toContain("secret");
  const doctor = (await read("doctor", "doctor").expect(200)).body;
  expect(doctor.arpd).toEqual({});
  expect(doctor.owners).toEqual({});
});

it("saves scoped service windows from Settings and reads audited versioned effective values", async () => {
  await put("serviceWindows", {
    group: { ct: 7, mri: 4 },
    hitech: { ct: 9 },
    hyderabad: { pet: 3 },
  }).expect(200);
  const initial = (await read("admin", "settings").expect(200)).body;
  expect(initial.versions.serviceWindows).toBe(1);
  const source = readFileSync(
    new URL("../../web/public/octa/octa-app.js", import.meta.url),
    "utf8",
  );
  const editor = source.slice(
    source.indexOf("const SERVICE_WINDOW_KEYS ="),
    source.indexOf("/* ---- Exception management"),
  );
  const nodes = new Map<
    string,
    {
      value: string;
      textContent: string;
      innerHTML: string;
      disabled: boolean;
      isConnected: boolean;
    }
  >();
  const node = (id: string) => {
    if (!nodes.has(id))
      nodes.set(id, {
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        isConnected: true,
      });
    return nodes.get(id)!;
  };
  node("service-window-scope").value = "hitech";
  const context = createContext({
    document: { getElementById: node },
    structuredClone,
    console,
    P: {
      scope: {
        homeUnit: "Hitech City",
        units: [{ name: "Hitech City", unitId: "hitech" }],
      },
      config: { effective: { hitech: { settings: initial } } },
    },
    octaText: (value: unknown) => String(value),
    OCTA_RENDER: {
      refetch: async () => {
        context.P.config.effective.hitech.settings = (
          await read("admin", "settings").expect(200)
        ).body;
        runInContext("renderServiceWindows()", context);
      },
    },
  });
  context.window = {
    OCTA: {
      canAccessSettings: () => true,
      store: {
        getItem: async () =>
          (
            await request(app())
              .get("/api/octa/settings/serviceWindows")
              .set("x-user", "admin")
              .expect(200)
          ).body.value,
        setItem: async (
          _key: string,
          value: unknown,
          expectedVersion: number,
        ) => {
          const result = await put("serviceWindows", value, expectedVersion);
          if (result.status !== 200)
            throw Object.assign(
              new Error("Settings changed. Reload before saving."),
              { status: result.status },
            );
          return result.body.value;
        },
      },
    },
  };
  runInContext(editor, context);
  await runInContext("loadServiceWindows()", context);
  expect(node("service-window-body").innerHTML).toContain(
    'id="sw-ct" value="9"',
  );
  for (const key of [
    "ct",
    "mri",
    "pet",
    "linac",
    "pharmacy",
    "lab",
    "usg",
    "opp",
    "procedure",
  ])
    node("sw-" + key).value = key === "ct" ? "12" : "";
  await runInContext("saveServiceWindows()", context);
  expect(node("service-window-status").textContent).not.toMatch(
    /error|changed|invalid|unavailable|not authorized/i,
  );
  const raw = (
    await request(app())
      .get("/api/octa/settings/serviceWindows")
      .set("x-user", "admin")
      .expect(200)
  ).body;
  expect(raw.value).toEqual({
    group: { ct: 7, mri: 4 },
    hitech: { ct: 12 },
    hyderabad: { pet: 3 },
  });
  expect(node("service-window-status").textContent).toContain("version 2");
  expect(node("service-window-body").innerHTML).toContain("12 days");
  const history = (
    await request(app())
      .get("/api/octa/settings/serviceWindows/history")
      .set("x-user", "admin")
      .expect(200)
  ).body;
  expect(
    history.versions.some(
      (item: Item) =>
        item.version === 2 &&
        (item.value as Record<string, Record<string, number>>).hitech.ct === 12,
    ),
  ).toBe(true);
  expect(
    [...rows.values()].some(
      (item) =>
        item.action === "settings.update" &&
        (item.detail as Item).key === "serviceWindows" &&
        (item.detail as Item).version === 2,
    ),
  ).toBe(true);
  expect(
    (await read("viewer", "command-center").expect(200)).body.serviceWindows.ct,
  ).toMatchObject({
    value: 12,
    version: 2,
    scope: "hitech",
    approval: "not_recorded",
  });
  vi.mocked(loadMetrics).mockResolvedValue({
    generatedAt: "2026-03-31T00:00:00Z",
    units: [],
  });
  const fresh = (await payload("admin").expect(200)).body;
  expect(
    fresh.config.effective.hitech.settings.serviceWindows.ct,
  ).toMatchObject({
    value: 12,
    version: 2,
    scope: "hitech",
    approval: "not_recorded",
  });
  node("sw-ct").value = "";
  await runInContext("saveServiceWindows()", context);
  expect(
    (await read("admin", "settings").expect(200)).body.serviceWindows.ct,
  ).toMatchObject({ value: 7, version: 3, scope: "group" });
  expect(
    (
      await request(app())
        .get("/api/octa/settings/serviceWindows")
        .set("x-user", "admin")
        .expect(200)
    ).body.value.hitech,
  ).toBeUndefined();
  node("sw-ct").value = "1.5";
  await runInContext("saveServiceWindows()", context);
  expect(node("service-window-status").textContent).toContain(
    "integer from 1 to 365",
  );
  await put("serviceWindows", { group: { ct: 8 } }, 3).expect(200);
  node("sw-ct").value = "14";
  await runInContext("saveServiceWindows()", context);
  expect(node("service-window-status").textContent).toContain(
    "Reload before saving",
  );
  expect(
    (await read("admin", "settings").expect(200)).body.serviceWindows.ct.value,
  ).toBe(8);
  context.window.OCTA.canAccessSettings = () => false;
  await runInContext("saveServiceWindows()", context);
  expect(
    (await read("admin", "settings").expect(200)).body.versions.serviceWindows,
  ).toBe(4);
  await put("serviceWindows", raw.value, 1).expect(409);
  await request(app())
    .get("/api/octa/settings/serviceWindows")
    .set("x-user", "viewer")
    .expect(403);
  rows.get("OCTA#USERSUSER#admin")!.user = {
    role: "admin",
    displayName: "Admin",
    pages: ["compliance"],
  };
  await request(app())
    .get("/api/octa/settings/serviceWindows")
    .set("x-user", "admin")
    .expect(403);
});

it("fails closed on malformed stored metadata, fractions and bands without using broader fallback", async () => {
  await put("targets", {
    COMPLIANCE_TARGET: { group: 0.85, hitech: 0.85 },
  }).expect(200);
  rows.get("OCTA#SETTING#targetsCURRENT")!.value = { COMPLIANCE_TARGET: 85 };
  await read().expect(503);
  await put("targets", { COMPLIANCE_TARGET: 0.85 }, 1).expect(200);
  const record = rows.get("OCTA#SETTING#targetsCURRENT")!;
  delete record.version;
  await read().expect(503);
  record.version = 2;
  await put("octaStatusBands", { on: 80, watch: 90 }).expect(200);
  await read().expect(503);
});

it("persisted threshold changes alter the existing evaluator with synthetic input", async () => {
  const sandbox = createContext({});
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-rules.js", import.meta.url),
      "utf8",
    ),
    sandbox,
  );
  const fixture = JSON.parse(
    readFileSync(
      new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
      "utf8",
    ),
  );
  const data = {
    ...Object.values(fixture.units as Record<string, { ruleInput: object }>)[0]!
      .ruleInput,
    billed: 100,
    captured: 80,
    complianceSeries: [80, 80],
  };
  // Evaluator-only injection, NOT approval or production enablement; its other defaults are illustrative.
  await put("targets", { COMPLIANCE_TARGET: 0.7 }).expect(200);
  const first = (await read().expect(200)).body;
  expect(
    sandbox.OCTARules.evaluate(data, {
      COMPLIANCE_TARGET: first.targets.COMPLIANCE_TARGET.value,
    }).states.compliance.band,
  ).toBe("OK");
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 1).expect(200);
  const second = (await read().expect(200)).body;
  expect(
    sandbox.OCTARules.evaluate(data, {
      COMPLIANCE_TARGET: second.targets.COMPLIANCE_TARGET.value,
    }).states.compliance.band,
  ).toBe("WARN");
});

it("the existing priority consumer suppresses unapproved settings before invoking illustrative defaults", async () => {
  const source = readFileSync(
    new URL("../../web/public/octa/octa-app.js", import.meta.url),
    "utf8",
  );
  const functionSource = source.match(
    /function buildPriorities\(\)\s*\{[\s\S]*?\n\}/,
  )![0];
  const element = { textContent: "" };
  const evaluate = vi.fn(() => {
    throw new Error("unapproved evaluator call");
  });
  for (const stored of [false, true]) {
    if (stored) {
      await put("targets", { COMPLIANCE_TARGET: 0.85 }).expect(200);
      delete rows.get("OCTA#SETTING#targetsCURRENT")!.approval;
    }
    const config = (await read().expect(200)).body;
    runInContext(
      functionSource + ";buildPriorities();",
      createContext({
        document: { getElementById: () => element },
        P: { config },
        OCTARules: { evaluate },
      }),
    );
    expect(element.textContent).toContain("targets have not been saved");
    expect(evaluate).not.toHaveBeenCalled();
  }
});

it("rejects corrupt storage envelopes and reevaluates a revoked profile on every read", async () => {
  await put("targets", { COMPLIANCE_TARGET: 0.85 }).expect(200);
  const key = "OCTA#SETTING#targetsCURRENT";
  const record = rows.get(key)!;
  rows.set(key, null as unknown as Item);
  await read().expect(503);
  rows.set(key, { ...record, pk: "OCTA#SETTING#foreign" });
  await read().expect(503);
  rows.set(key, record);
  await read().expect(200);
  rows.get("OCTA#USERSUSER#viewer")!.user = {
    role: "unit-head",
    displayName: "Viewer",
    unitKeys: ["hitech"],
    disabled: true,
  };
  await read().expect(403);
});

it("Admin PUT reload changes approved-only rules and colours without enabling other defaults", async () => {
  source();
  await put("octaStatusBands", { on: 100, watch: 90 }).expect(200);
  await put("targets", { COMPLIANCE_TARGET: 0.7 }, 0, "viewer").expect(403);
  const saved = (await put("targets", { COMPLIANCE_TARGET: 0.7 }).expect(200))
    .body;
  await request(app())
    .put("/api/octa/settings/targets")
    .set("x-user", "admin")
    .send({ value: {}, expectedVersion: 1 })
    .expect(403);
  await request(app())
    .put("/api/octa/settings/targets")
    .set({ "x-user": "admin", "x-aster-csrf": "yes" })
    .send({ value: {}, expectedVersion: 1, approval: { state: "approved" } })
    .expect(400);
  expect(rows.get("OCTA#SETTING#targetsV#0000000001")!.approval).toEqual(
    saved.approval,
  );
  expect(saved.approval).toEqual({
    state: "approved",
    version: 1,
    actor: "admin",
    at: saved.updatedAt,
  });
  const history = (
    await request(app())
      .get("/api/octa/settings/targets/history")
      .set("x-user", "admin")
      .expect(200)
  ).body;
  expect(
    history.versions.some(
      (v: Item) =>
        JSON.stringify(v.approval) === JSON.stringify(saved.approval),
    ),
  ).toBe(true);
  const audit = [...rows.values()].find(
    (r) =>
      r.action === "settings.update" && (r.detail as Item).key === "targets",
  )!;
  expect((audit.detail as Item).approval).toEqual(saved.approval);
  const first = (await payload().expect(200)).body;
  expect(first.cmdKpis[0]).toMatchObject({ target: 70, targetApproved: true });
  expect(first.cmdKpis[1]).toMatchObject({
    target: null,
    targetApproved: false,
  });
  const rendered = renderPayload(first);
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-rules.js", import.meta.url),
      "utf8",
    ),
    rendered.context,
  );
  // Restore a real evaluator, rather than the renderer fixture's fail-fast stub.
  runInContext("buildPriorities()", rendered.context);
  expect(runInContext("kpiStatusOf(80,70,'up').key", rendered.context)).toBe(
    "on",
  );
  const evaluate = rendered.context.OCTARules.evaluate;
  expect(
    evaluate({ billed: 100, captured: 80 }, first.config.engine).states
      .compliance.band,
  ).toBe("OK");
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 0).expect(409);
  await put("targets", { COMPLIANCE_TARGET: 85 }, 1).expect(400);
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 1).expect(200);
  const next = (await payload().expect(200)).body;
  expect(next.cmdKpis[0].target).toBe(90);
  expect(
    evaluate({ billed: 100, captured: 80 }, next.config.engine).states
      .compliance.band,
  ).toBe("WARN");
  // Every family is evaluated, but only an approved target lets one speak.
  const states = evaluate(
    { billed: 100, captured: 80 },
    next.config.engine,
  ).states;
  expect(
    Object.keys(states).filter((key) => states[key].band !== "NEUTRAL"),
  ).toEqual(["compliance"]);
  await rendered.context.OCTA_RENDER(next, { render: false });
  expect(runInContext("kpiStatusOf(80,90,'up').key", rendered.context)).toBe(
    "off",
  );
  runInContext("renderCommand();buildPriorities()", rendered.context);
  expect(rendered.document.getElementById("pri-queue").innerHTML).toContain(
    "vs approved target 90%",
  );
  expect(rendered.document.getElementById("view-command").innerHTML).toContain(
    "s-off",
  );
  const record = rows.get("OCTA#SETTING#targetsCURRENT")!;
  (record.approval as Item).state = "revoked";
  const revoked = (await payload().expect(200)).body;
  expect(revoked.cmdKpis[0]).toMatchObject({
    target: null,
    targetApproved: false,
  });
  await rendered.context.OCTA_RENDER(revoked, { render: false });
  expect(runInContext("kpiStatusOf(80,90,'up').key", rendered.context)).toBe(
    "neutral",
  );
  (record.approval as Item).state = "approved";
  const approved = structuredClone(record.approval) as Item;
  (record.approval as Item).actor = "other";
  await payload().expect(503);
  record.approval = structuredClone(approved);
  (record.approval as Item).at = "bad";
  await payload().expect(503);
  record.approval = structuredClone(approved);
  (record.approval as Item).version = 1;
  await payload().expect(503);
  record.approval = null;
  await payload().expect(503);
  delete record.approval;
  expect((await payload().expect(200)).body.config.targetApproved).toBe(false);
});

it("keeps absent targets neutral and round-trips only edited scoped inputs without zero coercion", async () => {
  source();
  await put("targets", {
    COMPLIANCE_TARGET: { group: 0.9, hitech: 0.7 },
    T_STALE: 14,
  }).expect(200);
  const p = (await payload().expect(200)).body;
  expect(p.cmdKpis[0].target).toBe(70);
  const { context, document } = renderPayload(p);
  expect(runInContext("kpiStatusOf(80,70,'up').key", context)).toBe("neutral");
  const setItem = vi.fn(),
    refetch = vi.fn();
  context.structuredClone = structuredClone;
  context.OCTA = {
    store: {
      getItem: async () => ({
        COMPLIANCE_TARGET: { group: 0.9, hitech: 0.7 },
        T_STALE: 14,
      }),
      setItem,
    },
  };
  context.OCTA_RENDER.refetch = refetch;
  context.document.querySelectorAll = () => [
    {
      tagName: "INPUT",
      id: "thr-COMPLIANCE_TARGET",
      value: "75",
      dataset: { pct: "1", scope: "hitech" },
    },
    {
      tagName: "INPUT",
      id: "thr-ADVISED_NORM_LOW",
      value: "",
      dataset: { pct: "1", scope: "group" },
    },
  ];
  await runInContext("applyThresholds()", context);
  expect(setItem).toHaveBeenCalledWith(
    "targets",
    {
      COMPLIANCE_TARGET: { group: 0.9, hitech: 0.75 },
      T_STALE: 14,
    },
    1,
  );
  expect(refetch).toHaveBeenCalledOnce();
  await put("targets", {}, 1).expect(200);
  const missing = (await payload().expect(200)).body;
  expect(missing.cmdKpis[0]).toMatchObject({
    target: null,
    targetApproved: false,
  });
  context.document.querySelectorAll = () => [];
  await context.OCTA_RENDER(missing, { render: false });
  runInContext("renderCommand()", context);
  expect(document.getElementById("view-command").innerHTML).toContain(
    "s-neutral",
  );
});

it("refuses to approve stale displayed targets even when the settings cache has a newer version", async () => {
  source();
  await put("targets", { COMPLIANCE_TARGET: 0.7 }).expect(200);
  const p = (await payload("admin").expect(200)).body;
  const { context } = renderPayload(p);
  context.structuredClone = structuredClone;
  const writes = vi.fn();
  context.request = async (
    url: string,
    options?: { method: string; body: string },
  ) => {
    if (options?.method === "PUT") {
      writes();
      const response = await request(app())
        .put(url)
        .set({ "x-user": "admin", "x-aster-csrf": "yes" })
        .send(JSON.parse(options.body));
      if (response.status !== 200) throw new Error("version conflict");
      return response.body;
    }
    return (await request(app()).get(url).set("x-user", "admin").expect(200))
      .body;
  };
  const runtime = readFileSync(
    new URL("../../web/public/octa/runtime.js", import.meta.url),
    "utf8",
  );
  runInContext(
    "const settings=new Map(); const api='/api/octa';" +
      runtime.slice(
        runtime.indexOf("  const store = {"),
        runtime.indexOf("  function actionFilters"),
      ) +
      "window.OCTA={store};",
    context,
  );
  context.OCTA_RENDER.refetch = vi.fn();
  context.document.querySelectorAll = (selector: string) =>
    selector === '[id^="thr-"]'
      ? [
          {
            tagName: "INPUT",
            id: "thr-COMPLIANCE_TARGET",
            value: "75",
            dataset: { pct: "1", scope: "group" },
          },
        ]
      : [];
  // Another Admin changed the record after this form was rendered but before its first raw read.
  await put("targets", { COMPLIANCE_TARGET: 0.9 }, 1).expect(200);
  await expect(runInContext("applyThresholds()", context)).rejects.toThrow(
    /version|reload/i,
  );
  expect(writes).not.toHaveBeenCalled();
  expect(
    (await read().expect(200)).body.targets.COMPLIANCE_TARGET,
  ).toMatchObject({ value: 0.9, version: 2 });
  const fresh = (await payload("admin").expect(200)).body;
  await context.OCTA_RENDER(fresh, { render: false });
  await runInContext("applyThresholds()", context);
  expect(writes).toHaveBeenCalledOnce();
  expect(
    (await read().expect(200)).body.targets.COMPLIANCE_TARGET,
  ).toMatchObject({ value: 0.75, version: 3, approval: "approved" });
});

it("uses each selected card's current value and scoped bands for insight severity", async () => {
  source();
  await put("targets", { COMPLIANCE_TARGET: 0.9 }).expect(200);
  await put("octaStatusBands", { on: 100, watch: 90 }).expect(200);
  const p = (await payload().expect(200)).body;
  const card = p.units["Hitech City"].cmdKpis[0];
  card.series = [100]; // Monthly history is not the selected range actual (80).
  card.statusBands = { on: 0.9, watch: 0.85 };
  const { context } = renderPayload(p);
  expect(runInContext("cmdInsightRows()", context)).toContain(
    'class="cmd-ins-row warn"',
  );
});

it("activates only the winner of concurrent Admin writes with matching atomic history and audit", async () => {
  const results = await Promise.all([
    put("targets", { COMPLIANCE_TARGET: 0.7 }),
    put("targets", { COMPLIANCE_TARGET: 0.9 }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = results.find((r) => r.status === 200)!.body;
  const current = rows.get("OCTA#SETTING#targetsCURRENT")!;
  const history = rows.get("OCTA#SETTING#targetsV#0000000001")!;
  const audits = [...rows.values()].filter(
    (r) => r.action === "settings.update",
  );
  expect(audits).toHaveLength(1);
  expect(current.value).toEqual(winner.value);
  expect(current.approval).toEqual(history.approval);
  expect((audits[0]!.detail as Item).approval).toEqual(current.approval);
  expect((audits[0]!.detail as Item).after).toEqual(current.value);
  const before = structuredClone([...rows]);
  const transact = deps.db.transact;
  deps.db.transact = async (puts) => {
    if (puts.some((p) => p.item.pk === "OCTA#SETTING#targets"))
      throw new Error("atomic write unavailable");
    return transact(puts);
  };
  await put("targets", { COMPLIANCE_TARGET: 0.5 }, 1).expect(503);
  expect([...rows]).toEqual(before);
  expect((await read().expect(200)).body.targets.COMPLIANCE_TARGET.value).toBe(
    winner.value.COMPLIANCE_TARGET,
  );
});

it("keeps aggregate targets neutral for differing scopes and uses one target version per payload", async () => {
  source();
  rows.get("OCTA#USERSUSER#viewer")!.user = {
    role: "unit-head",
    displayName: "Viewer",
    unitKeys: ["hitech", "nampally"],
  };
  const all = () =>
    request(app())
      .get("/api/octa/payload")
      .query({ from: "2026-03-01", to: "2026-03-31" })
      .set("x-user", "viewer");
  await put("targets", { COMPLIANCE_TARGET: { group: 0.9, hitech: 0 } }).expect(
    200,
  );
  let p = (await all().expect(200)).body;
  expect(p.units["Hitech City"].cmdKpis[0]).toMatchObject({
    target: 0,
    targetApproved: true,
  });
  expect(p.units.Nampally.cmdKpis[0]).toMatchObject({
    target: 90,
    targetApproved: true,
  });
  expect(p.scopes.Group.cmdKpis[0]).toMatchObject({
    target: null,
    targetApproved: false,
  });
  await put("targets", { COMPLIANCE_TARGET: 0.8 }, 1).expect(200);
  const original = deps.db.get;
  let targetReads = 0;
  deps.db.get = async (table, pk, sk) => {
    const record = await original(table, pk, sk);
    if (pk === "OCTA#SETTING#targets" && ++targetReads === 1) {
      // A concurrent complete replacement cannot mix versions inside this payload.
      const next = rows.get(pk + sk)!;
      next.version = 3;
      next.value = { COMPLIANCE_TARGET: 0.95 };
      (next.approval as Item).version = 3;
    }
    return record;
  };
  p = (await all().expect(200)).body;
  expect(targetReads).toBe(1);
  expect(p.scopes.Group.cmdKpis[0]).toMatchObject({
    target: 80,
    targetApproved: true,
  });
  for (const unit of ["hitech", "nampally"])
    expect(
      p.config.effective[unit]["command-center"].targets.COMPLIANCE_TARGET,
    ).toMatchObject({ value: 0.8, version: 2 });
});
