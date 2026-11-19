import { describe, expect, it, vi } from "vitest";
import type { DataFilter } from "../src/octa/data/engine.js";
import { createDrillLoader, loadDrill } from "../src/octa/data/drill.js";

const db = vi.hoisted(() => ({
  credentials: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: db.credentials,
}));
vi.mock("pg", () => ({
  default: {
    Client: class {
      connect = db.connect;
      // The list's catalog check: no summary here, so it reads the live view with one statement.
      query = (q: { text: string }) =>
        /pg_class|pg_attribute|^WITH d AS/.test(q.text)
          ? Promise.resolve({ rows: [] })
          : db.query(q);
      end = db.end;
    },
  },
}));
const filter: DataFilter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};

describe("OCTA patient drill", () => {
  it("loads credentials lazily and closes connections on success, connect and query failures", async () => {
    db.credentials.mockReset().mockResolvedValue({
      host: "fixture",
      port: 5439,
      dbname: "fixture",
      user: "fixture",
      password: "fixture",
    });
    db.connect.mockReset().mockResolvedValue(undefined);
    db.query.mockReset().mockResolvedValue({ rows: [] });
    db.end.mockReset().mockResolvedValue(undefined);
    // Billed visits have no patient list: such a list opens no connection at all.
    expect((await loadDrill(filter, "billed", 1, 10, false)).status).toBe(
      "unavailable",
    );
    expect(
      (await loadDrill({ ...filter, payor: "CTI" }, "billed", 1, 10, false))
        .status,
    ).toBe("unavailable");
    await expect(
      loadDrill({ ...filter, unitKeys: [] }, "lost", 1, 10, false),
    ).rejects.toThrow(/Invalid/);
    expect(db.credentials).not.toHaveBeenCalled();
    expect((await loadDrill(filter, "lost", 1, 10, false)).status).toBe(
      "available",
    );
    expect(db.credentials).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.end).toHaveBeenCalledTimes(1);
    db.connect.mockRejectedValueOnce(new Error("secret connection failure"));
    expect(await loadDrill(filter, "lost", 1, 10, false)).toMatchObject({
      status: "unavailable",
      reason: "Drill source unavailable",
    });
    expect(db.end).toHaveBeenCalledTimes(2);
    db.query.mockRejectedValueOnce(new Error("secret query failure"));
    db.end.mockRejectedValueOnce(new Error("secret close failure"));
    expect(await loadDrill(filter, "lost", 1, 10, false)).toMatchObject({
      status: "unavailable",
      reason: "Drill source unavailable",
    });
    expect(db.end).toHaveBeenCalledTimes(3);
    db.credentials.mockRejectedValueOnce(
      new Error("secret credential failure"),
    );
    expect(await loadDrill(filter, "lost", 1, 10, false)).toMatchObject({
      status: "unavailable",
      reason: "Drill source unavailable",
    });
    expect(db.end).toHaveBeenCalledTimes(3);
    expect((await loadDrill(filter, "lost", 1, 10, false)).status).toBe(
      "available",
    );
  });
  it("retains authorized raw lost reasons alongside the aged-out bucket, never in masked SQL", async () => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => [{ reason: "Expiration of 60 days", bucket: "Aged out" }]);
    const load = createDrillLoader(source);
    const detail = await load(filter, "lost", 1, 50, true);
    expect(detail.rows).toMatchObject([
      {
        uhid: null,
        name: null,
        reason: "Expiration of 60 days",
        bucket: "Aged out",
      },
    ]);
    // The source's reason, or "Aged out" for a lead aged out at day 91 (D-53).
    expect(source.mock.calls[0][0]).toContain(
      "ELSE c.lead_lost_reason END AS reason",
    );
    await load(filter, "lost", 1, 50, false);
    expect(source.mock.calls[1][0]).not.toContain(
      "ELSE c.lead_lost_reason END AS reason",
    );
  });
  it("shows the signed-off patient fields to authorized reads and masks identifiers otherwise", async () => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => [
      {
        date: "2026-03-01",
        uhid: "fixture-uhid",
        name: "Fixture Name",
        remarks: "Fixture remark",
        notes: "unsafe",
        reason: "Aged out",
      },
    ]);
    const load = createDrillLoader(source);
    const detail = await load(filter, "lost", 1, 50, true);
    expect(detail).toMatchObject({
      status: "available",
      hasMore: false,
      rows: [
        {
          uhid: "fixture-uhid",
          name: "Fixture Name",
          remarks: "Fixture remark",
        },
      ],
    });
    expect(detail.columns?.map((c) => c.key)).toEqual([
      "uhid",
      "name",
      "date",
      "unit",
      "department",
      "doctor",
      "slm",
      "payor",
      "leadAge",
      "estimate",
      "reason",
      "status",
      "lastActivity",
      "remarks",
      "nextFollowUp",
    ]);
    expect(source.mock.calls[0][0]).toContain("c.uhid::varchar AS uhid");
    expect(JSON.stringify(detail)).not.toContain("unsafe");
    const masked = await load(filter, "lost", 1, 50, false);
    expect(masked.rows).toMatchObject([
      { date: "2026-03-01", uhid: null, name: null, remarks: null },
    ]);
    expect(source.mock.calls[1][0]).toContain("NULL::varchar AS name");
    expect(source.mock.calls[1][0]).toContain("NULL::varchar AS remarks");
    expect(source.mock.calls[1][0]).not.toContain("c.note");
    for (const hidden of ["fixture-uhid", "Fixture Name", "Fixture remark"])
      expect(JSON.stringify(masked)).not.toContain(hidden);
  });
  it("returns an explicit sanitized unavailable result on source failure without logging", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    try {
      const result = await createDrillLoader(async () => {
        throw new Error("sensitive SQL patient secret");
      })(filter, "lost", 3, 10, false);
      expect(result).toMatchObject({
        rows: [],
        page: 3,
        pageSize: 10,
        hasMore: false,
        status: "unavailable",
        reason: "Drill source unavailable",
      });
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
      warn.mockRestore();
    }
  });
  it("validates filters, permissions and pagination before any source access", async () => {
    const source = vi.fn(async () => []);
    const load = createDrillLoader(source);
    for (const change of [
      { from: "2026-02-30" },
      { to: "2025-01-01" },
      { unitKeys: [] },
      { unitKeys: ["unknown"] },
      { unitKeys: ["hitech", "hitech"] },
      { doctor: "" },
      { doctor: "x".repeat(201) },
      { payor: "bad" },
      { casemix: "bad" },
      { base: "bad" },
    ])
      await expect(
        load({ ...filter, ...change } as DataFilter, "lost", 1, 50, false),
      ).rejects.toThrow(/Invalid/);
    for (const [page, size] of [
      [0, 1],
      [1.5, 2],
      [1, 0],
      [1, 501],
      [1, 1.5],
      [Number.MAX_SAFE_INTEGER, 500],
      [NaN, 2],
    ])
      await expect(load(filter, "lost", page, size, false)).rejects.toThrow(
        /Invalid/,
      );
    await expect(load(filter, "arbitrary", 1, 50, false)).rejects.toThrow(
      /Invalid/,
    );
    await expect(
      load(filter, "lost", 1, 50, "false" as unknown as boolean),
    ).rejects.toThrow(/Invalid/);
    // A selected payor never opens a list whose own source is unvalidated.
    for (const payor of ["CTI", "Non-CTI"] as const)
      expect(
        await load({ ...filter, payor }, "billed", 1, 50, false),
      ).toMatchObject({
        status: "unavailable",
        reason: expect.stringContaining("billed"),
      });
    expect(source).not.toHaveBeenCalled();
  });
  it("uses a bounded current pipeline snapshot and a single global page across selected units", async () => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => []);
    const result = await createDrillLoader(source)(
      { ...filter, unitKeys: ["banjara", "copc"] },
      "pipeline",
      1,
      25,
      false,
    );
    expect(result).toMatchObject({
      status: "available",
      rows: [],
      hasMore: false,
    });
    expect(source).toHaveBeenCalledTimes(1);
    const [sql, params] = source.mock.calls[0];
    expect(params).toEqual(["banjaraip", "banjaracopc", null, "All", 26, 0]);
    expect(sql).toContain(
      "c.cons_date::date > current_date-90 AND c.cons_date::date <= current_date",
    );
    expect(sql).toContain('c."admission lost"=0');
    expect(sql).toContain('c."admission converted"=0');
    expect(sql).not.toContain("NOT IN ('Duplicate lead'");
    expect(sql).toContain("c.uhid"); // tie-break retained in DB, never projected unmasked
    expect(sql).toContain("NULL::varchar AS uhid");
  });
  it("pages lost leads with bound exact scope, safe projection and aged-out buckets", async () => {
    const rows = [
      { date: "2026-03-01", uhid: null, name: null },
      { date: "2026-03-02", uhid: null, name: null },
      { date: "2026-03-03", uhid: null, name: null },
    ];
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => rows);
    const doctor = "x'; DROP TABLE care.doc; --";
    const result = await createDrillLoader(source)(
      { ...filter, unitKeys: ["banjara"], doctor, casemix: "Surgical" },
      "lost",
      2,
      2,
      false,
    );
    expect(result).toMatchObject({
      rows: rows.slice(0, 2).map(({ date }) => ({
        date,
        uhid: null,
        name: null,
      })),
      page: 2,
      pageSize: 2,
      hasMore: true,
      status: "available",
    });
    expect(result).not.toHaveProperty("total");
    expect(source).toHaveBeenCalledTimes(1);
    const [sql, params] = source.mock.calls[0];
    expect(params).toContain("banjaraip");
    expect(params).not.toContain("banjaracopc");
    expect(params).toContain(doctor);
    expect(params).toContain("Surgical");
    expect(sql).not.toContain(doctor);
    expect(sql).not.toContain(filter.from);
    expect(sql).toContain("rank_in_concat=1");
    expect(sql).toContain("'purnika','sachin'");
    expect(sql).toMatch(/doctor=\$\d+/);
    expect(sql).toContain("admissiontype IN ('Surgery','DC')");
    expect(sql).toContain('"admission converted"=0');
    expect(sql).toContain('"admission lost"=1');
    expect(sql).toContain(
      "'Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised'",
    );
    expect(sql).toContain("THEN 'Aged out'");
    expect(sql).toContain("'Expiration of 60 days'");
    expect(sql).toMatch(/NULL::varchar AS uhid/);
    expect(sql).toMatch(/NULL::varchar AS name/);
    expect(sql).not.toMatch(/SELECT\s+\*|notes|c\.note/i);
    expect(sql).toContain("ORDER BY");
    expect(sql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
    expect(params.slice(-2)).toEqual([3, 2]);
    const binds = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(new Set(binds).size).toBe(params.length);
    expect(Math.max(...binds)).toBe(params.length);
  });
  it("fails closed for a list with no source without querying", async () => {
    const source = vi.fn(async () => []);
    const load = createDrillLoader(source);
    for (const kind of ["billed"]) {
      expect(await load(filter, kind, 1, 50, false)).toMatchObject({
        rows: [],
        page: 1,
        pageSize: 50,
        hasMore: false,
        status: "unavailable",
        reason: expect.any(String),
      });
    }
    expect(source).not.toHaveBeenCalled();
  });
});
