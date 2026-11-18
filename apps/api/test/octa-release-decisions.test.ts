import { afterEach, expect, it, vi } from "vitest";
import { createDrillLoader } from "../src/octa/data/drill.js";
import {
  createMetricsLoader,
  logDocConflicts,
  type DataFilter,
} from "../src/octa/data/engine.js";
import {
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
  LIVE_LEADS,
  SUMMARY_LEADS,
  SUMMARY_STALE_MS,
  withLeadSource,
} from "../src/octa/data/lead-source.js";
import { buildPayload } from "../src/octa/data/payload.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";

const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  base: "op",
  payor: "All",
  casemix: "All",
};
afterEach(() => vi.restoreAllMocks());

const LEAD_SQL = "SELECT COUNT(*) n FROM care.opd_captured_ultimate";
it("stays on the live view when the summary table does not exist", async () => {
  const seen: string[] = [];
  const { query, info } = withLeadSource(async (sql) => {
    seen.push(sql);
    return [];
  });
  await query(LEAD_SQL, []);
  await query("SELECT 1 FROM care.opvisit", []);
  await query(LEAD_SQL, []);
  expect(seen).toEqual([
    LEAD_SOURCE_EXISTS_SQL,
    LEAD_SQL,
    "SELECT 1 FROM care.opvisit",
    LEAD_SQL,
  ]);
  expect(info).toEqual({ kind: "live", refreshedAt: null, stale: false });
});
it("stays live on an unreadable catalog, without a failing lead read", async () => {
  const seen: string[] = [];
  const { query, info } = withLeadSource(async (sql) => {
    seen.push(sql);
    if (sql === LEAD_SOURCE_EXISTS_SQL) throw new Error("permission denied");
    return [{ n: 1 }];
  });
  expect(await query(LEAD_SQL, [])).toEqual([{ n: 1 }]);
  expect(seen).toEqual([LEAD_SOURCE_EXISTS_SQL, LEAD_SQL]);
  expect(info.kind).toBe("live");
});
it("stays live when the summary table is empty, so it can't show zero leads", async () => {
  const { query, info } = withLeadSource(async (sql) => {
    if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
    if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: null }];
    return sql.includes(LIVE_LEADS) ? [{ n: 5 }] : [{ n: 0 }];
  });
  expect(await query(LEAD_SQL, [])).toEqual([{ n: 5 }]);
  expect(info.kind).toBe("live");
});
it("reads the summary table with a fresh refresh time", async () => {
  const seen: string[] = [];
  const recent = new Date(Date.now() - SUMMARY_STALE_MS + 60000).toISOString();
  const { query, info } = withLeadSource(async (sql) => {
    seen.push(sql);
    return sql === LEAD_SOURCE_SQL ? [{ refreshed_at: recent }] : [{ n: 1 }];
  });
  await query(LEAD_SQL, []);
  expect(seen[2]).toBe("SELECT COUNT(*) n FROM care.captured_leads_summary");
  expect(info).toEqual({ kind: "summary", refreshedAt: recent, stale: false });
});
it("flags the summary as overdue once refreshes have been missed", async () => {
  const old = new Date(Date.now() - SUMMARY_STALE_MS - 60000).toISOString();
  const { query, info } = withLeadSource(async (sql) =>
    sql === LEAD_SOURCE_SQL ? [{ refreshed_at: old }] : [{ n: 1 }],
  );
  await query(LEAD_SQL, []);
  expect(info).toEqual({ kind: "summary", refreshedAt: old, stale: true });
});
it("falls back to the live view in the same load when the summary read fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const seen: string[] = [];
  const { query, info } = withLeadSource(async (sql) => {
    seen.push(sql);
    if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
    if (sql === LEAD_SOURCE_SQL)
      return [{ refreshed_at: new Date().toISOString() }];
    if (sql.includes(SUMMARY_LEADS)) throw new Error("column missing");
    return [{ n: 2 }];
  });
  expect(await query(LEAD_SQL, [])).toEqual([{ n: 2 }]);
  expect(info.kind).toBe("live");
  await query(LEAD_SQL, []);
  expect(
    seen.filter((s) => s.includes(SUMMARY_LEADS) && s !== LEAD_SOURCE_SQL),
  ).toHaveLength(1);
});

