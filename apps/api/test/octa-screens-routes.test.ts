import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OctaContext } from "../src/octa/context.js";
import {
  loadGroups,
  loadScopedMetrics,
  mountOctaData,
} from "../src/octa/data-routes.js";
import type { DataFilter, MetricsResult } from "../src/octa/data/engine.js";
import {
  audit,
  octaProfile,
  resolveEffectiveConfiguration,
  type OctaProfile,
} from "../src/octa/platform-routes.js";
import { loadDrill } from "../src/octa/data/drill.js";
import { loadSection } from "../src/octa/data/sections.js";
import { loadMetrics, METRIC_IDS } from "../src/octa/data/engine.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import { assertNonclinicalPrincipal, NONCLINICAL_SCOPE } from "@aster/runtime";

vi.mock("../src/octa/platform-routes.js", () => ({
  audit: vi.fn(),
  octaProfile: vi.fn(),
  resolveEffectiveConfiguration: vi.fn(),
  ConfigurationForbiddenError: class extends Error {},
}));
vi.mock("../src/octa/data/drill.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/drill.js")>()),
  loadDrill: vi.fn(),
}));
vi.mock("../src/octa/data/sections.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/sections.js")>()),
  loadSection: vi.fn(),
}));
vi.mock("../src/octa/data/engine.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(),
}));

