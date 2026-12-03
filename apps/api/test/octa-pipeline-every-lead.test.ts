import { describe, expect, it } from "vitest";
import {
  createDrillLoader,
  createListSummaryLoader,
} from "../src/octa/data/drill.js";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import {
  createSectionLoader,
  periodPipelineSql,
  pipelineFocusPatch,
  pipelineFocusSql,
} from "../src/octa/data/sections.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

/**
 * Owner decision 2026-12-02: the pipeline is the same number on every page for the same period, and
 * counts every open advised lead (not converted, not lost, under 90 days), whoever the doctor, for
 * leads advised from 1 Dec 2026 (owner decision 2026-12-03: earlier periods keep the Pipeline page
 * doctor rule they were reported under; the last describe block pins that cut-over). Four
 * doctors: one mapped in an admitting department, one with no BI doctor name (department_bi blank),
 * one in a non-admitting department (Dental) and one with no care.doc row at all. Each has a lead
 * advised in the dates and still open, one advised before them and still open, one converted and one
 * lost. Every read must count all four doctors' open leads, and agree.
 */
const HITECH = UNIT_BY_KEY.get("hitech")!;
const filter: DataFilter = {
  from: "2026-12-20",
  to: "2026-12-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const DOCTORS = ["dr.a", "dr.n", "dr.d", "dr.x"];
/** Each doctor's open, older, won and lost leads, on these consult dates. */
type LeadDates = { open: string; older: string; won: string; lost: string };
const DECEMBER: LeadDates = {
  open: "2026-12-25",
  older: "2026-12-05",
  won: "2026-12-26",
  lost: "2026-12-27",
};
function fixture(today = "2026-12-31", dates: LeadDates = DECEMBER) {
  const f = metricFixture(today);
  f.db.function("left", (v: unknown, n: unknown) =>
    v === null ? null : String(v).slice(0, Number(n)),
  );
  f.db.exec(
    "CREATE TABLE care.call_center_data(uhid,doctor,date,disposition,activity_date)",
  );
  // unit, op_doc, octa_doc, bi_doc, department_bi, octa_dep, op_dep; dr.x has no row.
  f.insert("doc", [
    ["HITECH", "A", "dr.a", "Cardiology", "DR A", "c", "c"],
    ["HITECH", "N", "dr.n", "Neurology", null, "n", "n"],
    ["HITECH", "D", "dr.d", "Dental", "DR D", "d", "d"],
  ]);
  f.insert(
    "opd_captured_ultimate",
    DOCTORS.flatMap((doctor) => [
      leadRow(HITECH.captured, doctor, `${doctor}-open`, {
        date: dates.open,
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-older`, {
        date: dates.older,
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-won`, {
        date: dates.won,
        converted: 1,
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-lost`, {
        date: dates.lost,
        lost: 1,
        reason: "LAMA",
      }),
    ]),
  );
  return f;
}
const sumOf = (rows: unknown[][], i: number) =>
  rows.reduce((n, r) => n + Number(r[i] ?? 0), 0);

describe("the pipeline counts every open lead, the same on every page", () => {
  it("Conversion's period pipeline and the Pipeline page's period total agree, every doctor in", async () => {
    const f = fixture();
    try {
      const { facts } = (await createMetricsLoader(f.source)(filter)).units[0]!;
      // 4 doctors × (open, won, lost) advised in the dates; 4 × (open, older) open today.
      expect(facts).toMatchObject({ advised: 12, admitted: 4, lost: 4 });
      const advisedLeft =
        Number(facts.advised) - Number(facts.admitted) - Number(facts.lost);
      expect(advisedLeft).toBe(4);

      const period = periodPipelineSql(filter);
      const conversionRows = await f.source(period.sql, period.values);
      const conversionPeriod = conversionRows.reduce(
        (n, r) => n + Number(r.open_leads ?? 0),
        0,
      );
      expect(conversionPeriod).toBe(advisedLeft);
      // The doctor with no care.doc row sits on the "(unmapped)" department.
      expect(
        conversionRows
          .filter((r) => r.department === "(unmapped)")
          .reduce((n, r) => n + Number(r.open_leads), 0),
      ).toBe(1);

      const focusRead = pipelineFocusSql(filter);
      const focus = pipelineFocusPatch(
        await f.source(focusRead.sql, focusRead.values),
      );
      expect(sumOf(focus.rows as unknown[][], 8)).toBe(conversionPeriod);

      const conversion = await createSectionLoader(f.source)(
        "conversion",
        filter,
        { cardFilter: {} },
      );
      expect(conversion.cards!.periodPipeline).toBe(conversionPeriod);
    } finally {
      f.close();
    }
  });

  it("every as-on-today total, card and table, counts the same open leads", async () => {
    const f = fixture();
    try {
      const OPEN_TODAY = 8;
      const { facts } = (await createMetricsLoader(f.source)(filter)).units[0]!;
      // The Command Center, Home, Conversion and SLM cards' pipeline.
      expect(facts.pipeline).toBe(OPEN_TODAY);

      const focusRead = pipelineFocusSql(filter);
      const focus = pipelineFocusPatch(
        await f.source(focusRead.sql, focusRead.values),
      );
      expect(focus.overall.leads).toBe(OPEN_TODAY);

      const load = createSectionLoader(f.source);
      // Pipeline page: the grouped read and the unfiltered tile.
      const pipeline = await load("pipeline", filter, { cardFilter: {} });
      const cube = (pipeline.patch.db as { pipeline: { cube: unknown[][] } })
        .pipeline.cube;
      expect(sumOf(cube, 5)).toBe(OPEN_TODAY);
      expect(pipeline.cards!.leads).toBe(OPEN_TODAY);
      expect(
        sumOf(
          cube.filter((r) => r[1] === "(unmapped)"),
          5,
        ),
      ).toBe(2);

      // Conversion: the no-filter card equals its department table's total.
      const conversion = await load("conversion", filter, { cardFilter: {} });
      const depts = (
        conversion.patch.db as { conversion: { depts: unknown[][] } }
      ).conversion.depts;
      expect(sumOf(depts, 13)).toBe(OPEN_TODAY);
      expect(conversion.cards!.pipeline).toBe(OPEN_TODAY);

      // SLM: the no-filter card equals its department and doctor rows' total.
      const slm = await load("slm", filter, { cardFilter: {} });
      const detail = (slm.patch.db as { slm: { reportDetail: unknown[][] } })
        .slm.reportDetail;
      expect(sumOf(detail, 7)).toBe(OPEN_TODAY);
      expect(slm.cards!.pipe).toBe(OPEN_TODAY);

      // The UHID list and its summary tile.
      const list = await createDrillLoader(f.source)(
        filter,
        "pipeline",
        1,
        50,
        true,
      );
      expect(list.rows).toHaveLength(OPEN_TODAY);
      const summary = await createListSummaryLoader(f.source)(
        filter,
        "pipeline",
        true,
      );
      expect(summary.summary!.total).toBe(OPEN_TODAY);
    } finally {
      f.close();
    }
  });
});

/**
 * Owner decision 2026-12-03: numbers for periods before 1 Dec 2026 were reported and do not change. A
 * lead advised before then counts in the pipeline only under the Pipeline page doctor rule (a care.doc
 * doctor with a department_bi in an admitting department: dr.a here); from 1 Dec every doctor's does.
 */
describe("the pipeline's 1 Dec 2026 cut-over", () => {
  /** Every pipeline read for these dates, as the cards and lists hold them. */
  async function pipelineReads(f: ReturnType<typeof fixture>, at: DataFilter) {
    const { facts } = (await createMetricsLoader(f.source)(at)).units[0]!;
    const period = periodPipelineSql(at);
    const conversionRows = await f.source(period.sql, period.values);
    const focusRead = pipelineFocusSql(at);
    const focus = pipelineFocusPatch(
      await f.source(focusRead.sql, focusRead.values),
    );
    const load = createSectionLoader(f.source);
    const pipeline = await load("pipeline", at, { cardFilter: {} });
    const conversion = await load("conversion", at, { cardFilter: {} });
    const slm = await load("slm", at, { cardFilter: {} });
    const list = await createDrillLoader(f.source)(at, "pipeline", 1, 50, true);
    const summary = await createListSummaryLoader(f.source)(
      at,
      "pipeline",
      true,
    );
    return {
      today: [
        facts.pipeline,
        focus.overall.leads,
        pipeline.cards!.leads,
        conversion.cards!.pipeline,
        slm.cards!.pipe,
        list.rows.length,
        summary.summary!.total,
      ],
      period: [
        conversionRows.reduce((n, r) => n + Number(r.open_leads ?? 0), 0),
        sumOf(focus.rows as unknown[][], 8),
        conversion.cards!.periodPipeline,
      ],
      listDoctors: [
        ...new Set(
          list.rows.map((r) => String((r as { doctor?: unknown }).doctor)),
        ),
      ].sort(),
    };
  }

  it("before 1 Dec, a lead of a doctor off the Pipeline page stays out of every read", async () => {
    const f = fixture("2026-11-30", {
      open: "2026-11-25",
      older: "2026-11-05",
      won: "2026-11-26",
      lost: "2026-11-27",
    });
    try {
      const at = { ...filter, from: "2026-11-20", to: "2026-11-30" };
      const reads = await pipelineReads(f, at);
      // Only dr.a: dr.n has no BI doctor name, dr.d is Dental, dr.x has no care.doc row.
      expect(reads.today).toEqual([2, 2, 2, 2, 2, 2, 2]);
      expect(reads.period).toEqual([1, 1, 1]);
      expect(reads.listDoctors).toEqual(["dr.a"]);
      // Advised, won and lost are not pipeline figures: every doctor's lead still counts there.
      const { facts } = (await createMetricsLoader(f.source)(at)).units[0]!;
      expect(facts).toMatchObject({ advised: 12, admitted: 4, lost: 4 });
    } finally {
      f.close();
    }
  });

  it("from 1 Dec, the same doctors' leads count; across the cut-over each lead by its own date", async () => {
    // Older leads advised in November, the rest in December, read on 10 Dec.
    const f = fixture("2026-12-10", {
      open: "2026-12-01",
      older: "2026-11-30",
      won: "2026-12-02",
      lost: "2026-12-03",
    });
    try {
      // Dates within December: every doctor's open lead.
      const december = await pipelineReads(f, {
        ...filter,
        from: "2026-12-01",
        to: "2026-12-10",
      });
      expect(december.period).toEqual([4, 4, 4]);
      // As on today: four December leads, and dr.a's November one only.
      expect(december.today).toEqual([5, 5, 5, 5, 5, 5, 5]);
      expect(december.listDoctors).toEqual(DOCTORS.slice().sort());
      // Dates across the cut-over: 30 Nov holds dr.a's lead only, 1 Dec every doctor's.
      const across = await pipelineReads(f, {
        ...filter,
        from: "2026-11-30",
        to: "2026-12-01",
      });
      expect(across.period).toEqual([5, 5, 5]);
    } finally {
      f.close();
    }
  });
});
