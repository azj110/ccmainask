import { describe, expect, it, vi } from "vitest";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { buildPayload } from "../src/octa/data/payload.js";
import type { DataFilter } from "../src/octa/data/engine.js";

const filter: DataFilter = {
  from: "2026-03-10",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const row = (
  doctor: string,
  department: string,
  billed: number,
  captured: number,
  advised: number,
  admitted: number,
  emr = 0,
  // Billed rows with a capture on the recon key: compliance's numerator (owner, 2026-12-01).
  matched = 0,
) => ({
  department,
  doctor,
  billed,
  captured,
  matched,
  emr,
  advised,
  admitted,
  lost: 0,
});
const matrix = [
  row("A", "Cardiology", 100, 50, 50, 10, 20, 45),
  row("B", "Cardiology", 100, 90, 0, 0, 5, 85),
  row("C", "Dental", 10, 10, 10, 10, 0, 10),
];
const route = (sql: string): Record<string, unknown>[] => {
  if (sql.includes(" surgical,"))
    return [{ surgical: 7, medical: 3, never_called: 2 }];
  if (sql.includes(" coordinator,")) return [];
  if (sql.includes(" challenge,")) return [];
  if (sql.includes(") slm,"))
    return Array.from({ length: 7 }, (_, i) => ({
      slm: "SLM " + i,
      department: "Dept " + i,
      doctor: "Doc " + i,
      leads: 2,
      value_l: i,
      avg_age: 20,
      estimate_yes: 0,
      stale: 1,
      stale_value_l: i,
      stale_avg_age: 20,
    }));
  return matrix;
};
const load = createSectionLoader(async (sql) => route(sql));

describe("pipeline contracts", () => {
  it("keeps every stale pocket with the top 5 separate", async () => {
    const r = await load("pipeline", filter);
    const p = (r.patch.db as { pipeline: Record<string, unknown[]> }).pipeline;
    expect(p.staleBySlm).toHaveLength(7);
    expect(p.staleHot).toHaveLength(5);
    expect(p.staleHot![0]).toEqual(p.staleBySlm![0]);
    expect((p.staleBySlm![0] as unknown[])[0]).toBe("SLM 6");
  });
  it("reports case mix leads, unfiltered by the page's Case Mix", async () => {
    const source = vi.fn(async (sql: string) => route(sql));
    const r = await createSectionLoader(source)("pipeline", {
      ...filter,
      casemix: "Surgical",
    });
    expect(
      (r.patch.db as { pipeline: { caseMix: unknown } }).pipeline.caseMix,
    ).toEqual({
      surgical: { leads: 7 },
      medical: { leads: 3 },
      neverCalled: { leads: 2 },
    });
    const call = source.mock.calls.find(([sql]) =>
      sql.includes(" surgical,"),
    ) as unknown as [string, unknown[]];
    expect(call[0]).toContain("care.call_center_data");
    expect(call[1]).toContain("All");
    expect(call[1]).not.toContain("Surgical");
  });
  it("starts unknown, never zero", () => {
    const p = buildPayload(
      {
        generatedAt: "x",
        units: [
          { key: "hitech", label: "Hitech City", metrics: {}, facts: {} },
        ],
      },
      { ...filter, unitKeys: ["hitech"] },
      { role: "admin", unitKeys: ["hitech"] } as never,
      "off",
      "2026-11-06",
    );
    expect(p.db.pipeline.caseMix.surgical.leads).toBeNull();
    expect(p.db.pipeline.staleBySlm).toEqual([]);
  });
});

describe("compliance EMR", () => {
  it("adds EMR as the fourth department column", async () => {
    const r = await load("compliance", filter);
    const c = (r.patch.db as { compliance: { depts: unknown[][] } }).compliance;
    // [name, billed, captured, emr, matched]: matched 45 + 85.
    expect(c.depts[0]).toEqual(["Cardiology", 200, 140, 25, 130]);
  });
});

describe("OPP stays unavailable at launch", () => {
  const p = () =>
    buildPayload(
      {
        generatedAt: "x",
        units: [
          { key: "hitech", label: "Hitech City", metrics: {}, facts: {} },
        ],
      },
      { ...filter, unitKeys: ["hitech"] },
      { role: "admin", unitKeys: ["hitech"] } as never,
      "off",
      "2026-11-06",
    );
  it("states it in the payload with no value", () => {
    const { opp, meta } = p();
    expect(opp.procedures).toEqual([]);
    expect(opp.status).toBe("source_unavailable");
    expect(opp.reason).toMatch(/OPP service IDs/);
    for (const key of [
      "advised",
      "converted",
      "lost",
      "notConverted",
      "billed",
    ])
      expect(opp.cards[key as keyof typeof opp.cards]).toBeNull();
    expect(meta.unavailable).toHaveProperty("opp");
  });
  it("answers the opp drill from the captured rows, narrowed to the procedure", async () => {
    const source = vi.fn<(sql: string, params: unknown[]) => Promise<never[]>>(
      async () => [],
    );
    const r = await createDrillLoader(source)(
      { ...filter, procedure: "Synthetic" } as never,
      "opp",
      1,
      10,
      true,
    );
    expect(r.status).toBe("available");
    const read = source.mock.calls.find(([sql]) => sql.includes('c."opp"=1'));
    expect(read?.[0]).toContain("servicename");
    expect(read?.[1]).toContain("Synthetic");
  });
  it("refuses a procedure on any other list", async () => {
    await expect(
      createDrillLoader(async () => [])(
        { ...filter, procedure: "x" } as never,
        "lost",
        1,
        10,
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
  });
});

describe("challenge drill filter", () => {
  it("binds the exact challenge on open lists", async () => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => []);
    await createDrillLoader(source)(
      { ...filter, challenge: "x'; DROP TABLE care.doc; --" } as never,
      "pipeline",
      1,
      10,
      true,
    );
    const [sql, params] = source.mock.calls[0]!;
    // "Not Marked" and "Not marked" are one tag (cohort.ts leadChallenge).
    expect(sql).toContain(
      "CASE WHEN LOWER(TRIM(c.challenge))='not marked' THEN 'Not marked' ELSE COALESCE(NULLIF(TRIM(c.challenge),''),'(blank)') END=$",
    );
    expect(sql).not.toContain("DROP TABLE");
    expect(params).toContain("x'; DROP TABLE care.doc; --");
  });
  it("is refused on a lost list", async () => {
    await expect(
      createDrillLoader(async () => [])(
        { ...filter, challenge: "x" } as never,
        "lost",
        1,
        10,
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
  });
});

describe("Command Center focus and compliance diagnostics", () => {
  const targets = { compliance: 0.95, advised: 0.09, advisedToIp: 0.8 };
  it("ranks departments below an approved target with their top doctors", async () => {
    const r = await load("command", filter, { targets });
    expect(r.available).toEqual(
      expect.arrayContaining(["focus", "diagCompliance"]),
    );
    const focus = r.patch.focus as Record<
      string,
      { bench: number; rows: Record<string, unknown>[] }
    >;
    expect(focus.compliance!.bench).toBe(95);
    // Matched ÷ billed: 130 / 200 = 65%; 95% of 200 is 190, so 60 short (A 95 - 45 = 50 of them).
    expect(focus.compliance!.rows[0]).toMatchObject({
      dept: "Cardiology",
      val: 65,
      base: 200,
      gapN: 60,
    });
    expect(
      (focus.compliance!.rows[0]!.docs as { name: string }[])[0]!.name,
    ).toBe("A");
    // Dental meets its target, so it does not appear.
    expect(focus.compliance!.rows.map((x) => x.dept)).toEqual(["Cardiology"]);
    expect(focus.admission!.rows[0]).toMatchObject({
      dept: "Cardiology",
      gapN: 30,
    });
  });
  it("omits a tab with no approved target and invents no benchmark", async () => {
    const r = await load("command", filter, {
      targets: { compliance: null, advised: null, advisedToIp: 0.8 },
    });
    const focus = r.patch.focus as Record<string, unknown>;
    expect(Object.keys(focus)).toEqual(["admission"]);
    expect(r.unavailable.diagCompliance).toBe("No approved target");
    const none = await load("command", filter);
    expect(none.unavailable.focus).toBe("No approved target");
    expect(none.patch.focus).toEqual({});
    expect(none.patch.diag).toEqual({});
  });
  it("builds compliance diagnostics from real current and prior windows", async () => {
    const r = await load("compliance", filter, { targets });
    const d = (r.patch.diag as { compliance: Record<string, unknown> })
      .compliance;
    // Matched 130 + 10 = 140 of 210 billed: 66.7%, where captured ÷ billed read 150 / 210.
    expect(d).toMatchObject({
      benchmark: 95,
      billedTotal: 210,
      capturedTotal: 150,
      matchedTotal: 140,
      now: 66.7,
    });
    expect((d.capGaps as unknown[][])[0]).toEqual([
      "Cardiology",
      95.2,
      65,
      200,
      140,
      130,
    ]);
  });
  it("hides billed-based focus from a user holding COPC for conversion only", async () => {
    const r = await load(
      "command",
      { ...filter, unitKeys: ["banjara", "copc"] },
      { targets, maskOpdVolume: true },
    );
    const focus = r.patch.focus as Record<string, unknown>;
    expect(focus).not.toHaveProperty("compliance");
    expect(focus).toHaveProperty("admission");
    expect(r.patch.diag).toEqual({});
  });
});