const ALL = ["hitech", "banjara", "copc", "nampally"];
const profile: OctaProfile = {
  role: "cxo",
  unitKeys: ALL,
  patientDetail: true,
  exportAndEmail: true,
  admin: false,
};
const unit = (key: string, value = 1) => ({
  key,
  label: UNIT_BY_KEY.get(key)!.label,
  metrics: Object.fromEntries(
    METRIC_IDS.map((id) => [
      id,
      {
        value,
        status: "available",
        numerator: value,
        denominator: value,
      },
    ]),
  ),
  facts: { billed: value, captured: value },
});
const result = (keys: string[]): MetricsResult => ({
  generatedAt: "2026-11-06T00:00:00.000Z",
  units: keys.map((k) => unit(k)),
});
const app = () => {
  const a = express();
  const ctx: OctaContext = {
    session: async () => ({
      principal: {
        userId: "synthetic",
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
    protectedMutation: () => true,
    guarded: (h) => async (q, r, n) => {
      try {
        await h(q, r, n);
      } catch {
        r.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaData(a, ctx);
  return a;
};
const get = (path: string) => request(app()).get("/api/octa/" + path);
beforeEach(() => {
  vi.mocked(audit).mockReset().mockResolvedValue(undefined);
  vi.mocked(octaProfile).mockReset().mockResolvedValue(profile);
  vi.mocked(resolveEffectiveConfiguration)
    .mockReset()
    .mockImplementation(
      async ({ unitKey, page }) =>
        ({
          unitKey,
          page,
          targets: {},
          statusBands: {},
          capabilities: { pet: { value: false } },
        }) as never,
    );
  vi.mocked(loadMetrics)
    .mockReset()
    .mockImplementation(async (f) => result(f.unitKeys));
  vi.mocked(loadDrill).mockReset().mockResolvedValue({
    rows: [],
    page: 1,
    pageSize: 100,
    hasMore: false,
    status: "available",
  });
  vi.mocked(loadSection)
    .mockReset()
    .mockResolvedValue({
      schemaVersion: "v21.1",
      section: "slm",
      status: "available",
      patch: {},
      available: ["slmReport"],
      unavailable: {},
    });
});

describe("Banjara alone (item 7)", () => {
  it("loads COPC with Banjara when the user is authorized for it, but returns only Banjara", async () => {
    const r = await get("payload?unit=banjara").expect(200);
    expect(vi.mocked(loadMetrics).mock.calls[0]![0].unitKeys).toEqual([
      "banjara",
      "copc",
    ]);
    expect(r.body.scope.units.map((u: { unitId: string }) => u.unitId)).toEqual(
      ["banjara"],
    );
    expect(Object.keys(r.body.units)).toEqual(["Banjara Hills"]);
    expect(vi.mocked(audit).mock.calls[0]![0].detail.unitKeys).toEqual([
      "banjara",
      "copc",
    ]);
  });
  describe("a Banjara-only user", () => {
    beforeEach(() => {
      vi.mocked(octaProfile).mockResolvedValue({
        ...profile,
        role: "unit-head",
        unitKeys: ["banjara"],
      });
      vi.mocked(loadMetrics).mockImplementation(async (f) => ({
        generatedAt: "2026-11-06T00:00:00.000Z",
        units: f.unitKeys.map((key) => ({
          ...unit(key),
          facts: {
            billed: key === "copc" ? 777 : 111,
            conversionBilled: 888,
            headlineBilled: 888,
            captured: 50,
            advised: 40,
            admitted: 20,
          },
        })),
      }));
    });
    it("sees conversion that includes COPC", async () => {
      const r = await get("payload").expect(200);
      expect(vi.mocked(loadMetrics).mock.calls[0]![0].unitKeys).toEqual([
        "banjara",
        "copc",
      ]);
      expect(r.body.db.conversion.cards.convPct).toBe(50);
      expect(vi.mocked(audit).mock.calls[0]![0].detail).toMatchObject({
        unitKeys: ["banjara", "copc"],
        copcConversionOnly: true,
      });
    });
    it("cannot select COPC", async () => {
      await get("payload?unit=copc").expect(403);
      await get("section/slm?unit=copc").expect(403);
      await get("drill/lost?unit=copc").expect(403);
      expect(loadMetrics).not.toHaveBeenCalled();
    });
    it("cannot see COPC's OPD volume, directly or by subtraction", async () => {
      const r = await get("payload").expect(200);
      expect(
        r.body.scope.units.map((u: { unitId: string }) => u.unitId),
      ).toEqual(["banjara"]);
      expect(Object.keys(r.body.units)).toEqual(["Banjara Hills"]);
      expect(r.body.db.compliance.billed).toBe(111);
      const text = JSON.stringify(r.body);
      expect(text).not.toContain("777");
      expect(text).not.toContain("888");
    });
    it("reads compliance tables from its own unit and masks OPD counts elsewhere", async () => {
      await get("section/compliance").expect(200);
      expect(vi.mocked(loadSection).mock.calls[0]![1].unitKeys).toEqual([
        "banjara",
      ]);
      expect(vi.mocked(loadSection).mock.calls[0]![2]).toMatchObject({
        maskOpdVolume: true,
      });
      await get("section/conversion").expect(200);
      expect(vi.mocked(loadSection).mock.calls[1]![1].unitKeys).toEqual([
        "banjara",
        "copc",
      ]);
    });
    it("gets no COPC patient rows", async () => {
      await get("drill/lost").expect(200);
      expect(vi.mocked(loadDrill).mock.calls[0]![0].unitKeys).toEqual([
        "banjara",
      ]);
    });
  });
  it("leaves OPD counts visible to a user who also holds COPC", async () => {
    await get("section/conversion?unit=banjara").expect(200);
    expect(vi.mocked(loadSection).mock.calls[0]![2]).toMatchObject({
      maskOpdVolume: false,
    });
    await get("drill/lost?unit=banjara").expect(200);
    expect(vi.mocked(loadDrill).mock.calls[0]![0].unitKeys).toEqual([
      "banjara",
      "copc",
    ]);
  });
  it("applies the same cohort to the section and the drill", async () => {
    await get("section/slm?unit=banjara").expect(200);
    expect(vi.mocked(loadSection).mock.calls[0]![1].unitKeys).toEqual([
      "banjara",
      "copc",
    ]);
    await get("drill/lost?unit=banjara").expect(200);
    expect(vi.mocked(loadDrill).mock.calls[0]![0].unitKeys).toEqual([
      "banjara",
      "copc",
    ]);
  });
  it("still refuses a unit outside the profile", async () => {
    await get("payload?unit=raipur").expect(403);
    await get("section/slm?unit=raipur").expect(403);
    expect(loadMetrics).not.toHaveBeenCalled();
    expect(loadSection).not.toHaveBeenCalled();
  });
});

describe("a failed load degrades instead of blocking the app (item 8)", () => {
  it("answers the payload with an explicit unavailable shell when the source is down", async () => {
    vi.mocked(loadMetrics).mockRejectedValue(new Error("secret host failure"));
    const r = await get("payload").expect(200);
    expect(r.body.meta.sourceStatus).toBe("source_unavailable");
    expect(r.body.db.compliance.billed).toBeNull();
    // One row per combined unit: COPC is Banjara's, the two Vizag units one (owner decision 2026-12-03).
    const combined = ALL.filter((k: string) => k !== "copc");
    const vizag = combined.filter((k: string) => k.startsWith("vizag-"));
    expect(r.body.scope.units).toHaveLength(
      combined.length - (vizag.length === 2 ? 1 : 0),
    );
    expect(JSON.stringify(r.body)).not.toContain("secret host failure");
  });
  it("serves the shell without touching the source or configuration", async () => {
    const r = await get("payload?detail=shell").expect(200);
    expect(loadMetrics).not.toHaveBeenCalled();
    expect(resolveEffectiveConfiguration).not.toHaveBeenCalled();
    expect(r.body.meta).toMatchObject({
      detail: "shell",
      sourceStatus: "source_unavailable",
    });
  });
  it("still audits before the shell and refuses the unauthorized", async () => {
    await get("payload?detail=shell").expect(200);
    expect(vi.mocked(audit).mock.calls[0]![0].action).toBe("octa.payload.read");
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "none",
      unitKeys: [],
    });
    await get("payload?detail=shell").expect(403);
  });
  it("degrades an all-unit read that fails outright", async () => {
    vi.mocked(loadMetrics).mockRejectedValue(new Error("timeout"));
    const r = await get("payload?detail=core").expect(200);
    expect(r.body.meta.sourceStatus).toBe("source_unavailable");
    expect(r.body.db.compliance.billed).toBeNull();
  });
  it("answers a failed section with an explicit state and no throw", async () => {
    vi.mocked(loadSection).mockRejectedValue(new Error("connect failed"));
    const r = await get("section/pipeline").expect(200);
    expect(r.body).toMatchObject({
      status: "source_unavailable",
      unavailable: { pipeline: "Not available" },
    });
  });
  it("keeps the doctor route's explicit failure", async () => {
    vi.mocked(loadMetrics).mockRejectedValue(new Error("down"));
    await get("doctor?name=Synthetic").expect(503);
  });
  it("never serves unit-wide page tables to a doctor", async () => {
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "doctor",
      doctorName: "Synthetic Doctor",
      unitKeys: ["hitech"],
    });
    await get("section/slm").expect(403);
    await get("section/pipeline").expect(403);
    expect(loadSection).not.toHaveBeenCalled();
  });
  it("gates a section on the page, audited first", async () => {
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "unit-user",
      pages: ["pipeline"],
    });
    await get("section/slm").expect(403);
    expect(loadSection).not.toHaveBeenCalled();
    await get("section/pipeline").expect(200);
    expect(vi.mocked(audit).mock.calls[0]![0].action).toBe("octa.section.read");
    expect(vi.mocked(audit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(loadSection).mock.invocationCallOrder[0]!,
    );
    await get("section/unknown").expect(400);
  });
});

describe("patient detail by role (owner decision)", () => {
  it("cannot live on the nonclinical principal: the runtime guard rejects it", () => {
    const principal = {
      userId: "synthetic",
      displayName: "Synthetic",
      roleId: "nonclinical-viewer",
      permissions: ["dashboard.read"],
      scope: {
        authorizedUnits: [NONCLINICAL_SCOPE],
        patientDetail: false,
        phiExport: false,
        reportIds: [],
        exportIds: [],
        actionIds: [],
        admin: false,
      },
    };
    expect(assertNonclinicalPrincipal(principal).scope.patientDetail).toBe(
      false,
    );
    expect(() =>
      assertNonclinicalPrincipal({
        ...principal,
        scope: { ...principal.scope, patientDetail: true },
      }),
    ).toThrow("Nonclinical principal rejected");
  });
  it("passes the role's grant to the drill after an audit, with a false principal flag", async () => {
    await get("drill/lost?unit=hitech").expect(200);
    expect(vi.mocked(loadDrill).mock.calls[0]![4]).toBe(true);
    expect(vi.mocked(audit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(loadDrill).mock.invocationCallOrder[0]!,
    );
    expect(vi.mocked(audit).mock.calls[0]![0].detail).toMatchObject({
      kind: "lost",
      patientDetail: true,
      unitKeys: ["hitech"],
    });
    expect(vi.mocked(audit).mock.calls[1]![0].action).toBe("octa.drill.result");
  });
  it("refuses a unit outside the role before any patient read", async () => {
    await get("drill/lost?unit=raipur").expect(403);
    expect(loadDrill).not.toHaveBeenCalled();
  });
  it("binds a doctor to his own patients whatever the query says", async () => {
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      role: "doctor",
      doctorName: "Synthetic Doctor",
      unitKeys: ["hitech"],
    });
    await get("drill/pipeline?doctor=Other").expect(403);
    expect(loadDrill).not.toHaveBeenCalled();
    await get("drill/pipeline").expect(200);
    expect(vi.mocked(loadDrill).mock.calls[0]![0].doctor).toBe(
      "Synthetic Doctor",
    );
  });
});

