import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  createDrillLoader,
  createListSummaryLoader,
} from "../src/octa/data/drill.js";
import {
  metricsRead,
  resolveDoctor,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { poolMetrics } from "../src/octa/data/payload.js";
import {
  distinctUnitSets,
  WARM_MAX_USER_SETS,
  warmPlan,
} from "../src/octa/data/figure-warm.js";
import {
  LIST_COLUMNS,
  LIST_LEADS,
  LIST_LEADS_EXISTS_SQL,
  LIST_LEADS_SQL,
  LIST_SOURCE_READY_SQL,
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
  LIVE_LEADS,
  SUMMARY_LEADS,
  withLeadSource,
} from "../src/octa/data/lead-source.js";
import { storable } from "../src/octa/data/figure-cache.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import {
  coveredBilling,
  leadRow,
  metricFixture,
} from "./fixtures/metric-sqlite.js";

const HITECH = UNIT_BY_KEY.get("hitech")!;
const march = (over: Partial<DataFilter> = {}): DataFilter => ({
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
  ...over,
});
const original = { ...deps };
const originalConfig = deps.tables.config;
afterEach(() => {
  Object.assign(deps, original);
  deps.tables.config = originalConfig;
});

describe("lists read the hourly table once it carries their columns", () => {
  const refreshed = "2026-11-07T06:10:00.000Z";
  const catalog = (columns: number) =>
    vi.fn(async (sql: string) => {
      if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === LIST_SOURCE_READY_SQL) return [{ present: columns }];
      if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: refreshed }];
      return [{ rows: sql.includes(SUMMARY_LEADS) ? "summary" : "live" }];
    });
  const read = `SELECT 1 FROM ${LIVE_LEADS} c`;
  it("stays on the live view until every column exists, by the catalog", async () => {
    for (const present of [0, LIST_COLUMNS.length - 1]) {
      const list = withLeadSource(catalog(present), { needsListColumns: true });
      expect((await list.query(read, []))[0]!.rows).toBe("live");
      expect(list.info.kind).toBe("live");
    }
    const list = withLeadSource(catalog(LIST_COLUMNS.length), {
      needsListColumns: true,
    });
    expect((await list.query(read, []))[0]!.rows).toBe("summary");
    expect(list.info).toMatchObject({
      kind: "summary",
      refreshedAt: refreshed,
    });
  });
  it("a card does not wait for the list's columns", async () => {
    const source = catalog(0);
    const cards = withLeadSource(source);
    expect((await cards.query(read, []))[0]!.rows).toBe("summary");
    expect(source.mock.calls.flat()).not.toContain(LIST_SOURCE_READY_SQL);
  });
  it("falls back to the live view on a read error, and keeps a timeout a timeout", async () => {
    const source = vi.fn(async (sql: string) => {
      if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === LIST_SOURCE_READY_SQL)
        return [{ present: LIST_COLUMNS.length }];
      if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: refreshed }];
      if (sql.includes(SUMMARY_LEADS)) throw new Error("permission denied");
      return [{ rows: "live" }];
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const list = withLeadSource(source, { needsListColumns: true });
    expect((await list.query(read, []))[0]!.rows).toBe("live");
    expect(list.info.kind).toBe("live");
    errors.mockRestore();
    const late = withLeadSource(
      vi.fn(async (sql: string) => {
        if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
        if (sql === LIST_SOURCE_READY_SQL)
          return [{ present: LIST_COLUMNS.length }];
        if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: refreshed }];
        throw Object.assign(new Error("canceled"), { code: "57014" });
      }),
      { needsListColumns: true },
    );
    await expect(late.query(read, [])).rejects.toThrow("canceled");
  });
  it("a list reads its own table first, and only when it holds rows", async () => {
    const withListTable = (listRefreshed: string | null) =>
      vi.fn(async (sql: string) => {
        if (sql === LIST_LEADS_EXISTS_SQL) return [{ present: 1 }];
        if (sql === LIST_LEADS_SQL) return [{ refreshed_at: listRefreshed }];
        if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
        if (sql === LIST_SOURCE_READY_SQL) return [{ present: 0 }];
        if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: refreshed }];
        return [
          {
            rows: sql.includes(LIST_LEADS)
              ? "list"
              : sql.includes(SUMMARY_LEADS)
                ? "summary"
                : "live",
          },
        ];
      });
    const list = withLeadSource(withListTable("2026-11-11T12:00:00Z"), {
      needsListColumns: true,
    });
    expect((await list.query(read, []))[0]!.rows).toBe("list");
    expect(list.info).toMatchObject({
      kind: "summary",
      refreshedAt: "2026-11-11T12:00:00.000Z",
    });
    // Present but empty: as today, live while the cards' summary lacks the list columns.
    const empty = withLeadSource(withListTable(null), {
      needsListColumns: true,
    });
    expect((await empty.query(read, []))[0]!.rows).toBe("live");
    // Cards never look at the list table.
    const source = withListTable("2026-11-11T12:00:00Z");
    const cards = withLeadSource(source);
    expect((await cards.query(read, []))[0]!.rows).toBe("summary");
    expect(source.mock.calls.flat()).not.toContain(LIST_LEADS_EXISTS_SQL);
  });
  it("an unreadable list table leaves lists as they were", async () => {
    const source = vi.fn(async (sql: string) => {
      if (sql === LIST_LEADS_EXISTS_SQL) throw new Error("permission denied");
      if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === LIST_SOURCE_READY_SQL)
        return [{ present: LIST_COLUMNS.length }];
      if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: refreshed }];
      return [{ rows: sql.includes(SUMMARY_LEADS) ? "summary" : "live" }];
    });
    const list = withLeadSource(source, { needsListColumns: true });
    expect((await list.query(read, []))[0]!.rows).toBe("summary");
  });
  it("patient rows are refused by the figure cache whatever else happens", () => {
    expect(storable([{ uhid: "1", doctor: "x" }])).toBe(false);
    expect(storable([{ name: "A", n: 1 }])).toBe(false);
  });
});

