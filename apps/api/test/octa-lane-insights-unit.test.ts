import express from "express";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import type { OctaContext } from "../src/octa/context.js";
import { octaProfile } from "../src/octa/platform-routes.js";
import { UNITS } from "../src/octa/units.js";

vi.mock("../src/octa/platform-routes.js", () => ({
  octaProfile: vi.fn(),
  audit: vi.fn(),
  resolveEffectiveConfiguration: vi.fn(),
  ConfigurationForbiddenError: class extends Error {},
}));

// Insights: a Unit filter beside the Date (owner 2026-12-07).

/* ---- the page, in a sandbox ---- */
const HOSPITALS = [
  ["Hitech City", "hitech"],
  ["Banjara Hills", "banjara"],
  ["Nampally", "nampally"],
] as const;
function page(role: string, setup = "") {
  const p = JSON.parse(readFileSync("scripts/octa-mock/fixture.json", "utf8"));
  const base = p.scope.units[0];
  const one = p.units[Object.keys(p.units)[0]!];
  p.scope.units = HOSPITALS.map(([name, unitId]) => ({
    ...base,
    name,
    unitId,
  }));
  p.scope.homeUnit = HOSPITALS[0][0];
  p.units = Object.fromEntries(
    HOSPITALS.map(([n]) => [n, structuredClone(one)]),
  );
  p.meta.window = { from: "2026-11-01", to: "2026-11-08" };
  const node = () => {
    const classes = new Set<string>();
    return {
      innerHTML: "",
      textContent: "",
      value: "",
      style: {},
      dataset: {},
      classes,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        toggle: (c: string, on?: boolean) =>
          (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      appendChild() {},
      prepend() {},
      setAttribute() {},
      getContext: () => ({}),
    };
  };
  const nodes = new Map<string, ReturnType<typeof node>>();
  const context = createContext({
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: node,
      getElementById(id: string) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id)!;
      },
    },
    OCTA_PAYLOAD: p,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
  });
  context.window = context;
  context.OCTA_PROFILE = { role, patientDetail: true };
  context.OCTA = {
    permitted: () => true,
    loadSection() {},
    hasProblem: () => false,
    unitGroups: () => [
      {
        key: "banjara-hills",
        label: "Banjara Hills",
        members: [
          { key: "banjara", label: "Banjara Hills (IP)" },
          { key: "copc", label: "COPC" },
        ],
        split: true,
      },
    ],
  };
  for (const file of ["octa-rules.js", "octa-app.js"])
    runInContext(readFileSync("apps/web/public/octa/" + file, "utf8"), context);
  runInContext(
    `var refreshed = 0; refreshForFilters = () => { refreshed++; };
     P.insights = { advice: { now: 8, rows: [] }, compliance: { now: 80, target: 95, approved: true, rows: [] } };
     ${setup}`,
    context,
  );
  return {
    node: (id: string) => nodes.get(id),
    run: (js: string) => runInContext(js, context),
  };
}
const card = (p: ReturnType<typeof page>, tab: string) =>
  p.run(
    `INS_TAB='${tab}'; renderInsights(); document.getElementById('view-insights').innerHTML`,
  ) as string;