describe("all-unit load (item 9)", () => {
  const filter: DataFilter = {
    from: "2026-03-01",
    to: "2026-03-31",
    unitKeys: ALL,
    payor: "All",
    casemix: "All",
    base: "advised",
  };
  it("keeps Banjara and COPC together and every other unit apart", () => {
    expect(loadGroups(ALL)).toEqual([
      ["hitech"],
      ["banjara", "copc"],
      ["nampally"],
    ]);
    expect(loadGroups(["copc", "hitech", "banjara"])).toEqual([
      ["copc", "banjara"],
      ["hitech"],
    ]);
  });
  it("reads every selected unit in one call, on one connection", async () => {
    const load = vi.fn(async (f: DataFilter) => result(f.unitKeys));
    const keys = ["hitech", "banjara", "copc", "nampally", "malakpet"];
    const r = await loadScopedMetrics(
      { ...filter, unitKeys: keys },
      false,
      load as never,
    );
    expect(load).toHaveBeenCalledOnce();
    expect(r.units.map((u) => u.key)).toEqual(keys);
  });
  it("makes one call for one group", async () => {
    const load = vi.fn(async (f: DataFilter) => result(f.unitKeys));
    await loadScopedMetrics(
      { ...filter, unitKeys: ["banjara", "copc"] },
      true,
      load as never,
    );
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith(
      expect.objectContaining({ unitKeys: ["banjara", "copc"] }),
      true,
    );
  });
  it("asks only for current figures on the core read", async () => {
    await get("payload?detail=core").expect(200);
    expect(
      vi
        .mocked(loadMetrics)
        .mock.calls.every(([, periods]) => periods === false),
    ).toBe(true);
    vi.mocked(loadMetrics).mockClear();
    await get("payload?detail=full").expect(200);
    expect(
      vi
        .mocked(loadMetrics)
        .mock.calls.every(([, periods]) => periods === true),
    ).toBe(true);
  });
});

