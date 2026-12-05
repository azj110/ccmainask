import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNonclinicalLambdaHandler } from "../src/nonclinical-lambda.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { loadExport } from "../src/octa/data/drill.js";
import { loadMetrics } from "../src/octa/data/engine.js";
import { readSheet } from "./xlsx-reader.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";
import { UNIT_BY_KEY } from "../src/octa/units.js";
import { reportsPageRows } from "../src/octa/platform/datasets.js";

vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: vi.fn(),
  EXPORT_MAX_ROWS: 10000,
}));
// The Flash and MoM files read the Reports section: here over a synthetic care schema (fixture()).
const sectionSource = vi.hoisted(() => ({
  read: null as null | ((sql: string, values: unknown[]) => Promise<unknown[]>),
}));
vi.mock("../src/octa/data/sections.js", async (original) => {
  const actual =
    await original<typeof import("../src/octa/data/sections.js")>();
  return {
    ...actual,
    loadSection: (...a: Parameters<typeof actual.loadSection>) =>
      sectionSource.read
        ? actual.createSectionLoader(sectionSource.read as never)(...a)
        : Promise.reject(new Error("no section source")),
  };
});
vi.mock("../src/octa/data/engine.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(),
}));
const source = vi.mocked(loadExport);
const metrics = vi.mocked(loadMetrics);
/** Hitech, January 2026: Dr A (Cardiology) billed once and captured; Dr B (Neurology) billed twice. */
const conversionFixture = () => {
  const f = metricFixture("2026-01-31");
  f.insert("doc", [
    ["HITECH", "OP A", "dr.a", "Cardiology", "Dr A", "c", "c"],
    ["HITECH", "OP B", "dr.b", "Neurology", "Dr B", "n", "n"],
  ]);
  const hitech = UNIT_BY_KEY.get("hitech")!;
  f.insert("opvisit", [
    [hitech.opvisit, "2026-01-10", "1", "OP A", "CASH PATIENT"],
    [hitech.opvisit, "2026-01-11", "2", "OP B", "CASH PATIENT"],
    [hitech.opvisit, "2026-01-12", "3", "OP B", "CASH PATIENT"],
  ]);
  f.insert("opd_captured_ultimate", [
    leadRow(hitech.captured, "dr.a", "1", { date: "2026-01-10" }),
  ]);
  sectionSource.read = f.source as never;
  return {
    close: () => {
      sectionSource.read = null;
      f.close();
    },
  };
};
const original = deps.db;

const input = {
  format: "xlsx",
  kind: "pipeline",
  unitKey: "hitech",
  from: "2026-01-01",
  to: "2026-01-31",
};
const row = {
  date: "2026-01-02",
  unit: "hitech",
  department: "Synthetic Dept",
  doctor: "=Synthetic doctor",
  slm: "Synthetic SLM",
  casemix: "MM",
  name: "Synthetic Patient",
  uhid: "SYN-0001",
  reason: "Synthetic reason",
  bucket: null,
};
let record: Item;
let events: Item[];
let principal: OctaPrincipal;
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async (req, res) =>
      req.headers["x-user"]
        ? { principal }
        : (res.status(401).json({ error: "unauthenticated" }), null),
    protectedMutation: (req) => req.headers["x-csrf"] === "yes",
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(a, ctx);
  return a;
}
const binary = (
  res: NodeJS.ReadableStream,
  done: (error: Error | null, body?: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => done(null, Buffer.concat(chunks)));
};
const send = (body: Record<string, unknown> = input) =>
  request(app())
    .post("/api/octa/actions/export")
    .set({ "x-user": "viewer", "x-csrf": "yes" })
    .buffer(true)
    .parse(binary as never)
    .send(body);
const actions = () => events.map((e) => e.action);
const viewer = (user: Record<string, unknown>) => {
  record.user = { displayName: "Synthetic viewer", ...user };
};
const errorBody = (body: unknown) => JSON.parse((body as Buffer).toString());