describe("a service funnel's last stage reconciles with its list", () => {
  const setup = () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [
      ["HITECH", "Dr A", "dr.a", "Cardiology", "DR A", "c", "c"],
    ]);
    const lead = (uhid: string, date: string, ct: number) => {
      const row = leadRow(HITECH.captured, "dr.a", uhid, { date });
      row[15] = ct;
      return row;
    };
    f.insert("opd_captured_ultimate", [
      lead("1", "2026-03-10", 1), // billed 5 days on
      lead("2", "2026-03-10", 1), // billed 15 days on
      lead("3", "2026-03-10", 1), // never billed
      lead("4", "2026-03-10", 0), // not advised
    ]);
    const bill = (uhid: string, date: string, sub = "CT SCAN") => [
      HITECH.master,
      date,
      "Dr A",
      uhid,
      sub,
      "Radiology",
      null,
      null,
    ];
    f.insert("master", [
      bill("1", "2026-03-15"),
      bill("1", "2026-03-16"), // A second bill must not add a row.
      bill("2", "2026-03-25"),
      bill("4", "2026-03-12"), // Billed but never advised.
    ]);
    return f;
  };
  const withWindow = (ct: number | null) => {
    deps.tables.config = "config";
    deps.db = {
      ...original.db,
      get: async (_t: string, pk: string) =>
        pk === "OCTA#SETTING#serviceWindows" && ct !== null
          ? ({
              pk,
              sk: "CURRENT",
              version: 1,
              value: { hitech: { ct } },
            } as Item)
          : undefined,
    };
  };
  const funnelAndList = async (ct: number | null) => {
    const f = setup();
    withWindow(ct);
    const { savedInputs } = await import("../src/octa/data/saved-inputs.js");
    const inputs = await savedInputs(["hitech"]);
    const section = await createSectionLoader(f.source)("advised", march(), {
      ...(inputs ? { inputs } : {}),
    });
    const funnel = (
      section.patch.advised as {
        detail: Record<string, { funnel: Record<string, number> }>;
      }
    ).detail.ct!.funnel;
    const narrowing = {
      ...march(),
      adviceFlag: "ct",
      converted: "1",
      pageCohort: "all",
    } as const;
    const rows = await createDrillLoader(f.source)(
      narrowing,
      "advised",
      1,
      100,
      true,
    );
    const summary = await createListSummaryLoader(f.source)(
      narrowing,
      "advised",
      true,
    );
    f.close();
    return { funnel, rows, summary };
  };
  it("counts a bill inside the default 7 days, once, and only for advised leads", async () => {
    const { funnel, rows, summary } = await funnelAndList(null);
    expect(funnel).toMatchObject({
      advised: 3,
      fulfilled: 1,
      fulfilledBase: 3,
    });
    expect((rows.rows as { uhid: string }[]).map((r) => r.uhid)).toEqual(["1"]);
    expect(summary.summary!.total).toBe(funnel.fulfilled);
  });
  it("honors a saved service window on the figure and on the list", async () => {
    const { funnel, rows, summary } = await funnelAndList(20);
    expect(funnel.fulfilled).toBe(2);
    expect((rows.rows as { uhid: string }[]).map((r) => r.uhid).sort()).toEqual(
      ["1", "2"],
    );
    expect(summary.summary!.total).toBe(2);
  });
});

