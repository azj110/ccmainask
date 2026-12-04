import express from "express";
import request from "supertest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createExportLoader,
} from "../src/octa/data/drill.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
const f = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw Error("No live source");
  },
}));
vi.mock("../src/octa/data/drill.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/drill.js")>();
  return {
    ...actual,
    loadDrill: actual.createDrillLoader(f.source),
    loadExport: actual.createExportLoader(f.source),
  };
});
const filter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "op",
} as const;
const original = deps.db;
let record: Item;
let events: Item[];
let principal: OctaPrincipal;
let db: DatabaseSync;
const body = (department: unknown = "Dept") => ({
  format: "csv",
  kind: "pipeline",
  unitKey: "hitech",
  from: filter.from,
  to: filter.to,
  department,
  doctor: "Doctor A",
  ageSubset: "stale",
});
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async () => ({ principal }),
    protectedMutation: () => true,
    guarded: (h) => async (q, r, n) => {
      try {
        await h(q, r, n);
      } catch {
        r.status(503).json({ error: "unavailable" });
      }
    },
  };
  mountOctaData(a, ctx);
  mountOctaExport(a, ctx);
  return a;
}
const get = (department = "Dept", extra = {}) =>
  request(app())
    .get("/api/octa/drill/pipeline")
    .query({
      unit: "hitech",
      department,
      doctor: "Doctor A",
      ageSubset: "stale",
      ...extra,
    });
const send = (extra = {}) =>
  request(app())
    .post("/api/octa/actions/export")
    .send({ ...body(), ...extra });
