import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDrillLoader, type DrillResult } from "../src/octa/data/drill.js";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { buildPayload } from "../src/octa/data/payload.js";
import { exportMeta } from "../src/octa/platform/datasets.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import type { OctaPrincipal } from "../src/octa/context.js";
import { UNIT_BY_KEY, UNITS } from "../src/octa/units.js";
import {
  leadRow,
  metricFixture,
  type SqlRow,
} from "./fixtures/metric-sqlite.js";

const f = vi.hoisted(() => ({
  source: vi.fn(),
  audit: vi.fn(),
  role: "unit-head",
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw Error("Live credentials forbidden");
  },
}));
vi.mock("../src/octa/data/drill.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/drill.js")>();
  return { ...actual, loadExport: actual.createExportLoader(f.source) };
});
vi.mock("../src/octa/platform-routes.js", () => ({
  audit: f.audit,
  octaProfile: async () => ({
    role: f.role,
    unitKeys: ["hitech"],
    pages: ["pipeline", "conversion"],
    exportAndEmail: true,
    patientDetail: true,
  }),
}));

const TODAY = "2026-04-01";
const base: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const STATES = [
  ["lost", { date: "2026-03-20", lost: 1, reason: "LAMA" }],
  ["pipeline", { date: "2026-03-20" }],
  ["olderOpen", { date: "2025-11-01" }],
] as const;
const CARD = { lost: "lost", pipeline: "pipeline", olderOpen: "olderOpen" };
const CTI = ["Corporate Credit", "corporate cash", " TPA Credit ", "INSURANCE"];
const NON_CTI = ["International Cash", "ESI/CGHS Cash", "Something new"];

/**
 * One lead per payor case in every list. Returns the UHIDs each group must hold, so the proof is the
 * rows themselves and not only their count. Every case also has a dental lead: the Pipeline page's
 * filter drops it from pipeline and older-open, while Lost holds every specialty (KPI sheet K12).
 */
function seed(
  fixture: ReturnType<typeof metricFixture>,
  unit: { opvisit: string; captured: string; doc: string },
) {
  const id = unit.captured;
  fixture.insert("doc", [
    [unit.doc, "OP A", "A", "Cardiology", "Dr A", "R", "R"],
    [unit.doc, "OP D", "D", "dental", "Dr D", "R", "R"],
  ]);
  const expected: Record<string, Record<string, string[]>> = {};
  for (const [kind, state] of STATES) {
    const visit = (uhid: string, comptype: string | null, date = state.date) =>
      fixture.insert("opvisit", [[unit.opvisit, date, uhid, "OP A", comptype]]);
    const key = (name: string) => `${id}-${kind}-${name}`;
    const lead = (
      name: string,
      payor?: string | null,
      doctor = "A",
      casemix = "MM",
    ) => {
      const row: SqlRow = leadRow(unit.captured, doctor, key(name), {
        ...state,
        payor: payor ?? null,
      });
      row[4] = casemix;
      fixture.insert("opd_captured_ultimate", [row]);
      return key(name);
    };
    const cti = CTI.map((payor, i) => lead(`cti-${i}`, payor));
    const surgical = lead("cti-surgical", "INSURANCE", "A", "Surgery");
    // The visit leg, only when the lead has no payor of its own.
    const viaVisit = lead("via-visit");
    visit(viaVisit, "CASH PATIENT");
    const nonCti = NON_CTI.map((payor, i) => lead(`non-${i}`, payor));
    // admission_payor wins over a CTI visit.
    const leadWins = lead("lead-wins", "International Cash");
    visit(leadWins, "CASH PATIENT");
    const none = lead("no-payor");
    const twoTypes = lead("two-types");
    visit(twoTypes, "CASH PATIENT");
    visit(twoTypes, "INSURANCE");
    const otherDate = lead("other-date");
    visit(otherDate, "CASH PATIENT", "2020-01-01");
    const dentalCti = lead("dental-cti", "INSURANCE", "D");
    const dentalNon = lead("dental-non", "International Cash", "D");
    const allSpecialties = kind === "lost";
    const ctiRows = [
      ...cti,
      surgical,
      viaVisit,
      ...(allSpecialties ? [dentalCti] : []),
    ];
    const nonRows = [
      ...nonCti,
      leadWins,
      none,
      twoTypes,
      otherDate,
      ...(allSpecialties ? [dentalNon] : []),
    ];
    expected[kind] = {
      CTI: ctiRows,
      "Non-CTI": nonRows,
      All: [...ctiRows, ...nonRows],
    };
  }
  return expected;
}