it("logs conflicting doctor mappings as labels only", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const f = metricFixture();
  try {
    f.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "R", "R"],
      ["HITECH", "OP A", "A2", "Neurology", "Dr A", "R2", "R2"],
    ]);
    await logDocConflicts(f.source, filter);
    const line = JSON.parse(String(warn.mock.calls[0]![0]));
    expect(line.event).toBe("octa_doc_mapping_conflicts");
    expect(line.pairs).toContainEqual({
      unit: "hitech",
      mapping: "op_doc>bi_doc",
      key: "op a",
      values: ["cardiology", "neurology"],
      valueCount: 2,
    });
  } finally {
    f.close();
  }
});

it("reports unknown-payor leads whichever payor group is selected, and shows them on the page", async () => {
  const f = metricFixture("2026-04-01");
  try {
    f.insert("doc", [["HITECH", "OP A", "A", "Cardiology", "Dr A", "R", "R"]]);
    f.insert("opvisit", [
      ["HITECH CITY", "2026-03-10", "1", "OP A", "CASH PATIENT"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow("hitech", "A", "1", { date: "2026-03-10" }),
      leadRow("hitech", "A", "2", { date: "2026-03-11" }),
      leadRow("hitech", "A", "3", { date: "2026-03-12", advised: 0 }),
    ]);
    const load = createMetricsLoader(f.source);
    for (const payor of ["CTI", "Non-CTI"] as const) {
      const scoped = { ...filter, payor };
      const result = await load(scoped);
      expect(result.units[0].facts).toMatchObject({
        unknownPayorLeads: 2,
        unknownPayorAdvised: 1,
        captured: payor === "CTI" ? 1 : 2,
      });
      const page = buildPayload(
        result,
        scoped,
        { unitKeys: ["hitech"], role: "admin" } as never,
        "MoM",
        "2026-04-01",
      );
      expect(page.meta.notes.join(" ")).toContain(
        "Unknown payor: 2 leads (1 advised)",
      );
    }
    expect((await load(filter)).units[0].facts.unknownPayorLeads).toBeNull();
  } finally {
    f.close();
  }
});

it("shows the Compliance billed and captured (K01/K02, every specialty) on the conversion cards", async () => {
  const result = await createMetricsLoader(async () => [
    {
      billed: 100,
      conversion_billed: 100,
      headline_billed: 80,
      captured: 90,
      lead_captured: 70,
      advised: 7,
    },
  ])(filter);
  const page = buildPayload(
    result,
    filter,
    { unitKeys: ["hitech"], role: "admin" } as never,
    "MoM",
    "2026-04-01",
  );
  expect(page.db.conversion.cards).toMatchObject({
    billed: 100,
    captured: 90,
  });
  expect(page.db.compliance).toMatchObject({ billed: 100, captured: 90 });
});

it("gives drill rows the same page rule as the counts: pipeline filtered, lost every specialty", async () => {
  const f = metricFixture("2026-04-01");
  try {
    f.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "R", "R"],
      ["HITECH", "OP N", "N", "Neurology", null, "R", "R"],
      ["HITECH", "OP D", "D", "dental", "Dr D", "R", "R"],
    ]);
    for (const doctor of ["A", "N", "D", "Not In Doc"]) {
      f.insert("opd_captured_ultimate", [
        leadRow("hitech", doctor, "o" + doctor, { date: "2026-03-20" }),
        leadRow("hitech", doctor, "x" + doctor, { date: "2025-11-01" }),
        leadRow("hitech", doctor, "l" + doctor, {
          date: "2026-03-20",
          lost: 1,
          reason: "LAMA",
        }),
      ]);
    }
    const { facts } = (await createMetricsLoader(f.source)(filter)).units[0];
    // Pipeline and older-open keep the Pipeline page (A only); Lost counts all four doctors.
    expect(facts).toMatchObject({ pipeline: 1, olderOpen: 1, lost: 4 });
    const statements: string[] = [];
    const drill = createDrillLoader(async (sql) => {
      statements.push(sql);
      return [];
    });
    for (const kind of ["pipeline", "olderOpen", "lost"])
      await drill(filter, kind, 1, 10, false);
    for (const sql of statements) expect(sql).toContain("LEFT JOIN (SELECT");
    expect(statements[0]).toContain("ld.pipeline_page=1");
    expect(statements[1]).toContain("ld.pipeline_page=1");
    expect(statements[2]).not.toContain("ld.pipeline_page=1");
    expect(statements[2]).not.toContain("ld.k IS NOT NULL");
    expect(statements[2]).toContain("1=1");
    expect(statements[0]).toContain("care.opd_captured_ultimate");
  } finally {
    f.close();
  }
});