describe("a clicked doctor label finds that doctor, exactly", () => {
  const setup = () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [
      // A label that differs from the captured spelling: nearly every doctor on the real table.
      [
        "HITECH",
        "Dr ASHA RAO",
        "dr.asha rao",
        "Cardiology",
        "Dr Asha Rao",
        "c",
        "c",
      ],
      // Two spellings, one label: the page tables count them as one row.
      ["HITECH", "Dr B SEN", "dr.b sen", "Neuro", "Dr B Sen", "n", "n"],
      ["HITECH", "Dr B SEN 2", "dr b.sen", "Neuro", "Dr B Sen", "n", "n"],
      // A near neighbour, who must never answer for her.
      [
        "HITECH",
        "Dr ASHA RAJ",
        "dr.asha raj",
        "Cardiology",
        "Dr Asha Raj",
        "c",
        "c",
      ],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.asha rao", "1"),
      leadRow(HITECH.captured, "dr.asha rao", "2"),
      leadRow(HITECH.captured, "dr.b sen", "3"),
      leadRow(HITECH.captured, "dr b.sen", "4"),
      leadRow(HITECH.captured, "dr.asha raj", "5"),
    ]);
    return f;
  };
  const captured = async (doctor: string) => {
    const f = setup();
    const result = await metricsRead(
      march({ doctor }),
      false,
      "doctor",
      undefined,
    )(f.source);
    f.close();
    return {
      n: result.units.find((u) => u.key === "hitech")!.facts.captured,
      match: result.doctorMatch,
    };
  };
  it("by the page table's label, the captured spelling, or with other case and spacing", async () => {
    expect((await captured("Dr Asha Rao")).n).toBe(2);
    expect((await captured("dr.asha rao")).n).toBe(2);
    expect((await captured("DR  ASHA   RAO")).n).toBe(2);
  });
  it("adds spellings that share a label, as the tables do", async () => {
    expect((await captured("Dr B Sen")).n).toBe(2);
    // However he is named: the table row counts both, so his page does.
    expect((await captured("dr.b sen")).n).toBe(2);
  });
  it("never reads a near match: no doctor is no figures, and says so", async () => {
    for (const name of ["Dr Asha", "Asha Rao", "Dr Asha R", "%Asha%"]) {
      const r = await captured(name);
      expect(r.match).toBe("none");
      expect(r.n ?? 0).toBe(0);
    }
    expect((await captured("Dr Asha Raj")).n).toBe(1);
  });
  it("pools his specialty without him for How You Compare, and hides it alone", async () => {
    const f = setup();
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.asha raj", "6", { converted: 1 }),
    ]);
    const d7 = async (doctor: string) =>
      (
        await metricsRead(
          march({ doctor }),
          false,
          "doctor",
          undefined,
        )(f.source)
      ).units.find((u) => u.key === "hitech")!.metrics.D7;
    // Cardiology: Dr Asha Raj, the one peer, converted 1 of her 2 advised.
    expect(await d7("Dr Asha Rao")).toEqual({ value: 50, status: "available" });
    // Neuro has one doctor (two spellings, one label): spec E hides the comparison.
    expect(await d7("Dr B Sen")).toMatchObject({
      value: null,
      reason: "Fewer than two doctors in specialty cohort",
    });
    f.close();
  });
});

describe("warm list", () => {
  const now = new Date("2026-11-07T10:25:00Z");
  it("adds each distinct unit set a user holds, bounded, most held first", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      i % 2 ? ["hitech", "nampally"] : ["malakpet", "musheerabad"],
    );
    const sets = distinctUnitSets([
      ...many,
      ["indore", "raipur"],
      ["hitech"], // One unit is already warmed on its own.
      ["nampally", "hitech"], // The same set in another order.
    ]);
    expect(sets[0]).toEqual(
      UNIT_BY_KEY.has("hitech") ? ["hitech", "nampally"] : [],
    );
    expect(sets).toHaveLength(3);
    const every = Object.keys(Object.fromEntries(UNIT_BY_KEY));
    const pairs = every.flatMap((a) =>
      every.filter((b) => a < b).map((b) => [a, b]),
    );
    expect(distinctUnitSets(pairs).length).toBe(WARM_MAX_USER_SETS);
  });
  it("brings COPC with Banjara, as a request does", () => {
    expect(distinctUnitSets([["banjara", "hitech"]])[0]).toEqual(
      expect.arrayContaining(["banjara", "copc", "hitech"]),
    );
  });
  it("keeps the whole-unit current month first, so user sets can't crowd it out", () => {
    const plain = warmPlan(now);
    const withSets = warmPlan(now, [["hitech", "nampally"]]);
    const currentMonth = plain.findIndex((t) =>
      t.name.startsWith("banjara-own 2026-11-01"),
    );
    expect(withSets.slice(0, currentMonth + 1)).toEqual(
      plain.slice(0, currentMonth + 1),
    );
    expect(withSets.length).toBeGreaterThan(plain.length);
  });
  it("warms each SLM's own pages for this month, right after the whole units", () => {
    const plain = warmPlan(now);
    const plan = warmPlan(
      now,
      [],
      [{ slmName: "Shaik Alnabi", unitKeys: ["hitech"] }],
    );
    const own = plan.filter((t) => t.filter.slmScope === "Shaik Alnabi");
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((t) => t.filter.unitKeys.join() === "hitech")).toBe(true);
    expect(own.every((t) => t.filter.from === "2026-11-01")).toBe(true);
    expect(own.filter((t) => t.section).map((t) => t.section)).toEqual([
      "slm",
      "pipeline",
      "advised",
    ]);
    // Whole units first, untouched; the SLM's tasks follow them, before last month.
    const firstOwn = plan.indexOf(own[0]!);
    expect(plan.slice(0, firstOwn)).toEqual(plain.slice(0, firstOwn));
    expect(plan.length).toBe(plain.length + own.length);
  });
});

