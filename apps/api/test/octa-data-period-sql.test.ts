import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createMetricsLoader as billedLoader,
  type AggregateSource,
  type DataFilter,
  type MetricsUnit,
} from "../src/octa/data/engine.js";
// build/formulas' statements, frozen: the oracle for "results did not change".
import { createMetricsLoader as createLegacyLoader } from "./fixtures/legacy-formulas/engine.js";
import { FEED_ABSENT_BLOCKER } from "../src/octa/data/cohort.js";
import { coveredBilling } from "./fixtures/metric-sqlite.js";

const createMetricsLoader = (source: Parameters<typeof billedLoader>[0]) =>
  billedLoader(coveredBilling(source));

// Execute the actual aggregate SQL over synthetic rows, adapting only Redshift
// casts/date arithmetic to SQLite. This is cohort equivalence, NOT Redshift UAT.
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.function("regexp_replace", (value, pattern, replacement) =>
    value === null
      ? null
      : String(value).replace(
          new RegExp(
            String(pattern).replace("[[:cntrl:]]", "[\\x00-\\x1f\\x7f]"),
            "g",
          ),
          String(replacement),
        ),
  );
  db.function("regexp_instr", (value, pattern) =>
    value === null
      ? null
      : String(value).search(new RegExp(String(pattern))) + 1,
  );
  db.function("initcap", (value) =>
    value === null
      ? null
      : String(value)
          .toLowerCase()
          .replace(/(^|[^a-z0-9])([a-z])/g, (_, a, b) => a + b.toUpperCase()),
  );
  db.exec(`ATTACH DATABASE ':memory:' AS care;
    CREATE TABLE care.doc(unit,op_doc,octa_doc,bi_doc,octa_dep,op_dep,department_bi);
    CREATE TABLE care.arpd(unit,odep,arpd);
    CREATE TABLE care.opd_captured_ultimate(location,rank_in_concat,"captured by",doctor,admissiontype,cons_date,uhid,admission,"admission converted","admission lost",lead_lost_reason,admission_rev,assigned,department,petct,ctscan,mri,pharmacy,lab);
    CREATE VIEW care.octa_list_leads AS SELECT *,NULL usg,NULL opp,NULL "opp converted",NULL servicename FROM care.opd_captured_ultimate;
    CREATE TABLE care.opvisit(unitname,date,registrationno,doctorname);
    CREATE TABLE care.admission_report(facility,admissiondate,admission_from,registrationno,doctorname,speciality);
    CREATE TABLE care.master("facility name","invoice date","advising doctor","registration no","sub department name","department name");`);
  const insert = (table: string, rows: unknown[][]) => {
    for (const row of rows)
      db.prepare(
        `INSERT INTO care.${table} VALUES (${row.map(() => "?").join(",")})`,
      ).run(...(row as (string | number | null)[]));
  };
  for (const [location, op, facility, doc] of [
    ["hitech", "HITECH CITY", "CARE Hospital Hi-Tech City", "HITECH"],
    ["banjaraip", "Banjara", "CARE Hospital Banjara Hills", "BANJARA"],
    ["banjaracopc", "COPC", "CARE Hospital COPC", "BANJARA"],
    [
      "ramkrishna care hospital-raipur",
      "RAIPUR",
      "Ramkrishna CARE Hospital-Raipur",
      "Raipur",
    ],
  ]) {
    insert("doc", [
      [
        doc,
        "OP Doctor",
        "Doctor A",
        "cardiology",
        "Cardiology",
        "CARDIOLOGY",
        "Dr A",
      ],
      // A unit proves its label vocabulary with at least one exact excluded specialty.
      [doc, "OP Dental", "Dental Doctor", "dental", "Dental", "DENTAL", "Dr D"],
    ]);
    const dates = [
      "2023-02-28",
      "2023-03-01",
      "2023-03-15",
      "2023-03-31",
      "2023-11-30",
      "2023-12-15",
      "2024-01-31",
      "2024-02-28",
      "2024-02-29",
      "2024-03-01",
      "2024-03-15",
      "2024-03-16",
      "2024-03-31",
    ];
    for (const [i, date] of dates.entries()) {
      const uhid = String(i + 1);
      const lead = [
        location,
        1,
        "normal",
        "Doctor A",
        i % 2 ? "MM" : "Surgery",
        date,
        uhid,
        1,
        i % 3 ? 1 : 0,
        i % 3 ? 0 : 1,
        i % 2 ? "Expiration of 60 days" : "Chose another hospital - test",
        1000,
        "SLM",
        "Cardiology",
        1,
        1,
        1,
        1,
        1,
      ];
      insert("opd_captured_ultimate", [
        lead,
        lead,
        [...lead.slice(0, 6), null, ...lead.slice(7)],
      ]);
      insert("opvisit", [
        [op, date, uhid, "OP  Doctor"],
        [op, date, uhid, "OP Doctor"],
        [op, date, null, "Unmapped"],
      ]);
      insert("admission_report", [
        [facility, date, "OP", uhid, "OP Doctor", "CARDIOLOGY"],
        [facility, date, "OPP", uhid, "OP Doctor", "CARDIOLOGY"],
        [facility, date, "DIALYSIS", uhid, "OP Doctor", "CARDIOLOGY"],
      ]);
      if (doc === "Raipur") continue;
      const shift = (n: number) => {
        const d = new Date(date);
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
      };
      for (const [sub, department] of [
        ["PET CT SCAN", "IMAGING"],
        ["CT SCAN", "IMAGING"],
        ["MRI", "IMAGING"],
        ["OTHER", "OP PHARMACY-CH"],
        ["OTHER", "LABORATORY"],
      ])
        insert("master", [
          [facility, shift(7), "OP Doctor", uhid, sub, department],
          [facility, shift(7), "OP Doctor", uhid, sub, department],
          [facility, shift(8), "Unmapped", uhid, sub, department],
          [facility, shift(-1), "OP Doctor", uhid, sub, department],
        ]);
    }
    const lead = [
      location,
      1,
      "normal",
      "Doctor A",
      "MM",
      "2024-03-15",
      "9999",
      1,
      0,
      1,
      "Duplicate lead",
      null,
      null,
      null,
      0,
      0,
      0,
      0,
      0,
    ];
    insert("opd_captured_ultimate", [
      lead,
      [...lead.slice(0, 1), 2, ...lead.slice(2)],
      [...lead.slice(0, 2), "purnika", ...lead.slice(3)],
      [...lead.slice(0, 3), "Other doctor", ...lead.slice(4)],
    ]);
  }
  let calls = 0;
  const errors: string[] = [];
  const source: AggregateSource = async (sql, params) => {
    calls++;
    try {
      sql = sql
        .replace(/(MIN|MAX)\(admissiondate\)::date/g, "date($1(admissiondate))")
        .replace(
          /date\(MIN\(admissiondate\)\)-45/g,
          "date(MIN(admissiondate),'-45 days')",
        )
        .replace(/w\.f-45/g, "date(w.f,'-45 days')")
        .replace(/a\.a_date-45/g, "date(a.a_date,'-45 days')")
        .replace(
          /current_date-cons_date::date/g,
          "julianday(current_date)-julianday(cons_date)",
        )
        .replace(/current_date-90/g, "date(current_date,'-90 days')")
        .replace(/((?:\w+\.)?(?:"[^"]+"|\$\d+|\w+))::date/g, "date($1)")
        .replace(/date\(([^()]+)\)\+(\d+)/g, "date($1,'+$2 days')")
        .replace(/date\(([^()]+)\)-45/g, "date($1,'-45 days')")
        .replace(/w\.t\+1/g, "date(w.t,'+1 days')")
        .replace(/(bounds\.t|a\.dt|v\.dt)\+7/g, "date($1,'+7 days')")
        .replace(/::(?:varchar|float|integer)/g, "");
      const binds: (string | number | null)[] = [];
      sql = sql.replace(/\$(\d+)/g, (_, n) => {
        binds.push(params[Number(n) - 1] as string | number | null);
        return "?";
      });
      return db.prepare(sql).all(...binds);
    } catch (error) {
      errors.push(String(error));
      throw error;
    }
  };
  return { source, errors, count: () => calls, close: () => db.close() };
}
function historical(units: MetricsUnit[]) {
  const mask = (facts: Record<string, unknown>) => {
    for (const key of Object.keys(facts))
      if (
        key.startsWith("pipeline") ||
        ["olderOpen", "slms", "stale", "unpriced"].includes(key)
      )
        facts[key] = null;
  };
  for (const u of units) {
    mask(u.facts);
    for (const id of ["C6", "U7", "D4", "U6"])
      if (u.metrics[id].status !== "rolled-up")
        u.metrics[id] = {
          value: null,
          status: "unavailable",
          reason: "Historical pipeline snapshots are not available",
        };
    if (Array.isArray(u.metrics.C10.value))
      for (const comparison of u.metrics.C10.value) mask(comparison);
  }
  return units;
}
const base: DataFilter = {
  from: "2024-02-29",
  to: "2024-03-15",
  unitKeys: ["hitech"],
  base: "advised",
  payor: "All",
  casemix: "All",
};
it.each([
  base,
  { ...base, from: "2024-03-30", to: "2024-03-31", doctor: "Doctor A" },
  { ...base, from: "2024-02-29", to: "2024-02-29", base: "op" as const },
  {
    ...base,
    from: "2025-01-05",
    to: "2025-01-15",
    casemix: "Surgical" as const,
  },
  {
    ...base,
    unitKeys: ["banjara", "copc", "raipur"],
    casemix: "Medical" as const,
    doctor: "Doctor A",
  },
  { ...base, unitKeys: ["banjara"] },
  { ...base, unitKeys: ["copc"] },
])(
  "matches independent prior single-window SQL for current/month/custom periods: %j",
  async (filter) => {
    const f = fixture();
    try {
      const load = createMetricsLoader(f.source);
      const grouped = await load(filter, true);
      const groupedCalls = f.count();
      const current = await load(filter);
      expect(grouped.units).toEqual(current.units);
      for (const period of [
        ...grouped.periods!.months,
        ...Object.values(grouped.periods!.previous),
      ]) {
        const prior = await load({
          ...filter,
          from: period.from,
          to: period.to,
        });
        expect(period.units).toEqual(historical(prior.units));
      }
      expect(f.errors).toEqual([]);
      const priorCalls = f.count() - groupedCalls;
      expect(groupedCalls * 17).toBe(priorCalls);
      if (filter === base) {
        expect({ priorCalls, groupedCalls }).toEqual({
          priorCalls: 102,
          groupedCalls: 6,
        });
        // Duplicate source leads remain counts; advice conversions are unique pairs. One of the 8
        // leads has a doctor outside care.doc: counted on the unmapped row (owner decision).
        expect(grouped.units[0].facts.captured).toBe(8);
        expect(grouped.units[0].metrics.X4.value).toBe(50);
        expect(grouped.units[0].metrics.G3.numerator).toBe(3);
      }
    } finally {
      f.close();
    }
  },
);

// The new statements against build/formulas' on the same rows. U12 on the OP base is the one
// intended difference. Float sums and the order of tied lost reasons are not part of the result.
function comparable(units: MetricsUnit[]) {
  return JSON.parse(
    JSON.stringify(units, (key, value) => {
      if (
        [
          "labNumerator",
          "labDenominator",
          "headlineConflicts",
          "unknownPayorLeads",
          "unknownPayorAdvised",
          // The EMR share of captures is new (review 2026-11-25).
          "complianceEmr",
          // OPP, LINAC and USG facts are new since build/formulas, which had no source for them.
          "oppAdvised",
          "oppConverted",
          "linacDept",
          "linacAdvised",
          "linacConverted",
          "linacPct",
          "linacNumerator",
          "linacDenominator",
          "usgAdvised",
          "usgConverted",
          "usgPct",
          "usgNumerator",
          "usgDenominator",
        ].includes(key)
      )
        return undefined;
      if (typeof value === "number") return Math.round(value * 1e6) / 1e6;
      return value;
    }),
  ).map((unit: MetricsUnit) => {
    // G2 (OPP) had no source in build/formulas; its own tests cover it.
    delete unit.metrics.G2;
    for (const metric of Object.values(unit.metrics))
      if (Array.isArray(metric.value))
        metric.value = [...metric.value].sort((a, b) =>
          JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
        );
    return unit;
  });
}
it.each([
  base,
  { ...base, base: "op" as const },
  { ...base, from: "2024-03-30", to: "2024-03-31", doctor: "Doctor A" },
  { ...base, base: "op" as const, doctor: "Doctor A" },
  {
    ...base,
    from: "2025-01-05",
    to: "2025-01-15",
    casemix: "Surgical" as const,
  },
  {
    ...base,
    unitKeys: ["banjara", "copc", "raipur"],
    casemix: "Medical" as const,
    doctor: "Doctor A",
  },
  { ...base, unitKeys: ["hitech", "banjara", "copc", "nampally", "raipur"] },
  {
    ...base,
    base: "op" as const,
    unitKeys: ["hitech", "banjara", "copc", "raipur"],
  },
  { ...base, unitKeys: ["banjara"] },
  { ...base, unitKeys: ["copc"] },
])("returns what build/formulas returned for %j", async (filter) => {
  const f = fixture();
  try {
    const [current, legacy] = [
      await createMetricsLoader(f.source)(filter, true),
      await createLegacyLoader(f.source)(filter, true),
    ];
    const strip = (units: MetricsUnit[]) => {
      const out = comparable(units);
      if (filter.base === "op") for (const unit of out) delete unit.metrics.U12;
      // Deliberate since build/formulas (2026-11-19): D5's reason names the unmatched service id, and
      // D7 is read for a named doctor (tested in octa-section-gaps.test.ts). Neither is a formula.
      for (const unit of out) {
        delete unit.metrics.D5;
        delete unit.metrics.D7;
        // Deliberate since build/formulas (2026-11-21): COPC keeps its own OPD compliance (captured
        // over its own billed) instead of rolling it into Banjara; conversion still rolls up.
        if (unit.key === "copc") {
          delete unit.metrics.C4;
          delete unit.metrics.U4;
          delete unit.facts.captured;
          delete unit.facts.conversionBilled;
        }
      }
      return out;
    };
    // Deliberate change since build/formulas: a window with no source rows is unavailable, not a zero.
    // Everything else, including that window's other metrics, must still match exactly.
    const same = (a: MetricsUnit[], b: MetricsUnit[]) => {
      // Added since build/formulas (review 2026-12-02): the admitting specialties' admissions with ER,
      // a new fact the frozen statements never read. Its own values are tested in octa-review-1202.
      const dropNew = (v: unknown): unknown =>
        JSON.parse(
          JSON.stringify(v, (k, x) =>
            k === "admittingAdmitted" ? undefined : x,
          ),
        );
      const [now, then] = [strip(dropNew(a) as MetricsUnit[]), strip(b)];
      // Deliberate since build/formulas (owner decision 2026-12-01): compliance is matched ÷ billed,
      // the billed rows with a capture on the recon key. The denominator is unchanged; the numerator
      // is the matched fact and never exceeds it. Hand-worked values: the test after this one.
      now.forEach((unit, i) => {
        const was = then[i]!;
        for (const id of ["C4", "U4"]) {
          const [m, w] = [unit.metrics[id], was.metrics[id]];
          if (m && typeof m.numerator === "number") {
            expect(m.numerator).toBe(unit.facts.conversionMatched);
            expect(m.denominator).toBe(w?.denominator);
            expect(m.numerator).toBeLessThanOrEqual(m.denominator!);
          }
          delete unit.metrics[id];
          delete was.metrics[id];
        }
        delete unit.facts.matched;
        delete unit.facts.conversionMatched;
        // The comparison table carries every unit's facts.
        const table = unit.metrics.C10?.value;
        if (Array.isArray(table))
          for (const row of table as Record<string, unknown>[]) {
            delete row.matched;
            delete row.conversionMatched;
          }
      });
      now.forEach((unit, i) => {
        // New, and not a metric: what the billing feed holds for the unit.
        delete unit.billing;
        // Also new, and text only: the unit caveats appended to a headline note.
        for (const metric of Object.values(unit.metrics)) {
          if (!metric.note) continue;
          const kept = metric.note
            .split(". ")
            .filter((n) => !/45-day ER lookback|books ER admissions/.test(n))
            .join(". ");
          if (kept) metric.note = kept;
          else delete metric.note;
        }
        const absent = Object.keys(unit.metrics).filter(
          (id) => unit.metrics[id].reason === FEED_ABSENT_BLOCKER,
        );
        if (!absent.length) return;
        for (const side of [unit, then[i]]) {
          for (const id of [...absent, "C10", "G7"]) delete side.metrics[id];
          for (const k of [
            "hisAdm",
            "leadCaptured",
            "advised",
            "admitted",
            "lost",
            "agedOut",
            "medical",
            "surgical",
          ])
            delete side.facts[k];
        }
      });
      // Deliberate since build/formulas: a zero over a window with no rows in its feed is now missing.
      // Only a zero (or a zero denominator) may become missing: any other difference still fails.
      const forgive = (n: unknown, t: unknown) => {
        if (!n || !t || typeof n !== "object" || typeof t !== "object") return;
        const [was, is] = [
          t as Record<string, unknown>,
          n as Record<string, unknown>,
        ];
        for (const key of Object.keys(was)) {
          const [w, i] = [
            was[key] as Record<string, unknown>,
            is[key] as Record<string, unknown>,
          ];
          if (w === (0 as unknown) && i === null) was[key] = null;
          else if (
            w &&
            i &&
            i.status === "partial" &&
            /^One or more selected units/.test(String(i.reason))
          ) {
            delete was[key];
            delete is[key];
          } else if (
            w &&
            i &&
            typeof w === "object" &&
            "status" in w &&
            i.value === null &&
            (w.value === 0 ||
              w.status === "no-data" ||
              /^(No .* rows for this unit|One or more selected units)/.test(
                String(i.reason),
              ))
          ) {
            delete was[key];
            delete is[key];
          } else forgive(i, w);
        }
      };
      forgive(now, then);
      expect(now).toEqual(then);
    };
    same(current.units, legacy.units);
    const windows = (result: typeof current) => [
      ...result.periods!.months,
      ...Object.values(result.periods!.previous),
    ];
    const before = windows(legacy);
    expect(before).toHaveLength(windows(current).length);
    windows(current).forEach((p, i) => same(p.units, before[i].units));
    expect(f.errors).toEqual([]);
  } finally {
    f.close();
  }
});

it("compliance is the billed rows with a capture over billed, never above 100% (owner, 2026-12-01)", async () => {
  // Hitech, 29 Feb to 15 Mar 2024: three dates. Each date bills two mapped visits on its UHID
  // ("OP  Doctor" and "OP Doctor", one OCTA doctor) and one visit with no UHID (not billed), so
  // billed = 6. Captured = 8: two imported captures per date on that UHID (6), the 9999 lead and
  // its "Other doctor" copy (rank 2 and purnika's are not imported). Matched: both bills of a date
  // meet the date's capture key (UHID, date, Doctor A, cardiology); the two captures of one bill
  // count it once and 9999 has no bill, so matched = 6 and compliance = 6 / 6 = 100%, not 8 / 6.
  const f = fixture();
  try {
    const result = await createMetricsLoader(f.source)(
      {
        from: "2024-02-29",
        to: "2024-03-15",
        unitKeys: ["hitech"],
        base: "advised",
        payor: "All",
        casemix: "All",
      },
      false,
    );
    const [hitech] = result.units;
    expect(hitech!.facts).toMatchObject({
      billed: 6,
      captured: 8,
      matched: 6,
      conversionMatched: 6,
    });
    expect(hitech!.metrics.U4).toMatchObject({
      numerator: 6,
      denominator: 6,
      value: 100,
    });
    expect(f.errors).toEqual([]);
  } finally {
    f.close();
  }
});
