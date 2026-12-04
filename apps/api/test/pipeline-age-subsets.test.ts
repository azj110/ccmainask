import express from "express";
import request from "supertest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createExportLoader,
} from "../src/octa/data/drill.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import type { OctaPrincipal, OctaContext } from "../src/octa/context.js";

const f = vi.hoisted(() => ({
  source: vi.fn(),
  audit: vi.fn(),
  profile: vi.fn(),
}));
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
vi.mock("../src/octa/platform-routes.js", () => ({
  audit: f.audit,
  octaProfile: f.profile,
  resolveEffectiveConfiguration: vi.fn(),
  ConfigurationForbiddenError: class extends Error {},
}));
const filter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
  doctor: "Doctor A",
} as const;
const profile = {
  role: "unit-head",
  unitKeys: ["hitech", "nampally"],
  pages: ["pipeline"],
  exportAndEmail: true,
  patientDetail: true,
};
const principal: OctaPrincipal = {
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
const app = () => {
  const a = express();
  const ctx: OctaContext = {
    session: async () => ({ principal }),
    protectedMutation: () => true,
    guarded: (h) => h,
  };
  mountOctaData(a, ctx);
  mountOctaExport(a, ctx);
  return a;
};
const body = (ageSubset?: string) => ({
  format: "csv",
  kind: "pipeline",
  unitKey: "hitech",
  from: filter.from,
  to: filter.to,
  doctor: filter.doctor,
  ...(ageSubset ? { ageSubset } : {}),
});
const get = (a: express.Express, ageSubset?: string, kind = "pipeline") =>
  request(a)
    .get(`/api/octa/drill/${kind}`)
    .query({
      unit: "hitech",
      from: filter.from,
      to: filter.to,
      doctor: filter.doctor,
      ...(ageSubset ? { ageSubset } : {}),
    });
beforeEach(() => {
  f.source.mockReset();
  f.audit.mockReset().mockResolvedValue(undefined);
  f.profile.mockReset().mockResolvedValue(profile);
});

// Execute emitted SELECT/predicates, not a JS reimplementation. Integer calendar
// ordinals substitute only Redshift date arithmetic/casts; not live SQL acceptance.
function source() {
  const db = new DatabaseSync(":memory:");
  db.exec(`ATTACH DATABASE ':memory:' AS care; CREATE TABLE care.doc(unit,op_doc,octa_doc,bi_doc,department_bi,octa_dep,op_dep); CREATE TABLE care.opd_captured_ultimate
    (cons_date INTEGER, uhid TEXT, location TEXT, department TEXT, doctor TEXT, assigned TEXT, admissiontype TEXT, lead_lost_reason TEXT, admission INTEGER, "admission converted" INTEGER, "admission lost" INTEGER, rank_in_concat INTEGER, "captured by" TEXT, name TEXT, challenge TEXT, estimate REAL, estimate_payors TEXT, last_activity_date TEXT, note TEXT, followupdate TEXT)`);
  const insert = db.prepare(
    "INSERT INTO care.opd_captured_ultimate VALUES (?,?,?,?,?,?,?,NULL,1,0,?,1,'valid',NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
  );
  db.exec(
    "INSERT INTO care.doc VALUES ('HITECH','OP A','Doctor A','Cardiology','Dr A','Dept','DEPT')",
  );
  for (const age of [-1, 0, 13, 14, 15, 30, 31, 60, 61, 89, 90, 91, null])
    insert.run(
      age === null ? null : 1000 - age,
      String(age),
      "hitech",
      "Dept",
      "Doctor A",
      "SLM",
      "MM",
      0,
    );
  insert.run(986, "wrong-unit", "nampally", "Dept", "Doctor A", "SLM", "MM", 0);
  insert.run(986, "wrong-doctor", "hitech", "Dept", "Doctor B", "SLM", "MM", 0);
  insert.run(986, "lost", "hitech", "Dept", "Doctor A", "SLM", "MM", 1);
  const run = async (sql: string, params: unknown[]) => {
    const args: SQLInputValue[] = [];
    const adapted = sql
      .replace(/::(?:date|varchar|integer)/g, "")
      .replace(/\bcurrent_date\b/g, "1000")
      .replace(/\$(\d+)/g, (_, n) => {
        args.push(params[Number(n) - 1] as SQLInputValue);
        return "?";
      });
    return db.prepare(adapted).all(...args);
  };
  return { run, close: () => db.close() };
}
const cases = [
  [undefined, [0, 13, 14, 15, 30, 31, 60, 61, 89]],
  ["stale", [14, 15, 30, 31, 60, 61, 89]],
  ["0-14", [0, 13, 14]],
  ["8-14", [13, 14]],
  ["15-30", [15, 30]],
  ["31-60", [31, 60]],
  ["61-89", [61, 89]],
  ["over30", [31, 60, 61, 89]],
] as const;
it.each(cases)(
  "emitted list/export SQL and HTTP retain exact %s subset",
  async (ageSubset, ages) => {
    const db = source();
    f.source.mockImplementation(db.run);
    try {
      const a = app();
      const list = await get(a, ageSubset).expect(200);
      expect(
        list.body.rows.map((r: { uhid: string }) => Number(r.uhid)),
      ).toEqual(ages);
      const csv = await request(a)
        .post("/api/octa/actions/export")
        .send({ ...body(ageSubset), patientDetail: true })
        .expect(200);
      expect(csv.headers["x-export-row-count"]).toBe(String(ages.length));
      const [listSql, listParams] = f.source.mock.calls[0],
        [exportSql, exportParams] = f.source.mock.calls[1];
      expect(listSql.split("\n      LIMIT")[0]).toBe(
        exportSql.split("\n      LIMIT")[0],
      );
      expect(listParams.slice(0, -2)).toEqual(exportParams.slice(0, -1));
      expect(exportParams.at(-1)).toBe(10001);
      expect(exportSql).not.toContain("OFFSET");
      for (const row of list.body.rows)
        expect(csv.text).toContain(`"${row.uhid}"`);
      expect(csv.text).not.toMatch(/wrong-unit|wrong-doctor|"lost"/);
    } finally {
      db.close();
    }
  },
);
it("keeps 90+ separate, totals partition and masking survives subsets", async () => {
  const db = source();
  f.source.mockImplementation(db.run);
  try {
    const a = app();
    const older = await get(a, undefined, "olderOpen").expect(200);
    expect(
      older.body.rows.map((r: { uhid: string }) => Number(r.uhid)),
    ).toEqual([90, 91]);
    let sum = 0;
    for (const subset of ["0-14", "15-30", "31-60", "61-89"])
      sum += (await get(a, subset)).body.rows.length;
    expect(sum).toBe((await get(a)).body.rows.length);
    const masked = await request(a)
      .post("/api/octa/actions/export")
      .send(body("stale"))
      .expect(200);
    expect(masked.headers["x-export-row-count"]).toBe("7");
    // Fixture UHIDs equal the lead age, so check the identity columns, not the whole file.
    const lines = masked.text.trim().split("\r\n").slice(1);
    expect(lines).toHaveLength(7);
    for (const line of lines) expect(line.startsWith('"","",')).toBe(true);
  } finally {
    db.close();
  }
});
it.each(["14; DROP TABLE x", "90+", "", null, { min: 14 }])(
  "rejects invalid subset %j before source",
  async (ageSubset) => {
    await request(app())
      .post("/api/octa/actions/export")
      .send({ ...body(), ageSubset })
      .expect(400);
    expect(f.source).not.toHaveBeenCalled();
  },
);
it("rejects wrong kind, arbitrary predicates and unsupported filters without broadening", async () => {
  const a = app();
  for (const kind of ["lost", "olderOpen"]) {
    await get(a, "stale", kind).expect(400);
    await request(a)
      .post("/api/octa/actions/export")
      .send({ ...body("stale"), kind })
      .expect(400);
  }
  for (const extra of [
    { specialtyAlias: "Dept" },
    { predicate: "x => true" },
  ]) {
    await request(a)
      .get("/api/octa/drill/pipeline")
      .query({ ...extra, ageSubset: "stale" })
      .expect(400);
    await request(a)
      .post("/api/octa/actions/export")
      .send({ ...body("stale"), ...extra })
      .expect(400);
  }
  expect(f.source).not.toHaveBeenCalled();
});

it.each(["unit", "page", "phi", "doctor"])(
  "rechecks %s revocation before list disclosure",
  async (revoked) => {
    f.source.mockImplementation(async () => {
      f.profile.mockResolvedValue({
        ...profile,
        ...(revoked === "unit"
          ? { unitKeys: [] }
          : revoked === "page"
            ? { pages: [] }
            : revoked === "phi"
              ? { patientDetail: false }
              : { role: "doctor", doctorName: "Other" }),
      });
      return [
        { date: 986, unit: "hitech", doctor: "Doctor A", uhid: "secret" },
      ];
    });
    const response = await get(app(), "stale").expect(403);
    expect(response.text).not.toContain("secret");
  },
);
it.each(["unit", "page", "phi", "doctor"])(
  "keeps %s revocation on subset CSV",
  async (revoked) => {
    f.source.mockImplementation(async () => {
      f.profile.mockResolvedValue({
        ...profile,
        ...(revoked === "unit"
          ? { unitKeys: [] }
          : revoked === "page"
            ? { pages: [] }
            : revoked === "phi"
              ? { patientDetail: false }
              : { role: "doctor", doctorName: "Doctor A" }),
      });
      return [
        { date: 986, unit: "hitech", doctor: "Doctor A", uhid: "secret" },
      ];
    });
    const r = await request(app())
      .post("/api/octa/actions/export")
      .send({ ...body("stale"), patientDetail: true })
      .expect(403);
    expect(r.text).not.toContain("secret");
    expect(r.headers["content-disposition"]).toBeUndefined();
  },
);
it("retains doctor binding and denies other units/pages before reading subsets", async () => {
  const a = app();
  await request(a)
    .get("/api/octa/drill/pipeline")
    .query({ unit: "raipur", ageSubset: "stale" })
    .expect(403);
  f.profile.mockResolvedValue({ ...profile, pages: ["conversion"] });
  await get(a, "stale").expect(403);
  f.profile.mockResolvedValue({
    ...profile,
    role: "doctor",
    doctorName: "Bound",
    pages: ["doctor"],
  });
  await get(a, "stale").expect(403);
  expect(f.source).not.toHaveBeenCalled();
  f.source.mockResolvedValue([]);
  await request(a)
    .get("/api/octa/drill/pipeline")
    .query({ unit: "hitech", ageSubset: "stale" })
    .expect(200);
  expect(f.source.mock.calls[0][1]).toContain("Bound");
});
it.each([10000, 10001])(
  "subset export respects the single-read %i row bound",
  async (count) => {
    f.source.mockResolvedValue(
      Array.from({ length: count }, () => ({
        date: 986,
        unit: "hitech",
        doctor: "Doctor A",
      })),
    );
    const r = await request(app())
      .post("/api/octa/actions/export")
      .send(body("stale"))
      .expect(count === 10000 ? 200 : 413);
    expect(f.source).toHaveBeenCalledTimes(1);
    expect(f.source.mock.calls[0][1].slice(-3)).toEqual([14, 36500, 10001]);
    if (count === 10000) expect(r.headers["x-export-row-count"]).toBe("10000");
    else expect(r.headers["content-disposition"]).toBeUndefined();
  },
);
it.each([null, undefined])(
  "null/missing subset source is unavailable, never empty success",
  async (rows) => {
    f.source.mockResolvedValue(rows);
    const a = app();
    expect((await get(a, "stale").expect(200)).body.status).toBe(
      "source_unavailable",
    );
    await request(a)
      .post("/api/octa/actions/export")
      .send(body("stale"))
      .expect(503);
  },
);
it("rejects foreign source rows and enforces typed subset at shared loader boundary", async () => {
  f.source.mockResolvedValue([
    { date: 986, unit: "nampally", doctor: "Doctor A" },
  ]);
  await request(app())
    .post("/api/octa/actions/export")
    .send(body("stale"))
    .expect(403);
  f.source.mockClear();
  const base = { ...filter, unitKeys: ["hitech"] };
  for (const ageSubset of ["toString", "90+", null]) {
    await expect(
      createDrillLoader(f.source)(
        { ...base, ageSubset } as never,
        "pipeline",
        1,
        100,
        false,
      ),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      createExportLoader(f.source)(
        { ...base, ageSubset } as never,
        "pipeline",
        false,
      ),
    ).rejects.toThrow("Invalid drill request");
  }
  await expect(
    createExportLoader(f.source)(
      { ...base, ageSubset: "stale" },
      "olderOpen",
      false,
    ),
  ).rejects.toThrow("Invalid drill request");
  expect(f.source).not.toHaveBeenCalled();
});