describe("page-filter tiles are the server's and reconcile with its rows", () => {
  const f = () => {
    const fx = metricFixture("2026-03-31");
    fx.insert("doc", [
      // octa_dep as the captures write their department, so a bill can meet its capture.
      ["HITECH", "A", "dr.a", "Cardiology", "DR A", "Raw dr.a", "c"],
      ["HITECH", "B", "dr.b", "Neurology", "DR B", "n", "n"],
    ]);
    fx.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.a", "1", { date: "2026-03-10" }),
      leadRow(HITECH.captured, "dr.a", "2", {
        date: "2026-03-20",
        converted: 1,
      }),
      leadRow(HITECH.captured, "dr.b", "3", { date: "2026-03-05" }),
      leadRow(HITECH.captured, "dr.b", "4", {
        date: "2026-03-06",
        lost: 1,
        reason: "Chose another hospital",
      }),
    ]);
    fx.insert("opvisit", [
      [HITECH.opvisit, "2026-03-10", "1", "A", "CASH PATIENT"],
      [HITECH.opvisit, "2026-03-11", "2", "A", "CASH PATIENT"],
      [HITECH.opvisit, "2026-03-05", "3", "B", "CASH PATIENT"],
    ]);
    return fx;
  };
  const read = async (
    section: "compliance" | "conversion" | "pipeline" | "slm",
    cardFilter: Record<string, string | string[]>,
  ) => {
    const fx = f();
    const load = createSectionLoader(fx.source);
    const whole = await load(section, march());
    const narrowed = await load(section, march(), { cardFilter });
    fx.close();
    return { whole, cards: narrowed.cards! };
  };
  it("Compliance", async () => {
    const { cards } = await read("compliance", { department: "Cardiology" });
    // Owner decision 2026-12-01: rate = matched ÷ billed. Bill 1 (10 March) meets dr.a's capture of
    // UHID 1 that day; bill 2 (11 March) has only the capture of UHID 2 dated 20 March, another
    // date, so 1 of 2 bills: 50%, though captured also reads 2.
    expect(cards).toMatchObject({
      billed: 2,
      captured: 2,
      matched: 1,
      rate: 50,
      emr: 0,
      octa: 2,
    });
  });
  it("Conversion, with its pipeline from the same rows", async () => {
    const { whole, cards } = await read("conversion", {
      department: "Neurology",
    });
    expect(cards).toMatchObject({
      billed: 1,
      captured: 2,
      advised: 2,
      admitted: 0,
      lost: 1,
      lostPct: 50,
      pipeline: 1,
    });
    const rows = (
      whole.patch.db as {
        conversion: { deptDoctors: Record<string, unknown[][]> };
      }
    ).conversion.deptDoctors.Neurology!;
    expect(cards.captured).toBe(rows.reduce((n, r) => n + Number(r[4]), 0));
    expect(cards.lost).toBe(rows.reduce((n, r) => n + Number(r[10]), 0));
  });
  it("Conversion, by several departments at once (a saved view)", async () => {
    const one = await read("conversion", { departments: ["Neurology"] });
    const single = await read("conversion", { department: "Neurology" });
    expect(one.cards).toEqual(single.cards);
    const cardiology = (await read("conversion", { department: "Cardiology" }))
      .cards;
    const both = (
      await read("conversion", { departments: ["Cardiology", "Neurology"] })
    ).cards;
    for (const key of ["captured", "advised", "admitted", "lost"] as const)
      expect(both[key]).toBe(
        Number(cardiology[key]) + Number(single.cards[key]),
      );
    expect(
      (await read("conversion", { departments: ["No such department"] })).cards
        .advised,
    ).toBe(0);
  });
  it("Pipeline, by department, age and challenge", async () => {
    const { whole, cards } = await read("pipeline", { doctor: "Dr A" });
    expect(cards.leads).toBe(1);
    const cube = (whole.patch.db as { pipeline: { cube: unknown[][] } })
      .pipeline.cube;
    expect(cards.leads).toBe(
      cube.filter((r) => r[2] === "Dr A").reduce((n, r) => n + Number(r[5]), 0),
    );
    // Both open leads are 21 and 26 days old on 31 March.
    expect((await read("pipeline", { age: "15–30 days" })).cards.leads).toBe(2);
    expect((await read("pipeline", { age: "8–14 days" })).cards.leads).toBe(0);
    expect((await read("pipeline", { age: "0–7 days" })).cards.leads).toBe(0);
    expect((await read("pipeline", { age: "31–60 days" })).cards.leads).toBe(0);
    expect((await read("pipeline", { challenge: "(blank)" })).cards.leads).toBe(
      2,
    );
  });
  it("SLM, with Pipeline % as on today over advised", async () => {
    const { whole, cards } = await read("slm", { department: "Neurology" });
    expect(cards).toMatchObject({
      captured: 2,
      advised: 2,
      lost: 1,
      pipe: 1,
      pipePct: 50,
    });
    const detail = (
      whole.patch.db as { slm: { reportDetail: unknown[][] } }
    ).slm.reportDetail.filter((r) => r[1] === "Neurology");
    expect(cards.pipe).toBe(detail.reduce((n, r) => n + Number(r[7]), 0));
  });
});

