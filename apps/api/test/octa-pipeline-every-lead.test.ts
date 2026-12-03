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
 * counts every open advised lead (not converted, not lost, under 90 days), whoever the doctor. Four
 * doctors: one mapped in an admitting department, one with no BI doctor name (department_bi blank),
 * one in a non-admitting department (Dental) and one with no care.doc row at all. Each has a lead
 * advised in the dates and still open, one advised before them and still open, one converted and one
 * lost. Every read must count all four doctors' open leads, and agree.
 */
const HITECH = UNIT_BY_KEY.get("hitech")!;
const filter: DataFilter = {
  from: "2026-03-20",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const DOCTORS = ["dr.a", "dr.n", "dr.d", "dr.x"];
function fixture() {
  const f = metricFixture("2026-03-31");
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
        date: "2026-03-25",
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-older`, {
        date: "2026-03-05",
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-won`, {
        date: "2026-03-26",
        converted: 1,
      }),
      leadRow(HITECH.captured, doctor, `${doctor}-lost`, {
        date: "2026-03-27",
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