const uhids = (result: DrillResult) =>
  (result.rows as { uhid: string }[]).map((row) => row.uhid).sort();

describe("drill payor filter reconciles with the cards", () => {
  it.each(["All", "CTI", "Non-CTI"] as const)(
    "%s: row count equals the card in all eleven units, and holds the right patients",
    async (payor) => {
      const fixture = metricFixture(TODAY);
      try {
        const expected = new Map(
          UNITS.map((unit) => [unit.key, seed(fixture, unit)]),
        );
        const metrics = createMetricsLoader(fixture.source);
        const drill = createDrillLoader(fixture.source);
        for (const unit of UNITS) {
          // COPC has no card of its own: its leads count under Banjara.
          const card = UNIT_BY_KEY.get(unit.key)!.conversionInto
            ? "banjara"
            : unit.key;
          const keys = card === "banjara" ? ["banjara", "copc"] : [unit.key];
          const filter = { ...base, unitKeys: keys, payor };
          const { units } = await metrics(filter);
          const facts = units.find((u) => u.key === card)!.facts;
          for (const [kind] of STATES) {
            const rows = await drill(filter, kind, 1, 500, true);
            expect(rows.status).toBe("available");
            expect(rows.rows, `${unit.key} ${kind}`).toHaveLength(
              facts[CARD[kind]] as number,
            );
            const want = keys.flatMap(
              (key) => expected.get(key)![kind]![payor]!,
            );
            expect(uhids(rows)).toEqual([...want].sort());
          }
        }
      } finally {
        fixture.close();
      }
    },
  );

  it("splits All exactly into CTI and Non-CTI", async () => {
    const fixture = metricFixture(TODAY);
    try {
      seed(fixture, UNIT_BY_KEY.get("hitech")!);
      const drill = createDrillLoader(fixture.source);
      for (const [kind] of STATES) {
        const read = async (payor: DataFilter["payor"]) =>
          uhids(await drill({ ...base, payor }, kind, 1, 500, true));
        const cti = await read("CTI");
        const non = await read("Non-CTI");
        expect(cti.filter((uhid) => non.includes(uhid))).toEqual([]);
        expect([...cti, ...non].sort()).toEqual(await read("All"));
        expect(non.join()).toContain("no-payor");
      }
    } finally {
      fixture.close();
    }
  });

  it.each([
    ["case mix", { casemix: "Surgical" }, { lost: 1, open: 1 }],
    ["doctor", { doctor: "D" }, { lost: 1, open: 1 }],
  ] as const)("still agrees with %s selected", async (_, extra, want) => {
    const fixture = metricFixture(TODAY);
    try {
      seed(fixture, UNIT_BY_KEY.get("hitech")!);
      const filter = { ...base, payor: "CTI" as const, ...extra };
      const { facts } = (await createMetricsLoader(fixture.source)(filter))
        .units[0]!;
      const drill = createDrillLoader(fixture.source);
      for (const [kind] of STATES) {
        const { rows } = await drill(filter, kind, 1, 500, false);
        expect(rows).toHaveLength(facts[CARD[kind]] as number);
        expect(rows).toHaveLength(kind === "lost" ? want.lost : want.open);
      }
    } finally {
      fixture.close();
    }
  });

  it("reads a Banjara lead's visit at COPC, as the card does", async () => {
    const fixture = metricFixture(TODAY);
    try {
      const banjara = UNIT_BY_KEY.get("banjara")!;
      fixture.insert("doc", [
        ["BANJARA", "OP A", "A", "Cardiology", "Dr A", "R", "R"],
        ["BANJARA", "OP D", "D", "dental", "Dr D", "R", "R"],
      ]);
      fixture.insert("opvisit", [
        ["COPC", "2026-03-20", "1", "OP A", "CASH PATIENT"],
      ]);
      fixture.insert("opd_captured_ultimate", [
        leadRow(banjara.captured, "A", "1", {
          date: "2026-03-20",
          lost: 1,
          reason: "LAMA",
        }),
      ]);
      const filter = {
        ...base,
        unitKeys: ["banjara", "copc"],
        payor: "CTI" as const,
      };
      const { units } = await createMetricsLoader(fixture.source)(filter);
      expect(units.find((u) => u.key === "banjara")!.facts.lost).toBe(1);
      const drill = createDrillLoader(fixture.source);
      expect(uhids(await drill(filter, "lost", 1, 500, true))).toEqual(["1"]);
      // A user without COPC selects Banjara alone, and the card still pools both.
      expect(
        uhids(
          await drill(
            { ...filter, unitKeys: ["banjara"] },
            "lost",
            1,
            500,
            true,
          ),
        ),
      ).toEqual(["1"]);
    } finally {
      fixture.close();
    }
  });

  it("stays on the live view and skips the visit join on All", async () => {
    const statements: string[] = [];
    const drill = createDrillLoader(async (sql) => {
      statements.push(sql);
      return [];
    });
    await drill(base, "lost", 1, 10, false);
    expect(statements[0]).not.toContain("care.opvisit");
    await drill({ ...base, payor: "CTI" }, "lost", 1, 10, false);
    expect(statements[1]).toContain("care.opvisit");
    expect(statements[1]).toContain("LOWER('HITECH CITY') op");
    for (const sql of statements) {
      expect(sql).toContain("care.opd_captured_ultimate");
      expect(sql).not.toContain("captured_leads_summary");
    }
  });
});

