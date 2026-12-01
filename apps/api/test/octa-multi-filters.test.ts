import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createExportLoader,
  createListSummaryLoader,
  listColumns,
  PATIENT_COLUMNS,
} from "../src/octa/data/drill.js";
import {
  labelListJsonSchema,
  labelListSchema,
  narrowingFits,
  narrowingOf,
  type DrillFilter,
} from "../src/octa/data/drill-filter.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import { patientTable } from "../src/octa/platform/datasets.js";
import { selectionFiltersSchema } from "../src/octa/platform/actions.js";
import type { OctaPrincipal } from "../src/octa/context.js";

const fixture = vi.hoisted(() => ({
  source: vi.fn(),
  audit: vi.fn(),
  profile: {
    role: "unit-head",
    unitKeys: ["hitech"],
    pages: ["compliance", "conversion", "pipeline", "reports"],
    exportAndEmail: true,
    patientDetail: true,
    admin: false,
  } as Record<string, unknown>,
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw Error("Live credentials forbidden");
  },
}));
vi.mock("../src/redshift-source.js", async (original) => ({
  ...(await original<typeof import("../src/redshift-source.js")>()),
  withRedshift: (work: (q: unknown) => unknown) =>
    work((sql: string, values: unknown[]) =>
      /pg_class|pg_attribute|^WITH d AS/.test(sql)
        ? []
        : fixture.source(sql, values),
    ),
}));
vi.mock("../src/octa/platform-routes.js", () => ({
  audit: fixture.audit,
  octaProfile: async () => fixture.profile,
  resolveEffectiveConfiguration: vi.fn(),
  ConfigurationForbiddenError: class extends Error {},
}));

type Source = (
  sql: string,
  params: unknown[],
) => Promise<Record<string, unknown>[]>;
const base: DrillFilter = {
  from: "2026-10-01",
  to: "2026-10-31",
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
    patientDetail: false,
    phiExport: false,
  },
};
const app = () => {
  const a = express();
  const ctx = {
    session: async () => ({ principal }),
    protectedMutation: () => true,
    guarded: (h: express.RequestHandler) => h,
  };
  mountOctaData(a, ctx);
  mountOctaExport(a, ctx);
  return a;
};
const json = (list: unknown) => encodeURIComponent(JSON.stringify(list));
/** Every placeholder bound, and no value written into the text. */
const bound = (sql: string, values: unknown[], ...labels: string[]) => {
  const binds = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  expect(Math.max(...binds)).toBe(values.length);
  for (const label of labels) {
    expect(values).toContain(label);
    expect(sql).not.toContain(label);
  }
};
const readSql = async (filter: DrillFilter, kind: string) => {
  const source = vi.fn<Source>(async () => []);
  await createDrillLoader(source)(filter, kind, 1, 10, true);
  const [sql, values] = source.mock.calls[0]! as unknown as [string, unknown[]];
  return { sql, values };
};

describe("label lists", () => {
  it("parse a JSON list, drop repeats, and refuse bad JSON, empty, too many or blank labels", () => {
    expect(labelListJsonSchema.parse('["A","B","A"]')).toEqual(["A", "B"]);
    expect(labelListSchema.parse(["A", "A"])).toEqual(["A"]);
    expect(labelListSchema.parse('["A"]')).toEqual(["A"]);
    const many = Array.from({ length: 101 }, (_, i) => `L${i}`);
    for (const bad of [
      "not-json",
      "[]",
      '"A"',
      '[""]',
      "[1]",
      JSON.stringify(many),
      JSON.stringify(["x".repeat(201)]),
    ])
      expect(labelListJsonSchema.safeParse(bad).success).toBe(false);
    for (const bad of [[], many, [""], "A"])
      expect(labelListSchema.safeParse(bad).success).toBe(false);
    // A query parameter never takes an array (a repeated parameter).
    expect(labelListJsonSchema.safeParse(["A"]).success).toBe(false);
    expect(labelListSchema.parse(many.slice(0, 100))).toHaveLength(100);
  });
  it("travel with narrowingOf and fit the lists the singular filters fit", () => {
    const n = {
      deptLabels: ["D1"],
      doctorLabels: ["Dr 1"],
      listDepartments: ["Cardiology"],
      listDoctors: ["Dr A"],
    };
    expect(narrowingOf(n)).toEqual(n);
    expect(narrowingFits("capNotBilled", n)).toBe(true);
    expect(narrowingFits("opportunity", { deptLabels: ["D1"] })).toBe(false);
    expect(narrowingFits("billed", { listDoctors: ["Dr A"] })).toBe(false);
  });
});

