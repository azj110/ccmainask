import { CAPTURE_KEYS_PROCEDURE_SQL } from "../src/octa/data/capture-keys.js";
import express from "express";
import { readFileSync } from "node:fs";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invocationDeadline } from "@aster/runtime";
import { mountOctaData } from "../src/octa/data-routes.js";
import type { OctaContext } from "../src/octa/context.js";
import {
  CHUNK_BYTES,
  DOC_STAMP_SQL,
  FEED_STAMP_SQL,
  FRESH_MS,
  isPastRange,
  stampFor,
  figureCache,
  figuresLine,
  forgetStamp,
  publishStamp,
  readDataStamp,
  readFigures,
  readHotLists,
  readThrough,
  newTally,
  STALE_LIMIT_MS,
  statementKey,
  storable,
  type FigureStore,
  type StoreItem,
} from "../src/octa/data/figure-cache.js";
import {
  hotListOf,
  loadListSummary,
  replayHotList,
} from "../src/octa/data/list-summary.js";
import { listRequest } from "../src/octa/data/drill-filter.js";
import {
  PAYOR_RELEASED,
  refreshListLeads,
  runWarm,
  warmPlan,
  warmTiming,
} from "../src/octa/data/figure-warm.js";
import {
  lastListLeadsSlot,
  LIST_LEADS_EXISTS_SQL,
  LIST_LEADS_PROCEDURE_SQL,
  LIST_LEADS_REFRESH_SQL,
  LIST_LEADS_SQL,
  CENSUS_PAYOR_EXISTS_SQL,
  CENSUS_PAYOR_PROCEDURE_SQL,
  COMPANY_TYPE_PROCEDURE_SQL,
  CENSUS_PAYOR_REFRESH_SQL,
  CONSULT_FEE_EXISTS_SQL,
  CONSULT_FEE_PROCEDURE_SQL,
  CONSULT_FEE_REFRESH_SQL,
} from "../src/octa/data/lead-source.js";
import { createMetricsLoader } from "../src/octa/data/engine.js";
import {
  createSectionLoader,
  SECTION_PAGES,
} from "../src/octa/data/sections.js";
import { createScheduledEntry } from "../src/octa/platform/scheduled-entry.js";
import { backfillDeps } from "../src/octa/data/backfill.js";
import { runBackfill } from "../src/octa/data/figure-warm.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import { UNITS, UNIT_BY_KEY } from "../src/octa/units.js";

const h = vi.hoisted(() => ({
  query: (async () => []) as (
    sql: string,
    values: unknown[],
  ) => Promise<Record<string, unknown>[]>,
}));
vi.mock("../src/redshift-source.js", () => ({
  withRedshift: (work: (q: typeof h.query) => Promise<unknown>) =>
    work((sql, values) => h.query(sql, values)),
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw new Error("live data forbidden");
  },
}));

const ALL = UNITS.map((u) => u.key);
/** The clock at an IST time (owner decision 2026-12-07: figures move only at the update times). */
const clockAt = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};
const FROM = "2026-10-01";
const TO = "2026-10-31";

/** A synthetic warehouse. Figures follow from unit, window, doctor and the loaded data. */
const warehouse = {
  dataVersion: 1,
  refreshedAt: "2026-11-07T09:40:00Z",
  statements: [] as { sql: string; values: unknown[] }[],
  inFlight: 0,
  mostInFlight: 0,
  fail: (() => false) as (sql: string) => boolean,
  slowMs: 0,
};
const value = (seed: string) => {
  let n = warehouse.dataVersion * 7;
  for (const c of seed) n = (n * 31 + c.charCodeAt(0)) % 9973;
  return n + 50;
};
function statementRows(sql: string, values: unknown[]) {
  if (sql.includes("pg_class")) return [{ present: 1 }];
  if (sql.includes("MAX(refreshed_at)"))
    return [{ refreshed_at: warehouse.refreshedAt }];
  if (sql === FEED_STAMP_SQL)
    return [{ feed: "op", last_day: "2026-11-07", n: warehouse.dataVersion }];
  const units = [...new Set(values)].filter(
    (v): v is string => typeof v === "string" && UNIT_BY_KEY.has(v),
  );
  const periods = [...sql.matchAll(/SELECT (\d+)::integer period_id/g)].map(
    (m) => Number(m[1]),
  );
  const doctor = values.find(
    (v) => typeof v === "string" && v.startsWith("Dr "),
  ) as string | undefined;
  const each = (row: (u: string, p: number) => Record<string, unknown>) =>
    units.flatMap((u) => periods.map((p) => row(u, p)));
  const seed = (u: string, p: number, k: string) =>
    `${u}|${p}|${k}|${doctor ?? ""}`;
  if (sql.includes("label_profile"))
    return units.map((u) => ({
      unit_key: u,
      headline_label_mapped: 5,
      headline_label_excluded: 1,
      headline_label_variant: 0,
    }));
  if (sql.includes("first_billing"))
    return units.map((u) => ({
      unit_key: u,
      own: 1,
      first_billing: "2020-01-01",
      last_billing: "2026-11-30",
      ...Object.fromEntries(
        sql.includes("pet_first")
          ? ["pet", "ct", "mri", "pharmacy", "lab"].map((n) => [
              `${n}_first`,
              "2020-01-01",
            ])
          : [],
      ),
    }));
  if (sql.includes("master_source_rows")) {
    const days = (flag: string) => {
      const m = new RegExp(`b\\.${flag}=1 AND b\\.dt<=a\\.dt\\+(\\d+)`).exec(
        sql,
      );
      return m ? Number(m[1]) : 7;
    };
    return each((u, p) => ({
      unit_key: u,
      period_id: p,
      master_source_rows: 500,
      ...Object.fromEntries(
        ["pet", "ct", "mri", "pharmacy", "lab"].flatMap((n) => [
          [`${n}_rows`, value(seed(u, p, `${n}r`))],
          [`${n}_visits`, 2000],
          [`${n}_billed`, 100 + days(n)],
          [`${n}_advised`, 900],
          [`${n}_converted`, 100 + days(n)],
        ]),
      ),
    }));
  }
  if (sql.includes("headline_op_rows"))
    return each((u, p) => ({
      unit_key: u,
      period_id: p,
      billed: value(seed(u, p, "b")) + 1000,
      conversion_billed: value(seed(u, p, "cb")) + 3000,
      headline_op_rows: 900,
      headline_billed: value(seed(u, p, "hb")) + 800,
      op_unknown: 0,
      op_feed_rows: 900,
    }));
  if (sql.includes("headline_admission_rows"))
    return each((u, p) => ({
      unit_key: u,
      period_id: p,
      headline_admission_rows: 300,
      headline_admitted: value(seed(u, p, "ha")),
      his_adm: value(seed(u, p, "ha")),
      er_only: 1,
      admission_unknown: 0,
      admission_feed_rows: 300,
    }));
  if (sql.includes("lead_captured")) {
    const saved = [
      ...sql.matchAll(
        /SELECT \$(\d+)::varchar arpd_unit,\$(\d+)::varchar dept,\$(\d+)::float price/g,
      ),
    ].map((m) => ({
      dept: values[Number(m[2]) - 1],
      price: values[Number(m[3]) - 1] as number,
    }));
    const price = saved.find((s) => s.dept === "cardiology")?.price ?? 100000;
    const report = (u: string, p: number, doctorName: string) => ({
      unit_key: u,
      period_id: p,
      kind: "report",
      reason: "No Response",
      department: "Cardiology",
      doctor: doctorName,
      bi_department: "Cardiology",
      bi_doctor: doctorName,
      row_count: 400,
      lead_feed_rows: 400,
      captured: value(seed(u, p, doctorName + "c")) + 500,
      lead_captured: value(seed(u, p, doctorName + "lc")) + 400,
      advised: value(seed(u, p, doctorName + "a")) + 200,
      admitted: value(seed(u, p, doctorName + "ad")),
      revenue_l: 12.5,
      lost: 11,
      aged_out: 1,
      surgical: 20,
      medical: 21,
      lost_reason_rows: 11,
      matrix_advised: 40,
      matrix_admitted: 20,
      matrix_lost: 5,
    });
    return units.flatMap((u) => [
      ...periods.flatMap((p) => [
        report(u, p, "Dr One"),
        report(u, p, "Dr Two"),
        {
          unit_key: u,
          period_id: p,
          kind: "capture",
          row_count: 50,
          headline_capture_rows: 50,
        },
      ]),
      ...(sql.includes("'open'::varchar")
        ? [
            {
              unit_key: u,
              period_id: -1,
              kind: "open",
              row_count: 60,
              pipeline: 60,
              older_open: 2,
              pipeline_avg_age: 12.5,
              pipeline_age_0_14: 30,
              pipeline_age_15_30: 10,
              pipeline_age_31_60: 10,
              pipeline_age_61_90: 10,
              pipeline_over_30: 20,
              slms: 4,
              stale: 12,
              pipeline_value_l: (60 * price) / 1e5,
              unpriced: 0,
            },
          ]
        : []),
    ]);
  }
  if (sql.includes("headline_capture_rows"))
    return each((u, p) => ({
      unit_key: u,
      period_id: p,
      headline_capture_rows: 50,
    }));
  // Sections: no unit column, and a row count of OPD visits that sums every unit in scope.
  const scale = (sql.match(/::varchar op,/g) ?? []).length * 1000;
  if (sql.includes(" his_adm FROM u "))
    return ["Dr One", "Dr Two"].map((d) => ({
      department: "Cardiology",
      doctor: d,
      billed: scale + value(d),
      captured: 400,
      emr: 10,
      advised: 200,
      admitted: 90,
      lost: 9,
    }));
  if (sql.includes(" band,COUNT(*) leads,"))
    return [
      {
        slm: "S",
        department: "Cardiology",
        doctor: "Dr One",
        challenge: "(blank)",
        band: "14",
        leads: 6,
        value_l: 3.5,
        age_days: 60,
        estimate_yes: 2,
      },
    ];
  if (sql.includes("stale_avg_age"))
    return [
      {
        slm: "S",
        department: "Cardiology",
        doctor: "Dr One",
        leads: 6,
        value_l: 3.5,
        avg_age: 10,
        estimate_yes: 2,
        stale: 2,
        stale_value_l: 1,
        stale_avg_age: 20,
      },
    ];
  if (sql.includes("surgical") && sql.includes("medical"))
    return [{ surgical: 4, medical: 2 }];
  if (sql.includes(" coordinator,"))
    return [
      {
        coordinator: "C",
        department: "Cardiology",
        doctor: "Dr One",
        captured: 9,
      },
    ];
  if (sql.includes("in_window"))
    return [
      {
        slm: "S",
        department: "Cardiology",
        doctor: "Dr One",
        captured: 9,
        advised: 5,
        won: 2,
        lost: 1,
        pipeline: 3,
      },
    ];
  if (sql.includes("TRIM(servicename)")) return [{ service: "CABG", leads: 3 }];
  if (sql.includes(" opip,"))
    return [
      {
        department: "Cardiology",
        doctor: "Dr One",
        captured: 9,
        opip: 5,
        admitted: 2,
        ct: 1,
        mri: 1,
        pet: 1,
        pharm: 1,
        lab: 1,
      },
    ];
  return [];
}
h.query = async (sql, values) => {
  warehouse.statements.push({ sql, values });
  warehouse.inFlight++;
  warehouse.mostInFlight = Math.max(warehouse.mostInFlight, warehouse.inFlight);
  try {
    if (warehouse.slowMs)
      await new Promise((resolve) => setTimeout(resolve, warehouse.slowMs));
    if (warehouse.fail(sql)) throw new Error("Query read timeout");
    return statementRows(sql, values);
  } finally {
    warehouse.inFlight--;
  }
};

