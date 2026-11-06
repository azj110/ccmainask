import express from "express";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createExportLoader,
} from "../src/octa/data/drill.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import type { DataFilter } from "../src/octa/data/engine.js";
import type { OctaPrincipal } from "../src/octa/context.js";

const fixture = vi.hoisted(() => ({ source: vi.fn(), audit: vi.fn() }));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw Error("Live credentials forbidden");
  },
}));
vi.mock("../src/octa/data/drill.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/octa/data/drill.js")>();
  return { ...actual, loadExport: actual.createExportLoader(fixture.source) };
});
vi.mock("../src/octa/platform-routes.js", () => ({
  audit: fixture.audit,
  octaProfile: async () => ({
    role: "unit-head",
    unitKeys: ["hitech"],
    pages: ["pipeline", "conversion"],
    exportAndEmail: true,
    patientDetail: true,
  }),
}));
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "op",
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
const row = (uhid = "duplicate") => ({
  date: "2026-03-01",
  unit: "hitech",
  uhid,
  name: "synthetic name",
  notes: "must not leak",
  department: "synthetic",
  doctor: "synthetic",
  slm: "synthetic",
  casemix: "MM",
  reason: "Expiration of 60 days",
  bucket: "Aged out",
});
const send = (kind = "lost") => {
  const app = express();
  mountOctaExport(app, {
    session: async () => ({ principal }),
    protectedMutation: () => true,
    guarded: (h) => h,
  });
  return request(app).post("/api/octa/actions/export").send({
    format: "csv",
    kind,
    unitKey: "hitech",
    from: filter.from,
    to: filter.to,
    patientDetail: true,
  });
};
beforeEach(() => {
  fixture.source.mockReset().mockResolvedValue([]);
  fixture.audit.mockReset().mockResolvedValue(undefined);
});

it.each(["pipeline", "olderOpen", "lost"])(
  "shares exact predicates/masking for %s without public paging changes",
  async (kind) => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => [row(), row()]);
    const drill = await createDrillLoader(source)(filter, kind, 2, 1, false);
    const exported = await createExportLoader(source)(filter, kind, false);
    const [drillSql, drillParams] = source.mock.calls[0];
    const [exportSql, exportParams] = source.mock.calls[1];
    expect(exportSql.split("\n      LIMIT")[0]).toBe(
      drillSql.split("\n      LIMIT")[0],
    );
    expect(exportSql).not.toMatch(/OFFSET|DISTINCT|ROW_NUMBER/i);
    expect(exportSql).toMatch(/LIMIT \$\d+$/);
    expect(exportParams.at(-1)).toBe(10001);
    expect(exportParams.slice(0, -1)).toEqual(drillParams.slice(0, -2));
    expect(drillParams.slice(-2)).toEqual([2, 1]);
    expect(drill).toMatchObject({ page: 2, pageSize: 1, hasMore: true });
    expect(exported.rows).toHaveLength(2);
    expect(exported.rows[0]).toEqual(exported.rows[1]);
    expect(exported.rows[0]).toMatchObject({
      uhid: null,
      name: null,
      reason: null,
      bucket: "Aged out",
    });
    expect(JSON.stringify(exported)).not.toContain("must not leak");
    await expect(
      createDrillLoader(source)(filter, kind, 1, 10001, false),
    ).rejects.toThrow("Invalid drill request");
    expect(source).toHaveBeenCalledTimes(2);
  },
);

it.each([0, 10000, 10001])(
  "real loader + HTTP accepts all or rejects entire %i-row result",
  async (count) => {
    fixture.source.mockResolvedValue(
      Array.from({ length: count }, () => row()),
    );
    const r = await send().expect(count <= 10000 ? 200 : 413);
    expect(fixture.source).toHaveBeenCalledTimes(1);
    const [sql, params] = fixture.source.mock.calls[0];
    expect(sql).not.toContain("OFFSET");
    expect(params.at(-1)).toBe(10001);
    if (count <= 10000) {
      expect(r.headers["x-export-row-count"]).toBe(String(count));
      expect(r.text.split("\r\n")).toHaveLength(count + 2);
      expect(r.headers["x-export-consistency"]).toBe(
        "single-query-source-snapshot-unverified",
      );
      expect(r.text).not.toContain("must not leak");
    } else {
      expect(r.body.error).toBe("export_limit_exceeded");
      expect(r.headers["content-disposition"]).toBeUndefined();
      expect(
        fixture.audit.mock.calls.some(
          ([event]) => event.action === "octa.export.release",
        ),
      ).toBe(false);
    }
  },
);

it.each(["insert", "delete"])(
  "does not re-read after %s; preserves captured duplicate multiplicity",
  async (mutation) => {
    const rows = [row("A"), row("B"), row("B"), row("C")];
    fixture.source.mockImplementation(async () => rows.slice());
    fixture.audit.mockImplementation(async (event) => {
      if (event.action === "octa.export.release") {
        if (mutation === "insert") rows.unshift(row("NEW"));
        else rows.shift();
      }
    });
    const r = await send().expect(200);
    expect(fixture.source).toHaveBeenCalledTimes(1);
    expect(r.headers["x-export-row-count"]).toBe("4");
    expect(r.text.match(/"B"/g)).toHaveLength(2);
    expect(r.text).toContain('"A"');
    expect(r.text).not.toContain('"NEW"');
  },
);

it.each([null, [null], {}])(
  "fails closed for malformed source result %j",
  async (bad) => {
    fixture.source.mockResolvedValue(bad);
    await send().expect(503);
    expect(fixture.source).toHaveBeenCalledTimes(1);
    expect(
      fixture.audit.mock.calls.some(
        ([event]) => event.action === "octa.export.release",
      ),
    ).toBe(false);
  },
);
it("keeps unavailable filters lazy and source exceptions sanitized", async () => {
  for (const payor of ["CTI", "Non-CTI"] as const)
    expect(
      (
        await createExportLoader(fixture.source)(
          { ...filter, payor },
          "lost",
          false,
        )
      ).status,
    ).toBe("unavailable");
  expect(fixture.source).not.toHaveBeenCalled();
  fixture.source.mockRejectedValue(Error("private source failure"));
  const r = await send().expect(503);
  expect(r.text).not.toContain("private source failure");
});