beforeEach(() => {
  events = [];
  principal = {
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
  record = {
    pk: "OCTA#USERS",
    sk: "USER#fixture",
    user: {
      role: "unit-head",
      displayName: "Fixture",
      unitKeys: ["hitech"],
      pages: ["pipeline", "conversion"],
    },
  };
  deps.db = {
    ...original,
    get: async (_table, pk) => (pk === "OCTA#USERS" ? record : undefined),
    transact: async (puts) => {
      events.push(...puts.map((p) => p.item));
      return true;
    },
  };
  db = new DatabaseSync(":memory:");
  db.function("octet_length", (value) =>
    value === null ? null : Buffer.byteLength(String(value)),
  );
  db.exec(`ATTACH DATABASE ':memory:' AS care; CREATE TABLE care.doc(unit,op_doc,octa_doc,bi_doc,department_bi,octa_dep,op_dep); CREATE TABLE care.opd_captured_ultimate
    (cons_date INTEGER, uhid TEXT, location TEXT, department TEXT, doctor TEXT, assigned TEXT, admissiontype TEXT, lead_lost_reason TEXT, admission INTEGER, "admission converted" INTEGER, "admission lost" INTEGER, rank_in_concat INTEGER, "captured by" TEXT, name TEXT, challenge TEXT, estimate REAL, estimate_payors TEXT, last_activity_date TEXT, note TEXT, followupdate TEXT)`);
  const insert = db.prepare(
    "INSERT INTO care.opd_captured_ultimate VALUES (?,?,?,?,?,'raw-assignee','MM',NULL,1,0,?,1,'valid',NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
  );
  for (const [i, department] of [
    "Dept",
    "Dept",
    "dept",
    "Dept ",
    " Dept",
    "",
    null,
    "null",
    "x'; DROP TABLE care.doc; --",
  ].entries())
    insert.run(980, `synthetic-${i}`, "hitech", department, "Doctor A", 0);
  insert.run(980, "other-unit", "nampally", "Dept", "Doctor A", 0);
  insert.run(980, "other-doctor", "hitech", "Dept", "Doctor B", 0);
  insert.run(999, "young", "hitech", "Dept", "Doctor A", 0);
  insert.run(900, "older", "hitech", "Dept", "Doctor A", 0);
  insert.run(980, "lost", "hitech", "Dept", "Doctor A", 1);
  f.source
    .mockReset()
    .mockImplementation(async (sql: string, params: unknown[]) => {
      const args: SQLInputValue[] = [];
      // Adapt only Redshift casts/date arithmetic and explicit case collation.
      const adapted = sql
        .replace(
          /COLLATE\((c\.department|\$\d+::varchar\(800\)), 'case_sensitive'\)/g,
          "$1",
        )
        .replace(/::(?:date|varchar|integer)(?:\(800\))?/g, "")
        .replace(/\bcurrent_date\b/g, "1000")
        // Day numbers here: every lead is after the pipeline's 1 Dec 2026 cut-over (cohort.pipelineLead).
        .replace(/'2026-12-01'/g, "0")
        .replace(/\$(\d+)/g, (_, n) => {
          const value = params[Number(n) - 1];
          args.push(
            (value === filter.from
              ? 900
              : value === filter.to
                ? 1000
                : value) as SQLInputValue,
          );
          return "?";
        });
      return db.prepare(adapted).all(...args);
    });
});
afterEach(() => {
  db.close();
  deps.db = original;
});
it("intersects raw department, age and doctor identically for list and single-read CSV", async () => {
  const list = await get().expect(200);
  expect(list.body.rows.map((r: { uhid: string }) => r.uhid)).toEqual([
    "synthetic-0",
    "synthetic-1",
  ]);
  const csv = await send({ patientDetail: true }).expect(200);
  expect(csv.headers["x-export-row-count"]).toBe("2");
  for (const r of list.body.rows) expect(csv.text).toContain(`"${r.uhid}"`);
  const [sql, p] = f.source.mock.calls[0],
    [exportSql, ep] = f.source.mock.calls[1];
  expect(sql.split("\n      LIMIT")[0]).toBe(
    exportSql.split("\n      LIMIT")[0],
  );
  expect(p.slice(0, -2)).toEqual(ep.slice(0, -1));
  expect(ep.at(-1)).toBe(10001);
  expect(exportSql).not.toContain("OFFSET");
});
it.each([
  ["Dept", 2],
  ["dept", 1],
  ["Dept ", 1],
  [" Dept", 1],
  ["", 1],
  ["null", 1],
  ["unknown", 0],
  ["x'; DROP TABLE care.doc; --", 1],
])(
  "preserves exact raw selection %j without merging null/empty/duplicate labels",
  async (department, count) => {
    const list = await get(String(department)).expect(200);
    expect(list.body.rows).toHaveLength(count);
    const csv = await send({ department }).expect(200);
    expect(csv.headers["x-export-row-count"]).toBe(String(count));
    expect(csv.text).not.toContain("synthetic-");
    const [sql, params] = f.source.mock.calls[0];
    expect(params).toContain(department);
    expect(sql).toContain("COLLATE(c.department, 'case_sensitive')");
    expect(sql).toContain("OCTET_LENGTH(c.department)");
    if (String(department).includes("DROP"))
      expect(sql).not.toContain(department);
    expect(JSON.stringify(events)).not.toContain(
      String(department).includes("DROP") ? String(department) : "raw-assignee",
    );
    expect(
      events.some(
        (e) => (e.detail as Record<string, unknown>)?.departmentScoped === true,
      ),
    ).toBe(true);
  },
);
it.each([null, 17, {}, ["Dept"], "x".repeat(201), "x\u0000", "x\n"])(
  "rejects invalid department %j at HTTP and direct boundaries",
  async (department) => {
    await send({ department }).expect(400);
    await expect(
      createDrillLoader(f.source)(
        { ...filter, unitKeys: ["hitech"], department } as never,
        "pipeline",
        1,
        100,
        false,
      ),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      createExportLoader(f.source)(
        { ...filter, unitKeys: ["hitech"], department } as never,
        "pipeline",
        false,
      ),
    ).rejects.toThrow("Invalid drill request");
    expect(f.source).not.toHaveBeenCalled();
  },
);
it("rejects repeated selectors, raw assigned, arbitrary predicates and ambiguous units", async () => {
  await request(app())
    .get(
      "/api/octa/drill/pipeline?unit=hitech&department=Dept&department=Other",
    )
    .expect(400);
  for (const extra of [{ assigned: "raw-assignee" }, { predicate: "true" }]) {
    await get("Dept", extra).expect(400);
    await send(extra).expect(400);
    await expect(
      createExportLoader(f.source)(
        { ...filter, unitKeys: ["hitech"], ...extra } as never,
        "pipeline",
        false,
      ),
    ).rejects.toThrow("Invalid drill request");
  }
  record.user = {
    ...(record.user as object),
    unitKeys: ["hitech", "nampally"],
  };
  await request(app())
    .get("/api/octa/drill/pipeline?department=Dept")
    .expect(400);
  await expect(
    createExportLoader(f.source)(
      { ...filter, unitKeys: ["hitech", "nampally"], department: "Dept" },
      "pipeline",
      false,
    ),
  ).rejects.toThrow("Invalid drill request");
  expect(f.source).not.toHaveBeenCalled();
});
it.each(["unit", "page", "phi", "doctor"])(
  "department never bypasses %s revocation for either endpoint",
  async (revoked) => {
    const user = record.user;
    for (const mode of ["list", "csv"]) {
      record.user = user;
      const run = f.source.getMockImplementation()!;
      f.source.mockImplementationOnce(async (...args) => {
        const rows = await run(...args);
        record.user = {
          ...(user as object),
          ...(revoked === "unit"
            ? { unitKeys: [] }
            : revoked === "page"
              ? { pages: [] }
              : revoked === "phi"
                ? { patientDetail: false }
                : { role: "doctor", doctorName: "Other" }),
        };
        return rows;
      });
      const r = await (
        mode === "list" ? get() : send({ patientDetail: true })
      ).expect(403);
      expect(r.text).not.toContain("synthetic-");
      expect(r.headers["content-disposition"]).toBeUndefined();
    }
  },
);
it("retains explicit unit/page/doctor restrictions before source", async () => {
  await get("Dept", { unit: "nampally" }).expect(403);
  record.user = { ...(record.user as object), pages: [] };
  await get().expect(403);
  await send().expect(403);
  record.user = {
    ...(record.user as object),
    role: "doctor",
    doctorName: "Doctor B",
    pages: ["doctor"],
  };
  await get().expect(403);
  await send().expect(403);
  expect(f.source).not.toHaveBeenCalled();
});
it.each([null, undefined])(
  "fails closed for unavailable source %j",
  async (rows) => {
    f.source.mockResolvedValue(rows);
    expect((await get().expect(200)).body.status).toBe("source_unavailable");
    await send().expect(503);
  },
);
it.each([10000, 10001])(
  "preserves one read and overflow bound %i",
  async (count) => {
    f.source.mockResolvedValue(
      Array.from({ length: count }, () => ({
        department: "Dept",
        doctor: "Doctor A",
        unit: "hitech",
      })),
    );
    const r = await send().expect(count === 10000 ? 200 : 413);
    expect(f.source).toHaveBeenCalledTimes(1);
    expect(f.source.mock.calls[0][1].at(-1)).toBe(10001);
    if (count === 10001)
      expect(r.headers["content-disposition"]).toBeUndefined();
  },
);
it("does not release CSV if source violates the department selection", async () => {
  f.source.mockResolvedValue([
    { department: "Other", doctor: "Doctor A", unit: "hitech" },
  ]);
  await send().expect(403);
});
it("omission includes null and empty while 200-character exact selections remain valid", async () => {
  const r = await request(app())
    .get("/api/octa/drill/pipeline")
    .query({ unit: "hitech", doctor: "Doctor A", ageSubset: "stale" })
    .expect(200);
  expect(
    r.body.rows.some((row: { department: unknown }) => row.department === null),
  ).toBe(true);
  expect(
    r.body.rows.some((row: { department: unknown }) => row.department === ""),
  ).toBe(true);
  await get("x".repeat(200)).expect(200);
  await send({ department: "x".repeat(200) }).expect(200);
});

it.each(["olderOpen", "lost"])(
  "keeps department exact for %s list and CSV",
  async (kind) => {
    const list = await request(app())
      .get(`/api/octa/drill/${kind}`)
      .query({
        unit: "hitech",
        from: filter.from,
        to: filter.to,
        department: "Dept",
        doctor: "Doctor A",
      })
      .expect(200);
    // "older" is open at 100 days, so the lost list holds it too, aged out (D-53).
    expect(list.body.rows.map((row: { uhid: string }) => row.uhid)).toEqual(
      kind === "olderOpen" ? ["older"] : ["lost", "older"],
    );
    const input = { ...body(), kind, patientDetail: true };
    const payload: Record<string, unknown> = input;
    delete payload.ageSubset;
    const csv = await request(app())
      .post("/api/octa/actions/export")
      .send(payload)
      .expect(200);
    expect(csv.headers["x-export-row-count"]).toBe(
      kind === "olderOpen" ? "1" : "2",
    );
    expect(csv.text).toContain(`"${kind === "olderOpen" ? "older" : "lost"}"`);
  },
);

// Review 2026-12-04: a split member's patient lists (units.ts UNIT_GROUPS) were refused as an unknown
// filter field, so every list under Banjara Hills (IP) or COPC said "not available".
it("reads a split member's list, and refuses split as anything but true", async () => {
  await createExportLoader(f.source)(
    { ...filter, unitKeys: ["copc"], split: true } as never,
    "pipeline",
    false,
  ).catch((e: Error) => {
    expect(e.message).not.toBe("Invalid drill request");
  });
  expect(f.source).toHaveBeenCalled();
  f.source.mockClear();
  await expect(
    createExportLoader(f.source)(
      { ...filter, unitKeys: ["copc"], split: "yes" } as never,
      "pipeline",
      false,
    ),
  ).rejects.toThrow("Invalid drill request");
  expect(f.source).not.toHaveBeenCalled();
});