/** Holds what the table would, and fails as DynamoDB would on an oversized item. */
let items: Map<string, StoreItem>;
const memoryStore: FigureStore = {
  async get(pk) {
    return items.get(pk);
  },
  async put(item) {
    if ((item.data?.length ?? 0) > 400 * 1024)
      throw new Error("Item too large");
    items.set(item.pk, item);
  },
};

let config: Map<string, Item>;
let userRecord: Record<string, unknown>;
const originalDeps = { ...deps };
const originalStore = figureCache.store;
function app() {
  const server = express();
  const ctx: OctaContext = {
    session: async () => ({
      principal: {
        userId: "viewer",
        displayName: "Synthetic",
        roleId: "nonclinical-viewer",
        permissions: ["dashboard.read"],
        scope: {
          authorizedUnits: [],
          admin: userRecord.role === "admin",
          patientDetail: false,
          phiExport: false,
        },
      },
    }),
    protectedMutation: () => false,
    guarded: (handler) => async (req, res, next) => {
      try {
        await handler(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaData(server, ctx);
  return server;
}
const get = async (path: string) => {
  const r = await request(app()).get(`/api/octa/${path}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, body: r.body as Record<string, any> };
};
const as = (user: Record<string, unknown>) => {
  userRecord = { displayName: "Synthetic", ...user };
};
const setting = (key: string, value: unknown, version = 1) =>
  config.set(`OCTA#SETTING#${key}`, {
    pk: `OCTA#SETTING#${key}`,
    sk: "CURRENT",
    value,
    version,
    updatedBy: "admin",
    updatedAt: "2026-11-07T00:00:00.000Z",
  });
const cacheOn = () => {
  figureCache.store = () => memoryStore;
};
const cacheOff = () => {
  figureCache.store = () => null;
};
/** Everything a figure is, leaving out only when it was read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const figuresOnly = (body: Record<string, any>) => {
  const copy = structuredClone(body);
  delete copy.figures;
  delete copy.asOf;
  if (copy.meta) {
    delete copy.meta.asOf;
    if (Array.isArray(copy.meta.freshness))
      copy.meta.freshness = copy.meta.freshness.filter(
        (line: string) => !line.startsWith("Figures as of"),
      );
  }
  if (copy.patch?.meta?.freshness)
    copy.patch.meta.freshness = copy.patch.meta.freshness.filter(
      (line: string) => !line.startsWith("Figures as of"),
    );
  return copy;
};
const pageReads = (query: string, base: "op" | "advised") => {
  const q = `${query}&base=${base}&from=${FROM}&to=${TO}`;
  return [
    `payload?detail=core&${q}`,
    `payload?detail=service&${q}`,
    `payload?detail=history&part=leads&${q}`,
    ...(base === "op" ? [`payload?detail=history&part=headline&${q}`] : []),
    `payload?detail=history&part=service&${q}`,
    `payload?detail=history&part=mom&${q}`,
    ...SECTION_PAGES.map((s) => `section/${s}?${q}`),
  ];
};

beforeEach(() => {
  items = new Map();
  config = new Map();
  warehouse.dataVersion = 1;
  warehouse.refreshedAt = new Date(Date.now() - 600_000).toISOString();
  warehouse.statements = [];
  warehouse.inFlight = 0;
  warehouse.mostInFlight = 0;
  warehouse.fail = () => false;
  warehouse.slowMs = 0;
  forgetStamp();
  as({ role: "admin" });
  deps.tables = { config: "test-config", auth: "test-auth" };
  deps.db = {
    get: async (_t, pk, sk) =>
      pk === "OCTA#USERS" && sk === "USER#viewer"
        ? ({ pk, sk, user: userRecord } as Item)
        : config.get(pk),
    query: async () => ({ items: [] }),
    transact: async () => true,
    delete: async () => undefined,
    bump: async () => true,
  };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  Object.assign(deps, originalDeps);
  figureCache.store = originalStore;
  vi.restoreAllMocks();
});

const ROLES: [string, Record<string, unknown>, string][] = [
  ["admin", { role: "admin" }, ""],
  ["cxo", { role: "cxo" }, ""],
  ["cluster-head", { role: "cluster-head", clusterKey: "hyderabad" }, ""],
  ["unit-head", { role: "unit-head", unitKeys: ["hitech"] }, "unit=hitech"],
  ["unit-user", { role: "unit-user", unitKeys: ["hitech"] }, "unit=hitech"],
  ["slm-head", { role: "slm-head", unitKeys: ["hitech"] }, "unit=hitech"],
  ["slm", { role: "slm", unitKeys: ["hitech"] }, "unit=hitech"],
  [
    "banjara-only",
    { role: "unit-head", unitKeys: ["banjara"] },
    "unit=banjara",
  ],
  [
    "banjara and copc",
    { role: "unit-head", unitKeys: ["banjara", "copc"] },
    "unit=banjara",
  ],
  [
    "doctor",
    { role: "doctor", unitKeys: ["hitech"], doctorName: "Dr One" },
    "",
  ],
];

describe("a cached number equals a direct read", () => {
  it.each(ROLES)(
    "%s: every read of a page, both bases, direct, then first read, then hit",
    async (_name, user, query) => {
      as(user);
      for (const base of ["op", "advised"] as const)
        for (const path of pageReads(query, base)) {
          cacheOff();
          const direct = await get(path);
          cacheOn();
          const miss = await get(path);
          warehouse.statements = [];
          const hit = await get(path);
          expect(hit.status).toBe(direct.status);
          expect(figuresOnly(miss.body)).toEqual(figuresOnly(direct.body));
          expect(figuresOnly(hit.body)).toEqual(figuresOnly(direct.body));
          if (direct.status === 200) expect(warehouse.statements).toEqual([]);
        }
    },
    120_000,
  );

  it("the Doctor page's read, in full", async () => {
    as({ role: "unit-head", unitKeys: ["hitech"], pages: ["doctor"] });
    const path = `doctor?name=${encodeURIComponent("Dr One")}&unit=hitech&base=op&from=2026-04-01&to=2026-09-30`;
    cacheOff();
    const direct = await get(path);
    expect(direct.status).toBe(200);
    cacheOn();
    await get(path);
    warehouse.statements = [];
    const hit = await get(path);
    expect(warehouse.statements).toEqual([]);
    expect(figuresOnly(hit.body)).toEqual(figuresOnly(direct.body));
    expect(hit.body.figures.from).toBe("cache");
  });

  it("rows survive the store byte for byte, and what JSON would change is not stored", async () => {
    const rows = [
      { a: 1.1 + 2.2, b: "12345678901234567890", c: null, d: true },
    ];
    const source = readThrough(memoryStore, "s", async () => rows, newTally());
    await source("SELECT 1", []);
    const again = await readThrough(
      memoryStore,
      "s",
      async () => {
        throw new Error("should not read");
      },
      newTally(),
    )("SELECT 1", []);
    expect(again).toEqual(rows);
    expect(storable([{ d: new Date() }] as never)).toBe(false);
    expect(storable([{ n: NaN }])).toBe(false);
    expect(storable([{ n: Infinity }])).toBe(false);
  });

  it("the same units in any order read the same entries", async () => {
    as({ role: "unit-head", unitKeys: ["nampally", "hitech"] });
    cacheOn();
    const q = `payload?detail=core&base=op&from=${FROM}&to=${TO}`;
    await get(q);
    as({ role: "unit-head", unitKeys: ["hitech", "nampally"] });
    warehouse.statements = [];
    const r = await get(q);
    expect(r.status).toBe(200);
    expect(warehouse.statements).toEqual([]);
  });
});

describe("authorization stays per request, after the cache", () => {
  // Everything warm first, by the widest read, so any leak would have something to leak.
  let warmed: Map<string, StoreItem> | undefined;
  beforeEach(async () => {
    cacheOn();
    warmed ??= await runWarm(new Date("2026-11-07T12:00:00Z")).then(
      () => new Map(items),
    );
    items = new Map(warmed);
    warehouse.statements = [];
  }, 120_000);
  const q = `base=op&from=2026-10-01&to=2026-10-31`;

  it.each([
    ["unit-head", { role: "unit-head", unitKeys: ["hitech"] }],
    ["unit-user", { role: "unit-user", unitKeys: ["hitech"] }],
    ["slm-head", { role: "slm-head", unitKeys: ["hitech"] }],
    ["slm", { role: "slm", unitKeys: ["hitech"] }],
    ["banjara-only", { role: "unit-head", unitKeys: ["banjara"] }],
    ["cluster-head", { role: "cluster-head", clusterKey: "hyderabad" }],
    ["doctor", { role: "doctor", unitKeys: ["hitech"], doctorName: "Dr One" }],
  ])("%s cannot read a warm unit outside its scope", async (_n, user) => {
    as(user);
    for (const path of [
      `payload?detail=core&unit=indore&${q}`,
      `payload?detail=service&unit=indore&${q}`,
      `payload?detail=history&part=mom&unit=indore&${q}`,
    ]) {
      const r = await get(path);
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain("Indore");
    }
    const section = await get(`section/compliance?unit=indore&${q}`);
    expect(section.status).toBe(403);
    expect(warehouse.statements).toEqual([]);
  });

  it("a user's all-units read holds only their units, though all units are warm", async () => {
    as({ role: "unit-head", unitKeys: ["hitech", "indore"] });
    const r = await get(`payload?detail=core&${q}`);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.units).sort()).toEqual(
      ["All units", "Hitech City", "Indore"].sort(),
    );
    expect(JSON.stringify(r.body)).not.toContain("Nampally");
  });

  // Owner 2026-12-09: an account given Banjara Hills holds COPC too (units.ts withLinkedUnits), so a
  // "Banjara-only" account no longer exists: it reads exactly as a holder of both, from the same warm rows.
  it("Banjara given alone reads as Banjara with COPC: same warm entry, nothing masked", async () => {
    const path = `payload?detail=core&unit=banjara&${q}`;
    as({ role: "unit-head", unitKeys: ["banjara", "copc"] });
    const both = await get(path);
    expect(warehouse.statements).toEqual([]);
    expect(both.body.db.conversion.cards.billed).not.toBeNull();

    as({ role: "unit-head", unitKeys: ["banjara"] });
    const only = await get(path);
    expect(warehouse.statements).toEqual([]);
    expect(only.status).toBe(200);
    expect(only.body.db.conversion.cards.billed).toBe(
      both.body.db.conversion.cards.billed,
    );
    expect(only.body.db.compliance.coordTotal.billed).toBe(
      both.body.db.compliance.coordTotal.billed,
    );
    expect(Object.keys(only.body.units).sort()).toEqual(
      Object.keys(both.body.units).sort(),
    );
  });

  it("Banjara given alone: sections match a holder of both", async () => {
    const statementsFor = async (user: Record<string, unknown>, s: string) => {
      as(user);
      return get(`section/${s}?unit=banjara&${q}`);
    };
    const holder = { role: "unit-head", unitKeys: ["banjara", "copc"] };
    const only = { role: "unit-head", unitKeys: ["banjara"] };
    for (const s of ["reports", "conversion", "compliance"]) {
      const a = await statementsFor(holder, s);
      const b = await statementsFor(only, s);
      expect(b.body.patch).toEqual(a.body.patch);
    }
    expect(warehouse.statements).toEqual([]);
  });

  it("a Banjara team member opens on Banjara Hills (Both), not All units, so the sub-filter shows", async () => {
    as({ role: "unit-head", unitKeys: ["banjara"] });
    const own = await get(`payload?detail=core&${q}`);
    expect(own.status).toBe(200);
    expect(own.body.scope.homeUnit).toBe("Banjara Hills");
    expect(Object.keys(own.body.units)).not.toContain("All units");
    // The same figures an admin gets by picking Banjara Hills.
    as({ role: "admin" });
    const picked = await get(`payload?detail=core&unit=banjara-hills&${q}`);
    expect(own.body.db.conversion.cards).toEqual(
      picked.body.db.conversion.cards,
    );
    // Vizag was already named for its pair; it stays so.
    as({ role: "unit-head", unitKeys: ["vizag-ramnagar"] });
    expect((await get(`payload?detail=core&${q}`)).body.scope.homeUnit).toBe(
      "Vizag",
    );
  });

  it("page access follows the ticks, not the role: an OPD manager ticked for Command Center reads it (owner 2026-12-09)", async () => {
    const opd = (pages?: string[]) =>
      as({
        role: "opd-manager",
        unitKeys: ["musheerabad"],
        ...(pages ? { pages } : {}),
      });
    opd(["command-center", "compliance"]);
    expect((await get(`section/overview?${q}`)).status).not.toBe(403);
    expect((await get(`section/conversion?${q}`)).status).toBe(403);
    // No ticks saved: the role's pages, which leave Command Center out.
    opd();
    expect((await get(`section/overview?${q}`)).status).toBe(403);
    // Ticks never reach another unit or Settings.
    opd(["command-center", "settings"]);
    expect((await get(`payload?detail=core&unit=hitech&${q}`)).status).toBe(
      403,
    );
  });

  it("doctor: bound to their own name, never another doctor's entry, and no page tables", async () => {
    as({ role: "doctor", unitKeys: ["hitech"], doctorName: "Dr One" });
    const denied = await get(
      `doctor?name=${encodeURIComponent("Dr Two")}&unit=hitech&${q}`,
    );
    expect(denied.status).toBe(403);
    expect((await get(`section/compliance?unit=hitech&${q}`)).status).toBe(403);
    expect(warehouse.statements).toEqual([]);
    const own = await get(`doctor?unit=hitech&${q}`);
    expect(own.status).toBe(200);
    // Warm unit-wide rows do not answer a doctor: every figure was read for this name.
    expect(warehouse.statements.length).toBeGreaterThan(0);
    const scoped = warehouse.statements.filter((s) =>
      /selected_doc|c\.doctor=/.test(s.sql),
    );
    expect(scoped.length).toBeGreaterThan(0);
    for (const s of scoped) expect(s.values).toContain("Dr One");

    as({ role: "doctor", unitKeys: ["hitech"], doctorName: "Dr Two" });
    warehouse.statements = [];
    const other = await get(`doctor?unit=hitech&${q}`);
    expect(other.status).toBe(200);
    // Second doctor: their own reads, not the first doctor's entries.
    expect(
      warehouse.statements.filter((s) => s.values.includes("Dr Two")).length,
    ).toBeGreaterThan(0);
    expect(warehouse.statements.some((s) => s.values.includes("Dr One"))).toBe(
      false,
    );
    expect(other.body.units[0].metrics.D1.value).not.toEqual(
      own.body.units[0].metrics.D1.value,
    );
  });

  it("a revoked user gets nothing from a warm entry", async () => {
    as({ role: "unit-head", unitKeys: ["hitech"], disabled: true });
    const r = await get(`payload?detail=core&unit=hitech&${q}`);
    expect(r.status).toBe(403);
    expect(warehouse.statements).toEqual([]);
  });
});

describe("the Doctor page read", () => {
  const filter = {
    from: "2026-04-01",
    to: "2026-09-30",
    unitKeys: ["hitech"],
    doctor: "Dr One",
    payor: "All" as const,
    casemix: "All" as const,
    base: "op" as const,
  };
  const statements = async (part?: "doctor") => {
    const seen: string[] = [];
    const result = await createMetricsLoader(async (sql, values) => {
      seen.push(sql);
      return statementRows(sql, values);
    })(filter, false, part);
    return { seen, result };
  };
  it("reads its headline before its services, and no doctor-by-doctor grain", async () => {
    const { seen } = await statements("doctor");
    const at = (text: string) => seen.findIndex((s) => s.includes(text));
    expect(at("headline_admission_rows")).toBeLessThan(
      at("master_source_rows"),
    );
    expect(seen[at("lead_captured")]).not.toContain("JOIN matrix_doc");
  });
  it("every D metric matches the full read", async () => {
    const d = (r: { units: { metrics: Record<string, unknown> }[] }) =>
      Object.fromEntries(
        Object.entries(r.units[0]!.metrics).filter(([id]) =>
          id.startsWith("D"),
        ),
      );
    const full = await statements();
    const light = await statements("doctor");
    expect(d(light.result)).toEqual(d(full.result));
  });
  it("reads only this doctor's patients' bills, and leaves unit-wide statements as they were", async () => {
    const service = async (doctor?: string) => {
      const seen: string[] = [];
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { doctor: _drop, ...rest } = filter;
      await createMetricsLoader(async (sql, values) => {
        if (sql.includes("master_source_rows")) seen.push(sql);
        return statementRows(sql, values);
      })({ ...rest, ...(doctor ? { doctor } : {}) }, false, "service");
      return seen[0]!;
    };
    expect(await service("Dr One")).toContain("IN (SELECT r FROM v)");
    expect(await service("Dr One")).toContain("rd AS (");
    const unit = await service();
    expect(unit).not.toContain("IN (SELECT r FROM");
    expect(unit).not.toContain("rd AS (");
    expect(unit).toMatch(/\+8 AND/);
  });
});

describe("patient rows", () => {
  it("drills read live every time and store nothing", async () => {
    as({ role: "unit-head", unitKeys: ["hitech"] });
    cacheOn();
    const path = `drill/lost?unit=hitech&base=op&from=${FROM}&to=${TO}`;
    await get(path);
    const first = warehouse.statements.length;
    expect(first).toBeGreaterThan(0);
    await get(path);
    expect(warehouse.statements.length).toBe(first * 2);
    expect(items.size).toBe(0);
  });
  it("the drill and export code has no path to the cache", () => {
    for (const file of [
      "../src/octa/data/drill.ts",
      "../src/octa/platform/export.ts",
    ]) {
      const code = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(code).not.toMatch(/figure-cache|readFigures|figure-warm/);
    }
  });
  it("a statement that returned patient columns is never stored", async () => {
    await readThrough(
      memoryStore,
      "s",
      async () => [{ uhid: "SYN-1", n: 1 }],
      newTally(),
    )("SELECT 2", []);
    await readThrough(
      memoryStore,
      "s",
      async () => [{ name: "Synthetic Patient" }],
      newTally(),
    )("SELECT 3", []);
    expect(items.size).toBe(0);
  });
  it("no aggregate statement selects a patient column the guard would refuse", async () => {
    as({ role: "admin" });
    cacheOn();
    await runWarm(new Date("2026-11-07T12:00:00Z"));
    // Everything the model answered was stored: nothing was turned away by the guard.
    const reads = warehouse.statements.length;
    expect(reads).toBeGreaterThan(0);
    expect(new Set(items.keys()).size).toBeGreaterThan(50);
  }, 120_000);
});

describe("the key", () => {
  const base = {
    from: FROM,
    to: TO,
    unitKeys: ["hitech"],
    payor: "All" as const,
    casemix: "All" as const,
    base: "op" as const,
  };
  const keysOf = async (filter: Record<string, unknown>) => {
    const seen: string[] = [];
    await createMetricsLoader(async (sql, values) => {
      // The billed services' statement (OPP, LINAC and USG's read follows it and ignores the base).
      if (sql.includes("master_source_rows"))
        seen.push(statementKey("stamp", sql, values));
      return statementRows(sql, values);
    })({ ...base, ...filter } as never, false, "service");
    return seen;
  };
  it.each([
    ["from", { from: "2026-10-02" }],
    ["to", { to: "2026-10-30" }],
    ["unit list", { unitKeys: ["indore"] }],
    ["payor", { payor: "CTI" }],
    ["base", { base: "advised" }],
    ["doctor", { doctor: "Dr One" }],
  ])("%s changes the service statement's key", async (_n, change) => {
    const before = await keysOf({});
    const after = await keysOf(change);
    expect(after.at(-1)).not.toBe(before.at(-1));
  });
  it("case mix changes the lead statement's key; the data stamp changes every key", async () => {
    const seen = async (filter: Record<string, unknown>) => {
      const list: string[] = [];
      await createMetricsLoader(async (sql, values) => {
        if (sql.includes("lead_captured"))
          list.push(statementKey("s", sql, values));
        return statementRows(sql, values);
      })({ ...base, ...filter } as never, false, "core");
      return list;
    };
    expect(await seen({ casemix: "Medical" })).not.toEqual(await seen({}));
    expect(statementKey("a", "SELECT 1", [])).not.toBe(
      statementKey("b", "SELECT 1", []),
    );
  });
  it("the stamp follows the update times, not the loads", async () => {
    let doctors = [{ n: 120, h: 9_000_000 }];
    let op = 5;
    const stampOf = () =>
      readDataStamp(async (sql) => {
        if (sql.includes("pg_class")) return [{ present: 1 }];
        if (sql === FEED_STAMP_SQL)
          return [{ feed: "op", last_day: "2026-11-07", n: op }];
        if (sql === DOC_STAMP_SQL) return doctors;
        return [];
      });
    // 13:00 IST: the 12:30 update stands.
    clockAt("2026-11-07T07:30:00Z");
    const before = await stampOf();
    expect(before).toBeTruthy();
    // A load or a doctor edit before 14:30 waits for it.
    doctors = [{ n: 121, h: 9_100_000 }];
    op = 6;
    clockAt("2026-11-07T08:59:00Z");
    expect(await stampOf()).toBe(before);
    // 14:30 IST.
    clockAt("2026-11-07T09:00:00Z");
    expect(await stampOf()).not.toBe(before);
  });
  it("a new load waits for the next update, then is read and stored apart from the old", async () => {
    as({ role: "unit-head", unitKeys: ["hitech"] });
    cacheOn();
    // This month's dates: they move with every update (a past month is kept by day, below).
    const path = `payload?detail=core&unit=hitech&base=op&from=2026-11-01&to=2026-11-07`;
    clockAt("2026-11-07T07:30:00Z");
    await runWarm();
    const warm = await get(path);
    expect(warm.body.figures.from).toBe("cache");
    // 12:30 IST is the update shown.
    expect(warm.body.figures.asOf).toBe("2026-11-07T07:00:00.000Z");
    warehouse.dataVersion = 2;
    forgetStamp();
    warehouse.statements = [];
    const held = await get(path);
    expect(warehouse.statements).toEqual([]);
    expect(figuresOnly(held.body)).toEqual(figuresOnly(warm.body));
    // 14:30 IST: the new load shows, warm, without the source.
    clockAt("2026-11-07T09:00:00Z");
    forgetStamp();
    await runWarm();
    warehouse.statements = [];
    const moved = await get(path);
    expect(warehouse.statements).toEqual([]);
    cacheOff();
    const direct = await get(path);
    expect(figuresOnly(moved.body)).toEqual(figuresOnly(direct.body));
    expect(figuresOnly(moved.body)).not.toEqual(figuresOnly(warm.body));
  }, 120_000);
});

describe("age and limits", () => {
  const path = `payload?detail=core&unit=hitech&base=op&from=${FROM}&to=${TO}`;
  // This month's dates at the clock these tests set: kept by update, not by day.
  const thisMonth =
    "payload?detail=core&unit=hitech&base=op&from=2026-11-01&to=2026-11-07";
  beforeEach(() => as({ role: "unit-head", unitKeys: ["hitech"] }));

  it("states the age beside the figures, on hit and miss", async () => {
    cacheOn();
    const miss = await get(path);
    expect(miss.body.meta.freshness[0]).toMatch(/^Figures as of \d\d:\d\d\.$/);
    const hit = await get(path);
    expect(hit.body.meta.freshness[0]).toMatch(/^Figures as of \d\d:\d\d\.$/);
    expect(hit.body.figures.asOf).toBe(miss.body.figures.asOf);
    const late = await get(
      `payload?detail=service&unit=hitech&base=op&from=${FROM}&to=${TO}`,
    );
    expect(late.body.patch.meta.freshness[0]).toMatch(/^Figures as of/);
  });
  it("words the time in IST, and names the day when it is not today", () => {
    const now = new Date("2026-11-07T10:00:00Z");
    expect(
      figuresLine(
        { asOf: "2026-11-07T09:55:00Z", from: "cache", stale: false },
        now,
      ),
    ).toBe("Figures as of 15:25.");
    expect(
      figuresLine(
        { asOf: "2026-11-06T17:55:00Z", from: "cache", stale: true },
        now,
      ),
    ).toBe(
      "Figures as of 6 Nov, 23:25: older than usual, because the source is busy. Reload to try again.",
    );
  });
  it("past the freshness limit an entry is not a hit: it reads the source", async () => {
    cacheOn();
    clockAt("2026-11-07T07:30:00Z");
    await get(thisMonth);
    for (const item of items.values())
      if (item.readAt) item.readAt -= FRESH_MS + 1000;
    warehouse.statements = [];
    const r = await get(thisMonth);
    expect(warehouse.statements.length).toBeGreaterThan(0);
    expect(r.body.figures.stale).toBe(false);
    expect(r.body.figures.from).toBe("source");
  });
  it("an earlier update, with the source down, is served only with the age said out loud", async () => {
    cacheOn();
    clockAt("2026-11-07T07:30:00Z");
    await get(thisMonth);
    clockAt("2026-11-07T09:30:00Z");
    forgetStamp();
    warehouse.fail = () => true;
    const r = await get(thisMonth);
    expect(r.status).toBe(200);
    expect(r.body.figures.stale).toBe(true);
    expect(r.body.meta.freshness[0]).toContain("older than usual");
    expect(r.body.meta.sourceStatus).not.toBe("source_unavailable");
  });
  it("past the hard limit it is never served", async () => {
    cacheOn();
    await get(path);
    for (const item of items.values())
      if (item.readAt) item.readAt -= STALE_LIMIT_MS + 1000;
    forgetStamp();
    warehouse.fail = () => true;
    const r = await get(path);
    expect(r.body.figures?.stale ?? false).toBe(false);
    expect(r.body.db.conversion.cards.billed).toBeNull();
  });
  it("an entry within the limit fills in for a timed-out read, whole, from one stamp", async () => {
    cacheOn();
    clockAt("2026-11-07T07:30:00Z");
    await get(thisMonth);
    warehouse.dataVersion = 2;
    // The next update came, one statement cannot finish, and nothing is warm under it.
    clockAt("2026-11-07T09:30:00Z");
    forgetStamp();
    warehouse.fail = (sql) => sql.includes("lead_captured");
    const r = await get(thisMonth);
    cacheOff();
    warehouse.dataVersion = 1;
    warehouse.fail = () => false;
    const old = await get(thisMonth);
    expect(figuresOnly(r.body)).toEqual(figuresOnly(old.body));
    expect(r.body.figures.stale).toBe(true);
  });
});

// Owner decision 2026-12-07: dates ending before this month are read once a day, not at every update.
describe("a past month is kept by day", () => {
  const past = `payload?detail=core&unit=hitech&base=op&from=${FROM}&to=${TO}`;
  beforeEach(() => as({ role: "unit-head", unitKeys: ["hitech"] }));

  it("keys by the update day when the range ends before this month", () => {
    const at = Date.parse("2026-11-07T07:30:00Z");
    expect(isPastRange("2026-10-31", at)).toBe(true);
    expect(isPastRange("2026-11-01", at)).toBe(false);
    expect(isPastRange(undefined, at)).toBe(false);
    // 12:30 and 19:30 IST share a day key; this month's dates do not.
    expect(stampFor("2026-10-31", at)).toBe(
      stampFor("2026-10-31", Date.parse("2026-11-07T14:30:00Z")),
    );
    expect(stampFor("2026-11-07", at)).not.toBe(
      stampFor("2026-11-07", Date.parse("2026-11-07T14:30:00Z")),
    );
    // Before 06:30 IST the evening's update stands, so the day is still the day before.
    expect(stampFor("2026-10-31", Date.parse("2026-11-08T00:30:00Z"))).toBe(
      stampFor("2026-10-31", at),
    );
    expect(stampFor("2026-10-31", Date.parse("2026-11-08T01:30:00Z"))).not.toBe(
      stampFor("2026-10-31", at),
    );
    // On the 1st, last month is past from the 06:30 update on.
    expect(isPastRange("2026-11-30", Date.parse("2026-12-01T00:30:00Z"))).toBe(
      false,
    );
    expect(isPastRange("2026-11-30", Date.parse("2026-12-01T01:30:00Z"))).toBe(
      true,
    );
  });
  it("a later update the same day reuses the day's figures; the next day reads again", async () => {
    cacheOn();
    clockAt("2026-11-07T07:30:00Z");
    const first = await get(past);
    warehouse.dataVersion = 2;
    clockAt("2026-11-07T14:30:00Z");
    forgetStamp();
    warehouse.statements = [];
    const later = await get(past);
    expect(warehouse.statements).toEqual([]);
    expect(later.body.figures.from).toBe("cache");
    // The figures; the page's update line and OP note follow the clock.
    expect(later.body.db).toEqual(first.body.db);
    // 07:00 IST the next day.
    clockAt("2026-11-08T01:30:00Z");
    forgetStamp();
    warehouse.statements = [];
    const next = await get(past);
    expect(warehouse.statements.length).toBeGreaterThan(0);
    expect(next.body.db).not.toEqual(first.body.db);
  });
});

describe("miss path", () => {
  const path = `payload?detail=core&unit=hitech&base=op&from=${FROM}&to=${TO}`;
  beforeEach(() => as({ role: "unit-head", unitKeys: ["hitech"] }));

  it("a failed statement is never stored; the others are, and the retry reads only that one", async () => {
    cacheOn();
    warehouse.fail = (sql) => sql.includes("lead_captured");
    const first = await get(path);
    expect(first.status).toBe(200);
    // Honest partial: the lead figures say they failed.
    expect(first.body.db.conversion.cards.advised ?? null).toBeNull();
    warehouse.fail = () => false;
    warehouse.statements = [];
    const retry = await get(path);
    expect(
      warehouse.statements.map((s) => s.sql.includes("lead_captured")),
    ).toContain(true);
    expect(
      warehouse.statements.filter((s) => s.sql.includes("headline_op_rows")),
    ).toEqual([]);
    cacheOff();
    const direct = await get(path);
    expect(figuresOnly(retry.body)).toEqual(figuresOnly(direct.body));
  });
  // Review 2026-12-03: the short read is handed to the backfill function, and the page is told to ask again.
  it("hands a read that came back short to the backfill and says the page is incomplete", async () => {
    cacheOn();
    const sent: string[] = [];
    const saved = { ...backfillDeps };
    backfillDeps.env = {
      OCTA_BACKFILL_FUNCTION: "aster-stage1-octa-backfill",
      AWS_ACCESS_KEY_ID: "AKIDSYNTHETIC",
      AWS_SECRET_ACCESS_KEY: "synthetic",
    };
    backfillDeps.send = async (_url, init) => {
      sent.push(String(init.body));
      return new Response(null, { status: 202 });
    };
    vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      warehouse.fail = (sql) => sql.includes("lead_captured");
      const first = await get(path);
      expect(first.body.meta.incomplete).toBeGreaterThan(0);
      expect(sent).toHaveLength(1);
      expect(JSON.parse(sent[0]!)).toMatchObject({
        octaScheduled: true,
        job: "backfill",
        task: {
          filter: { unitKeys: ["hitech"], from: FROM, to: TO },
          metrics: { part: "core" },
        },
      });
      warehouse.fail = () => false;
      const whole = await get(path);
      expect(whole.body.meta.incomplete).toBeUndefined();
      expect(sent).toHaveLength(1);
    } finally {
      Object.assign(backfillDeps, saved);
    }
  });
  it("with the store down, the app answers from the source as if there were no cache", async () => {
    figureCache.store = () => ({
      get: async () => {
        throw new Error("down");
      },
      put: async () => {
        throw new Error("down");
      },
    });
    const r = await get(path);
    cacheOff();
    const direct = await get(path);
    expect(r.status).toBe(200);
    expect(figuresOnly(r.body)).toEqual(figuresOnly(direct.body));
  });
  it("a store that only fails writing still answers with the figures", async () => {
    figureCache.store = () => ({
      get: memoryStore.get,
      put: async () => {
        throw new Error("down");
      },
    });
    const r = await get(path);
    expect(r.status).toBe(200);
    expect(r.body.figures.from).toBe("source");
  });
  it("no summary table: nothing is keyed or stored", async () => {
    const realQuery = h.query;
    h.query = async (sql, values) =>
      sql.includes("pg_class") ? [] : realQuery(sql, values);
    cacheOn();
    await get(path);
    h.query = realQuery;
    expect(items.size).toBe(0);
  });
  it("an entry over the item limit is split and read back", async () => {
    const big = Array.from({ length: 30000 }, (_, i) => ({
      a: `${i}-${Math.random().toString(36)}-${Math.random().toString(36)}`,
    }));
    await readThrough(
      memoryStore,
      "s",
      async () => big,
      newTally(),
    )("SELECT 9", []);
    const pieces = [...items.values()];
    expect(pieces.length).toBeGreaterThan(1);
    expect(Math.max(...pieces.map((p) => p.data!.length))).toBeLessThanOrEqual(
      CHUNK_BYTES,
    );
    const back = await readThrough(
      memoryStore,
      "s",
      async () => {
        throw new Error("should not read");
      },
      newTally(),
    )("SELECT 9", []);
    expect(back).toEqual(big);
  });
  it("never mixes stamps in one answer", async () => {
    cacheOn();
    const run = async (query: typeof h.query) => {
      const a = await query("A", []);
      const b = await query("B", []);
      return [a, b];
    };
    const connect = (<R>(work: (q: typeof h.query) => Promise<R>) =>
      work(async (sql, values) =>
        sql === "A" || sql === "B"
          ? [{ sql, version: warehouse.dataVersion }]
          : statementRows(sql, values),
      )) as never;
    await readThrough(
      memoryStore,
      "old",
      async () => [{ sql: "A", version: 1 }],
      newTally(),
    )("A", []);
    await publishStamp(memoryStore, "old", Date.now());
    warehouse.dataVersion = 2;
    forgetStamp();
    const { value: answer } = await readFigures(run, { connect });
    // "old" holds A but not B, so it cannot answer: both come from the source now.
    expect(answer).toEqual([
      [{ sql: "A", version: 2 }],
      [{ sql: "B", version: 2 }],
    ]);
  });
});

describe("the warmer", () => {
  const event = { octaScheduled: true, job: "warm" };
  const entry = () =>
    createScheduledEntry({ ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "config" });

  it("the plan covers each unit and all units, both months, both bases, every part and section", () => {
    const plan = warmPlan(new Date("2026-11-07T12:00:00Z"));
    const windows = new Set(
      plan.map((t) => `${t.filter.from}..${t.filter.to}`),
    );
    expect(windows).toEqual(
      new Set(["2026-11-01..2026-11-07", "2026-10-01..2026-10-31"]),
    );
    const lists = new Set(plan.map((t) => t.filter.unitKeys.join()));
    expect(lists.has(ALL.join())).toBe(true);
    for (const key of ALL)
      expect(lists.has(key === "banjara" ? "banjara,copc" : key)).toBe(true);
    expect(new Set(plan.map((t) => t.filter.base))).toEqual(
      new Set(["op", "advised"]),
    );
    const parts = new Set(plan.map((t) => t.metrics?.part ?? t.section));
    for (const part of [
      "core",
      "service",
      "leads",
      "headline",
      // Command's old section has no page left to read it (review 2026-11-25). Payor Wise Conversion is
      // hidden, so not warmed, until its release (owner 2026-12-08).
      ...SECTION_PAGES.filter(
        (x) => x !== "command" && (PAYOR_RELEASED || x !== "payorwise"),
      ),
    ])
      expect(parts.has(part as never)).toBe(true);
    expect(parts.has("command" as never)).toBe(false);
    // The Command Center's tables and Insights, for this month alone.
    for (const section of ["overview", "insights"])
      expect(
        new Set(
          plan.filter((t) => t.section === section).map((t) => t.filter.from),
        ),
      ).toEqual(new Set(["2026-11-01"]));
    // The Reports section reads the month-on-month grid, so no engine "mom" read is warmed.
    expect(parts.has("mom" as never)).toBe(false);
    // Current month first.
    expect(plan[0]!.filter.from).toBe("2026-11-01");
    expect(plan[0]!.filter.unitKeys).toEqual(ALL);
  });

  it("warms what the browser asks: every read of a warmed view then touches no source", async () => {
    cacheOn();
    const result = await runWarm(new Date());
    expect(result.stopped).toBe("finished");
    expect(warehouse.mostInFlight).toBe(1);
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
    }).format(new Date());
    const thisMonth = `from=${today.slice(0, 8)}01&to=${today}`;
    warehouse.statements = [];
    for (const [user, query] of [
      [{ role: "admin" }, ""],
      [{ role: "unit-head", unitKeys: ["hitech"] }, "unit=hitech"],
      [{ role: "unit-head", unitKeys: ["banjara"] }, "unit=banjara"],
      [{ role: "unit-head", unitKeys: ["banjara", "copc"] }, "unit=banjara"],
      [{ role: "unit-head", unitKeys: ["copc"] }, "unit=copc"],
    ] as [Record<string, unknown>, string][]) {
      as(user);
      for (const base of ["op", "advised"]) {
        for (const path of [
          `payload?detail=core&${query}&base=${base}&${thisMonth}`,
          `payload?detail=service&${query}&base=${base}&${thisMonth}`,
          `payload?detail=history&part=leads&${query}&base=${base}&${thisMonth}`,
          `payload?detail=history&part=service&${query}&base=${base}&${thisMonth}`,
          ...(base === "op"
            ? [
                `payload?detail=history&part=headline&${query}&base=${base}&${thisMonth}`,
              ]
            : []),
          ...SECTION_PAGES.filter(
            (s) => PAYOR_RELEASED || s !== "payorwise",
          ).map((s) => `section/${s}?${query}&base=${base}&${thisMonth}`),
        ]) {
          const r = await get(path);
          expect(r.status).toBe(200);
        }
      }
    }
    expect(warehouse.statements.map((s) => s.sql.slice(0, 100))).toEqual([]);
  }, 120_000);

  it("a second run reads nothing it already holds, and logs counts only", async () => {
    cacheOn();
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const first = await runWarm();
    forgetStamp();
    warehouse.statements = [];
    const second = await runWarm();
    expect(second.alreadyWarm).toBe(second.tasks);
    expect(second.statements.read).toBe(0);
    expect(first.warmed).toBeGreaterThan(0);
    const logged = lines.join("\n");
    expect(logged).toContain("octa_warm_finished");
    expect(logged).not.toMatch(/Dr One|Cardiology|SELECT/);
  }, 120_000);

  it("stops cleanly near the time limit and leaves the rest for the next run", async () => {
    cacheOn();
    warehouse.slowMs = 30;
    const result = await invocationDeadline.run(Date.now() + 20_400, () =>
      runWarm(),
    );
    expect(result.stopped).toBe("time");
    expect(result.notReached).toBeGreaterThan(0);
    expect(result.warmed + result.failed + result.alreadyWarm).toBe(
      result.tasks - result.notReached,
    );
  }, 60_000);

  it("stops when the cluster is too busy, stores no failed read, and resumes", async () => {
    cacheOn();
    warehouse.fail = (sql) =>
      !sql.includes("pg_class") &&
      !sql.includes("MAX(refreshed_at)") &&
      sql !== FEED_STAMP_SQL &&
      sql !== DOC_STAMP_SQL;
    const busy = await runWarm();
    expect(busy.stopped).toBe("busy");
    // Three in a row stop it; reads other readers had already begun finish, and fail too (lane-perf).
    expect(busy.failed).toBeGreaterThanOrEqual(3);
    expect(busy.failed).toBeLessThanOrEqual(3 + warmTiming.workers - 1);
    expect(warehouse.statements.length).toBeLessThan(40);
    warehouse.fail = () => false;
    forgetStamp();
    const after = await runWarm();
    expect(after.stopped).toBe("finished");
  }, 120_000);

  it("mid-rebuild: waits out the moment the summary is missing", async () => {
    cacheOn();
    warmTiming.stampRetryMs = 1;
    const real = h.query;
    let misses = 2;
    h.query = async (sql, values) =>
      sql.includes("pg_class") && misses-- > 0 ? [] : real(sql, values);
    const r = await runWarm();
    h.query = real;
    expect(r.stopped).toBe("finished");
  }, 120_000);

  // Review 2026-12-03: two Banjara backfills were lost to a refresh mid-swap.
  it("mid-rebuild: the backfill waits out the moment the summary is missing too", async () => {
    cacheOn();
    warmTiming.stampRetryMs = 1;
    vi.spyOn(console, "log").mockImplementation(() => {});
    const real = h.query;
    let misses = 2;
    h.query = async (sql, values) =>
      sql.includes("pg_class") && misses-- > 0 ? [] : real(sql, values);
    const r = await runBackfill({
      filter: {
        from: FROM,
        to: TO,
        unitKeys: ["hitech"],
        payor: "All",
        casemix: "All",
        base: "op",
      },
      metrics: { periods: false, part: "core" },
    });
    h.query = real;
    expect(r.outcome).toBe("warmed");
  }, 120_000);
  it("mid-rebuild: gives up cleanly if the summary stays missing", async () => {
    cacheOn();
    warmTiming.stampRetryMs = 1;
    const real = h.query;
    h.query = async (sql, values) =>
      sql.includes("pg_class") ? [] : real(sql, values);
    const r = await runWarm();
    h.query = real;
    expect(r.stopped).toBe("no_stamp");
    expect(items.size).toBe(0);
  });

  it("an update time passing during the run stops it, rather than storing new data under the old stamp", async () => {
    cacheOn();
    clockAt("2026-11-07T08:59:00Z");
    const real = h.query;
    let count = 0;
    h.query = async (sql, values) => {
      if (++count === 20) clockAt("2026-11-07T09:00:00Z");
      return real(sql, values);
    };
    const r = await runWarm();
    h.query = real;
    expect(r.stopped).toBe("data_moved");
    expect(r.notReached).toBeGreaterThan(0);
  }, 120_000);

  it("the refresh not having moved: nothing is re-read", async () => {
    cacheOn();
    await runWarm();
    warehouse.statements = [];
    const again = await runWarm();
    expect(again.stopped).toBe("finished");
    expect(again.statements.read).toBe(0);
    // Only the stamp's own reads (table check, refresh time, feeds, doctor list) and the list
    // table's procedure check, absent here.
    expect(
      new Set(warehouse.statements.map((s) => s.sql.slice(0, 30))).size,
    ).toBeLessThanOrEqual(5);
  }, 120_000);

  it("does nothing without a table, and says so", async () => {
    cacheOff();
    const r = await runWarm();
    expect(r.stopped).toBe("no_table");
    // Lists read no cache, so their table's refresh is still checked: here it has no procedure,
    // and the stored fees (used only with the lists' copy) are left alone.
    // Compliance's stored capture keys serve requests too, so their procedure is checked as well.
    expect(warehouse.statements.map((s) => s.sql)).toEqual([
      LIST_LEADS_PROCEDURE_SQL,
      CAPTURE_KEYS_PROCEDURE_SQL,
    ]);
  });

  it("rebuilds the lists at the five update times, in India time", () => {
    const at = (iso: string) => lastListLeadsSlot(new Date(iso)).toISOString();
    // 19:30 IST exactly: the 7:30 pm update.
    expect(at("2026-11-11T14:00:00Z")).toBe("2026-11-11T14:00:00.000Z");
    // 13:00 IST: the 12:30 update.
    expect(at("2026-11-11T07:30:00Z")).toBe("2026-11-11T07:00:00.000Z");
    // 6:29 am IST: still last evening's 7:30 pm.
    expect(at("2026-11-11T00:59:00Z")).toBe("2026-11-10T14:00:00.000Z");
  });

  it("rebuilds the lists' table on schedule, and a warm-up only catches up on a missed time", async () => {
    // 20:00 IST: the latest update was 7:30 pm IST (14:00 UTC).
    const now = new Date("2026-11-11T14:30:00Z");
    const run = async (
      rows: Record<string, unknown[]>,
      options?: { force?: boolean },
    ) => {
      const sent: string[] = [];
      const real = h.query;
      h.query = async (sql) => {
        sent.push(sql);
        return (rows[sql] ?? []) as Record<string, unknown>[];
      };
      try {
        return { outcome: await refreshListLeads(now, options), sent };
      } finally {
        h.query = real;
      }
    };
    const there = {
      [LIST_LEADS_PROCEDURE_SQL]: [{ present: 1 }],
      [LIST_LEADS_EXISTS_SQL]: [{ present: 1 }],
    };
    expect((await run({})).outcome).toBe("absent");
    expect((await run({}, { force: true })).outcome).toBe("absent");
    // Built after 6 pm: nothing to catch up.
    const fresh = await run({
      ...there,
      [LIST_LEADS_SQL]: [{ refreshed_at: "2026-11-11T14:01:00Z" }],
    });
    expect(fresh.outcome).toBe("fresh");
    expect(fresh.sent).not.toContain(LIST_LEADS_REFRESH_SQL);
    // Built at 3 pm and the 6 pm rebuild missed: catch up.
    const missed = await run({
      ...there,
      [LIST_LEADS_SQL]: [{ refreshed_at: "2026-11-11T09:31:00Z" }],
    });
    expect(missed.outcome).toBe("refreshed");
    expect(missed.sent).toContain(LIST_LEADS_REFRESH_SQL);
    // The schedule rebuilds whatever the copy's age.
    const scheduled = await run(
      {
        ...there,
        [LIST_LEADS_SQL]: [{ refreshed_at: "2026-11-11T13:59:00Z" }],
      },
      { force: true },
    );
    expect(scheduled.outcome).toBe("refreshed");
    // Procedure there but no table yet: build it.
    const first = await run({ [LIST_LEADS_PROCEDURE_SQL]: [{ present: 1 }] });
    expect(first.outcome).toBe("refreshed");
  });

  it("rebuilds K06's stored fees with each lists rebuild, or when the table is missing", async () => {
    const now = new Date("2026-11-11T14:30:00Z");
    const run = async (rows: Record<string, unknown[]>) => {
      const sent: string[] = [];
      const real = h.query;
      h.query = async (sql) => {
        sent.push(sql);
        return (rows[sql] ?? []) as Record<string, unknown>[];
      };
      try {
        await refreshListLeads(now, { force: true });
        return sent;
      } finally {
        h.query = real;
      }
    };
    const lists = { [LIST_LEADS_PROCEDURE_SQL]: [{ present: 1 }] };
    // No fee procedure yet: lists rebuild, fees are left alone.
    expect(await run(lists)).not.toContain(CONSULT_FEE_REFRESH_SQL);
    // Lists rebuilt: the fees follow.
    expect(
      await run({ ...lists, [CONSULT_FEE_PROCEDURE_SQL]: [{ present: 1 }] }),
    ).toContain(CONSULT_FEE_REFRESH_SQL);
    // A failed fee rebuild never fails the lists' rebuild.
    const real = h.query;
    h.query = async (sql) => {
      if (sql === CONSULT_FEE_REFRESH_SQL) throw new Error("Synthetic failure");
      return sql === LIST_LEADS_PROCEDURE_SQL ||
        sql === CONSULT_FEE_PROCEDURE_SQL
        ? [{ present: 1 }]
        : [];
    };
    try {
      expect(await refreshListLeads(now, { force: true })).toBe("refreshed");
    } finally {
      h.query = real;
    }
    // Lists still fresh (a warm-up's catch-up check) but the fee table is missing: build it.
    const sent: string[] = [];
    const rows: Record<string, unknown[]> = {
      [LIST_LEADS_PROCEDURE_SQL]: [{ present: 1 }],
      [LIST_LEADS_EXISTS_SQL]: [{ present: 1 }],
      [LIST_LEADS_SQL]: [{ refreshed_at: "2026-11-11T14:01:00Z" }],
      [CONSULT_FEE_PROCEDURE_SQL]: [{ present: 1 }],
      [CENSUS_PAYOR_PROCEDURE_SQL]: [{ present: 1 }],
    };
    h.query = async (sql) => {
      sent.push(sql);
      return (rows[sql] ?? []) as Record<string, unknown>[];
    };
    try {
      expect(await refreshListLeads(now)).toBe("fresh");
    } finally {
      h.query = real;
    }
    expect(sent).toContain(CONSULT_FEE_EXISTS_SQL);
    expect(sent).toContain(CONSULT_FEE_REFRESH_SQL);
    // The census payor table follows the same rule.
    expect(sent).toContain(CENSUS_PAYOR_EXISTS_SQL);
    expect(sent).toContain(CENSUS_PAYOR_REFRESH_SQL);
    // Then the company payor types (lane filter-fix), absent here: nothing to run.
    expect(sent.at(-1)).toBe(COMPANY_TYPE_PROCEDURE_SQL);
  });

  it("the list-leads job rebuilds the lists' table and its stored fees, nothing else", async () => {
    const sent: string[] = [];
    const real = h.query;
    h.query = async (sql) => {
      sent.push(sql);
      return sql === LIST_LEADS_PROCEDURE_SQL ? [{ present: 1 }] : [];
    };
    try {
      const result = (await entry()(
        { octaScheduled: true, job: "list-leads" },
        { getRemainingTimeInMillis: () => 880_000 },
      )) as { job?: string; outcome?: string };
      expect(result).toEqual({ job: "list-leads", outcome: "refreshed" });
      expect(sent).toEqual([
        LIST_LEADS_PROCEDURE_SQL,
        LIST_LEADS_REFRESH_SQL,
        CONSULT_FEE_PROCEDURE_SQL,
        CENSUS_PAYOR_PROCEDURE_SQL,
        COMPANY_TYPE_PROCEDURE_SQL,
      ]);
    } finally {
      h.query = real;
    }
  });

  it("the Lambda entry dispatches on job and runs today's work otherwise", async () => {
    cacheOn();
    const warm = (await entry()(event, {
      getRemainingTimeInMillis: () => 880_000,
    })) as { job?: string; stopped?: string };
    expect(warm.job).toBe("warm");
    expect(warm.stopped).toBe("finished");
    for (const other of [
      { octaScheduled: true },
      { octaScheduled: true, job: "reports" },
      { octaScheduled: true, job: 1 },
    ]) {
      const statements = warehouse.statements.length;
      const r = (await entry()(other, {
        getRemainingTimeInMillis: () => 280_000,
      })) as Record<string, unknown>;
      expect(r).toHaveProperty("nudges");
      expect(r).not.toHaveProperty("job");
      expect(warehouse.statements.length).toBe(statements);
    }
    await expect(entry()({ job: "warm" }, undefined)).rejects.toThrow(
      /not a scheduled/i,
    );
  }, 120_000);
});

describe("page filters on a section", () => {
  const q = `unit=hitech&base=op&from=${FROM}&to=${TO}`;
  beforeEach(() => as({ role: "unit-head", unitKeys: ["hitech"] }));
  it("count from the same rows as the tables, and read no more from a warm cache", async () => {
    cacheOn();
    const whole = await get(`section/compliance?${q}`);
    warehouse.statements = [];
    const one = await get(
      `section/compliance?${q}&doctor=${encodeURIComponent("Dr One")}`,
    );
    expect(warehouse.statements).toEqual([]);
    const row = whole.body.patch.db.compliance.deptDoctors.Cardiology.find(
      (r: unknown[]) => r[0] === "Dr One",
    );
    expect(one.body.cards).toMatchObject({
      billed: row[1],
      captured: row[2],
      emr: row[3],
    });
    expect(whole.body.cards).toBeUndefined();
    // The unfiltered tables come back alongside, unchanged.
    expect(one.body.patch).toEqual(whole.body.patch);
  });
  it("a page filter is not the source's doctor scope, and does not widen anything", async () => {
    as({ role: "unit-head", unitKeys: ["banjara"] });
    const r = await get(
      `section/conversion?unit=banjara&base=op&from=${FROM}&to=${TO}&department=Cardiology`,
    );
    expect(r.status).toBe(200);
    // Banjara holds COPC too (owner 2026-12-09), so the filtered tile shows the OPD count.
    expect(r.body.cards.billed).not.toBeNull();
    expect(r.body.cards.captured).toBe(800);
    expect(
      (
        await get(
          `section/conversion?unit=indore&base=op&department=Cardiology`,
        )
      ).status,
    ).toBe(403);
    as({ role: "doctor", unitKeys: ["hitech"], doctorName: "Dr One" });
    expect(
      (
        await get(
          `section/conversion?${q}&doctor=${encodeURIComponent("Dr One")}`,
        )
      ).status,
    ).toBe(403);
  });
  it("pipeline, conversion and SLM tiles narrow by their own filters; no match is a zero", async () => {
    const pipeline = await get(`section/pipeline?${q}&slm=S`);
    expect(pipeline.body.cards).toMatchObject({ leads: 6, valueL: 3.5 });
    const none = await get(`section/pipeline?${q}&slm=Nobody`);
    // No open lead is a real ₹0 (K16), and nothing left out for want of an ARPD.
    expect(none.body.cards).toMatchObject({
      leads: 0,
      valueL: 0,
      valueUnpriced: 0,
    });
    const slm = await get(`section/slm?${q}&slm=S`);
    expect(slm.body.cards).toMatchObject({
      captured: 9,
      won: 2,
      pipe: 3,
      pipePct: 60,
      pipeVal: 3.5,
    });
    const conversion = await get(
      `section/conversion?${q}&department=Cardiology`,
    );
    expect(conversion.body.cards).toMatchObject({
      advised: 400,
      admitted: 180,
      convPct: 45,
      pipeline: 6,
      hisAdm: null,
    });
    const coordinator = await get(`section/compliance?${q}&coordinator=C`);
    expect(coordinator.body.cards).toMatchObject({ captured: 9, emr: null });
  });
  it("narrows conversion tiles by a JSON list of departments, and rejects a malformed one", async () => {
    const one = await get(`section/conversion?${q}&department=Cardiology`);
    const list = await get(
      `section/conversion?${q}&departments=${encodeURIComponent(JSON.stringify(["Cardiology"]))}`,
    );
    expect(list.status).toBe(200);
    expect(list.body.cards).toEqual(one.body.cards);
    const none = await get(
      `section/conversion?${q}&departments=${encodeURIComponent(JSON.stringify(["Nobody"]))}`,
    );
    expect(none.body.cards).toMatchObject({ advised: 0 });
    for (const bad of ["not-json", "[]", JSON.stringify("Cardiology")])
      expect(
        (
          await get(
            `section/conversion?${q}&departments=${encodeURIComponent(bad)}`,
          )
        ).status,
      ).toBe(400);
  });
  it("narrows compliance and conversion tiles by a JSON list of doctors, and rejects a malformed one", async () => {
    const enc = (list: unknown) => encodeURIComponent(JSON.stringify(list));
    for (const section of ["compliance", "conversion"]) {
      const one = await get(
        `section/${section}?${q}&doctor=${encodeURIComponent("Dr One")}`,
      );
      const list = await get(
        `section/${section}?${q}&doctors=${enc(["Dr One", "Dr One", "Nobody"])}`,
      );
      expect(list.status).toBe(200);
      expect(list.body.cards).toEqual(one.body.cards);
      const none = await get(
        `section/${section}?${q}&doctors=${enc(["Nobody"])}`,
      );
      expect(none.body.cards).toMatchObject({ captured: 0 });
    }
    // With departments: both must hold.
    const both = await get(
      `section/compliance?${q}&doctors=${enc(["Dr One"])}&departments=${enc(["Nowhere"])}`,
    );
    expect(both.body.cards).toMatchObject({ captured: 0 });
    for (const bad of [
      "not-json",
      "[]",
      JSON.stringify("Dr One"),
      JSON.stringify([""]),
      JSON.stringify(Array.from({ length: 101 }, (_, i) => `Dr ${i}`)),
    ])
      expect(
        (
          await get(
            `section/compliance?${q}&doctors=${encodeURIComponent(bad)}`,
          )
        ).status,
      ).toBe(400);
    // A repeated parameter is not a list.
    expect(
      (
        await get(
          `section/compliance?${q}&doctors=${enc(["Dr One"])}&doctors=${enc(["Dr Two"])}`,
        )
      ).status,
    ).toBe(400);
  });
  it("rejects an unknown filter", async () => {
    expect((await get(`section/pipeline?${q}&uhid=1`)).status).toBe(400);
  });
});

describe("saved Settings drive the figures", () => {
  const unit = { role: "unit-head", unitKeys: ["hitech"] };
  const q = `unit=hitech&base=advised&from=${FROM}&to=${TO}`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pipelineValue = (body: Record<string, any>) =>
    body.db.pipeline.valueLacs;
  beforeEach(() => as(unit));

  it("ARPD: a save changes the value at once, even with the old figure warm; clearing reverts it", async () => {
    cacheOn();
    const before = await get(`payload?detail=core&${q}`);
    expect(pipelineValue(before.body)).toBe(60);
    expect(before.body.meta.inputSources.hitech.arpd).toEqual({
      source: "database",
    });

    setting("arpd", { hitech: { " Cardiology ": 200000 } });
    const saved = await get(`payload?detail=core&${q}`);
    expect(pipelineValue(saved.body)).toBe(120);
    expect(saved.body.meta.inputSources.hitech.arpd).toEqual({
      source: "saved",
      departments: 1,
      version: 1,
    });
    const leads = warehouse.statements.at(-1)!;
    expect(leads).toBeDefined();

    config.delete("OCTA#SETTING#arpd");
    warehouse.statements = [];
    const cleared = await get(`payload?detail=core&${q}`);
    expect(pipelineValue(cleared.body)).toBe(60);
    // The earlier entry is the right one again, so no statement ran.
    expect(warehouse.statements).toEqual([]);
    expect(figuresOnly(cleared.body)).toEqual(figuresOnly(before.body));
  });

  it("ARPD: never a stale figure on a save, even with the source down", async () => {
    cacheOn();
    await get(`payload?detail=core&${q}`);
    setting("arpd", { hitech: { Cardiology: 200000 } });
    forgetStamp();
    warehouse.fail = (sql) => sql.includes("lead_captured");
    const r = await get(`payload?detail=core&${q}`);
    expect(pipelineValue(r.body)).not.toBe(60);
  });

  it("ARPD inherits unit over cluster over group, field by field, and other units stay on the database", async () => {
    as({ role: "unit-head", unitKeys: ["hitech", "indore"] });
    setting("arpd", {
      group: { Cardiology: 300000 },
      hitech: { Cardiology: 200000 },
    });
    cacheOff();
    const source: { values: unknown[]; sql: string }[] = [];
    const real = h.query;
    h.query = async (sql, values) => {
      if (sql.includes("saved_ar")) source.push({ sql, values });
      return real(sql, values);
    };
    await get(`payload?detail=core&base=advised&from=${FROM}&to=${TO}`);
    h.query = real;
    const { sql, values } = source[0]!;
    const rows = [
      ...sql.matchAll(
        /SELECT \$(\d+)::varchar arpd_unit,\$(\d+)::varchar dept,\$(\d+)::float price/g,
      ),
    ].map((m) => [
      values[Number(m[1]) - 1],
      values[Number(m[2]) - 1],
      values[Number(m[3]) - 1],
    ]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["hi-tech", "cardiology", 200000],
        ["indore", "cardiology", 300000],
      ]),
    );
  });

  it("ARPD also prices the Pipeline and Reports tables, and a Banjara save covers COPC's leads", async () => {
    as({ role: "unit-head", unitKeys: ["banjara"] });
    setting("arpd", {
      banjara: { Cardiology: 250000 },
      copc: { Cardiology: 1 },
    });
    cacheOff();
    warehouse.statements = [];
    const r = await get(
      `section/pipeline?unit=banjara&base=op&from=${FROM}&to=${TO}`,
    );
    expect(r.body.inputSources).toEqual({
      banjara: expect.objectContaining({
        arpd: { source: "saved", departments: 1, version: 1 },
      }),
    });
    const priced = warehouse.statements.filter((s) =>
      s.sql.includes("saved_ar"),
    );
    expect(priced.length).toBeGreaterThan(0);
    for (const s of priced) {
      expect(s.values).toContain(250000);
      expect(s.values).not.toContain(1);
    }
  });

  it("service window: a save changes the calculation, clearing reverts it, and it is per service", async () => {
    cacheOn();
    const read = () => get(`payload?detail=service&${q}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pharmacy = (b: Record<string, any>) =>
      b.scorecards[0].patch.matrix.oppharm;
    const before = await read();
    setting("serviceWindows", { hitech: { pharmacy: 30 } });
    warehouse.statements = [];
    const saved = await read();
    expect(pharmacy(saved.body)).not.toEqual(pharmacy(before.body));
    const statement = warehouse.statements.find((s) =>
      s.sql.includes("master_source_rows"),
    )!;
    expect(statement.sql).toContain("b.pharmacy=1 AND b.dt<=a.dt+30");
    expect(statement.sql).toContain("b.ct=1 AND b.dt<=a.dt+7");
    // Bills up to the longest window must be read; the other services keep their own seven.
    expect(statement.sql).toContain("a.dt+30 GROUP BY");
    expect(statement.sql).toMatch(/"invoice date"<\$\d+::date\+31/);
    config.delete("OCTA#SETTING#serviceWindows");
    warehouse.statements = [];
    const cleared = await read();
    expect(warehouse.statements).toEqual([]);
    expect(figuresOnly(cleared.body)).toEqual(figuresOnly(before.body));
  });

  it("service window: differing units each keep their own", async () => {
    const seen: string[] = [];
    await createMetricsLoader(async (sql, values) => {
      if (sql.includes("master_source_rows")) seen.push(sql);
      return statementRows(sql, values);
    })(
      {
        from: FROM,
        to: TO,
        unitKeys: ["hitech", "indore"],
        payor: "All",
        casemix: "All",
        base: "advised",
      },
      false,
      "service",
      {
        arpd: {},
        windows: {
          hitech: { lab: { days: 3, version: 1, scope: "hitech" } },
          indore: { lab: { days: 10, version: 1, scope: "indore" } },
        },
      },
    );
    expect(seen[0]).toMatch(/b\.lab=1 AND b\.dt<=a\.dt\+CASE a\.unit_key WHEN/);
    expect(seen[0]).toContain("THEN 3");
    expect(seen[0]).toContain("THEN 10");
  });

  it("the audit note sits on the metric, and says which source; a window saved at seven is still 'saved'", async () => {
    setting("arpd", { hitech: { Cardiology: 200000 } });
    setting("serviceWindows", { hitech: { pharmacy: 7, ct: 14 } });
    as({ role: "unit-head", unitKeys: ["hitech"], pages: ["doctor"] });
    cacheOff();
    const r = await get(
      `doctor?name=${encodeURIComponent("Dr One")}&unit=hitech&base=op&from=${FROM}&to=${TO}`,
    );
    const metrics = r.body.units[0].metrics;
    expect(metrics.D4.inputSource.arpd.source).toBe("saved");
    expect(metrics.D8.inputSource.serviceWindows.pharmacy).toEqual({
      source: "saved",
      days: 7,
      version: 1,
    });
    expect(metrics.D10.inputSource.serviceWindows.ct.days).toBe(14);
    expect(metrics.D11.inputSource.serviceWindows.mri).toEqual({
      source: "default",
      days: 7,
    });
    expect(JSON.stringify(metrics.D4.inputSource)).not.toContain("200000");
  });

  it("unset settings: every statement and every number is today's", async () => {
    const empty = { arpd: {}, windows: {} };
    const filter = {
      from: FROM,
      to: TO,
      unitKeys: ALL,
      payor: "All" as const,
      casemix: "All" as const,
      base: "advised" as const,
    };
    for (const part of [
      "core",
      "service",
      "doctor",
      "leads",
      "headline",
      "mom",
    ] as const) {
      const today: string[] = [];
      const withInputs: string[] = [];
      const periods =
        part === "mom"
          ? true
          : ["core", "service", "doctor"].includes(part)
            ? false
            : ("history" as const);
      const plain = await createMetricsLoader(async (sql, values) => {
        today.push(sql + JSON.stringify(values));
        return statementRows(sql, values);
      })(filter, periods, part);
      const unset = await createMetricsLoader(async (sql, values) => {
        withInputs.push(sql + JSON.stringify(values));
        return statementRows(sql, values);
      })(filter, periods, part, empty);
      expect(withInputs).toEqual(today);
      // Only the audit note differs.
      const strip = (o: unknown) =>
        JSON.parse(
          JSON.stringify(o, (k, v) =>
            k === "inputSource" || k === "generatedAt" ? undefined : v,
          ),
        );
      expect(strip(unset)).toEqual(strip(plain));
    }
    for (const section of SECTION_PAGES) {
      const today: string[] = [];
      const withInputs: string[] = [];
      const plain = await createSectionLoader(async (sql, values) => {
        today.push(sql + JSON.stringify(values));
        return statementRows(sql, values);
      })(section, filter, { targets: { compliance: 0.5 } });
      const unset = await createSectionLoader(async (sql, values) => {
        withInputs.push(sql + JSON.stringify(values));
        return statementRows(sql, values);
      })(section, filter, { targets: { compliance: 0.5 }, inputs: empty });
      expect(withInputs).toEqual(today);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { inputSources: _ignored, ...rest } = unset;
      expect(rest).toEqual(plain);
    }
  }, 60_000);

  it("a corrupt setting fails the read rather than guessing", async () => {
    setting("arpd", { hitech: { Cardiology: -5 } });
    const payload = await get(`payload?detail=core&${q}`);
    expect(payload.status).toBe(503);
    const section = await get(`section/pipeline?${q}`);
    expect(section.body.status).toBe("source_unavailable");
    expect(warehouse.statements).toEqual([]);
  });
});

describe("list summaries through the figure cache", () => {
  const summaryFilter = {
    from: "2026-11-01",
    to: "2026-11-07",
    unitKeys: ["nampally"],
    payor: "All",
    casemix: "All",
    base: "advised",
  } as const;
  const summary = (unitKeys: string[] = ["nampally"]) =>
    listRequest.run({ narrowing: {}, view: "summary" }, () =>
      loadListSummary(
        "capNotBilled",
        { ...summaryFilter, unitKeys } as never,
        false,
      ),
    );

  it("answers a second open of the same list from the cache, without the source", async () => {
    cacheOn();
    const first = await summary();
    expect(first.status).not.toBe("unavailable");
    const read = warehouse.statements.length;
    expect(read).toBeGreaterThan(0);
    // Warm entries answer without the source.
    warehouse.statements = [];
    const second = await summary();
    expect(
      warehouse.statements.filter(
        (s) => !/pg_class|MAX\(refreshed_at\)|FEED|doc/i.test(s.sql),
      ).length,
    ).toBe(0);
    expect((second as { summary?: unknown }).summary).toEqual(
      (first as { summary?: unknown }).summary,
    );
  });

  it("remembers what was opened so the warm job replays it with today's window", async () => {
    cacheOn();
    const now = Date.parse("2026-11-07T06:00:00Z");
    const entry = hotListOf(
      "capNotBilled",
      { ...summaryFilter } as never,
      false,
      now,
    );
    // Month to date stays month to date.
    const tomorrow = replayHotList(entry, now + 86_400_000);
    expect([tomorrow.filter.from, tomorrow.filter.to]).toEqual([
      "2026-11-01",
      "2026-11-08",
    ]);
    // Next month: the new month's first day.
    expect(
      replayHotList(entry, Date.parse("2026-12-03T06:00:00Z")).filter.from,
    ).toBe("2026-12-01");
    // A window of the last 7 days keeps its length.
    const week = hotListOf(
      "lost",
      { ...summaryFilter, from: "2026-10-31" } as never,
      false,
      now,
    );
    expect(replayHotList(week, now + 2 * 86_400_000).filter).toMatchObject({
      from: "2026-11-02",
      to: "2026-11-09",
    });
    // A past window is replayed as asked.
    const october = hotListOf(
      "lost",
      { ...summaryFilter, from: "2026-10-01", to: "2026-10-31" } as never,
      false,
      now,
    );
    expect(replayHotList(october, now + 86_400_000).filter).toMatchObject({
      from: "2026-10-01",
      to: "2026-10-31",
    });
    // An open is remembered (once per instance every few minutes), and the plan reads it after the
    // pages' own reads.
    await summary(["indore"]);
    const hot = await readHotLists(memoryStore);
    expect(hot.map((h) => (h.request as { kind: string }).kind)).toEqual([
      "capNotBilled",
    ]);
    expect(JSON.stringify(hot)).not.toMatch(
      /uhid|patient_?name|registration|mobile/i,
    );
    const plan = warmPlan(new Date("2026-11-07T12:00:00Z"), [], [], hot);
    const at = plan.findIndex((t) => t.list);
    expect(at).toBeGreaterThan(0);
    expect(plan[at]!.list).toEqual({
      kind: "capNotBilled",
      patientDetail: false,
    });
    expect(plan.slice(0, at).every((t) => t.filter.from === "2026-11-01")).toBe(
      true,
    );
  });
});
