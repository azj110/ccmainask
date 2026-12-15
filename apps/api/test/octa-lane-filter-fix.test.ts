import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPANY_TYPE,
  COMPANY_TYPE_SELECT,
  COMPANY_TYPE_STORED,
  payorIs,
} from "../src/octa/data/cohort.js";
import { d1Day, upToYesterday } from "../src/octa/data/d1.js";
import {
  createMetricsLoader,
  type AggregateSource,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { figureCache, readFigures } from "../src/octa/data/figure-cache.js";
import {
  PAYOR_RELEASED,
  refreshCompanyType,
  warmPlan,
  warmSource,
} from "../src/octa/data/figure-warm.js";
import {
  COMPANY_TYPE_EXISTS_SQL,
  COMPANY_TYPE_PROCEDURE_SQL,
  COMPANY_TYPE_UPTO_SQL,
  companyTypeRefreshSql,
  withLeadSource,
} from "../src/octa/data/lead-source.js";
import { OVERVIEW_LINES } from "../src/octa/data/overview.js";
import {
  createSectionLoader,
  groupMatrixSql,
  overviewDoctorSql,
  overviewDrillRatesSql,
  overviewRatesSql,
  overviewSql,
  periodPipelineSql,
  sectionRead,
} from "../src/octa/data/sections.js";
import { masterSpecialty, narrowSql } from "../src/octa/data/specialty.js";
import { UNITS } from "../src/octa/units.js";

// Lane filter-fix (owner approved 2026-12-07): the four problems the filter audit found, and the
// Command Center drill that never loaded on live.
const base: DataFilter = {
  from: "2026-12-01",
  to: "2026-12-07",
  unitKeys: ["malakpet"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const cti: DataFilter = { ...base, payor: "CTI" };
const cur = [{ key: "cur", from: "2026-12-01", to: "2026-12-07" }];
const VISIT_PAYOR_CTE = /visit_payor AS \(SELECT [^]*?GROUP BY s\.fam/;
type Row = Record<string, unknown>;

/** Every statement a read sends, answered with no rows. */
const recorder = () => {
  const sent: { sql: string; values: unknown[] }[] = [];
  const query: AggregateSource = async (sql, values) => {
    sent.push({ sql, values });
    return [];
  };
  return { sent, query };
};

describe("a1: payor visits read for the read's dates", () => {
  it("bounds a section's visit_payor to its consult dates, leaving which payor a visit gets alone", () => {
    for (const q of [
      groupMatrixSql(cti),
      overviewSql(cti, cur),
      overviewRatesSql(cti, cur),
      overviewDrillRatesSql(cti, cur, {}),
    ]) {
      const cte = VISIT_PAYOR_CTE.exec(q.sql)![0];
      expect(cte).toMatch(
        /WHERE o\.date::date BETWEEN \$\d+::date AND \$\d+::date GROUP BY s\.fam/,
      );
      const [lo, hi] = [...cte.matchAll(/\$(\d+)::date/g)].map(
        (m) => q.values[Number(m[1]) - 1],
      );
      expect([lo, hi]).toEqual(["2026-12-01", "2026-12-07"]);
      // Still grouped by unit, patient and date: the same type for every visit in the dates.
      expect(q.sql).toMatch(
        /\$\d+::date GROUP BY s\.fam,TRIM\(o\.registrationno::varchar\),o\.date\),/,
      );
      // The specialty rule still leaves the payor visits alone.
      expect(narrowSql(q.sql, "CONGO")).toContain(
        "END t FROM care.opvisit o JOIN scope s",
      );
    }
  });

  it("keeps every visit where a read takes leads of any date (open pipeline)", () => {
    // The Conversion page's period pipeline reads its own visits for its dates (vpw).
    expect(periodPipelineSql(cti).sql).toMatch(
      /vpw AS \(SELECT [^]*?WHERE o\.date::date BETWEEN/,
    );
    const { sent, query } = recorder();
    return sectionRead(
      "pipeline",
      cti,
      {},
    )(query).then(() => {
      const withPayor = sent.filter((s) => s.sql.includes("visit_payor AS ("));
      expect(withPayor.length).toBeGreaterThan(0);
      for (const s of withPayor)
        expect(VISIT_PAYOR_CTE.exec(s.sql)![0]).not.toContain("WHERE o.date");
    });
  });

  it("bounds the engine's leads read to the ER lookback, except a snapshot's open leads", async () => {
    const { sent, query } = recorder();
    await createMetricsLoader(query)(
      { ...cti, from: "2026-11-01", to: "2026-11-30" },
      false,
    ).catch(() => null);
    const leads = sent.filter(
      (s) => s.sql.includes("visit_payor AS (") && s.sql.includes(" scan AS ("),
    );
    expect(leads.length).toBeGreaterThan(0);
    const bounded = leads.filter((s) =>
      /visit_payor AS \(SELECT [^]*? WHERE o\.date BETWEEN \$\d+::date-45 AND \$\d+::date GROUP BY/.test(
        s.sql,
      ),
    );
    const open = leads.filter((s) => s.sql.includes("'open'::varchar"));
    // A read with the open pipeline reads every visit; any other, from 45 days before its dates.
    for (const s of open)
      expect(VISIT_PAYOR_CTE.exec(s.sql)?.[0] ?? s.sql).not.toMatch(
        /visit_payor AS \(SELECT [^)]*WHERE o\.date BETWEEN/,
      );
    expect(bounded.length + open.length).toBe(leads.length);
  });
});

describe("a2: company payor types stored", () => {
  const stored = (upto: unknown, fail = false) => {
    const sent: string[] = [];
    const source: AggregateSource = async (sql) => {
      sent.push(sql);
      if (sql === COMPANY_TYPE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === COMPANY_TYPE_UPTO_SQL) return [{ upto }];
      if (fail && sql.includes(COMPANY_TYPE_STORED)) throw new Error("gone");
      return [];
    };
    return { sent, source };
  };
  const statement = `WITH ${COMPANY_TYPE}, x AS (SELECT 1) SELECT * FROM company_type`;

  it("reads the stored table only while it is built up to today's D-1 day", async () => {
    const now = stored(d1Day());
    await withLeadSource(now.source).query(statement, []);
    const last = now.sent.at(-1)!;
    expect(last).toContain(COMPANY_TYPE_STORED);
    expect(last).not.toContain("care.master");
    // Another day's table: the statement works the types out itself.
    const old = stored("2000-01-01");
    await withLeadSource(old.source).query(statement, []);
    expect(old.sent.at(-1)).toBe(statement);
    // A stored read that fails falls back to the statement's own, once for the read.
    const broken = stored(d1Day(), true);
    const read = withLeadSource(broken.source);
    await read.query(statement, []);
    await read.query(statement, []);
    expect(broken.sent.at(-2)).toBe(statement);
    expect(broken.sent.at(-1)).toBe(statement);
    expect(broken.sent.filter((s) => s === COMPANY_TYPE_UPTO_SQL)).toHaveLength(
      1,
    );
    // Absent: as before, and a statement without the CTE asks nothing.
    const none = recorder();
    await withLeadSource(none.query).query(statement, []);
    expect(none.sent.at(-1)!.sql).toBe(statement);
    const plain = recorder();
    await withLeadSource(plain.query).query("SELECT 1", []);
    expect(plain.sent.map((s) => s.sql)).toEqual(["SELECT 1"]);
  });

  it("swaps the CTE text every rule leaves untouched", () => {
    // The D-1 rule is the only rewrite that reaches it (redshift-source.ts); the specialty, the
    // Power BI rules and the split never do, so the text withLeadSource looks for is intact.
    expect(narrowSql(statement, "CONGO")).toContain(COMPANY_TYPE);
    expect(upToYesterday(COMPANY_TYPE, "2026-12-07")).toContain(
      `FROM (SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<'2026-12-07') d1m_ GROUP BY 1`,
    );
  });

  it("builds the table with the statement's own SELECT, up to the D-1 day", () => {
    const file = readFileSync("docs/sql/octa-company-type.sql", "utf8");
    expect(file).not.toContain("\r");
    const asSent = upToYesterday(COMPANY_TYPE_SELECT, "2000-01-01").replace(
      "'2000-01-01'",
      "day_to",
    );
    expect(file).toContain(`FROM (${asSent}) q;`);
    expect(file).toContain(
      "CREATE OR REPLACE PROCEDURE care.refresh_octa_company_type(day_to date)",
    );
    expect(file).toContain("SELECT q.k, q.t, day_to, GETDATE()");
    expect(file).toContain(
      "ALTER TABLE care.octa_company_type_next RENAME TO octa_company_type;",
    );
    expect(companyTypeRefreshSql("2026-12-07")).toBe(
      "CALL care.refresh_octa_company_type('2026-12-07')",
    );
    expect(() => companyTypeRefreshSql("x'); DROP")).toThrow();
  });

  it("is rebuilt where the census payor table is, and when its day is not today's D-1", async () => {
    const run = async (rows: Record<string, unknown[]>, rebuilt: boolean) => {
      const sent: string[] = [];
      const spy = vi
        .spyOn(warmSource, "connect")
        .mockImplementation(async (work) =>
          work(async (sql) => {
            sent.push(sql);
            return (rows[sql] ?? []) as Row[];
          }),
        );
      try {
        return { outcome: await refreshCompanyType(rebuilt), sent };
      } finally {
        spy.mockRestore();
      }
    };
    const call = companyTypeRefreshSql(d1Day());
    expect((await run({}, true)).outcome).toBe("absent");
    const proc = { [COMPANY_TYPE_PROCEDURE_SQL]: [{ present: 1 }] };
    const rebuilt = await run(proc, true);
    expect(rebuilt.outcome).toBe("refreshed");
    expect(rebuilt.sent.at(-1)).toBe(call);
    const current = await run(
      {
        ...proc,
        [COMPANY_TYPE_EXISTS_SQL]: [{ present: 1 }],
        [COMPANY_TYPE_UPTO_SQL]: [{ upto: d1Day() }],
      },
      false,
    );
    expect(current.outcome).toBe("fresh");
    const behind = await run(
      {
        ...proc,
        [COMPANY_TYPE_EXISTS_SQL]: [{ present: 1 }],
        [COMPANY_TYPE_UPTO_SQL]: [{ upto: "2000-01-01" }],
      },
      false,
    );
    expect(behind.sent.at(-1)).toBe(call);
    const warm = readFileSync("apps/api/src/octa/data/figure-warm.ts", "utf8");
    expect(warm).toContain(
      'await refreshCensusPayor(outcome === "refreshed");\n      await refreshCompanyType(outcome === "refreshed");',
    );
  });
});

describe("a3: the warm list", () => {
  // Owner 2026-12-08: payor reads are not warmed while the page and filter are hidden (PAYOR_RELEASED).
  it.skipIf(!PAYOR_RELEASED)(
    "adds each hospital's CTI and Non-CTI and Specialty CONGO, this month, after All",
    () => {
      const now = new Date("2026-12-07T06:00:00Z");
      const plan = warmPlan(now);
      const month = (t: (typeof plan)[number]) =>
        t.filter.from === "2026-12-01";
      const ctiAll = plan.findIndex((t) => t.filter.payor === "CTI");
      // Every All read of both months comes first (last month's Banjara-only compliance stays last).
      const lastAll = plan
        .slice(0, -1)
        .reduce(
          (at, t, i) =>
            t.filter.payor === "All" &&
            !t.filter.specialty &&
            !t.filter.slmScope &&
            !t.list
              ? i
              : at,
          -1,
        );
      expect(ctiAll).toBeGreaterThan(-1);
      const added = plan.filter(
        (t) =>
          (t.filter.payor !== "All" && t.filter.unitKeys.length <= 2) ||
          t.filter.specialty === "CONGO",
      );
      // Every hospital alone (Banjara with COPC), both payors, and CONGO for every hospital and all.
      const lists = new Set(added.map((t) => t.filter.unitKeys.join()));
      expect(lists.size).toBe(UNITS.length + 1);
      for (const t of added) {
        expect(month(t)).toBe(true);
        expect(plan.indexOf(t)).toBeGreaterThan(ctiAll);
      }
      const perList = plan.filter(
        (t) => t.filter.payor === "CTI" && t.filter.unitKeys.length > 2,
      ).length;
      // Hospitals x (CTI + Non-CTI) + (hospitals + all) x CONGO, each a hospital's full set of reads.
      const hospitals = UNITS.length;
      expect(added).toHaveLength(perList * (hospitals * 2 + hospitals + 1));
      expect(added.filter((t) => t.filter.specialty === "CONGO")).toHaveLength(
        perList * (hospitals + 1),
      );
      expect(lastAll).toBeLessThan(plan.indexOf(added[0]!));
      // 2026-12-07: 612 added (18 per selection) to 500, 1112 in all.
      expect(added).toHaveLength(612);
    },
  );
});

describe("a4 and c: the page", () => {
  const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
  const runtime = readFileSync("apps/web/public/octa/runtime.js", "utf8");
  it("says still loading while a timed-out read is asked again, not available only after", () => {
    const go = app.slice(
      app.indexOf("function octaGoCore("),
      app.indexOf("if (!rendered[v]) {", app.indexOf("function octaGoCore(")),
    );
    expect(go).toContain(
      'window.OCTA?.filling?.(\n      coreFailed ? "core" : "section:" + section,\n    )',
    );
    expect(go).toContain('"Still loading figures for this selection…"');
    expect(go).toContain('"Not available for this selection."');
    // The runtime marks the core and section fills while they run, and redraws when they give up.
    expect(runtime).toContain('filling.set("core", mine);');
    expect(runtime).toContain('filling.set("section:" + view, alive);');
    expect(runtime).toContain("filling: (key) => isFilling(key),");
    expect(runtime).toContain(
      "if (mine() && Number(current.meta?.incomplete)) {",
    );
  });

  it("asks the hero cards for the sub-filter's member, and Reset puts it back to Both", () => {
    const refetch = app.slice(app.indexOf("renderPayload.refetch = async"));
    const filters = refetch.slice(0, refetch.indexOf("const payload = await"));
    expect(filters).toContain("member: gstate.member,");
    const reset = app.slice(
      app.indexOf("async function resetFilters()"),
      app.indexOf("const CONV_SPEC ="),
    );
    expect(reset).toContain('gstate.member = "";');
    // The runtime already sends it: unit=group, member=key (filterQuery).
    expect(runtime).toContain('q.set("member", member.key);');
  });

  it("runs: the member reaches the fetcher, and octaGoCore keeps the loader while filling", async () => {
    const p = page();
    let asked: Record<string, unknown> | undefined;
    // Never answers: only what it was asked matters here.
    p.context.OCTA.refetch = (f: Record<string, unknown>) => {
      asked = f;
      return new Promise(() => {});
    };
    p.run('gstate.member="copc"');
    void p.run("renderPayload.refetch()");
    await p.settle();
    expect(asked?.member).toBe("copc");
    p.run('gstate.member="copc"');
    void Promise.resolve(p.run("resetFilters()")).catch(() => {});
    await p.settle();
    expect(p.run("gstate.member")).toBe("");
    // A core read still being filled: the loader text, then Not available once it stops.
    p.run('P.meta.sourceStatus="source_unavailable"');
    let filling = true;
    p.context.OCTA.filling = (key: string) => key === "core" && filling;
    p.run('octaLoading=false;try{octaGoCore("conversion")}catch(e){}');
    expect(p.node("view-conversion").textContent).toBe(
      "Still loading figures for this selection…",
    );
    filling = false;
    p.run('try{octaGoCore("conversion")}catch(e){}');
    expect(p.node("view-conversion").textContent).toBe(
      "Not available for this selection.",
    );
  });
});

describe("b: HIS admissions follow the payor", () => {
  const line = OVERVIEW_LINES.find((l) => l.group === "congo")!;
  const reads = (f: DataFilter) => [
    groupMatrixSql(f).sql,
    overviewSql(f, cur).sql,
    overviewDoctorSql(f, cur, line.labels).sql,
    overviewRatesSql(f, cur).sql,
    overviewDrillRatesSql(f, cur, {}).sql,
  ];
  it("counts only the payor's admissions by the company type rule overviewRatesSql uses", () => {
    for (const payor of ["CTI", "Non-CTI"] as const)
      for (const sql of reads({ ...base, payor })) {
        expect(sql).toContain(COMPANY_TYPE);
        const adm = sql.slice(sql.indexOf("FROM care.admission_report x"));
        expect(adm).toContain(
          "LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(x.companyname))",
        );
        expect(adm).toContain(payorIs(payor, "ct.t"));
      }
    for (const sql of reads(base)) {
      expect(sql).not.toContain("company_type");
    }
  });
});

describe("d: Specialty narrows billing rows", () => {
  it("counts CT, MRI and PET rows of the specialty's advising doctors on the OP base", async () => {
    const { sent, query } = recorder();
    await createMetricsLoader(query)(
      { ...base, base: "op", specialty: "CONGO" },
      false,
      "service",
    ).catch(() => null);
    const rc = sent.find((s) => s.sql.includes(" rc AS ("));
    expect(rc).toBeDefined();
    const spec = masterSpecialty("CONGO")!;
    expect(rc!.sql).toContain(spec.join);
    expect(rc!.sql).toContain(`AND ${spec.keep} THEN 1 ELSE 0 END) ct_rows`);
    // The feed's own count stays whole, so a specialty with no bills is not "feed not loaded".
    expect(rc!.sql).toContain("COUNT(*) master_source_rows");
    // All: as before.
    const all = recorder();
    await createMetricsLoader(all.query)(
      { ...base, base: "op" },
      false,
      "service",
    ).catch(() => null);
    expect(all.sent.find((s) => s.sql.includes(" rc AS ("))!.sql).not.toContain(
      "spm",
    );
  });

  it("keys a bill as a visit is keyed, and Admitting is everyone not non-admitting", () => {
    const congo = masterSpecialty("CONGO")!;
    expect(congo.join).toContain("SELECT LOWER(TRIM(unit))||'|'||");
    expect(congo.join).toContain(
      " k FROM care.doc WHERE unit IS NOT NULL AND op_doc IS NOT NULL",
    );
    expect(congo.join).toContain(
      `LOWER(REGEXP_REPLACE(TRIM(m."advising doctor"),' +',' '))`,
    );
    expect(congo.keep).toBe("spm.k IS NOT NULL");
    expect(masterSpecialty("Admitting")!.keep).toBe("spm.k IS NULL");
    expect(masterSpecialty("Non-admitting")!.keep).toBe("spm.k IS NOT NULL");
    expect(masterSpecialty("All")).toBeNull();
    expect(masterSpecialty(undefined)).toBeNull();
  });
});

describe("e and f: the Command Center drill", () => {
  const filter: DataFilter = {
    from: "2026-11-01",
    to: "2026-11-08",
    unitKeys: ["hitech", "nampally"],
    payor: "All",
    casemix: "All",
    base: "advised",
  };
  const rate = (p: string): Row => ({
    fam: "hitech",
    k: "Cardiology",
    p,
    billed: 100,
    admitting: 100,
    his: 5,
    no_er: 4,
    admitting_er: 5,
    captured: 50,
    advised: 10,
    admitted: 5,
  });

  it("reads the picked dates and last month first; if the months fail, those rows still show", async () => {
    const reads: unknown[][] = [];
    const query: AggregateSource = async (_sql, values) => {
      reads.push(values);
      if (values.includes("m11")) throw new Error("timeout");
      return [rate("cur"), rate("lm")];
    };
    const r = await createSectionLoader(query)("overview", filter, {
      overviewDrill: { table: "kpi", hospital: "hitech", part: "rates" },
    });
    expect(reads[0]).toContain("lm");
    expect(reads[0]).not.toContain("m0");
    expect(reads[1]).toContain("m11");
    const d = r.patch.overviewDrill as {
      partial?: boolean;
      rows: { name: string; rates: Record<string, Record<string, number>> }[];
    };
    expect(d.partial).toBe(true);
    expect(d.rows[0]!.rates.advice!.cur).toBe(20);
    expect(r.available).toEqual(["overviewDrill"]);
    expect(r.unavailable).toEqual({ overviewDrillTrend: "Not available" });
    expect(r.status).toBe("partial");
    // The first part failing still says not available, with no figure.
    const none = await createSectionLoader(async () => {
      throw new Error("busy");
    })("overview", filter, {
      overviewDrill: { table: "kpi", hospital: "hitech", part: "rates" },
    });
    expect(none.unavailable).toEqual({ overviewDrill: "Not available" });
  });

  it("a CONGO drill reads the picked dates first and keeps them if the comparison fails", async () => {
    const line = OVERVIEW_LINES.find((l) => l.group === "congo")!;
    const order: unknown[][] = [];
    const r = await createSectionLoader(async (_sql, values) => {
      order.push(values);
      if (values.includes("prev")) throw new Error("timeout");
      return [
        {
          fam: "hitech",
          doctor: "Dr A",
          department: "Cardiology",
          p: "cur",
          billed: 1,
          captured: 1,
          advised: 1,
          admitted: 1,
          his_adm: 1,
          matched: 1,
        },
      ];
    })("overview", filter, {
      overviewDrill: { table: "congo", hospital: "hitech", line: line.key },
    });
    expect(order[0]).toContain("cur");
    expect((r.patch.overviewDrill as { partial?: boolean }).partial).toBe(true);
    expect((r.patch.overviewDrill as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("hands a drill read that runs out of time to the backfill at once, with its drill options", async () => {
    const items = new Map<string, Row>();
    const store = {
      get: async (pk: string) => items.get(pk) as never,
      put: async (item: Row) => void items.set(String(item.pk), item),
    };
    const spy = vi.spyOn(figureCache, "store").mockReturnValue(store);
    const events: string[] = [];
    try {
      await readFigures(
        async (query) => {
          await query("A", []).catch(() => events.push("A failed"));
          await new Promise((r) => setTimeout(r, 0));
          events.push("next statement");
          return null;
        },
        {
          connect: (work) =>
            work(async (sql) => {
              if (sql === "A") throw new Error("timeout");
              return [];
            }),
          short: async () => void events.push("handed"),
        },
      );
    } finally {
      spy.mockRestore();
    }
    // Handed over as the statement fails, before the next one, and once.
    expect(events.slice(-3)).toEqual(["handed", "A failed", "next statement"]);
    expect(events.filter((e) => e === "handed")).toHaveLength(1);
    // The section's hand-over carries the drill, and the backfill replays it with its options.
    const sections = readFileSync("apps/api/src/octa/data/sections.ts", "utf8");
    expect(sections).toContain(
      "...(options.overviewDrill\n              ? { overviewDrill: options.overviewDrill }",
    );
    const warm = readFileSync("apps/api/src/octa/data/figure-warm.ts", "utf8");
    expect(warm).toContain(
      "sectionRead(task.section, task.filter, {\n        ...(task.options ?? {}),",
    );
  });

  it("the page says still loading and asks again until the rows come, then did not load", async () => {
    const p = page();
    p.context.OCTA_FILL_MS = 0;
    p.context.OCTA_FILL_TRIES = 3;
    const answers: unknown[] = [
      { unavailable: { overviewDrill: "Not available" }, patch: {} },
      { unavailable: { overviewDrill: "Not available" }, patch: {} },
      {
        patch: {
          overviewDrill: {
            table: "kpi",
            part: "rates",
            rows: [{ name: "Cardiology", rates: { advice: { cur: 12.5 } } }],
          },
        },
      },
    ];
    let asks = 0;
    p.context.OCTA.overviewDrill = async () => answers[asks++];
    const e = p.run(
      'ovDrillRead({drill:"kpi",hospital:"hitech",drillPart:"rates"})',
    );
    expect(e.loading).toBe(true);
    await p.settle();
    expect(e.still).toBe(true);
    expect(p.run("ovDrillNote")(e, 1, 3, "specialties")).toContain(
      "Still loading specialties…",
    );
    for (let i = 0; i < 6; i++) await p.settle();
    expect(asks).toBe(3);
    expect(e.data.rows[0].name).toBe("Cardiology");
    expect(e.loading).toBe(false);
    // Never any rows: after the last ask, did not load with Retry.
    const q = page();
    q.context.OCTA_FILL_MS = 0;
    q.context.OCTA_FILL_TRIES = 2;
    let n = 0;
    q.context.OCTA.overviewDrill = async () => {
      n++;
      throw new Error("503");
    };
    const f = q.run(
      'ovDrillRead({drill:"kpi",hospital:"nampally",drillPart:"rates"})',
    );
    for (let i = 0; i < 10; i++) await q.settle();
    expect(n).toBe(3);
    expect(f.retry).toBe(true);
    expect(q.run("ovDrillNote")(f, 1, 3, "specialties")).toContain(
      "did not load",
    );
  });
});

afterEach(() => vi.restoreAllMocks());

/* The page in a sandbox, as the drill lane's tests load it. */
function page() {
  const p = JSON.parse(readFileSync("scripts/octa-mock/fixture.json", "utf8"));
  const node = () => ({
    innerHTML: "",
    textContent: "",
    value: "",
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild() {},
    prepend() {},
    setAttribute() {},
    getContext: () => ({}),
    closest: () => null,
    replaceChildren() {},
    insertBefore() {},
  });
  const nodes = new Map<string, ReturnType<typeof node>>();
  const context = createContext({
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: node,
      getElementById(id: string) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id)!;
      },
      dispatchEvent() {},
    },
    CustomEvent: class {},
    OCTA_PAYLOAD: p,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
    setTimeout,
  });
  context.window = context;
  context.OCTA_PROFILE = { role: "cxo", patientDetail: true };
  context.OCTA = { permitted: () => true, loadSection() {} };
  for (const file of ["octa-rules.js", "octa-app.js"])
    runInContext(readFileSync("apps/web/public/octa/" + file, "utf8"), context);
  return {
    context,
    run: (js: string) => runInContext(js, context),
    node: (id: string) => context.document.getElementById(id),
    settle: () => new Promise((r) => setTimeout(r, 0)),
  };
}
