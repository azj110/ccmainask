import { expect, it } from "vitest";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

// Spec D-50/D-53: an advised lead still open on day 91 (calendar age 90) is Lost, reason Aged out.
const filter: DataFilter = {
  from: "2026-08-01",
  to: "2026-11-02",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const fixture = () => {
  const f = metricFixture("2026-11-02");
  f.insert("doc", [
    ["HITECH", "OP A", "A", "Cardiology", "Dr A", "Raw A", "CARDIO"],
    // An excluded label, so the unit's labels map and the pipeline is read.
    ["HITECH", "OP D", "D", "Dental", "Dr D", "Raw D", "DENTAL"],
  ]);
  f.insert("opd_captured_ultimate", [
    // Open at calendar age 90, day 91: aged out.
    leadRow("hitech", "A", "aged", { date: "2026-08-04" }),
    // Open at age 89: still the pipeline.
    leadRow("hitech", "A", "open", { date: "2026-08-05" }),
    // Marked lost by the source: Lost under its own reason.
    leadRow("hitech", "A", "lama", {
      date: "2026-10-01",
      lost: 1,
      reason: "LAMA",
    }),
    // The source's own expiry: already Lost, in the Aged out segment, counted once.
    leadRow("hitech", "A", "expired", {
      date: "2026-09-01",
      lost: 1,
      reason: "Expiration of 60 days",
    }),
    // Converted after 90 days: Won, never Lost.
    leadRow("hitech", "A", "won", { date: "2026-08-01", converted: 1 }),
  ]);
  return f;
};

it("counts aged-out leads as Lost, once, with Won + Lost + Pipeline = Advised", async () => {
  const f = fixture();
  const { facts, metrics } = (await createMetricsLoader(f.source)(filter))
    .units[0];
  f.close();
  expect(facts.advised).toBe(5);
  expect(facts.admitted).toBe(1);
  expect(facts.lost).toBe(3);
  expect(facts.agedOut).toBe(2);
  expect(facts.pipeline).toBe(1);
  expect(facts.admitted! + facts.lost! + facts.pipeline!).toBe(facts.advised);
  expect(metrics.G9.value).toEqual([
    { reason: "Aged out", count: 2 },
    { reason: "LAMA", count: 1 },
  ]);
});

it("lists an aged-out lead as Lost with the reason Aged out", async () => {
  const f = fixture();
  const list = await createDrillLoader(f.source)(filter, "lost", 1, 100, true);
  f.close();
  const rows = list.rows as { uhid: string; reason: string; status: string }[];
  expect(rows.map((r) => r.uhid).sort()).toEqual(["aged", "expired", "lama"]);
  expect(rows.find((r) => r.uhid === "aged")).toMatchObject({
    reason: "Aged out",
    status: "Aged out",
  });
  expect(rows.find((r) => r.uhid === "lama")).toMatchObject({
    reason: "LAMA",
    status: "Lost",
  });
});

it("gives the department table and the SLM report the same Lost and window pipeline", async () => {
  const f = fixture();
  const load = createSectionLoader(f.source);
  const conversion = await load("conversion", filter);
  const slm = await load("slm", filter);
  f.close();
  const depts = (conversion.patch.db as { conversion: { depts: unknown[][] } })
    .conversion.depts;
  const total = (i: number) =>
    depts.reduce((n, row) => n + Number(row[i] ?? 0), 0);
  // advised, admitted and lost columns of the department rows.
  expect([total(7), total(9), total(11)]).toEqual([5, 1, 3]);
  const report = (
    slm.patch.db as {
      slm: {
        reportTotal: {
          advised: number;
          won: number;
          lost: number;
          pipeWindow: number;
        };
      };
    }
  ).slm.reportTotal;
  expect(report).toMatchObject({ advised: 5, won: 1, lost: 3, pipeWindow: 1 });
  expect(report.won + report.lost + report.pipeWindow).toBe(report.advised);
});