describe("an SLM's own leads (slmScope)", () => {
  const fixture = () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [["HITECH", "A", "dr.a", "C", "DR A", "c", "c"]]);
    const mine = (uhid: string) => {
      const row = leadRow(HITECH.captured, "dr.a", uhid);
      row[12] = "Asha Rao";
      return row;
    };
    const theirs = leadRow(HITECH.captured, "dr.a", "9");
    theirs[12] = "Ravi Kumar";
    f.insert("opd_captured_ultimate", [mine("1"), mine("2"), theirs]);
    return f;
  };
  it("counts, tables and lists hold only the SLM's leads, whatever the name's case", async () => {
    const f = fixture();
    const all = await metricsRead(march(), false, "core", undefined)(f.source);
    const own = await metricsRead(
      march({ slmScope: "asha rao" }),
      false,
      "core",
      undefined,
    )(f.source);
    expect(all.units[0]!.facts.captured).toBe(3);
    expect(own.units[0]!.facts.captured).toBe(2);
    const slm = await createSectionLoader(f.source)(
      "slm",
      march({ slmScope: "Asha Rao" }),
    );
    const report = (slm.patch.db as { slm: { report: unknown[][] } }).slm
      .report;
    expect(report.map((r) => String(r[0]).toLowerCase())).toEqual(["asha rao"]);
    const list = await createDrillLoader(f.source)(
      { ...march(), slmScope: "ASHA RAO" } as never,
      "captured",
      1,
      10,
      true,
    );
    expect(list.rows.map((r) => (r as { uhid: string }).uhid).sort()).toEqual([
      "1",
      "2",
    ]);
    f.close();
  });
});

describe("the Compliance split bar's list (P11)", () => {
  it("narrows captured by source, counting EMR as the bar does", async () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [["HITECH", "A", "dr.a", "C", "DR A", "c", "c"]]);
    const octa = leadRow(HITECH.captured, "dr.a", "1");
    const emr = leadRow(HITECH.captured, "dr.a", "2");
    emr[2] = null;
    // A doctor care.doc does not know is counted on the unmapped row (owner decision), in the bar
    // and in its list alike.
    const stranger = leadRow(HITECH.captured, "dr.unknown", "3");
    f.insert("opd_captured_ultimate", [octa, emr, stranger]);
    const uhids = async (over: Record<string, string>) =>
      (
        await createDrillLoader(f.source)(
          { ...march(), ...over } as never,
          "captured",
          1,
          10,
          true,
        )
      ).rows.map((r) => (r as { uhid: string }).uhid);
    expect(await uhids({ capturedSource: "EMR", pageCohort: "all" })).toEqual([
      "2",
    ]);
    expect(
      (await uhids({ capturedSource: "OCTA", pageCohort: "all" })).sort(),
    ).toEqual(["1", "3"]);
    expect((await uhids({})).sort()).toEqual(["1", "2", "3"]);
    await expect(
      createDrillLoader(f.source)(
        { ...march(), capturedSource: "EMR" } as never,
        "lost",
        1,
        10,
        true,
      ),
    ).rejects.toThrow(/Invalid/);
    f.close();
  });
});

describe("a list's Value tile prices as its card does", () => {
  it("a saved ARPD replaces care.arpd on the Pipeline list", async () => {
    const f = metricFixture("2026-03-31");
    f.insert("doc", [["HITECH", "A", "dr.a", "Cardiology", "DR A", "c", "c"]]);
    f.insert("arpd", [[HITECH.arpd, "cardiology", 100000]]);
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.a", "1", { date: "2026-03-10" }),
    ]);
    const tile = async () =>
      (await createListSummaryLoader(f.source)(march(), "pipeline", true))
        .summary!.valueL;
    deps.tables.config = "";
    expect(await tile()).toBe(1);
    deps.tables.config = "config";
    deps.db = {
      ...original.db,
      get: async (_t: string, pk: string) =>
        pk === "OCTA#SETTING#arpd"
          ? ({
              pk,
              sk: "CURRENT",
              version: 1,
              value: { hitech: { Cardiology: 300000 } },
            } as Item)
          : undefined,
    };
    expect(await tile()).toBe(3);
    f.close();
  });
});