describe("Insights shows Date and Unit", () => {
  const css = readFileSync("apps/web/public/octa/octa.css", "utf8");
  it("keeps the Unit filter and a combined unit's sub-filter in view, and still hides the rest", () => {
    const at = css.indexOf(".gfilters.dates-only >");
    const rule = css.slice(at, css.indexOf("}", at));
    expect(rule).toContain(
      ".gfilters.dates-only > :not(.dp-wrap):not(#gf-unit):not(#gf-member)",
    );
    expect(rule).toContain(".gfilters.dates-only::before");
    expect(rule).toContain("display: none !important");
  });
  it("puts Payor and Specialty back to All, and keeps the unit and its member as picked", () => {
    const p = page(
      "cxo",
      `gstate.persona='group'; renderPayload.selectedUnit='Banjara Hills'; gstate.member='copc';
       gstate.payor='CTI'; gstate.specialty='CONGO';`,
    );
    p.run("document.getElementById('gfilters')");
    const gf = p.node("gfilters")!;
    expect(
      p.run(
        "syncInsightsFilters('insights', document.getElementById('gfilters'))",
      ),
    ).toBe(true);
    expect(gf.classes.has("dates-only")).toBe(true);
    expect(
      p.run(
        "[gstate.payor, gstate.specialty, renderPayload.selectedUnit, gstate.member]",
      ),
    ).toEqual(["All", "All", "Banjara Hills", "copc"]);
    expect(p.run("refreshed")).toBe(1);
    // Unit alone narrows nothing out of sight: no second read.
    expect(
      p.run(
        "syncInsightsFilters('insights', document.getElementById('gfilters'))",
      ),
    ).toBe(false);
    // Leaving Insights shows the whole bar again.
    p.run(
      "syncInsightsFilters('command', document.getElementById('gfilters'))",
    );
    expect(gf.classes.has("dates-only")).toBe(false);
  });
  it("names the unit picked, with its member, and says the average is the organization's", () => {
    const p = page(
      "cxo",
      "gstate.persona='group'; renderPayload.selectedUnit='Nampally';",
    );
    const advice = card(p, "advice");
    expect(advice).toContain(
      "Nampally · now 8.00% · against the organization's average over every hospital, specialty by specialty",
    );
    expect(card(p, "compliance")).toContain(
      "Nampally · now 80.00% · target 95.00%",
    );
    p.run("renderPayload.selectedUnit='Banjara Hills'; gstate.member='copc';");
    expect(card(p, "compliance")).toContain(
      "Banjara Hills · COPC · now 80.00%",
    );
    p.run("gstate.member='';");
    expect(card(p, "compliance")).toContain("Banjara Hills · now 80.00%");
  });
  it("says nothing of a unit on All units", () => {
    const p = page(
      "cxo",
      "gstate.persona='group'; renderPayload.selectedUnit='All units';",
    );
    const advice = card(p, "advice");
    expect(advice).toContain(
      "now 8.00% · against the organization's average, specialty by specialty",
    );
    expect(advice).not.toContain("organization's average over every hospital");
    expect(p.run("insightsPickedUnit()")).toBe("");
  });
  it("lists only the user's own units to pick from", () => {
    const p = page("cluster-head", "gstate.persona='group';");
    p.run(
      "AUTHORIZED_SCOPE = { units: [{ name: 'Hitech City' }, { name: 'Nampally' }], clusters: [] }; renderPayload.selectedUnit='All units'; populateUnitFilter();",
    );
    const html = p.node("f-unit")!.innerHTML;
    expect(html).toContain("Hitech City");
    expect(html).toContain("Nampally");
    expect(html).not.toContain("Banjara Hills");
  });
});

/* ---- the server: the unit's own figures, the organization's average ---- */
describe("Insights' reads for a picked unit", () => {
  const filter = {
    from: "2026-11-01",
    to: "2026-11-08",
    unitKeys: ["nampally"],
    payor: "All" as const,
    casemix: "All" as const,
    base: "advised" as const,
  };
  it("reads every figure for the unit alone, and the advice average over every hospital", async () => {
    const reads: { sql: string; values: unknown[] }[] = [];
    const load = createSectionLoader(async (sql, values) => {
      reads.push({ sql, values });
      return [];
    });
    const r = await load("insights", filter, {});
    expect(r.patch.insights).toBeDefined();
    const others = UNITS.map((u) => u.key).filter((k) => k !== "nampally");
    const average = reads.filter((x) =>
      x.sql.includes("COALESCE(SUM(l.admission),0) advised FROM leads l"),
    );
    expect(average).toHaveLength(1);
    // The organization's average: every hospital, whatever unit is picked (COPC counts under Banjara).
    for (const k of UNITS.filter((u) => !u.conversionInto).map((u) => u.key))
      expect(average[0]!.values).toContain(k);
    const own = reads.filter((x) => !average.includes(x));
    expect(own.length).toBeGreaterThan(0);
    for (const x of own) {
      expect(x.values).toContain("nampally");
      for (const k of others) expect(x.values).not.toContain(k);
    }
  });
});

describe("the section route holds to the user's units", () => {
  const close: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const f of close.splice(0)) await f();
    vi.resetAllMocks();
  });
  async function setup(unitKeys: string[]) {
    vi.mocked(octaProfile).mockResolvedValue({
      role: "unit-user",
      unitKeys,
      patientDetail: false,
      exportAndEmail: false,
      admin: false,
    } as Awaited<ReturnType<typeof octaProfile>>);
    const app = express();
    const ctx: OctaContext = {
      session: async () => ({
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
      }),
      protectedMutation: () => false,
      guarded: (h) => (q, r, n) => {
        Promise.resolve(h(q, r, n)).catch(() =>
          r.status(503).json({ error: "service_unavailable" }),
        );
      },
    } as OctaContext;
    mountOctaData(app, ctx);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    close.push(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        ),
    );
    return (path: string) =>
      fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/octa/${path}`,
      );
  }
  it("refuses Insights for a unit the user does not hold, or a member of a pair they do not hold", async () => {
    const get = await setup(["hitech", "banjara"]);
    const other = await get("section/insights?unit=nampally");
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "unit_scope_denied" });
    const member = await get("section/insights?unit=banjara-hills&member=copc");
    expect(member.status).toBe(403);
    expect(await member.json()).toEqual({ error: "unit_scope_denied" });
  });
});