beforeEach(() => {
  events = [];
  record = {
    pk: "OCTA#USERS",
    sk: "USER#viewer",
    user: {
      role: "unit-head",
      displayName: "Synthetic viewer",
      unitKeys: ["hitech"],
    },
  };
  principal = {
    userId: "viewer",
    displayName: "Synthetic viewer",
    roleId: "nonclinical-viewer",
    permissions: ["dashboard.read"],
    // Owner decision: runtime scope stays false; the OCTA role authorizes identity.
    scope: {
      admin: false,
      authorizedUnits: [],
      patientDetail: false,
      phiExport: false,
    },
  };
  deps.db = {
    ...original,
    get: async (_t, pk) => (pk === "OCTA#USERS" ? record : undefined),
    transact: async (puts) => {
      events.push(...puts.map((p) => p.item));
      return true;
    },
  };
  source.mockReset().mockImplementation(async () => ({
    rows: [row],
    status: "available",
  }));
  metrics.mockReset();
});
afterEach(() => {
  deps.db = original;
});

describe("xlsx export", () => {
  it("returns a real workbook with header rows, unmasked identity and neutralized cells", async () => {
    const r = await send().expect(200);
    expect(r.headers["content-type"]).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(r.headers["content-disposition"]).toBe(
      'attachment; filename="octa-pipeline-hitech-2026-01-01-2026-01-31.xlsx"',
    );
    expect(r.headers["x-export-row-count"]).toBe("1");
    expect(r.headers["x-export-pagination"]).toBe("complete");
    expect((r.body as Buffer).subarray(0, 2).toString()).toBe("PK");
    const { rows } = readSheet(r.body as Buffer);
    const text = rows.flat().join("|");
    expect(text).toContain("Unit: Hitech City");
    expect(text).toContain("Payor=All");
    expect(text).toContain("Case mix=All");
    const head = rows.findIndex((c) => c[0] === "UHID");
    expect(rows[head]).toEqual(
      expect.arrayContaining(["UHID", "Patient", "Doctor", "SLM"]),
    );
    expect(rows[head + 1]![0]).toBe("SYN-0001");
    expect(rows[head + 1]).toContain("Synthetic Patient");
    expect(rows[head + 1]).toContain("'=Synthetic doctor");
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ unitKeys: ["hitech"] }),
      "pipeline",
      true,
    );
  });

  it("states every applied filter inside the workbook", async () => {
    source.mockResolvedValueOnce({
      rows: [{ ...row, doctor: "Synthetic doctor" }],
      status: "available",
    });
    const r = await send({
      ...input,
      casemix: "Surgical",
      doctor: "Synthetic doctor",
      department: "Synthetic Dept",
      ageSubset: "stale",
    }).expect(200);
    const text = readSheet(r.body as Buffer)
      .rows.flat()
      .join("|");
    expect(text).toContain("Case mix=Surgical");
    expect(text).toContain("Doctor=Synthetic doctor");
    expect(text).toContain("Department=Synthetic Dept");
    expect(text).toContain("Age=stale");
  });

  it("marks pipeline as an as-on-today position, not the date window", async () => {
    const r = await send().expect(200);
    const text = readSheet(r.body as Buffer)
      .rows.flat()
      .join("|");
    expect(text).toMatch(/As on \d{4}-\d{2}-\d{2}/);
    const lost = await send({ ...input, kind: "lost" }).expect(200);
    expect(
      readSheet(lost.body as Buffer)
        .rows.flat()
        .join("|"),
    ).toContain("Period: 2026-01-01 to 2026-01-31");
  });

  it("audits attempt then release before bytes, with counts but no patient values", async () => {
    await send().expect(200);
    expect(actions()).toEqual(["octa.export.attempt", "octa.export.release"]);
    const release = events.at(-1)!;
    expect(release.detail).toMatchObject({
      format: "xlsx",
      patientDetail: true,
      rowCount: 1,
      pagination: "complete",
    });
    const logged = JSON.stringify(events);
    expect(logged).not.toContain("SYN-0001");
    expect(logged).not.toContain("Synthetic Patient");
  });

  it("releases nothing when the release audit fails", async () => {
    const transact = deps.db.transact;
    deps.db.transact = async (puts) => {
      if (puts.some((p) => p.item.action === "octa.export.release"))
        throw new Error("audit down");
      return transact(puts);
    };
    const r = await send();
    expect(r.status).toBe(503);
    expect(r.headers["content-disposition"]).toBeUndefined();
  });

  it("refuses client-supplied rows or counts", async () => {
    await send({ ...input, rows: [row] }).expect(400);
    await send({ ...input, rowCount: 5 }).expect(400);
    expect(source).not.toHaveBeenCalled();
  });

  it("refuses an overflow instead of truncating", async () => {
    source.mockResolvedValueOnce({
      rows: Array.from({ length: 10001 }, () => row),
      status: "available",
    });
    const r = await send();
    expect(r.status).toBe(413);
    expect(actions()).not.toContain("octa.export.release");
  });

  it("refuses rows outside the authorized unit", async () => {
    source.mockResolvedValueOnce({
      rows: [{ ...row, unit: "nampally" }],
      status: "available",
    });
    expect((await send()).status).toBe(403);
    expect(actions()).not.toContain("octa.export.release");
  });

  it("carries the partial-source reason in the file and a response header", async () => {
    source.mockResolvedValueOnce({
      rows: [row],
      status: "partial",
      reason: "Synthetic mapping gap",
    } as never);
    const r = await send().expect(200);
    expect(r.headers["x-export-source-status"]).toBe("partial");
    expect(r.headers["x-export-reason"]).toBe("Synthetic mapping gap");
    expect(
      readSheet(r.body as Buffer)
        .rows.flat()
        .join("|"),
    ).toContain("Synthetic mapping gap");
  });

  const COLUMNS = [
    "UHID",
    "Patient",
    "Date",
    "Unit",
    "Department",
    "Doctor",
    "SLM",
    "Payor",
    "Lead age",
    "Estimate amount",
    "Challenge or lost reason",
    "Status",
    "Last activity date",
    "Remarks",
    "Next follow-up date",
  ];
  const full = {
    ...row,
    doctor: "Synthetic Doctor",
    payor: "Synthetic payor",
    leadAge: 12,
    estimate: 150000,
    status: "Open",
    lastActivity: new Date(2026, 0, 5),
    remarks: "Synthetic remark",
    nextFollowUp: new Date(2026, 0, 9),
  };

  it("emits exactly the 15 signed-off columns, in order, whitelisting source fields", async () => {
    source.mockResolvedValueOnce({
      rows: [{ ...full, secret: "must-not-appear" }],
      status: "available",
    });
    const r = await send().expect(200);
    const { rows } = readSheet(r.body as Buffer);
    expect(rows.at(-2)).toEqual(COLUMNS);
    expect(rows.at(-1)).toEqual([
      "SYN-0001",
      "Synthetic Patient",
      46024, // Excel serial for 2026-01-02, shown as dd/mm/yyyy.
      "hitech",
      "Synthetic Dept",
      "Synthetic Doctor",
      "Synthetic SLM",
      "Synthetic payor",
      12,
      150000,
      "Synthetic reason",
      "Open",
      46027,
      "Synthetic remark",
      46031,
    ]);
    expect(rows.flat()).not.toContain("must-not-appear");
  });

  it("keeps all 15 columns when there are no rows or a field is absent", async () => {
    source.mockResolvedValueOnce({ rows: [], status: "available" });
    const empty = await send().expect(200);
    expect(readSheet(empty.body as Buffer).rows.at(-1)).toEqual(COLUMNS);
    const sparse = await send().expect(200);
    expect(readSheet(sparse.body as Buffer).rows.at(-2)).toEqual(COLUMNS);
  });

  it("masks identity and free text, and refuses an unexpected value type", async () => {
    source.mockResolvedValueOnce({ rows: [full], status: "available" });
    const r = await send({ ...input, patientDetail: false }).expect(200);
    const flat = readSheet(r.body as Buffer).rows.flat();
    for (const secret of [
      "SYN-0001",
      "Synthetic Patient",
      "Synthetic remark",
      "Synthetic reason",
    ])
      expect(flat).not.toContain(secret);
    expect(flat).toContain("Synthetic payor");
    source.mockResolvedValueOnce({
      rows: [{ ...full, remarks: { nested: true } }],
      status: "available",
    });
    expect((await send()).status).toBe(503);
  });

  it("gives csv the same 15 columns, role gate and masking", async () => {
    source.mockResolvedValue({ rows: [full], status: "available" });
    const csv = await request(app())
      .post("/api/octa/actions/export")
      .set({ "x-user": "viewer", "x-csrf": "yes" })
      .send({ ...input, format: "csv", patientDetail: true })
      .expect(200);
    const [header, line] = csv.text.replace(/^\uFEFF/, "").split("\r\n");
    expect(header).toBe(COLUMNS.map((c) => `"${c}"`).join(","));
    expect(line).toContain('"SYN-0001"');
    expect(line).toContain('"2026-01-05"');
    expect(line).toContain('"Synthetic remark"');
    expect(events.at(-1)).toMatchObject({
      action: "octa.export.release",
      detail: { format: "csv", patientDetail: true, rowCount: 1 },
    });
    const masked = await request(app())
      .post("/api/octa/actions/export")
      .set({ "x-user": "viewer", "x-csrf": "yes" })
      .send({ ...input, format: "csv" })
      .expect(200);
    expect(masked.text).not.toContain("Synthetic remark");
    expect(masked.text).not.toContain("SYN-0001");
  });

  it("still denies a doctor patient detail in every format", async () => {
    viewer({ role: "doctor", unitKeys: ["hitech"], doctorName: "Synthetic" });
    for (const format of ["csv", "xlsx"])
      await send({ ...input, format, patientDetail: true }).expect(403);
    expect(source).not.toHaveBeenCalled();
  });

  it("honors an explicit masked request", async () => {
    const r = await send({ ...input, patientDetail: false }).expect(200);
    expect(source).toHaveBeenCalledWith(expect.anything(), "pipeline", false);
    const flat = readSheet(r.body as Buffer).rows.flat();
    expect(flat).not.toContain("SYN-0001");
    expect(flat).not.toContain("Synthetic Patient");
    expect(events.at(-1)!.detail).toMatchObject({ patientDetail: false });
  });

  it.each([
    "admin",
    "cxo",
    "cluster-head",
    "unit-head",
    "ops-head",
    "opd-manager",
    "slm-head",
    "finance",
    "slm",
    "coordinator",
    "unit-user",
  ])("lets %s download within unit scope", async (role) => {
    principal.scope.admin = role === "admin";
    viewer({
      role,
      ...(role === "cluster-head"
        ? { clusterKey: "hyderabad" }
        : { unitKeys: ["hitech"] }),
    });
    await send().expect(200);
  });

  it("denies doctors, other units, unticked pages, and missing csrf", async () => {
    viewer({ role: "doctor", unitKeys: ["hitech"], doctorName: "Synthetic" });
    await send().expect(403);
    viewer({ role: "unit-head", unitKeys: ["nampally"] });
    await send().expect(403);
    viewer({ role: "unit-head", unitKeys: ["hitech"], pages: ["reports"] });
    await send().expect(403);
    viewer({ role: "unit-head", unitKeys: ["hitech"] });
    await request(app())
      .post("/api/octa/actions/export")
      .set({ "x-user": "viewer" })
      .send(input)
      .expect(403);
    expect(source).not.toHaveBeenCalled();
    expect(actions().every((a) => a === "octa.export.denied")).toBe(true);
  });

  it("rechecks scope after the source read and after the release audit", async () => {
    source.mockImplementationOnce(async () => {
      viewer({ role: "unit-head", unitKeys: ["nampally"] });
      return { rows: [row], status: "available" };
    });
    expect((await send()).status).toBe(403);
    viewer({ role: "unit-head", unitKeys: ["hitech"] });
    const transact = deps.db.transact;
    deps.db.transact = async (puts) => {
      const ok = await transact(puts);
      if (puts.some((p) => p.item.action === "octa.export.release"))
        viewer({ role: "unit-head", unitKeys: ["hitech"], disabled: true });
      return ok;
    };
    const r = await send();
    expect(r.status).toBe(403);
    expect(r.headers["content-disposition"]).toBeUndefined();
  });

  it("supports a multi-unit export only within every unit's scope", async () => {
    viewer({ role: "unit-head", unitKeys: ["hitech", "nampally"] });
    source.mockResolvedValueOnce({
      rows: [row, { ...row, unit: "nampally" }],
      status: "available",
    });
    const { from, to, format, kind } = input;
    const multi = {
      from,
      to,
      format,
      kind,
      unitKeys: ["hitech", "nampally"],
    };
    const r = await send(multi).expect(200);
    expect(r.headers["content-disposition"]).toContain("octa-pipeline-2-units");
    expect(
      readSheet(r.body as Buffer)
        .rows.flat()
        .join("|"),
    ).toContain("Unit: Hitech City, Nampally");
    viewer({ role: "unit-head", unitKeys: ["hitech"] });
    await send(multi).expect(403);
  });

  // Owner decision 2026-12-03: a combined unit's member exports as the page's sub-filter reads it.
  it("exports a split member as the page reads it, only for a viewer who holds the pair", async () => {
    viewer({ role: "unit-head", unitKeys: ["banjara", "copc"] });
    const { from, to, format, kind } = input;
    // The file's own check: every row is the exported unit's.
    source.mockResolvedValueOnce({
      rows: [{ ...row, unit: "banjaracopc" }],
      status: "available",
    });
    const ok = await send({
      from,
      to,
      format,
      kind,
      unitKey: "copc",
      split: true,
    });
    expect(ok.status, JSON.stringify(events.at(-1))).toBe(200);
    expect(source).toHaveBeenLastCalledWith(
      expect.objectContaining({ unitKeys: ["copc"], split: true }),
      "pipeline",
      true,
    );
    expect(
      events.find((e) => e.action === "octa.export.attempt")?.detail,
    ).toMatchObject({ unitKey: "copc", split: true });
    // Not a split pair, or not one unit: refused.
    viewer({
      role: "unit-head",
      unitKeys: ["vizag-healthcity", "vizag-ramnagar"],
    });
    await send({
      from,
      to,
      format,
      kind,
      unitKey: "vizag-healthcity",
      split: true,
    }).expect(400);
    // Half the pair: no split view, as on the page.
    viewer({ role: "unit-head", unitKeys: ["banjara"] });
    await send({
      from,
      to,
      format,
      kind,
      unitKey: "banjara",
      split: true,
    }).expect(403);
  });

  it("round-trips binary bytes through the Lambda bridge as base64", async () => {
    const invoke = createNonclinicalLambdaHandler(() => app(), {
      allowedHost: "synthetic.test",
    });
    const response = await invoke({
      version: "2.0",
      rawPath: "/api/octa/actions/export",
      rawQueryString: "",
      headers: {
        host: "synthetic.test",
        "content-type": "application/json",
        "x-user": "viewer",
        "x-csrf": "yes",
      },
      body: JSON.stringify(input),
      isBase64Encoded: false,
      requestContext: { http: { method: "POST", sourceIp: "198.51.100.1" } },
    });
    expect(response.statusCode).toBe(200);
    expect(response.isBase64Encoded).toBe(true);
    const { rows } = readSheet(Buffer.from(response.body!, "base64"));
    expect(rows.flat()).toContain("SYN-0001");
  });
});