describe("every statement sends only the parameters it references", () => {
  const doctors = () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [
      ["HITECH", "Dr ASHA", "dr.asha", "Cardiology", "Dr Asha", "c", "c"],
      ["HITECH", "Dr ASHA 2", "dr asha", "Cardiology", "Dr Asha", "c", "c"],
    ]);
    return f;
  };
  it("the fixture itself refuses a parameter a statement doesn't reference, as Redshift does", async () => {
    const f = doctors();
    await expect(f.source("SELECT $1::varchar a", ["x", "y"])).rejects.toThrow(
      /bind message/,
    );
    await expect(f.source("SELECT $2::varchar a", ["x"])).rejects.toThrow(
      /bind message/,
    );
    f.close();
  });
  const failures = async (
    filter: Partial<DataFilter>,
    part: Parameters<typeof metricsRead>[2],
    periods: Parameters<typeof metricsRead>[1] = false,
  ) => {
    const f = doctors();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await metricsRead(
      march(filter),
      periods,
      part,
      undefined,
    )(f.source);
    const logged = errors.mock.calls.flat().map(String);
    errors.mockRestore();
    f.close();
    return { failed: r.failed ?? [], logged };
  };
  it.each(["op", "advised"] as const)(
    "a doctor resolved by label, on the %s base, on every read",
    async (base) => {
      for (const payor of ["All", "CTI"] as const)
        for (const [part, periods] of [
          ["doctor", false],
          ["service", false],
          ["leads", "history"],
          ["headline", "history"],
          ["service", "history"],
          ["mom", true],
          ["core", false],
        ] as const) {
          const r = await failures(
            { base, payor, doctor: "Dr Asha" },
            part,
            periods,
          );
          expect([
            base,
            payor,
            part,
            r.logged.filter((l) => /bind message/.test(l)),
          ]).toEqual([base, payor, part, []]);
        }
    },
  );
  it("OP base: a service read for a label-resolved doctor reads and counts his bills", async () => {
    const f = doctors();
    f.insert("opvisit", [
      [HITECH.opvisit, "2026-03-10", "1", "Dr ASHA", "CASH PATIENT"],
    ]);
    f.insert("master", [
      [
        HITECH.master,
        "2026-03-11",
        "Dr ASHA",
        "1",
        "CT SCAN",
        "Radiology",
        null,
        null,
      ],
    ]);
    const r = await metricsRead(
      march({ base: "op", doctor: "Dr Asha" }),
      false,
      "service",
      undefined,
    )(coveredBilling(f.source));
    f.close();
    expect(r.failed ?? []).toEqual([]);
    expect(r.units[0]!.metrics.D10!.value).toBe(100);
  });
});

describe("a doctor's patient lists use the same keys as his figures", () => {
  const setup = () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [
      ["HITECH", "Dr B SEN", "dr.b sen", "Neuro", "Dr B Sen", "n", "n"],
      ["HITECH", "Dr B SEN 2", "dr b.sen", "Neuro", "Dr B Sen", "n", "n"],
      ["HITECH", "Dr C", "dr.c", "Neuro", "Dr C", "n", "n"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.b sen", "1"),
      leadRow(HITECH.captured, "dr b.sen", "2"),
      leadRow(HITECH.captured, "dr.c", "3"),
    ]);
    return f;
  };
  const uhids = async (name: string) => {
    const f = setup();
    const { filter } = await resolveDoctor(f.source, march({ doctor: name }));
    const r = await createDrillLoader(f.source)(
      filter,
      "captured",
      1,
      10,
      true,
    );
    const s = await createListSummaryLoader(f.source)(filter, "captured", true);
    f.close();
    expect(s.summary!.total).toBe(r.rows.length);
    return r.rows.map((row) => (row as { uhid: string }).uhid).sort();
  };
  it("by label or by either spelling, the list is the table row's", async () => {
    expect(await uhids("Dr B Sen")).toEqual(["1", "2"]);
    expect(await uhids("dr.b sen")).toEqual(["1", "2"]);
    expect(await uhids("dr b.sen")).toEqual(["1", "2"]);
    expect(await uhids("Dr C")).toEqual(["3"]);
  });
  it("hands back the label, and a near match reads nobody", async () => {
    const f = setup();
    expect(
      (await resolveDoctor(f.source, march({ doctor: "dr.b sen" }))).labels,
    ).toEqual({ hitech: "Dr B Sen" });
    const none = await resolveDoctor(f.source, march({ doctor: "Dr B" }));
    expect(none.matched).toBe(false);
    f.close();
    expect(await uhids("Dr B")).toEqual([]);
  });
});

