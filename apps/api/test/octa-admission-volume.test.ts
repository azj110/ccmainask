import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { DataFilter } from "../src/octa/data/engine.js";
import {
  buildPayload,
  proRatedMonthlyTarget,
} from "../src/octa/data/payload.js";
import { buildPagePayload } from "../src/octa/data/projection.js";

// Spec v2 D-33 Admission Volume, on synthetic HIS admission counts (metric U2, KPI sheet K19).
const filter: DataFilter = {
  from: "2026-11-01",
  to: "2026-11-15",
  unitKeys: ["hitech", "nampally"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const unit = (key: string, label: string, admissions: number | null) => ({
  key,
  label,
  facts: { hisAdm: admissions },
  metrics: {
    U2:
      admissions === null
        ? {
            value: null,
            status: "source_unavailable",
            reason: "Admission feed absent",
          }
        : { value: admissions, status: "available" },
  },
});
const result = (now: [number | null, number | null]) => ({
  generatedAt: "2026-11-16T00:00:00Z",
  units: [
    unit("hitech", "Hitech City", now[0]),
    unit("nampally", "Nampally", now[1]),
  ],
  periods: {
    months: Array.from({ length: 13 }, (_, i) => ({
      units:
        i < 11
          ? []
          : [
              unit("hitech", "Hitech City", 10 + i),
              unit("nampally", "Nampally", 20 + i),
            ],
    })),
    previous: {
      MoM: {
        from: "2026-10-01",
        to: "2026-10-15",
        units: [
          unit("hitech", "Hitech City", 90),
          unit("nampally", "Nampally", 60),
        ],
      },
    },
  },
});
const profile = {
  unitKeys: filter.unitKeys,
  role: "admin",
  pages: ["command-center"],
} as never;
const config = (unitKey: string, value: number | null) =>
  ({
    unitKey,
    clusterKey: "hyderabad",
    page: "command-center",
    targetApproved: value !== null,
    targets:
      value === null
        ? {}
        : { ADMISSION_VOLUME_TARGET: { value, approval: "approved" } },
    statusBands: {},
    owners: {},
    capabilities: {},
  }) as never;

describe("Admission Volume (D-33)", () => {
  it("pro-rates a monthly target to the window's days", () => {
    expect(proRatedMonthlyTarget(300, "2026-11-01", "2026-11-30")).toBe(300);
    expect(proRatedMonthlyTarget(300, "2026-11-01", "2026-11-15")).toBe(150);
    // Two months: 1 of October's 31 days and all of November.
    expect(proRatedMonthlyTarget(310, "2026-10-31", "2026-11-30")).toBe(320);
  });
  it("counts each scope's HIS admissions against the previous period and the summed unit targets", () => {
    const p = buildPayload(
      result([120, 80]) as never,
      filter,
      profile,
      "MoM",
      "2026-11-16",
      [config("hitech", 300), config("nampally", 100)],
    );
    const hitech = p.units["Hitech City"].admissionVolume;
    expect(hitech).toMatchObject({
      label: "Admission Volume",
      currentValue: 120,
      previousValue: 90,
      comparisonLabel: "2026-10-01 – 2026-10-15",
      target: { monthly: 300, window: 150 },
      targetReason: null,
      nav: "goAdmissionService()",
    });
    expect(hitech.series.slice(-2)).toEqual([21, 22]);
    // Pooled counts add up; a scope's target is the sum of its units' monthly targets.
    expect(p.scopes.Group!.admissionVolume).toMatchObject({
      currentValue: 200,
      previousValue: 150,
      target: { monthly: 400, window: 200 },
    });
    expect(p.scopes.Group!.admissionVolume.series.slice(-2)).toEqual([52, 54]);
  });
  it("says Target not set unless every unit in the scope has an approved target", () => {
    const none = buildPayload(
      result([120, 80]) as never,
      filter,
      profile,
      "MoM",
      "2026-11-16",
      [],
    );
    expect(none.scopes.Group!.admissionVolume).toMatchObject({
      target: null,
      targetReason: "Target not set",
    });
    const some = buildPayload(
      result([120, 80]) as never,
      filter,
      profile,
      "MoM",
      "2026-11-16",
      [config("hitech", 300), config("nampally", null)],
    );
    expect(some.units["Hitech City"].admissionVolume.target).toEqual({
      monthly: 300,
      window: 150,
    });
    expect(some.scopes.Group!.admissionVolume).toMatchObject({
      target: null,
      targetReason: "Target not set for 1 of 2 units",
    });
  });
  it("is unavailable with the source's reason when a unit's admissions are missing", () => {
    const p = buildPayload(
      result([120, null]) as never,
      filter,
      profile,
      "MoM",
      "2026-11-16",
      [],
    );
    expect(p.units.Nampally!.admissionVolume).toMatchObject({
      currentValue: null,
      status: "source_unavailable",
      reason: "Admission feed absent",
    });
  });
  it("reaches Command Center readers only, through the page projection", () => {
    const configs = [config("hitech", 300), config("nampally", 100)];
    const cc = buildPagePayload(
      result([120, 80]) as never,
      filter,
      profile,
      "MoM",
      "2026-11-16",
      configs,
    );
    expect(cc.scopes.Group!.admissionVolume).toMatchObject({
      currentValue: 200,
      previousValue: 150,
      target: { monthly: 400, window: 200 },
    });
    const other = buildPagePayload(
      result([120, 80]) as never,
      filter,
      { ...(profile as object), pages: ["compliance"] } as never,
      "MoM",
      "2026-11-16",
      configs,
    );
    expect(other.scopes.Group).not.toHaveProperty("admissionVolume");
  });
});

describe("Admission Volume card", () => {
  const boot = (admissionVolume: Record<string, unknown>) => {
    const nodes = new Map<string, Record<string, unknown>>();
    const document = {
      getElementById: (id: string) => {
        if (!nodes.has(id))
          nodes.set(id, {
            id,
            style: {},
            innerHTML: "",
            outerHTML: "",
            value: "",
            classList: { add() {}, remove() {}, toggle() {} },
          });
        return nodes.get(id)!;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style: {}, classList: { add() {} } }),
      head: { append() {} },
    };
    const OCTA_PAYLOAD = JSON.parse(
      readFileSync(
        new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
        "utf8",
      ),
    );
    const context = createContext({ document, console, OCTA_PAYLOAD });
    context.window = context;
    runInContext(
      readFileSync(
        new URL("../../web/public/octa/octa-app.js", import.meta.url),
        "utf8",
      ),
      context,
    );
    const html = (slot: string) =>
      String(
        runInContext(
          `admissionVolumeCard({admissionVolume:${JSON.stringify(admissionVolume)}},${JSON.stringify(slot)})`,
          context,
        ),
      );
    return { context, html, node: (id: string) => document.getElementById(id) };
  };
  const card = {
    label: "Admission Volume",
    currentValue: 1234,
    previousValue: 1000,
    comparisonLabel: "2026-10-01 – 2026-10-15",
    series: [1100, 1200, 1234],
    target: null,
    targetReason: "Target not set",
    nav: "goAdmissionService()",
  };
  it("shows the count against last period, and Target not set on the target side", () => {
    const { context, html, node } = boot(card);
    const first = html("command");
    expect(first).toContain('class="k-val">1,234<');
    // Owner: the comparison in words, its dates kept on hover; percentages at 2 dp.
    expect(first).toContain("▲ 234 (23.40%) vs last month");
    expect(first).toContain('title="Compared with 2026-10-01 – 2026-10-15"');
    expect(first).toContain("goAdmissionService()");
    expect(first).not.toContain('class="k-k">Target');
    node("admvol-command").outerHTML = first;
    runInContext("setAdmVolCompare('target')", context);
    const target = String(node("admvol-command").outerHTML);
    expect(target).toContain("Target not set");
    expect(target).not.toContain("vs 2026-10-01");
  });
  it("compares with the approved target pro-rated to the dates", () => {
    const { context, html } = boot({
      ...card,
      target: { monthly: 2400, window: 1200 },
      targetReason: null,
    });
    runInContext("setAdmVolCompare('target')", context);
    const out = html("group");
    expect(out).toContain("▲ 34 (2.83%) vs target for these dates");
    expect(out).toContain(
      'class="k-k">Target</span><span class="k-v">2,400 / month',
    );
    expect(out).toContain('For these dates</span><span class="k-v">1,200');
  });
});