describe("Doctor page data", () => {
  it("drops PET for a unit that does not offer it and keeps it where it does", async () => {
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      unitKeys: ["hitech", "nampally"],
    });
    vi.mocked(resolveEffectiveConfiguration).mockImplementation(
      async ({ unitKey }) =>
        ({
          capabilities: { pet: { value: unitKey === "hitech" } },
        }) as never,
    );
    const r = await get("doctor?name=Synthetic").expect(200);
    const metrics = (key: string) =>
      r.body.units.find((u: { key: string }) => u.key === key).metrics;
    expect(metrics("hitech")).toHaveProperty("D9");
    expect(metrics("nampally")).not.toHaveProperty("D9");
    expect(metrics("nampally")).toHaveProperty("D10");
    expect(r.body.base).toBe("op");
  });
  it("treats an unreadable capability as not offered, not as an error", async () => {
    vi.mocked(resolveEffectiveConfiguration).mockRejectedValue(
      new Error("store"),
    );
    const r = await get("doctor?name=Synthetic&unit=hitech").expect(200);
    expect(r.body.units[0].metrics).not.toHaveProperty("D9");
  });
});

describe("reads after first paint", () => {
  const history = () => {
    const month = {
      from: "2026-03-01",
      to: "2026-03-31",
      units: ALL.map((k) => unit(k, 40)),
    };
    return {
      units: [],
      generatedAt: "2026-11-07T00:00:00.000Z",
      failed: [],
      periods: {
        months: Array.from({ length: 13 }, () => month),
        previous: { MoM: month, QoQ: month, YoY: month },
      },
    } as unknown as MetricsResult;
  };
  it("asks the engine for core without the service statement", async () => {
    await get("payload?detail=core").expect(200);
    expect(vi.mocked(loadMetrics).mock.calls[0]!.slice(1)).toEqual([
      false,
      "core",
    ]);
  });
  it("lists the later reads for the browser", async () => {
    const { body } = await get("payload?detail=core&base=op").expect(200);
    expect(body.meta.late).toEqual([
      { detail: "service" },
      { detail: "history", part: "leads" },
      { detail: "history", part: "headline" },
      { detail: "history", part: "service" },
    ]);
  });
  it("answers a history part with history alone, never a current figure", async () => {
    vi.mocked(loadMetrics).mockResolvedValue(history());
    const { body } = await get("payload?detail=history&part=leads").expect(200);
    expect(vi.mocked(loadMetrics).mock.calls.at(-1)!.slice(1)).toEqual([
      "history",
      "leads",
    ]);
    expect(body.status).toBe("available");
    expect(body.home.compliance.series.at(-1)).toBe(100);
    expect(JSON.stringify(body)).not.toContain("currentValue");
    expect(body.available).toContain("trends");
  });
  it("says a part failed, and carries no figures, when a statement failed", async () => {
    vi.mocked(loadMetrics).mockResolvedValue({
      ...history(),
      failed: ["leads"],
    });
    const { body } = await get("payload?detail=history&part=leads").expect(200);
    expect(body).toMatchObject({
      status: "source_unavailable",
      home: {},
      scorecards: [],
      patch: {},
    });
  });
  it("says a part failed when its read throws", async () => {
    vi.mocked(loadMetrics).mockRejectedValue(new Error("deadline"));
    const { body } = await get("payload?detail=service").expect(200);
    expect(body.status).toBe("source_unavailable");
  });
  it("asks the current window for service figures alone", async () => {
    await get("payload?detail=service").expect(200);
    expect(vi.mocked(loadMetrics).mock.calls.at(-1)!.slice(1)).toEqual([
      false,
      "service",
    ]);
  });
  it("needs a part for history and refuses one elsewhere", async () => {
    await get("payload?detail=history").expect(400);
    await get("payload?detail=core&part=leads").expect(400);
  });
});