/**
 * Every unit now has a billing feed (Raipur's reached care.master on 2026-10-01), so the no-feed
 * cases take Raipur's away for their run: the behaviour stays covered for any unit without one.
 */
const withoutRaipurFeed = () => {
  const raipur = UNIT_BY_KEY.get("raipur")!;
  const master = raipur.master;
  raipur.master = null;
  return () => {
    raipur.master = master;
  };
};

describe("owner decision: pooled PET, CT, MRI and Lab leave out a unit with no billing feed", () => {
  let restore = () => {};
  beforeAll(() => {
    restore = withoutRaipurFeed();
  });
  afterAll(() => restore());
  const unit = (key: string, over: Partial<Record<string, unknown>> = {}) => ({
    key,
    label: UNIT_BY_KEY.get(key)!.label,
    facts: { labNumerator: 2, labDenominator: 4, labPct: 50 },
    metrics: {
      U16: { value: 50, status: "available", numerator: 2, denominator: 4 },
    },
    ...over,
  });
  const noFeed = () =>
    unit("raipur", {
      facts: { labNumerator: null, labDenominator: null, labPct: null },
      metrics: {
        U16: {
          value: null,
          status: "no-source",
          reason: "No billing source for this unit",
        },
      },
    });
  const raipurLabel = UNIT_BY_KEY.get("raipur")!.label;
  it("excludes the no-feed unit and names it, from the data", () => {
    expect(UNIT_BY_KEY.get("raipur")!.master).toBeFalsy();
    const p = poolMetrics([
      unit("hitech"),
      unit("nampally"),
      noFeed(),
    ] as never);
    expect(p.metrics.U16).toMatchObject({
      value: 50,
      numerator: 4,
      denominator: 8,
      excludes: [raipurLabel],
    });
    expect(p.metrics.U16!.note).toContain(raipurLabel);
    expect(p.facts.labPct).toBe(50);
    expect(p.labExcludes).toEqual([raipurLabel]);
  });
  it("a unit with a feed whose read failed gives Not available, never a smaller total", () => {
    const failed = unit("nampally", {
      facts: { labNumerator: null, labDenominator: null, labPct: null },
      metrics: {
        U16: {
          value: null,
          status: "unavailable",
          reason: "Service aggregate query failed",
        },
      },
    });
    const p = poolMetrics([unit("hitech"), failed, noFeed()] as never);
    expect(p.metrics.U16!.value).toBeNull();
    expect(p.metrics.U16!.excludes).toBeUndefined();
    expect(p.facts.labPct).toBeNull();
  });
  it("a unit with a defined feed but no bills for the dates gives Not available, not a smaller total", () => {
    expect(UNIT_BY_KEY.get("nampally")!.master).toBeTruthy();
    const gap = unit("nampally", {
      facts: { labNumerator: null, labDenominator: null, labPct: null },
      metrics: {
        U16: {
          value: null,
          status: "no-source",
          reason: "No billing feed rows in selected period",
        },
      },
    });
    const p = poolMetrics([unit("hitech"), gap, noFeed()] as never);
    expect(p.metrics.U16!.value).toBeNull();
    expect(p.metrics.U16!.excludes).toBeUndefined();
    expect(p.facts.labPct).toBeNull();
  });
  it("all units present carries no mark; only a no-feed selection stays no total", () => {
    const p = poolMetrics([unit("hitech"), unit("nampally")] as never);
    expect(p.metrics.U16!.excludes).toBeUndefined();
    expect(p.metrics.U16!.note).toBeUndefined();
    expect(p.labExcludes).toBeUndefined();
    const lone = poolMetrics([noFeed()] as never);
    expect(lone.metrics.U16!.value).toBeNull();
  });
  it("Pharmacy stays all-or-nothing, as the decision names four services", () => {
    const row = (key: string, value: number | null, status: string) =>
      unit(key, {
        metrics: {
          U14: {
            value,
            status,
            ...(value === null ? {} : { numerator: 1, denominator: 2 }),
          },
        },
      });
    const p = poolMetrics([
      row("hitech", 50, "available"),
      row("raipur", null, "no-source"),
    ] as never);
    expect(p.metrics.U14!.value).toBeNull();
  });
});