describe("datasets", () => {
  const doctors = [
    {
      department: "Synthetic Dept",
      doctor: "Synthetic Doctor",
      captured: 10,
      advised: 5,
      admitted: 2,
      lost: 1,
    },
  ];
  const result = (u12: unknown) => ({
    generatedAt: "2026-01-31T00:00:00Z",
    units: [
      {
        key: "hitech",
        label: "Hitech City",
        facts: {},
        metrics: { U12: u12 },
      },
    ],
  });

  it("exports the conversion report with every column the page shows (review 2026-12-03)", async () => {
    const f = conversionFixture();
    try {
      const r = await send({ ...input, kind: "conversion" }).expect(200);
      const { rows } = readSheet(r.body as Buffer);
      const head = rows.findIndex((c) => c[0] === "Unit");
      expect(rows[head]).toEqual([
        "Unit",
        "Department",
        "Doctor",
        "Captured",
        "Advised",
        "Advised %",
        "Admitted",
        "Conversion %",
        "Lost",
        "OPD Billed",
        "Admitted (HIS)",
        "OP to IP % (overall, with ER)",
        "Capture %",
        "Lost %",
        "Spillover admissions",
        "Pipeline (these dates)",
        "Pipeline value (₹ lakhs, these dates)",
      ]);
      const at = (name: string) => rows[head]!.indexOf(name);
      const drA = rows.find((c) => c[2] === "Dr A")!;
      expect(drA.slice(0, 4)).toEqual(["Hitech City", "Cardiology", "Dr A", 1]);
      expect(drA[at("OPD Billed")]).toBe(1);
      const drB = rows.find((c) => c[2] === "Dr B")!;
      expect(drB[at("OPD Billed")]).toBe(2);
      expect(drB[at("Captured")]).toBe(0);
      expect(metrics).not.toHaveBeenCalled();
    } finally {
      f.close();
    }
  });

  it("explains an unavailable conversion source and releases nothing", async () => {
    metrics.mockResolvedValueOnce(
      result({ status: "source_unavailable", value: null }) as never,
    );
    const r = await send({ ...input, kind: "conversion" });
    expect(r.status).toBe(503);
    const body = errorBody(r.body);
    expect(body.error).toBe("source_unavailable");
    expect(body.reason).toBeTruthy();
    expect(actions()).not.toContain("octa.export.release");
  });

  // Owner decision 2026-12-02: the files hold the Reports page's rows, so a doctor with OPD billed and
  // no captured lead is in them, with billed, pipeline and OP to IP filled.
  // Owner decision 2026-12-03: from 1 Dec 2026 only, so these files are December's.
  const december = { from: "2026-12-01", to: "2026-12-31" };
  const reportsFixture = () => {
    const f = metricFixture("2026-12-31");
    f.insert("doc", [
      ["HITECH", "OP A", "dr.a", "Cardiology", "Dr A", "c", "c"],
      ["HITECH", "OP B", "dr.b", "Neurology", "Dr B", "n", "n"],
    ]);
    const hitech = UNIT_BY_KEY.get("hitech")!;
    f.insert("opvisit", [
      [hitech.opvisit, "2026-12-10", "1", "OP A", "CASH PATIENT"],
      [hitech.opvisit, "2026-12-11", "2", "OP B", "CASH PATIENT"],
      [hitech.opvisit, "2026-12-12", "3", "OP B", "CASH PATIENT"],
    ]);
    f.insert("opd_captured_ultimate", [
      leadRow(hitech.captured, "dr.a", "1", { date: "2026-12-10" }),
    ]);
    sectionSource.read = f.source as never;
    return f;
  };
  it.each([
    ["flash", "OPD Billed", "Pipeline"],
    ["mom", "OPD Billed", "Pipeline"],
  ])(
    "exports %s with every doctor who had OPD billed, a lead or not",
    async (kind, billedHeader, pipelineHeader) => {
      const f = reportsFixture();
      try {
        const r = await send({ ...input, ...december, kind }).expect(200);
        const { rows } = readSheet(r.body as Buffer);
        const head = rows.findIndex((c) => c[0] === "Department");
        const at = (name: string) => rows[head]!.indexOf(name);
        const drB = rows.find((c) => c[1] === "Dr B")!;
        expect(drB).toBeDefined();
        // Owner request 2026-12-05: a matrix, the department once on its total row, then a grand total.
        expect(drB[0] ?? "").toBe("");
        const neuro = rows[rows.indexOf(drB) - 1]!;
        expect(neuro.slice(0, 2)).toEqual(["Neurology", "Total"]);
        expect(neuro[at(billedHeader)]).toBe(2);
        const grand = rows.find((c) => c[0] === "Total")!;
        expect(grand[at(billedHeader)]).toBe(3);
        expect(drB[at(billedHeader)]).toBe(2);
        expect(drB[at(pipelineHeader)]).toBe(0);
        const drA = rows.find((c) => c[1] === "Dr A")!;
        expect(drA[at(billedHeader)]).toBe(1);
        expect(drA[at(pipelineHeader)]).toBe(1);
        expect(metrics).not.toHaveBeenCalled();
      } finally {
        sectionSource.read = null;
        f.close();
      }
    },
  );

  // Owner decision 2026-12-03: a file whose dates end before 1 Dec 2026 keeps the rows it was reported
  // with, the engine's doctor rows (mapped doctors with captured leads), never the Reports section's.
  it("exports a November flash from the engine's doctor rows, as reported", async () => {
    metrics.mockResolvedValueOnce(
      result({ status: "available", value: doctors }) as never,
    );
    const r = await send({
      ...input,
      kind: "flash",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    // No section source is set: reading the Reports section would fail the file.
    expect(r.status).toBe(200);
    expect(metrics).toHaveBeenCalledTimes(1);
  });
  it("decides a file's rows by its last day: before 1 Dec the engine's, from it the Reports page's", () => {
    expect(reportsPageRows({ to: "2026-11-30" })).toBe(false);
    expect(reportsPageRows({ to: "2026-12-01" })).toBe(true);
    // A file across the cut-over holds December days, so the Reports page's rows.
    expect(reportsPageRows({ to: "2026-12-03" })).toBe(true);
  });

  // OPP is out of launch scope.
  it.each(["opportunity"])(
    "fails closed with an explanation while %s has no validated source",
    async (kind) => {
      metrics.mockResolvedValueOnce(
        result({ status: "available", value: doctors }) as never,
      );
      const r = await send({ ...input, kind });
      expect(r.status).toBe(503);
      const body = errorBody(r.body);
      expect(body.error).toBe("source_unavailable");
      expect(body.reason).toMatch(/not yet available/i);
    },
  );

  it.each(["recon", "neverCalled", "calls", "converted"])(
    "passes %s popup lists to the source and reports its unavailable reason",
    async (kind) => {
      source.mockResolvedValueOnce({
        rows: [],
        status: "unavailable",
        reason: "Synthetic source reason",
      } as never);
      const r = await send({ ...input, kind });
      expect(r.status).toBe(503);
      expect(errorBody(r.body).reason).toBe("Synthetic source reason");
    },
  );

  it("narrows a custom report to the chosen columns", async () => {
    const f = conversionFixture();
    try {
      const r = await send({
        ...input,
        kind: "custom",
        customSource: "conversion",
        columns: ["Doctor", "OPD Billed"],
      }).expect(200);
      const { rows } = readSheet(r.body as Buffer);
      const head = rows.findIndex((c) => c[0] === "Doctor");
      expect(rows[head]).toEqual(["Doctor", "OPD Billed"]);
      expect(rows.slice(head + 1)).toEqual([
        ["Dr A", 1],
        ["Dr B", 2],
      ]);
    } finally {
      f.close();
    }
  });

  it("refuses unknown custom columns", async () => {
    const f = conversionFixture();
    try {
      const r = await send({
        ...input,
        kind: "custom",
        customSource: "conversion",
        columns: ["Secret"],
      });
      expect(r.status).toBe(400);
    } finally {
      f.close();
    }
  });

  it("offers PDF for a custom report, audited, with its header lines", async () => {
    const f = conversionFixture();
    const r = await send({
      ...input,
      format: "pdf",
      kind: "custom",
      customSource: "conversion",
    }).expect(200);
    expect(r.headers["content-type"]).toContain("application/pdf");
    expect(r.headers["content-disposition"]).toBe(
      'attachment; filename="octa-custom-hitech-2026-01-01-2026-01-31.pdf"',
    );
    expect((r.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(actions()).toEqual(["octa.export.attempt", "octa.export.release"]);
    expect(events.at(-1)!.detail).toMatchObject({ format: "pdf", rowCount: 2 });
    f.close();
  });

  it("refuses PDF where the spec offers Excel only", async () => {
    await send({ ...input, format: "pdf" }).expect(400);
    expect(source).not.toHaveBeenCalled();
  });

  it("keeps csv to its original three kinds", async () => {
    await send({ ...input, format: "csv", kind: "conversion" }).expect(400);
    expect(metrics).not.toHaveBeenCalled();
  });
});