describe("the SQL", () => {
  it("narrows by several page-table labels with IN over bound values", async () => {
    const { sql, values } = await readSql(
      {
        ...base,
        deptLabels: ["Dept One", "Dept Two"],
        doctorLabels: ["Doc One"],
      },
      "captured",
    );
    expect(sql).toMatch(
      /COALESCE\(lm\.department,'\(unmapped\)'\) IN \(\$\d+::varchar,\$\d+::varchar\)/,
    );
    expect(sql).toMatch(
      /COALESCE\(lm\.doctor,'\(unmapped\)'\) IN \(\$\d+::varchar\)/,
    );
    // A label reads every doctor's rows, as the singular one does.
    expect(sql).toContain("LEFT JOIN (SELECT");
    bound(sql, values, "Dept One", "Dept Two", "Doc One");
  });
  it("uses the visit labels on a billed-visit list", async () => {
    const { sql } = await readSql(
      { ...base, deptLabels: ["Dept One"] },
      "billedNotCap",
    );
    expect(sql).toMatch(/COALESCE\(c\.visit_department,'\(unmapped\)'\) IN \(/);
  });
  it("narrows by the popup's own departments and doctors, on the columns its single filters compare", async () => {
    const { sql, values } = await readSql(
      {
        ...base,
        listDepartments: ["Cardiology", "Neurology"],
        listDoctors: ["Dr A", "Dr B"],
      },
      "capNotBilled",
    );
    expect(sql).toMatch(/c\.department IN \(\$\d+::varchar,\$\d+::varchar\)/);
    expect(sql).toMatch(/c\.doctor IN \(\$\d+::varchar,\$\d+::varchar\)/);
    bound(sql, values, "Cardiology", "Neurology", "Dr A", "Dr B");
  });
  it("refuses a malformed list before any read", async () => {
    const source = vi.fn<Source>(async () => []);
    for (const bad of [
      { listDoctors: [] },
      { listDepartments: "Cardiology" },
      { deptLabels: [""] },
      { doctorLabels: Array.from({ length: 101 }, (_, i) => `D${i}`) },
    ])
      await expect(
        createDrillLoader(source)(
          { ...base, ...bad } as unknown as DrillFilter,
          "capNotBilled",
          1,
          10,
          true,
        ),
      ).rejects.toThrow("Invalid drill request");
    expect(source).not.toHaveBeenCalled();
  });
});

describe("the summary's dropdowns", () => {
  const summaryRow = (
    dept: string,
    doctor: string,
    kept: boolean,
    n = 1,
  ): Record<string, unknown> => ({
    in_list: kept ? 1 : 0,
    own_ok: kept ? 1 : 0,
    in_pop: 1,
    facet_unit: "hitech",
    facet_department: dept,
    facet_doctor: doctor,
    facet_payor: "CGHS",
    n,
  });
  it("still offer every department and doctor while some are ticked", async () => {
    const source = vi.fn<Source>(async () => [
      summaryRow("Cardiology", "Dr A", true, 2),
      summaryRow("Neurology", "Dr B", false, 5),
      summaryRow("Urology", "Dr C", false, 1),
    ]);
    const r = await createListSummaryLoader(source)(
      { ...base, listDepartments: ["Cardiology"], listDoctors: ["Dr A"] },
      "capNotBilled",
      true,
    );
    expect(r.summary!.total).toBe(2);
    expect(r.options!.department).toEqual([
      "Cardiology",
      "Neurology",
      "Urology",
    ]);
    expect(r.options!.doctor).toEqual(["Dr A", "Dr B", "Dr C"]);
    const [sql, values] = source.mock.calls[0]! as unknown as [
      string,
      unknown[],
    ];
    // The ticks are a flag on the scan, not a WHERE on it.
    expect(sql).toContain("own_ok");
    expect(sql).toContain("in_pop");
    expect(
      sql
        .split(/\bWHERE\b/)
        .slice(1)
        .join(" "),
    ).not.toMatch(/c\.department IN|c\.doctor IN/);
    bound(sql, values, "Cardiology", "Dr A");
  });
  it("reads as before with nothing ticked", async () => {
    const source = vi.fn<Source>(async () => []);
    await createListSummaryLoader(source)(base, "capNotBilled", true);
    expect(source.mock.calls[0]![0]).not.toContain("own_ok");
  });
});

describe("the two Compliance lists' columns", () => {
  const SIX = ["uhid", "name", "date", "department", "doctor", "slm"];
  it("are UHID, Patient, Date, Department, Doctor and SLM; other lists keep theirs", () => {
    for (const kind of ["capNotBilled", "billedNotCap"])
      expect(listColumns(kind).map((c) => c.key)).toEqual(SIX);
    expect(listColumns("lost")).toEqual(PATIENT_COLUMNS);
    expect(listColumns("recon").map((c) => c.key)).toEqual([
      ...PATIENT_COLUMNS.map((c) => c.key),
      "admissionSource",
      "reconcileRemarks",
    ]);
  });
  it("are the popup's, the file's and the email table's alike", async () => {
    const source = vi.fn<Source>(async () => [
      {
        unit: "hitech",
        uhid: "SYN-1",
        name: "S",
        date: "2026-10-02",
        department: "D",
        doctor: "Dr",
        slm: null,
      },
    ]);
    const popup = await createDrillLoader(source)(
      base,
      "capNotBilled",
      1,
      10,
      true,
    );
    expect(popup.columns.map((c) => c.key)).toEqual(SIX);
    expect(popup).not.toHaveProperty("fields");
    const file = await createExportLoader(source)(base, "capNotBilled", true);
    expect(file.fields?.map((c) => c.key)).toEqual(SIX);
    const table = patientTable(
      { rows: file.rows, fields: file.fields!, status: "available" },
      true,
    );
    expect(table.columns).toEqual([
      "UHID",
      "Patient",
      "Date",
      "Department",
      "Doctor",
      "SLM",
    ]);
    expect(table.rows[0]).toEqual([
      "SYN-1",
      "S",
      "2026-10-02",
      "D",
      "Dr",
      null,
    ]);
    // Without the loader's fields (an older reader): the agreed 15.
    expect(
      patientTable({ rows: [], status: "available" }, true).columns,
    ).toHaveLength(15);
  });
});

describe("routes carry the lists", () => {
  beforeEach(() => {
    fixture.source.mockReset().mockResolvedValue([]);
    fixture.audit.mockReset().mockResolvedValue(undefined);
  });
  const q = "from=2026-10-01&to=2026-10-31&unit=hitech";
  it("the list route, rows and summary", async () => {
    await request(app())
      .get(
        `/api/octa/list/capNotBilled?${q}&listDepartments=${json(["Cardiology", "Neurology"])}&listDoctors=${json(["Dr A"])}&deptLabels=${json(["Dept One"])}&doctorLabels=${json(["Doc One"])}`,
      )
      .expect(200);
    const [sql, values] = fixture.source.mock.calls.at(-1)!;
    expect(values).toEqual(
      expect.arrayContaining([
        "Cardiology",
        "Neurology",
        "Dr A",
        "Dept One",
        "Doc One",
      ]),
    );
    expect(sql).toContain("c.doctor IN (");
    const detail = JSON.stringify(fixture.audit.mock.calls);
    expect(detail).toContain('"doctorScoped":true');
    expect(detail).toContain('"departmentScoped":true');
    expect(detail).not.toContain("Cardiology");
    await request(app())
      .get(
        `/api/octa/list/capNotBilled?${q}&view=summary&listDoctors=${json(["Dr A"])}`,
      )
      .expect(200);
  });
  it("refuses malformed, empty, oversize and repeated lists", async () => {
    const many = Array.from({ length: 101 }, (_, i) => `L${i}`);
    for (const extra of [
      `listDoctors=not-json`,
      `listDoctors=${json([])}`,
      `listDepartments=${json(many)}`,
      `listDoctors=${json(["A"])}&listDoctors=${json(["B"])}`,
      `deptLabels=${json([""])}`,
      `doctorLabels=${json("Dr A")}`,
      `deptLabels=${json(["A"])}&deptLabels=${json(["B"])}`,
    ])
      expect([
        extra,
        (await request(app()).get(`/api/octa/list/capNotBilled?${q}&${extra}`))
          .status,
      ]).toEqual([extra, 400]);
    // A list that can't narrow by them refuses rather than widens, as for listDepartment.
    for (const extra of [`listDoctors=${json(["A"])}`, "listDepartment=A"])
      expect(
        (await request(app()).get(`/api/octa/list/billed?${q}&${extra}`))
          .status,
      ).toBe(500);
    expect(fixture.source).not.toHaveBeenCalled();
  });
  it("Download Excel holds the same narrowing, as an array or the query's JSON text", async () => {
    fixture.source.mockResolvedValue([
      { unit: "hitech", department: "Cardiology" },
    ]);
    for (const lists of [
      {
        listDepartments: ["Cardiology"],
        listDoctors: ["Dr A", "Dr B"],
        deptLabels: ["Dept One"],
      },
      {
        listDepartments: '["Cardiology"]',
        listDoctors: '["Dr A","Dr B"]',
        deptLabels: '["Dept One"]',
      },
    ]) {
      fixture.source.mockClear();
      await request(app())
        .post("/api/octa/actions/export")
        .send({
          format: "xlsx",
          kind: "capNotBilled",
          unitKey: "hitech",
          from: "2026-10-01",
          to: "2026-10-31",
          ...lists,
        })
        .expect(200);
      const [sql, values] = fixture.source.mock.calls[0]!;
      expect(values).toEqual(
        expect.arrayContaining(["Cardiology", "Dr A", "Dr B", "Dept One"]),
      );
      expect(sql).toMatch(/c\.doctor IN \(\$\d+::varchar,\$\d+::varchar\)/);
    }
    await request(app())
      .post("/api/octa/actions/export")
      .send({
        format: "xlsx",
        kind: "capNotBilled",
        unitKey: "hitech",
        from: "2026-10-01",
        to: "2026-10-31",
        listDoctors: [],
      })
      .expect(400);
  });
  it("the email composer's selection accepts and carries them", () => {
    const filters = selectionFiltersSchema.parse({
      from: "2026-10-01",
      to: "2026-10-31",
      listDepartments: ["Cardiology"],
      listDoctors: '["Dr A"]',
      deptLabels: ["Dept One"],
      doctorLabels: ["Doc One"],
    });
    expect(narrowingOf(filters)).toEqual({
      listDepartments: ["Cardiology"],
      listDoctors: ["Dr A"],
      deptLabels: ["Dept One"],
      doctorLabels: ["Doc One"],
    });
    expect(
      selectionFiltersSchema.safeParse({ listDoctors: Array(101).fill("x") })
        .success,
    ).toBe(false);
  });
});