describe("review findings on the section reads", () => {
  it("a unit with no billing feed alone: the funnel's last stage is no source, with no statement and no failed read", async () => {
    const restore = withoutRaipurFeed();
    onTestFinished(restore);
    const f = metricFixture("2026-04-30");
    const raipur = UNIT_BY_KEY.get("raipur")!;
    f.insert("doc", [[raipur.doc, "A", "dr.a", "C", "DR A", "c", "c"]]);
    const row = leadRow(raipur.captured, "dr.a", "1");
    row[15] = 1;
    f.insert("opd_captured_ultimate", [row]);
    const section = await createSectionLoader(f.source)(
      "advised",
      march({ unitKeys: ["raipur"] }),
    );
    const funnel = (
      section.patch.advised as {
        detail: Record<string, { funnel: Record<string, unknown> }>;
      }
    ).detail.ct!.funnel;
    expect(funnel).toMatchObject({
      advised: 1,
      fulfilled: null,
      fulfilledReason: "No billing source for this unit",
    });
    expect(section.unavailable.advisedDetail).toBeUndefined();
    expect(f.statements.some((s) => s.sql.includes("JOIN () bu"))).toBe(false);
    const filter = {
      ...march({ unitKeys: ["raipur"] }),
      adviceFlag: "ct",
      converted: "1",
      pageCohort: "all",
    } as never;
    const list = await createDrillLoader(f.source)(
      filter,
      "advised",
      1,
      10,
      true,
    );
    expect(list).toMatchObject({
      status: "unavailable",
      reason: "No billing source for this unit",
    });
    f.close();
  });
  it("Hitech and a unit with no billing feed: the base counts only the units that can show a bill", async () => {
    const restore = withoutRaipurFeed();
    onTestFinished(restore);
    const f = metricFixture("2026-04-30");
    const raipur = UNIT_BY_KEY.get("raipur")!;
    f.insert("doc", [
      ["HITECH", "A", "dr.a", "C", "DR A", "c", "c"],
      [raipur.doc, "A", "dr.r", "C", "DR R", "c", "c"],
    ]);
    const a = leadRow(HITECH.captured, "dr.a", "1");
    a[15] = 1;
    const b = leadRow(raipur.captured, "dr.r", "2");
    b[15] = 1;
    f.insert("opd_captured_ultimate", [a, b]);
    f.insert("master", [
      [HITECH.master, "2026-03-11", "A", "1", "CT SCAN", "R", null, null],
    ]);
    const section = await createSectionLoader(f.source)(
      "advised",
      march({ unitKeys: ["hitech", "raipur"] }),
    );
    f.close();
    const funnel = (
      section.patch.advised as {
        detail: Record<string, { funnel: Record<string, unknown> }>;
      }
    ).detail.ct!.funnel;
    expect(funnel).toMatchObject({
      advised: 2,
      fulfilled: 1,
      fulfilledBase: 1,
    });
  });
  it("a Pipeline tile counts every doctor a group holds, a non-admitting one too", async () => {
    // Leads advised after the pipeline's 1 Dec 2026 cut-over (cohort.pipelineLead).
    const f = metricFixture("2026-12-31");
    f.insert("doc", [
      ["HITECH", "A", "dr.on", "Cardiology", "Same Label", "c", "c"],
      // Same label through a second key, in a non-admitting specialty: still counted (2026-12-02).
      ["HITECH", "B", "dr.off", "Dental", "Same Label", "c", "c"],
    ]);
    f.insert("arpd", [
      [HITECH.arpd, "cardiology", 100000],
      [HITECH.arpd, "dental", 900000],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(HITECH.captured, "dr.on", "1", { date: "2026-12-10" }),
      leadRow(HITECH.captured, "dr.off", "2", { date: "2026-12-10" }),
      leadRow(HITECH.captured, "dr.off", "3", { date: "2026-12-11" }),
    ]);
    const list = await createListSummaryLoader(f.source)(
      march(),
      "pipeline",
      true,
    );
    const tile = await createSectionLoader(f.source)("pipeline", march(), {
      cardFilter: { challenge: "(blank)" },
    });
    f.close();
    expect(list.summary!.total).toBe(3);
    expect(tile.cards!.leads).toBe(list.summary!.total);
    expect(tile.cards!.valueL).toBe(1 + 2 * 9);
  });
  it("a coordinator's name is changed only when it is wholly 'dr'", async () => {
    const f = metricFixture("2026-03-31");
    f.insert("doc", [["HITECH", "A", "dr.a", "C", "DR A", "c", "c"]]);
    const who = (name: string | null, uhid: string) => {
      const row = leadRow(HITECH.captured, "dr.a", uhid);
      row[2] = name;
      return row;
    };
    f.insert("opd_captured_ultimate", [
      who("chandrakala", "1"),
      who("dr", "2"),
      who(null, "3"),
      who("sandra", "4"),
    ]);
    const r = await createSectionLoader(f.source)("compliance", march());
    f.close();
    const names = (
      r.patch.db as { compliance: { coordinators: unknown[][] } }
    ).compliance.coordinators.map((c) => c[0]);
    expect(names.sort()).toEqual(["Chandrakala", "Emr", "Sadhwini", "Sandra"]);
  });
});
