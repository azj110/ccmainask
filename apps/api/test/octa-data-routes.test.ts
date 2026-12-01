import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountOctaData } from "../src/octa/data-routes.js";
import type { OctaContext } from "../src/octa/context.js";
import {
  octaProfile,
  audit,
  resolveEffectiveConfiguration,
} from "../src/octa/platform-routes.js";
import { normalizeConfiguration } from "../src/octa/platform/configuration.js";
import { loadMetrics } from "../src/octa/data/engine.js";
import { loadDrill } from "../src/octa/data/drill.js";
vi.mock("../src/octa/platform-routes.js", () => ({
  octaProfile: vi.fn(),
  audit: vi.fn(),
  resolveEffectiveConfiguration: vi.fn(),
  ConfigurationForbiddenError: class extends Error {},
}));
vi.mock("../src/octa/data/engine.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(),
}));
vi.mock("../src/octa/data/drill.js", () => ({ loadDrill: vi.fn() }));
const profile = {
  role: "unit-user",
  unitKeys: ["hitech"],
  patientDetail: false,
  exportAndEmail: false,
  admin: false,
};
const result = {
  generatedAt: "2026-11-02T00:00:00Z",
  units: [
    {
      key: "hitech",
      label: "Hitech City",
      facts: {
        billed: 10,
        captured: 8,
        advised: 4,
        admitted: 2,
        hisAdm: 3,
        conversionBilled: 10,
        pipeline: 1,
        lost: 1,
        revenueL: 5,
      },
      metrics: {
        U4: { value: 80, status: "available" },
        U1: {
          value: null,
          status: "unsupported",
          reason: "Headline exclusion mapping unverified",
        },
      },
    },
  ],
};
const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of close.splice(0)) await f();
  vi.resetAllMocks();
});
async function setup(authenticated = true) {
  vi.mocked(octaProfile).mockResolvedValue(profile);
  vi.mocked(resolveEffectiveConfiguration).mockImplementation(
    async ({ unitKey, page }) =>
      normalizeConfiguration({}, { unitKey, page, clusterKey: "hyderabad" }),
  );
  vi.mocked(loadMetrics).mockResolvedValue(
    result as Awaited<ReturnType<typeof loadMetrics>>,
  );
  vi.mocked(loadDrill).mockResolvedValue({
    rows: [],
    page: 1,
    pageSize: 100,
    hasMore: false,
    status: "available",
  });
  const app = express();
  const ctx: OctaContext = {
    session: async (_q, r) => {
      if (!authenticated) {
        r.status(401).json({ error: "authentication_required" });
        return null;
      }
      return {
        principal: {
          userId: "test",
          displayName: "Test",
          roleId: "unit-user",
          permissions: [],
          scope: {
            authorizedUnits: [],
            admin: false,
            patientDetail: false,
            phiExport: false,
          },
        },
      };
    },
    protectedMutation: () => false,
    guarded: (h) => (q, r, n) => {
      Promise.resolve(h(q, r, n)).catch(() =>
        r.status(503).json({ error: "service_unavailable" }),
      );
    },
  };
  mountOctaData(app, ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  close.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ),
  );
  return async (path: string) =>
    fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/octa/${path}`,
    );
}
describe("a doctor's compliance on /doctor", () => {
  const unit = (key: string, label: string, facts: object) => ({
    key,
    label,
    facts,
    metrics: {},
  });
  // matched: billed rows with a capture on the recon key, own (8) and with COPC's (11).
  const banjara = unit("banjara", "Banjara Hills", {
    billed: 10,
    conversionBilled: 15,
    matched: 8,
    conversionMatched: 11,
    captured: 12,
  });
  const copc = unit("copc", "COPC", {
    billed: 5,
    conversionBilled: 5,
    captured: null,
  });
  const read = async (unitKeys: string[], units: unknown[]) => {
    const get = await setup();
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      unitKeys,
      role: "unit-head",
    } as never);
    vi.mocked(loadMetrics).mockResolvedValue({
      generatedAt: "2026-11-02T00:00:00Z",
      units,
      doctorLabels: { banjara: "Dr X" },
    } as never);
    return (
      await (
        await get("doctor?name=Dr%20X&from=2026-03-01&to=2026-03-31")
      ).json()
    ).units;
  };
  it("divides Banjara's captures by billed including COPC when the viewer holds COPC", async () => {
    const units = await read(["banjara", "copc"], [banjara, copc]);
    // Owner decision 2026-12-01: the page divides matched (11, with COPC's, as billed) by billed 15.
    expect(units[0].compliance).toEqual({
      billed: 15,
      captured: 12,
      matched: 11,
    });
  });
  it("won't mix own billed with COPC's captures for a viewer without COPC, and says why", async () => {
    const units = await read(["banjara"], [banjara, copc]);
    expect(units).toHaveLength(1);
    expect(units[0].compliance.billed).toBeNull();
    expect(units[0].compliance.captured).toBeNull();
    expect(units[0].compliance.matched).toBeNull();
    expect(units[0].compliance.reason).toContain("COPC");
    expect(JSON.stringify(units)).not.toContain('"billed":5');
  });
  it("reads a plain unit's own counts, a zero stays a zero, and the label comes back", async () => {
    const units = await read(
      ["hitech"],
      [
        unit("hitech", "Hitech City", {
          billed: 0,
          conversionBilled: 0,
          matched: 0,
          conversionMatched: 0,
          captured: 0,
        }),
      ],
    );
    expect(units[0].compliance).toEqual({
      billed: 0,
      captured: 0,
      matched: 0,
    });
    const label = await read(["banjara", "copc"], [banjara, copc]);
    expect(label[0].doctorLabel).toBe("Dr X");
  });
});

describe("OCTA data HTTP boundary", () => {
  it("authenticates before loading any metrics", async () => {
    const get = await setup(false);
    expect((await get("payload")).status).toBe(401);
    expect(loadMetrics).not.toHaveBeenCalled();
  });
  it("serves scoped v21 payload and preserves unavailable values", async () => {
    const get = await setup();
    const response = await get("payload?from=2026-03-01&to=2026-03-31");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const p = await response.json();
    expect(p.meta.schemaVersion).toBe("v21.1");
    expect(p.scope.homeUnit).toBe("Hitech City");
    expect(Object.keys(p.units)).toEqual(["Hitech City"]);
    expect(p.db.compliance.billed).toBe(10);
    expect(p.db.conversion.cards.opip).toBeNull();
    expect(p.db.pipeline.fullDetail).toEqual([]);
    expect(p.meta.sourceStatus).toBe("partial");
    expect(audit).toHaveBeenCalled();
    expect(loadMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        unitKeys: ["hitech"],
        from: "2026-03-01",
        to: "2026-03-31",
      }),
      true,
    );
  });
  it("distinguishes an explicit comparison-off range from default MoM", async () => {
    const get = await setup();
    vi.mocked(octaProfile).mockResolvedValue({ ...profile, role: "unit-head" });
    vi.mocked(loadMetrics).mockResolvedValue({
      ...result,
      periods: {
        months: [],
        previous: Object.fromEntries(
          ["MoM", "QoQ", "YoY"].map((period) => [
            period,
            {
              from: "2026-02-01",
              to: "2026-02-28",
              units: [
                {
                  ...result.units[0],
                  metrics: { U4: { value: 50, status: "available" } },
                },
              ],
            },
          ]),
        ),
      },
    } as unknown as Awaited<ReturnType<typeof loadMetrics>>);
    const mom = await (
      await get("payload?from=2026-03-01&to=2026-03-31")
    ).json();
    const offResponse = await get(
      "payload?from=2026-03-01&to=2026-03-31&period=off",
    );
    expect(offResponse.status).toBe(200);
    const off = await offResponse.json();
    expect(mom.meta.period).toBe("MoM");
    expect(
      mom.cmdKpis.find((c: { key: string }) => c.key === "compliance"),
    ).toMatchObject({
      previousValue: 50,
      comparisonLabel: "2026-02-01 – 2026-02-28",
    });
    expect(off.meta.period).toBe("off");
    expect(
      off.cmdKpis.find((c: { key: string }) => c.key === "compliance"),
    ).toMatchObject({ previousValue: null, comparisonLabel: null });
    for (const scope of [off.units["Hitech City"], off.scopes.Group])
      expect(
        scope.cmdKpis.every(
          (c: {
            previousValue: number | null;
            comparisonLabel: string | null;
          }) => c.previousValue === null && c.comparisonLabel === null,
        ),
      ).toBe(true);
  });
  it("rejects unknown, repeated, malformed and out-of-scope parameters before source access", async () => {
    const get = await setup();
    for (const q of [
      "unit=raipur",
      "from=2026-02-30",
      "from=2026-04-01&to=2026-03-01",
      "unit=hitech&unit=raipur",
      "role=admin",
      "payor=bad",
      "period=bad",
      "unit[0]=hitech",
      "from=2020-01-01&to=2026-01-01",
    ])
      expect((await get("payload?" + q)).status).toBeGreaterThanOrEqual(400);
    expect(loadMetrics).not.toHaveBeenCalled();
  });
  it("locks doctor persona on every route and fails closed without binding", async () => {
    const get = await setup();
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "doctor",
      doctorName: "Dr Bound",
    });
    expect((await get("doctor?name=Other")).status).toBe(403);
    expect((await get("payload?name=Other")).status).toBe(400);
    expect((await get("payload")).status).toBe(200);
    expect(loadMetrics).toHaveBeenLastCalledWith(
      expect.objectContaining({ doctor: "Dr Bound" }),
      true,
    );
    expect((await get("doctor")).status).toBe(200);
    expect(loadMetrics).toHaveBeenLastCalledWith(
      expect.objectContaining({ doctor: "Dr Bound" }),
      false,
      "doctor",
    );
    vi.mocked(octaProfile).mockResolvedValue({ ...profile, role: "doctor" });
    expect((await get("payload")).status).toBe(403);
  });
  it("limits an SLM to their own leads, and fails closed without an SLM name", async () => {
    const get = await setup();
    const slm = { ...profile, role: "slm", patientDetail: true };
    vi.mocked(octaProfile).mockResolvedValue(slm);
    expect((await get("payload")).status).toBe(403);
    expect((await get("drill/pipeline")).status).toBe(403);
    expect(loadMetrics).not.toHaveBeenCalled();
    expect(loadDrill).not.toHaveBeenCalled();

    // Default: own-lead pages only, every read scoped to the SLM's leads.
    vi.mocked(octaProfile).mockResolvedValue({ ...slm, slmName: "Uma Chary" });
    expect((await get("payload")).status).toBe(200);
    expect(loadMetrics).toHaveBeenLastCalledWith(
      expect.objectContaining({ slmScope: "Uma Chary" }),
      true,
    );
    expect((await get("drill/pipeline")).status).toBe(200);
    expect(loadDrill).toHaveBeenLastCalledWith(
      expect.objectContaining({ slmScope: "Uma Chary" }),
      "pipeline",
      1,
      100,
      true,
    );
    // Another SLM's name, or a unit-wide page, is refused before any read.
    loadDrill.mockClear();
    expect((await get("drill/pipeline?slm=Someone%20Else")).status).toBe(403);
    expect((await get("drill/lost")).status).toBe(403);
    expect((await get("section/compliance")).status).toBe(403);
    expect(loadDrill).not.toHaveBeenCalled();
    // The same name in another case is still theirs.
    expect((await get("drill/pipeline?slm=uma%20chary")).status).toBe(200);

    // Admin switch on: the page payload is unit-wide, lists stay their own.
    vi.mocked(octaProfile).mockResolvedValue({
      ...slm,
      slmName: "Uma Chary",
      slmUnitTotals: true,
    });
    expect((await get("payload")).status).toBe(200);
    expect(loadMetrics).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ slmScope: expect.anything() }),
      true,
    );
    expect((await get("drill/lost")).status).toBe(200);
    expect(loadDrill).toHaveBeenLastCalledWith(
      expect.objectContaining({ slmScope: "Uma Chary" }),
      "lost",
      1,
      100,
      true,
    );
  });
  it("validates pagination, dispatches masked drill and audits before disclosure", async () => {
    const get = await setup();
    expect((await get("drill/pipeline?page=0")).status).toBe(400);
    expect((await get("drill/not-a-kind")).status).toBe(400);
    expect((await get("drill/pipeline?page=2&pageSize=20")).status).toBe(200);
    expect(loadDrill).toHaveBeenCalledWith(
      expect.objectContaining({ unitKeys: ["hitech"] }),
      "pipeline",
      2,
      20,
      false,
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "octa.drill.read" }),
    );
  });
  it("takes patient detail from the role profile, audited before the read", async () => {
    const get = await setup();
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "admin",
      admin: true,
      patientDetail: true,
    });
    expect((await get("drill/lost")).status).toBe(200);
    expect(loadDrill).toHaveBeenLastCalledWith(
      expect.anything(),
      "lost",
      1,
      100,
      true,
    );
    expect(vi.mocked(audit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(loadDrill).mock.invocationCallOrder[0]!,
    );
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      patientDetail: false,
    });
    expect((await get("drill/lost")).status).toBe(200);
    expect(loadDrill).toHaveBeenLastCalledWith(
      expect.anything(),
      "lost",
      1,
      100,
      false,
    );
  });
  it("does not query when audit is unavailable", async () => {
    const get = await setup();
    vi.mocked(audit).mockRejectedValue(new Error("offline"));
    expect((await get("drill/lost")).status).toBe(503);
    expect(loadDrill).not.toHaveBeenCalled();
  });
});

it("authorizes older-open drill against pipeline/doctor pages, unit and principal masks", async () => {
  const get = await setup();
  vi.mocked(octaProfile).mockResolvedValue({ ...profile, pages: ["pipeline"] });
  expect(
    (await get("drill/olderOpen?unit=hitech&page=2&pageSize=20")).status,
  ).toBe(200);
  expect(loadDrill).toHaveBeenLastCalledWith(
    expect.objectContaining({ unitKeys: ["hitech"] }),
    "olderOpen",
    2,
    20,
    false,
  );
  expect((await get("drill/olderOpen?unit=raipur")).status).toBe(403);
  vi.mocked(octaProfile).mockResolvedValue({
    ...profile,
    pages: ["conversion"],
  });
  expect((await get("drill/olderOpen")).status).toBe(403);
  vi.mocked(octaProfile).mockResolvedValue({
    ...profile,
    role: "doctor",
    doctorName: "Synthetic Doctor",
    pages: ["doctor"],
  });
  expect((await get("drill/olderOpen")).status).toBe(200);
  expect(loadDrill).toHaveBeenLastCalledWith(
    expect.objectContaining({ doctor: "Synthetic Doctor" }),
    "olderOpen",
    1,
    100,
    false,
  );
  vi.mocked(octaProfile).mockResolvedValue({
    ...profile,
    role: "doctor",
    doctorName: "Synthetic Doctor",
    pages: ["pipeline"],
  });
  expect((await get("drill/olderOpen")).status).toBe(403);
});