function rules() {
  const context = createContext({ self: {} }) as {
    self: { OCTARules: Record<string, (...args: never[]) => never> };
  };
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-rules.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  return context.self.OCTARules as unknown as {
    evaluate: (
      data: unknown,
      cfg?: unknown,
    ) => {
      metrics: Record<string, number>;
      states: Record<string, { band: string; data: string }>;
    };
    evaluateGroup: (
      units: unknown,
      cfg?: unknown,
    ) => { aggregates: Record<string, number> };
  };
}

describe("rule inputs follow the page filter except compliance", () => {
  const facts = async (filter: DataFilter, unitKeys = filter.unitKeys) => {
    const result = await createMetricsLoader(async () => [
      {
        billed: 1000,
        conversion_billed: 1000,
        headline_billed: 800,
        captured: 900,
        lead_captured: 400,
        advised: 100,
        admitted: 50,
        his_adm: 160,
        headline_label_mapped: 20,
        headline_label_excluded: 5,
        headline_label_variant: 0,
      },
    ])({ ...filter, unitKeys });
    return buildPayload(
      result,
      { ...filter, unitKeys },
      { unitKeys, role: "admin" } as never,
      "MoM",
      TODAY,
    );
  };
  const engineData = {
    complianceSeries: [],
    complianceLabels: [],
    advIPSeries: [],
    challenges: [],
    pockets: [],
    deptConv: [],
    reconCapNotBilled: {},
    reconBilledNotCap: {},
    lost: {},
    slmReport: [],
  };

  it("carries the cards' cohort, now the Compliance billed and captured (K01/K02, every specialty)", async () => {
    const page = await facts(base);
    const input = page.units["Hitech City"]!.ruleInput;
    expect(input).toMatchObject({
      billed: 1000,
      captured: 900,
      pageBilled: 1000,
      pageCaptured: 900,
    });
    expect(input.pageBilled).toBe(page.db.conversion.cards.billed);
    expect(input.pageCaptured).toBe(page.db.conversion.cards.captured);
  });

  it("uses the unfiltered base for a selected doctor, as the cards do", async () => {
    const page = await facts({ ...base, doctor: "A" });
    const input = page.units["Hitech City"]!.ruleInput;
    expect(input).toMatchObject({ pageBilled: 1000, pageCaptured: 900 });
    expect(input.pageBilled).toBe(page.db.conversion.cards.billed);
    expect(input.pageCaptured).toBe(page.db.conversion.cards.captured);
  });

  it("feeds advisory and OP to IP from the page cohort, the same billed and captured as compliance", async () => {
    const input = (await facts(base)).units["Hitech City"]!.ruleInput;
    const { metrics } = rules().evaluate(
      { ...engineData, ...input },
      { ADVISED_NORM_LOW: 0.5, ADVISED_NORM_HIGH: 0.75 },
    );
    expect(metrics.compliancePct).toBeCloseTo(0.9);
    // 100 advised of 900 captured; 160 HIS admissions of 1000 billed.
    expect(metrics.advisedPct).toBeCloseTo(100 / 900);
    expect(metrics.opipPct).toBeCloseTo(0.16);
    expect(metrics.expectedAdvLo).toBe(450);
    expect(metrics.expectedAdvHi).toBe(675);
  });

  it("pools the same cohort at group level", async () => {
    const data = (billed: number, captured: number) => ({
      ...engineData,
      billed: 1000,
      captured: 900,
      pageBilled: billed,
      pageCaptured: captured,
      advisedN: 100,
      hisAdmits: 160,
    });
    const { aggregates } = rules().evaluateGroup([
      { name: "A", data: data(800, 400) },
      { name: "B", data: data(800, 400) },
    ]);
    expect(aggregates.compliancePct).toBeCloseTo(0.9);
    expect(aggregates.advisedPct).toBeCloseTo(0.25);
    expect(aggregates.opipPct).toBeCloseTo(0.2);
  });

  it("keeps an unavailable page count unavailable rather than falling back", () => {
    const approved = {
      approvedOnly: true,
      ADVISED_NORM_LOW: 0.3,
      ADVISED_NORM_HIGH: 0.4,
      OPIP_BAND_LOW: 0.1,
      OPIP_BAND_HIGH: 0.2,
    };
    const { states } = rules().evaluate(
      {
        ...engineData,
        billed: 1000,
        captured: 900,
        pageBilled: null,
        pageCaptured: null,
        advisedN: 100,
        hisAdmits: 160,
      },
      approved,
    );
    expect(states.advisory!.data).toBe("MISSING");
    expect(states.opipBand!.data).toBe("MISSING");
  });
});