// Owner decision 2026-12-03 (docs/combined-units-spec.md): Banjara Hills + COPC and the two Vizag
// units are one entry each in the Unit filter, with a sub-filter for each member.
describe("combined units and their sub-filter", () => {
  const PAIRS = [...ALL, "vizag-healthcity", "vizag-ramnagar"];
  beforeEach(() => {
    vi.mocked(octaProfile).mockResolvedValue({ ...profile, unitKeys: PAIRS });
    vi.mocked(loadMetrics).mockImplementation(async (f) => result(f.unitKeys));
  });
  const metricsFilter = () => vi.mocked(loadMetrics).mock.calls[0]![0];
  it("reads Banjara's Both as Banjara itself, COPC rolled in, as always", async () => {
    await get("payload?unit=banjara-hills").expect(200);
    expect(metricsFilter().unitKeys).toEqual(["banjara", "copc"]);
    expect(metricsFilter().split).toBeUndefined();
  });
  it("reads a Banjara member on its own, split by where the patient was seen", async () => {
    const r = await get("payload?unit=banjara-hills&member=copc").expect(200);
    expect(metricsFilter()).toMatchObject({ unitKeys: ["copc"], split: true });
    // Under the pair's name, so the page keeps its unit.
    expect(r.body.scope.homeUnit).toBe("Banjara Hills");
    vi.mocked(loadMetrics).mockClear();
    await get("payload?unit=banjara-hills&member=banjara").expect(200);
    expect(metricsFilter()).toMatchObject({
      unitKeys: ["banjara"],
      split: true,
    });
    vi.mocked(loadSection).mockClear();
    await get("section/conversion?unit=banjara-hills&member=copc").expect(200);
    expect(vi.mocked(loadSection).mock.calls[0]![1]).toMatchObject({
      unitKeys: ["copc"],
      split: true,
    });
  });
  it("reads Vizag's Both as the two units pooled, under its own name", async () => {
    const r = await get("payload?unit=vizag").expect(200);
    expect(metricsFilter().unitKeys).toEqual([
      "vizag-healthcity",
      "vizag-ramnagar",
    ]);
    expect(r.body.scope.homeUnit).toBe("Vizag");
    expect(Object.keys(r.body.units)).toContain("Vizag");
  });
  it("lists each pair once among the hospitals", async () => {
    const r = await get("payload").expect(200);
    expect(r.body.scope.units.map((u: { unitId: string }) => u.unitId)).toEqual(
      ["hitech", "banjara", "nampally", "vizag"],
    );
    expect(Object.keys(r.body.units)).toContain("Vizag");
  });
  it("refuses a member outside the pair or the profile", async () => {
    await get("payload?unit=vizag&member=copc").expect(403);
    await get("payload?unit=hitech&member=hitech").expect(403);
    vi.mocked(octaProfile).mockResolvedValue({
      ...profile,
      unitKeys: ["banjara"],
    });
    await get("payload?unit=banjara-hills&member=copc").expect(403);
    // Without COPC, Banjara is the masked view it always was, never a split.
    vi.mocked(loadMetrics).mockClear();
    await get("payload?unit=banjara-hills&member=banjara").expect(200);
    expect(metricsFilter().split).toBeUndefined();
  });
});
