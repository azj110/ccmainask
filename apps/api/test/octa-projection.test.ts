import express from "express";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import request from "supertest";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mountOctaData } from "../src/octa/data-routes.js";
import { payloadPages } from "../src/octa/data/projection.js";
import * as payloadModule from "../src/octa/data/payload.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext } from "../src/octa/context.js";

const source = vi.hoisted(() => ({ aggregate: vi.fn() }));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw new Error("live data forbidden");
  },
}));
vi.mock("../src/octa/data/engine.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/engine.js")>();
  return {
    ...actual,
    loadMetrics: actual.createMetricsLoader(source.aggregate),
  };
});
const originalDeps = { ...deps };
let record: Item | undefined;
let auditFails = false;
let principalAdmin = false;
let writes: Item[];
function user(pages: string[], role = "unit-user") {
  principalAdmin = role === "admin";
  record = {
    pk: "OCTA#USERS",
    sk: "USER#projection",
    user: {
      displayName: "Synthetic",
      role,
      unitKeys: ["hitech"],
      pages,
      ...(role === "doctor" ? { doctorName: "SYNTHETIC DOCTOR" } : {}),
      ...(role === "cluster-head" ? { clusterKey: "hyderabad" } : {}),
    },
  };
}
function app() {
  const app = express();
  const ctx: OctaContext = {
    session: async (req, res) => {
      if (req.headers["x-test-session"] !== "yes") {
        res.status(401).end();
        return null;
      }
      return {
        principal: {
          userId: "projection",
          displayName: "Synthetic",
          roleId: "nonclinical-viewer",
          permissions: ["dashboard.read"],
          scope: {
            authorizedUnits: [],
            admin: principalAdmin,
            patientDetail: false,
            phiExport: false,
          },
        },
      };
    },
    protectedMutation: () => false,
    guarded: (handler) => async (req, res, next) => {
      try {
        await handler(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(app, ctx);
  mountOctaData(app, ctx);
  return app;
}
const get = (path = "payload") =>
  request(app()).get(`/api/octa/${path}`).set("x-test-session", "yes");
beforeEach(() => {
  auditFails = false;
  writes = [];
  user(["pipeline"]);
  source.aggregate.mockReset().mockResolvedValue([
    {
      billed: 10,
      conversion_billed: 10,
      // Billed rows with a capture on the recon key (owner decision 2026-12-01).
      matched: 6,
      conversion_matched: 6,
      headline_billed: 9,
      lead_captured: 7,
      captured: 8,
      advised: 4,
      admitted: 2,
      pipeline: 3,
      lost: 1,
      his_adm: 2,
      matrix_advised: 4,
      matrix_admitted: 2,
      matrix_lost: 1,
      uhid: "SYNTHETIC-PHI",
      name: "SYNTHETIC-PHI",
    },
  ]);
  deps.tables = { config: "test-config", auth: "test-auth" };
  deps.db = {
    get: async (_table, pk, sk) =>
      pk === "OCTA#USERS" && sk === "USER#projection" ? record : undefined,
    query: async () => ({ items: [] }),
    transact: async (puts) => {
      if (auditFails) throw new Error("audit unavailable");
      writes.push(...puts.map((p) => p.item));
      return true;
    },
    delete: async () => {
      throw new Error("unexpected delete");
    },
    bump: async () => {
      throw new Error("unexpected mutation");
    },
  };
});
afterEach(() => {
  Object.assign(deps, originalDeps);
  vi.restoreAllMocks();
});
it("serves pipeline-only aggregates without bundled page data", async () => {
  const response = await get(
    "payload?base=advised&from=2026-03-01&to=2026-03-31",
  );
  expect(response.status).toBe(200);
  expect(response.headers["cache-control"]).toBe("private, no-store");
  expect(response.body.db.pipeline.vol).toBe(3);
  expect(response.body.db.pipeline.valueLacs).toBeNull();
  expect(response.body.db.compliance.billed).toBeNull();
  expect(response.body.db.conversion.cards.admitted).toBeNull();
  expect(response.body.units["Hitech City"]).not.toHaveProperty("ruleInput");
  expect(response.body.meta.metrics).toEqual({});
  expect(response.body.diag).toEqual({});
  expect(response.body.focus).toEqual({});
  expect(response.body.reports).toEqual({
    momHeaders: [],
    momData: [],
    flash: [],
  });
  expect(response.body.db.pipeline.fullDetail).toEqual([]);
  expect(JSON.stringify(response.body)).not.toContain("SYNTHETIC-PHI");
  expect(writes.map((w) => w.action)).toEqual(["octa.payload.read"]);
});

it.each([
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
  "doctor",
])("projects only %s data, including metadata", async (page) => {
  user([page]);
  const response = await get("payload?base=advised");
  expect(response.status).toBe(200);
  const p = response.body;
  expect(p.db.compliance.billed).toBe(page === "compliance" ? 10 : null);
  expect(p.db.conversion.cards.admitted).toBe(page === "conversion" ? 2 : null);
  expect(p.db.pipeline.vol).toBe(page === "pipeline" ? 3 : null);
  expect(p.advised.detail.opip.funnel.advised).toBe(
    page === "advised" ? 4 : null,
  );
  expect(p.meta.metrics).toEqual({});
  expect(p.units["Hitech City"]).toEqual({
    metrics: {},
    matrix: {},
    staleLeads: [],
  });
  expect(p.config.targetApproved).toBe(false);
  expect(p.meta.unavailable.targets.status).toBe("source_unavailable");
  expect(p.meta.sourceStatus).toBe(
    page === "doctor" ? "source_unavailable" : "partial",
  );
});

it("unions stored pages but rejects client elevation before source reads", async () => {
  user(["compliance", "pipeline"]);
  const result = await get();
  expect(result.body.db.compliance.billed).toBe(10);
  expect(result.body.db.pipeline.vol).toBe(3);
  expect(result.body.db.conversion.cards.admitted).toBeNull();
  source.aggregate.mockClear();
  for (const query of [
    "page=conversion",
    "pages=conversion",
    "role=admin",
    "patientDetail=true",
    "name=OTHER",
    "unit=raipur",
  ]) {
    expect((await get(`payload?${query}`)).status).toBe(
      query.startsWith("unit=") ? 403 : 400,
    );
  }
  // Settings is never a non-admin's page, ticked or not.
  for (const pages of [[], ["settings"]]) {
    user(pages);
    expect((await get()).status).toBe(403);
  }
  expect(source.aggregate).not.toHaveBeenCalled();
  // Owner 2026-12-09: a ticked Command Center is the account's page, whatever its role.
  user(["command-center"]);
  expect((await get()).status).toBe(200);
  expect((await request(app()).get("/api/octa/payload")).status).toBe(401);
});

it.each([
  "admin",
  "cluster-head",
  "unit-user",
  "unit-head",
  "cxo",
  "ops-head",
  "opd-manager",
  "slm-head",
  "finance",
  "slm",
  "coordinator",
  "doctor",
])("keeps %s projection rights equal to server navigation", async (role) => {
  for (const pages of [
    ["command-center", "pipeline", "settings", "doctor"],
    ["pipeline"],
    [],
  ]) {
    user(pages, role);
    const me = await get("me");
    expect(payloadPages(me.body.profile)).toEqual(me.body.pages);
  }
});

it("keeps doctor identity binding and page revocation", async () => {
  user(["doctor"], "doctor");
  expect((await get()).status).toBe(200);
  expect(
    source.aggregate.mock.calls
      .filter(
        ([sql]) =>
          !sql.includes("label_profile") && !sql.includes("first_billing"),
      )
      .every(([, params]) => params.includes("SYNTHETIC DOCTOR")),
  ).toBe(true);
  expect((await get("doctor?name=OTHER")).status).toBe(403);
  user(["pipeline"], "doctor");
  expect((await get()).status).toBe(403);
  expect((await get("drill/pipeline")).status).toBe(403);
});

it("fails closed on audit/source failure and preserves unavailable numeric values", async () => {
  auditFails = true;
  expect((await get()).status).toBe(503);
  expect(source.aggregate).not.toHaveBeenCalled();
  auditFails = false;
  source.aggregate.mockRejectedValue(new Error("synthetic source failure"));
  const failed = await get();
  expect(JSON.stringify(failed.body)).not.toContain("synthetic source failure");
  expect(failed.body.meta.sourceStatus).toBe("source_unavailable");
  expect(failed.body.db.pipeline.vol).toBeNull();
});

it("does not pass newly populated PHI, rules, diagnostics or reports through allowed containers", async () => {
  const build = payloadModule.buildPayload;
  vi.spyOn(payloadModule, "buildPayload").mockImplementation((...args) => {
    const p = build(...args);
    if (Object.keys(args[0].units[0]!.facts).length) {
      // Poison the full bundle, not its data-free structural template.
      Object.assign(p.db.pipeline, {
        fullDetail: [["SYNTHETIC-PHI"]],
        staleHot: [["SYNTHETIC-PHI"]],
        extra: { name: "SYNTHETIC-PHI" },
        vol: { name: "SYNTHETIC-PHI" },
      });
      Object.assign(p, {
        diag: { private: "SYNTHETIC-PHI" },
        focus: { private: "SYNTHETIC-PHI" },
        reports: { private: "SYNTHETIC-PHI" },
      });
      Object.assign(p.units["Hitech City"]!, {
        ruleInput: { private: "SYNTHETIC-PHI" },
      });
      Object.assign(p.meta, { metrics: { private: "SYNTHETIC-PHI" } });
    }
    return p;
  });
  const response = await get();
  expect(response.status).toBe(200);
  expect(JSON.stringify(response.body)).not.toContain("SYNTHETIC-PHI");
  expect(response.body.db.pipeline).not.toHaveProperty("extra");
  expect(response.body.db.pipeline.vol).toBeNull();
});

// ponytail: minimal DOM checks actual renderer boot, not visual/browser fidelity.
async function render(p: unknown, view: string) {
  const nodes = new Map<string, ReturnType<typeof element>>();
  function element() {
    return {
      innerHTML: "",
      textContent: "",
      value: "",
      style: {},
      dataset: {},
      options: [],
      classList: { add() {}, remove() {}, toggle() {} },
      replaceChildren() {},
      prepend() {},
      append() {},
      appendChild() {},
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getContext: () => ({}),
      getBoundingClientRect: () => ({ top: 0 }),
    };
  }
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id)!;
  };
  const context = createContext({
    OCTA_PAYLOAD: p,
    OCTA_PROFILE: { role: "unit-user" },
    document: {
      getElementById: node,
      querySelector: node,
      querySelectorAll: () => [],
      createElement: element,
      addEventListener() {},
      dispatchEvent() {},
      documentElement: { scrollTop: 0 },
    },
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
    CustomEvent: class {},
    scrollTo() {},
    setTimeout,
    clearTimeout,
    console,
  });
  context.window = context;
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  await runInContext(
    `OCTA_RENDER(OCTA_PAYLOAD, {view: '${view}', persona:'unit'})`,
    context,
  );
  return node(`view-${view}`);
}
it.each(["command", "cluster", "group"])(
  "renders authorized %s aggregates without granting detail pages",
  async (view) => {
    user(["command-center"], "unit-head");
    const response = await get("payload?base=advised");
    expect(response.status).toBe(200);
    // Compliance = matched ÷ billed = 6 / 10, not captured 8 / 10.
    expect(response.body.units["Hitech City"].matrix.compliance.adv).toBe(0.6);
    expect(response.body.units["Hitech City"].ruleInput).toMatchObject({
      billed: 10,
      captured: 8,
      matched: 6,
      // KPI sheet K01/K02: the conversion cards read the Compliance billed and captured.
      pageBilled: 10,
      pageCaptured: 8,
    });
    expect(response.body.db.compliance.billed).toBeNull();
    expect(response.body.db.pipeline.vol).toBeNull();
    expect(response.body.meta.metrics).toEqual({});
    expect((await render(response.body, view)).innerHTML).toBeTruthy();
  },
);

it.each(["compliance", "conversion", "pipeline", "advised", "slm", "reports"])(
  "boots the real renderer with the %s-only HTTP payload",
  async (page) => {
    user([page]);
    const response = await get("payload?base=advised");
    expect(response.status).toBe(200);
    const view = await render(response.body, page);
    expect(view.innerHTML).toContain(
      page === "pipeline"
        ? "Pipeline Volume"
        : page === "compliance"
          ? "OPD Billed"
          : page === "advised"
            ? "Advised — coming in Phase 2"
            : page === "slm"
              ? "Output Metrics"
              : page === "reports"
                ? "Flash Report"
                : "Conversion",
    );
  },
);