describe("exports honor the on-screen filters", () => {
  let fixture: ReturnType<typeof metricFixture>;
  const principal: OctaPrincipal = {
    userId: "fixture",
    displayName: "Fixture",
    roleId: "viewer",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [],
      admin: false,
      patientDetail: true,
      phiExport: true,
    },
  };
  const send = (body: Record<string, unknown>) => {
    const app = express();
    mountOctaExport(app, {
      session: async () => ({ principal }),
      protectedMutation: () => true,
      guarded: (h) => h,
    } as never);
    return request(app)
      .post("/api/octa/actions/export")
      .send({
        format: "csv",
        unitKey: "hitech",
        from: base.from,
        to: base.to,
        base: "advised",
        patientDetail: true,
        ...body,
      });
  };
  const lead = (
    uhid: string,
    over: Parameters<typeof leadRow>[3],
    challenge?: string,
  ) => {
    const row = leadRow("hitech", "A", uhid, over);
    // name, then challenge, follow admission_payor in the fixture's column order.
    row.push(null, challenge ?? null);
    return row;
  };
  beforeEach(() => {
    f.role = "unit-head";
    f.audit.mockReset().mockResolvedValue(undefined);
    fixture = metricFixture(TODAY);
    fixture.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "R", "R"],
    ]);
    fixture.insert("opd_captured_ultimate", [
      lead("open-cost", { date: "2026-03-20", payor: "INSURANCE" }, "Cost"),
      lead(
        "open-other",
        { date: "2026-03-20", payor: "International Cash" },
        "Family",
      ),
      lead("open-blank", { date: "2026-03-20" }),
      lead("old-cost", { date: "2025-11-01" }, "Cost"),
      lead("old-other", { date: "2025-11-01" }, "Family"),
      lead("lost-moved", {
        date: "2026-03-20",
        lost: 1,
        reason: "Chose another hospital - nearer",
      }),
      lead("lost-other", { date: "2026-03-20", lost: 1, reason: "LAMA" }),
    ]);
    f.source.mockReset().mockImplementation(fixture.source);
  });
  afterEach(() => fixture.close());
  const listed = (text: string) =>
    ["open-cost", "open-other", "open-blank", "old-cost", "old-other"]
      .concat("lost-moved", "lost-other")
      .filter((uhid) => text.includes(`"${uhid}"`));
  const drilled = async (filter: object, kind: string) =>
    uhids(
      await createDrillLoader(fixture.source)(
        { ...base, ...filter },
        kind,
        1,
        500,
        true,
      ),
    );

  it.each([
    ["pipeline", { challenge: "Cost" }, ["open-cost"]],
    ["pipeline", { challenge: "(blank)" }, ["open-blank"]],
    ["olderOpen", { challenge: "Family" }, ["old-other"]],
    ["lost", { reasonGroup: "Move to Another Hospital" }, ["lost-moved"]],
    ["pipeline", { payor: "CTI" }, ["open-cost"]],
    ["pipeline", { payor: "Non-CTI" }, ["open-blank", "open-other"]],
    ["pipeline", { payor: "Non-CTI", challenge: "Family" }, ["open-other"]],
  ] as const)("%s %j matches the list", async (kind, filter, want) => {
    const r = await send({ kind, ...filter }).expect(200);
    expect(listed(r.text).sort()).toEqual(want);
    expect(r.headers["x-export-row-count"]).toBe(String(want.length));
    expect(await drilled(filter, kind)).toEqual(want);
  });

  describe("lost-reason chart segments", () => {
    const REASONS: [string | null, string][] = [
      ["Expiration of 60 days", "aged-60"],
      ["Expiration of 90 days", "aged-90"],
      ["Chose another hospital - nearer", "moved-chose"],
      ["Move to Another Hospital", "moved-raw"],
      ["LAMA", "lama"],
      [" LAMA ", "lama-spaced"],
      ["Not Responding Anymore", "silent"],
      [null, "blank-null"],
      ["", "blank-empty"],
      ["   ", "blank-spaces"],
    ];
    // Lost holds every specialty (KPI sheet K12), so each segment also has its dental twin.
    const withDental = (ids: string[]) =>
      [...ids, ...ids.map((id) => "dental-" + id)].sort();
    const WANT = {
      "Aged out": withDental(["aged-60", "aged-90"]),
      "Move to Another Hospital": withDental(["moved-chose", "moved-raw"]),
      LAMA: withDental(["lama", "lama-spaced"]),
      "Not Responding Anymore": withDental(["silent"]),
      "(blank)": withDental(["blank-empty", "blank-null", "blank-spaces"]),
    };
    beforeEach(() => {
      fixture.db.exec("DELETE FROM care.opd_captured_ultimate");
      fixture.insert("doc", [
        ["HITECH", "OP D", "D", "dental", "Dr D", "R", "R"],
      ]);
      for (const [reason, uhid] of REASONS) {
        const row = (id: string, doctor: string, payor?: string) =>
          leadRow("hitech", doctor, id, {
            date: "2026-03-20",
            lost: 1,
            reason,
            ...(payor ? { payor } : {}),
          });
        fixture.insert("opd_captured_ultimate", [
          row(uhid, "A", uhid === "lama" ? "INSURANCE" : undefined),
          // Every specialty is on the chart now, so these reach the list too.
          row("dental-" + uhid, "D"),
        ]);
      }
      // Excluded from Lost altogether.
      fixture.insert("opd_captured_ultimate", [
        leadRow("hitech", "A", "duplicate", {
          date: "2026-03-20",
          lost: 1,
          reason: "Duplicate lead",
        }),
      ]);
    });
    const chart = async (filter: Partial<DataFilter> = {}) => {
      const scoped = { ...base, ...filter };
      const result = await createMetricsLoader(fixture.source)(scoped);
      const page = buildPayload(
        result,
        scoped,
        { unitKeys: ["hitech"], role: "admin" } as never,
        "MoM",
        TODAY,
      );
      return page.db.conversion.leadLost as {
        vol: number;
        reasons: [string, number][];
      };
    };

    it("drills and exports every segment the chart renders, to its value", async () => {
      const { vol, reasons } = await chart();
      expect(Object.fromEntries(reasons)).toEqual(
        Object.fromEntries(
          Object.entries(WANT).map(([label, ids]) => [label, ids.length]),
        ),
      );
      expect(reasons.reduce((n, [, count]) => n + count, 0)).toBe(vol);
      for (const [label, count] of reasons) {
        const want = WANT[label as keyof typeof WANT];
        const filter = { reasonGroup: label };
        expect(await drilled(filter, "lost")).toEqual(want);
        for (const format of ["csv", "xlsx"]) {
          const r = await send({ format, kind: "lost", ...filter })
            .buffer(true)
            .parse((res, done) => {
              const chunks: Buffer[] = [];
              res.on("data", (chunk: Buffer) => chunks.push(chunk));
              res.on("end", () => done(null, Buffer.concat(chunks)));
            })
            .expect(200);
          expect(r.headers["x-export-row-count"]).toBe(String(count));
        }
      }
    });

    it("still agrees with a payor selected", async () => {
      for (const payor of ["CTI", "Non-CTI"] as const) {
        const { reasons } = await chart({ payor });
        for (const [label, count] of reasons)
          expect(
            await drilled({ payor, reasonGroup: label }, "lost"),
            label,
          ).toHaveLength(count);
      }
      expect((await chart({ payor: "CTI" })).reasons).toEqual([["LAMA", 1]]);
    });

    it("gives a label no lead has no rows, never the broader list", async () => {
      expect(await drilled({ reasonGroup: "Never recorded" }, "lost")).toEqual(
        [],
      );
      const r = await send({
        kind: "lost",
        reasonGroup: "Never recorded",
      }).expect(200);
      expect(r.headers["x-export-row-count"]).toBe("0");
    });

    it("binds the label, so it can't reach the SQL text", async () => {
      const hostile = "x'; DROP TABLE care.doc; --";
      expect(await drilled({ reasonGroup: hostile }, "lost")).toEqual([]);
      const { sql, params } = fixture.statements.at(-1)!;
      expect(sql).not.toContain(hostile);
      expect(params).toContain(hostile);
    });
  });

  it("writes the same narrowed rows to Excel", async () => {
    const r = await send({
      format: "xlsx",
      kind: "pipeline",
      challenge: "Cost",
    })
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(r.headers["x-export-row-count"]).toBe("1");
  });

  it.each([
    ["challenge", "Cost", ["lost", "recon", "conversion", "flash", "custom"]],
    [
      "reasonGroup",
      "Move to Another Hospital",
      ["pipeline", "olderOpen", "conversion", "custom"],
    ],
    ["procedure", "Angioplasty", ["pipeline", "lost", "opportunity", "custom"]],
  ])("refuses %s where the rows can't honor it", async (key, value, kinds) => {
    for (const kind of kinds)
      await send({ format: "xlsx", kind, [key]: value }).expect(400);
    expect(f.source).not.toHaveBeenCalled();
  });

  it("rejects malformed narrowing values", async () => {
    for (const body of [
      { kind: "pipeline", challenge: "" },
      { kind: "pipeline", challenge: "x\n" },
      { kind: "pipeline", challenge: "x".repeat(201) },
      { kind: "lost", reasonGroup: "" },
      { kind: "lost", reasonGroup: "x\n" },
    ])
      await send(body).expect(400);
    expect(f.source).not.toHaveBeenCalled();
  });

  it("keeps a procedure export unavailable, reading nothing, until OPP has a source", async () => {
    const r = await send({
      format: "xlsx",
      kind: "opp",
      procedure: "Angioplasty",
    }).expect(503);
    expect(r.body).toMatchObject({
      error: "source_unavailable",
      reason: expect.stringContaining("OPP"),
    });
    expect(r.headers["content-disposition"]).toBeUndefined();
    expect(f.source).not.toHaveBeenCalled();
  });

  it("still denies doctors, whatever the filter", async () => {
    f.role = "doctor";
    const r = await send({ kind: "pipeline", challenge: "Cost" }).expect(403);
    expect(r.body.error).toBe("export_scope_denied");
    expect(f.source).not.toHaveBeenCalled();
  });

  it("audits that a filter applied without its free text", async () => {
    await send({ kind: "pipeline", challenge: "Private text" }).expect(200);
    await send({ kind: "lost", reasonGroup: "Private reason" }).expect(200);
    const details = f.audit.mock.calls.map(([event]) => event.detail);
    expect(details.some((d) => d.challengeScoped === true)).toBe(true);
    expect(details.some((d) => d.reasonGroupScoped === true)).toBe(true);
    expect(JSON.stringify(details)).not.toMatch(/Private (text|reason)/);
  });

  it("lists every applied filter in the file header", () => {
    const [, , , filters] = exportMeta({
      title: "Lost leads",
      dataset: "pipeline",
      filter: {
        ...base,
        payor: "CTI",
        challenge: "Cost",
        reasonGroup: "Move to Another Hospital",
        procedure: "Angioplasty",
      },
      status: "available",
    });
    expect(filters).toBe(
      "Filters: Payor=CTI; Case mix=All; Base=advised; Challenge=Cost; Lost reason=Move to Another Hospital; Procedure=Angioplasty",
    );
  });
});
