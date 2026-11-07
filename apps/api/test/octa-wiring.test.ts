import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createListSummaryLoader,
} from "../src/octa/data/drill.js";
import { metricsRead, type DataFilter } from "../src/octa/data/engine.js";
import {
  distinctUnitSets,
  WARM_MAX_USER_SETS,
  warmPlan,
} from "../src/octa/data/figure-warm.js";
import {
  LIST_COLUMNS,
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
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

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
afterEach(() => {
  Object.assign(deps, original);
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
    expect((await captured("dr.b sen")).n).toBe(1);
  });
  it("never reads a near match: no doctor is no figures, and says so", async () => {
    for (const name of ["Dr Asha", "Asha Rao", "Dr Asha R", "%Asha%"]) {
      const r = await captured(name);
      expect(r.match).toBe("none");
      expect(r.n ?? 0).toBe(0);
    }
    expect((await captured("Dr Asha Raj")).n).toBe(1);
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
});

describe("page-filter tiles are the server's and reconcile with its rows", () => {
  const f = () => {
    const fx = metricFixture("2026-03-31");
    fx.insert("doc", [
      ["HITECH", "A", "dr.a", "Cardiology", "DR A", "c", "c"],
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
    cardFilter: Record<string, string>,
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
    expect(cards).toMatchObject({
      billed: 2,
      captured: 2,
      rate: 100,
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
  it("Pipeline, by department, age and challenge", async () => {
    const { whole, cards } = await read("pipeline", { doctor: "Dr A" });
    expect(cards.leads).toBe(1);
    const cube = (whole.patch.db as { pipeline: { cube: unknown[][] } })
      .pipeline.cube;
    expect(cards.leads).toBe(
      cube.filter((r) => r[2] === "Dr A").reduce((n, r) => n + Number(r[6]), 0),
    );
    expect((await read("pipeline", { age: "0–14 days" })).cards.leads).toBe(2);
    expect((await read("pipeline", { age: "61–89 days" })).cards.leads).toBe(0);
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

describe("the Compliance split bar's list (P11)", () => {
  it("narrows captured by source, counting EMR as the bar does", async () => {
    const f = metricFixture("2026-04-30");
    f.insert("doc", [["HITECH", "A", "dr.a", "C", "DR A", "c", "c"]]);
    const octa = leadRow(HITECH.captured, "dr.a", "1");
    const emr = leadRow(HITECH.captured, "dr.a", "2");
    emr[2] = null;
    // A doctor care.doc does not know: the bar counts every doctor, so the list must too.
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
    expect((await uhids({})).sort()).toEqual(["1", "2"]);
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
