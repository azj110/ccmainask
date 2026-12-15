import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDrillLoader,
  createExportLoader,
  createListSummaryLoader,
  LIST_EXTRA_COLUMNS,
  LIST_SOURCES,
  type ListSource,
} from "../src/octa/data/drill.js";
import type { DrillFilter } from "../src/octa/data/drill-filter.js";
import { mountOctaData } from "../src/octa/data-routes.js";
import { createMetricsLoader } from "../src/octa/data/engine.js";
import {
  LEAD_ARPD_SELECT,
  LEAD_PRICE_DOC_SELECT,
  lostLead,
  lostReasonGroup,
  payorIs,
  BILL_PAYOR,
} from "../src/octa/data/cohort.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import { deps, emailLink, resolveAppUrl } from "../src/octa/platform/store.js";
import type { OctaPrincipal } from "../src/octa/context.js";

const fixture = vi.hoisted(() => ({
  source: vi.fn(),
  audit: vi.fn(),
  profile: {
    role: "unit-head",
    unitKeys: ["hitech", "nampally"],
    pages: ["pipeline", "conversion", "reports"],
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
  // The list's catalog check: no summary here, so it reads the live view with one statement.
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
  base: "advised",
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
/** The list's own text, from FROM to the end of its WHERE. */
const scopeOf = (sql: string) =>
  sql
    .replace(
      /\n\s+LEFT JOIN \(SELECT LOWER\(TRIM\(unit\)\) doc_unit,LOWER\(octa_doc\) k,MAX\(LOWER\(TRIM\(bi_doc\)\)\) dept[\s\S]*?ar\.dept=price_doc\.dept/,
      "",
    )
    .split(/\bFROM care\.opd_captured_ultimate c/)[1]!
    .split(/\n\s+(ORDER BY|GROUP BY)/)[0]!;

// Every filter a list offers, on a list that offers it.
const FILTER_CASES: [string, string, Partial<DrillFilter>, unknown][] = [
  ["Lost Reason", "lost", { reasonGroup: "Aged out" }, "Aged out"],
  ["Payor name", "lost", { payorName: "CGHS" }, "CGHS"],
  ["Payor group", "lost", { payor: "CTI" }, undefined],
  ["Admission Type", "lost", { admissionType: "Unclassified" }, "Unclassified"],
  ["Lead Age", "lost", { leadAge: "8-14" }, 14],
  ["Dept", "lost", { listDepartment: "Cardiology" }, "Cardiology"],
  ["Doctor", "lost", { doctor: "Dr A" }, "Dr A"],
  ["Pipeline Lead Age", "pipeline", { ageSubset: "15-30" }, 30],
  ["Estimate", "pipeline", { estimateGiven: "Yes" }, "Yes"],
  ["Challenge", "pipeline", { challenge: "Cost" }, "Cost"],
  ["Dept", "pipeline", { listDepartment: "Cardiology" }, "Cardiology"],
  [
    "Dept on Captured",
    "captured",
    { listDepartment: "Cardiology" },
    "Cardiology",
  ],
  [
    "Dept on Advised",
    "advised",
    { listDepartment: "Cardiology" },
    "Cardiology",
  ],
  [
    "Dept on Converted",
    "admitted",
    { listDepartment: "Cardiology" },
    "Cardiology",
  ],
];

describe("a list's rows and tiles read one population", () => {
  it.each(FILTER_CASES)("%s on %s", async (_name, kind, narrow, bound) => {
    const source = vi.fn<Source>(async () => []);
    const filter = { ...base, ...narrow };
    await createDrillLoader(source)(filter, kind, 1, 100, true);
    await createListSummaryLoader(source)(filter, kind, true);
    const [rowSql, rowValues] = source.mock.calls[0]!;
    const [tileSql, tileValues] = source.mock.calls[1]!;
    if (bound !== undefined) {
      expect(rowValues).toContain(bound);
      expect(tileValues).toContain(bound);
    }
    if (kind === "lost") {
      // Widened to advised for its share; in_list marks exactly the rows the list holds: marked
      // lost or aged out (D-53), narrowed by the reason segment when one is chosen.
      expect(rowSql).toContain(` AND ${lostLead("c.")}`);
      expect(tileSql).toContain(" AND c.admission=1");
      expect(tileSql).toContain(
        `CASE WHEN ${lostLead("c.")}${narrow.reasonGroup === undefined ? " THEN" : ` AND ${lostReasonGroup("c.")}=`}`,
      );
    } else expect(scopeOf(tileSql)).toBe(scopeOf(rowSql));
    // No identifier ever leaves in the tile read.
    expect(tileSql.split(/\bFROM care\./)[0]).not.toMatch(
      /c\.uhid|c\.name|c\.note/,
    );
  });

  it("uses the card's rules: CTI, lost-reason grouping, ARPD price", async () => {
    const source = vi.fn<Source>(async () => []);
    await createListSummaryLoader(source)(
      { ...base, payor: "CTI", reasonGroup: "Aged out" },
      "lost",
      true,
    );
    const [sql] = source.mock.calls[0]!;
    expect(sql).toContain(payorIs("CTI", BILL_PAYOR));
    expect(sql).toContain(lostReasonGroup("c."));
    expect(sql).toContain(LEAD_PRICE_DOC_SELECT);
    expect(sql).toContain(LEAD_ARPD_SELECT);
    expect(sql).toContain("care.opd_captured_ultimate c");
    expect(sql).not.toContain("captured_leads_summary");
    // The same rules are what the cards read.
    const cards = vi.fn<Source>(async () => []);
    await createMetricsLoader(cards)({ ...base, payor: "CTI" }, false).catch(
      () => undefined,
    );
    const metrics = cards.mock.calls.map((c) => c[0]).join("\n");
    expect(metrics).toContain(payorIs("CTI", BILL_PAYOR));
    expect(metrics).toContain(lostReasonGroup());
    expect(metrics).toContain(
      "MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)",
    );
  });
});

// Synthetic population: list and card are counted from it by the same predicates.
const POPULATION = [
  {
    unit_key: "hitech",
    dept: "Cardiology",
    doc: "Dr A",
    payor: "CGHS",
    adm: "Medical",
    est: "Yes",
    lost: 1,
    reason: "Aged out",
    price: 100000,
    age: 5,
  },
  {
    unit_key: "hitech",
    dept: "Cardiology",
    doc: "Dr A",
    payor: "Cash",
    adm: "Surgical",
    est: "No",
    lost: 1,
    reason: "Cost",
    price: 200000,
    age: 20,
  },
  {
    unit_key: "hitech",
    dept: "Neurology",
    doc: "Dr B",
    payor: "Cash",
    adm: "Medical",
    est: "No",
    lost: 1,
    reason: "Cost",
    price: null,
    age: 40,
  },
  {
    unit_key: "hitech",
    dept: "Neurology",
    doc: "Dr B",
    payor: "CGHS",
    adm: "Unclassified",
    est: "Yes",
    lost: 0,
    reason: null,
    price: 300000,
    age: 9,
  },
];
const NARROW: Record<
  string,
  (p: (typeof POPULATION)[number], value: string) => boolean
> = {
  payorName: (p, v) => p.payor === v,
  admissionType: (p, v) => p.adm === v,
  listDepartment: (p, v) => p.dept === v,
  doctor: (p, v) => p.doc === v,
};
const group = (rows: typeof POPULATION, reasonGroup?: string) =>
  rows.map((p) => {
    const held = p.lost === 1 && (!reasonGroup || p.reason === reasonGroup);
    return {
      in_list: held ? 1 : 0,
      ...(held
        ? {
            facet_unit: p.unit_key,
            facet_department: p.dept,
            facet_doctor: p.doc,
            facet_payor: p.payor,
            facet_admissionType: p.adm,
            facet_reason: p.reason,
          }
        : {}),
      n: "1",
      priced_value: p.price,
      priced: p.price === null ? "0" : "1",
      aged14: p.age >= 14 ? "1" : "0",
    };
  });

describe("tiles reconcile with the card for each filter", () => {
  it.each([
    ["payorName", "CGHS"],
    ["payorName", "Cash"],
    ["admissionType", "Medical"],
    ["admissionType", "Surgical"],
    ["listDepartment", "Cardiology"],
    ["doctor", "Dr B"],
  ])("%s=%s", async (key, value) => {
    const within = POPULATION.filter((p) => NARROW[key]!(p, value));
    const load = createListSummaryLoader(async () => group(within));
    const r = await load({ ...base, [key]: value }, "lost", true);
    const cardLost = within.filter((p) => p.lost === 1);
    expect(r.summary!.total).toBe(cardLost.length);
    expect(r.summary!.advised).toBe(within.length);
    expect(r.summary!.ofAdvisedPct).toBeCloseTo(
      (cardLost.length / within.length) * 100,
    );
    const priced = cardLost.filter((p) => p.price !== null);
    expect(r.summary!.unpriced).toBe(cardLost.length - priced.length);
    expect(r.summary!.aged14).toBe(cardLost.filter((p) => p.age >= 14).length);
  });

  it("a lost reason narrows the list, never the advised it is a share of", async () => {
    const load = createListSummaryLoader(async () => group(POPULATION, "Cost"));
    const r = await load({ ...base, reasonGroup: "Cost" }, "lost", true);
    expect(r.summary).toMatchObject({ total: 2, advised: 4 });
    expect(r.summary!.ofAdvisedPct).toBe(50);
  });

  it("reads the value from every row, in lakhs, and never invents one", async () => {
    const r = await createListSummaryLoader(async () => group(POPULATION))(
      base,
      "lost",
      true,
    );
    expect(r.summary!.valueL).toBe(3);
    expect(r.summary!.unpriced).toBe(1);
    const none = await createListSummaryLoader(async () => [
      { in_list: 1, n: 2, priced: 0, priced_value: null, aged14: 0 },
    ])({ ...base }, "pipeline", true);
    expect(none.summary!.valueL).toBeNull();
    const failed = await createListSummaryLoader(async () => {
      throw Error("source down");
    })(base, "lost", true);
    expect(failed.summary).toBeUndefined();
    expect(failed.status).toBe("unavailable");
  });

  it("fills dropdowns from the whole population, and a masked read gets no reason or challenge", async () => {
    const load = createListSummaryLoader(async () => group(POPULATION));
    const full = await load(base, "lost", true);
    expect(full.options).toMatchObject({
      department: ["Cardiology", "Neurology"],
      doctor: ["Dr A", "Dr B"],
      payor: ["Cash", "CGHS"],
      admissionType: ["Medical", "Surgical"],
      reason: ["Aged out", "Cost"],
      unit: ["hitech"],
    });
    const source = vi.fn<Source>(async () => group(POPULATION));
    const masked = await createListSummaryLoader(source)(base, "lost", false);
    expect(masked.options).not.toHaveProperty("reason");
    expect(source.mock.calls[0]![0]).not.toContain("facet_reason");
  });
});

describe("filters are refused where the rows can't honor them", () => {
  it.each([
    [{ leadAge: "0-7" }, "pipeline"],
    [{ leadAge: "0-7" }, "olderOpen"],
    [{ leadAge: "old" }, "lost"],
    [{ estimateGiven: "Maybe" }, "lost"],
    [{ admissionType: "Other" }, "lost"],
    [{ listStatus: "x" }, "lost"],
    [{ payorName: "x" }, "billed"],
    [{ listStatus: "x" }, "advised"],
    [{ sortBy: "password" }, "lost"],
  ])("%j on %s", async (narrow, kind) => {
    const source = vi.fn<Source>(async () => []);
    await expect(
      createDrillLoader(source)(
        { ...base, ...narrow } as DrillFilter,
        kind,
        1,
        10,
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
    expect(source).not.toHaveBeenCalled();
  });
  it("won't sort or narrow by what a masked read hides", async () => {
    const source = vi.fn<Source>(async () => []);
    for (const narrow of [
      { sortBy: "name" },
      { sortBy: "uhid" },
      { uhids: ["1"] },
      { exceptUhids: ["1"] },
    ])
      await expect(
        createDrillLoader(source)(
          { ...base, ...narrow } as DrillFilter,
          "lost",
          1,
          10,
          false,
        ),
      ).rejects.toThrow("Invalid drill request");
    expect(source).not.toHaveBeenCalled();
  });
  it("sorts on the server, ahead of the order that keeps paging stable", async () => {
    const source = vi.fn<Source>(async () => []);
    await createDrillLoader(source)(
      { ...base, sortBy: "doctor", sortDir: "asc" },
      "lost",
      1,
      10,
      true,
    );
    expect(source.mock.calls[0]![0]).toContain(
      "ORDER BY c.doctor ASC NULLS LAST, c.cons_date::date DESC",
    );
  });
});

describe("the list route", () => {
  beforeEach(() => {
    fixture.source.mockReset().mockResolvedValue([]);
    fixture.audit.mockReset().mockResolvedValue(undefined);
    fixture.profile.role = "unit-head";
    fixture.profile.unitKeys = ["hitech", "nampally"];
    fixture.profile.patientDetail = true;
    delete fixture.profile.doctorName;
  });
  const q = "from=2026-10-01&to=2026-10-31&unit=hitech";

  it("adds its filters to the drill route's own read and audits it", async () => {
    await request(app())
      .get(
        `/api/octa/list/captured?${q}&listDepartment=Cardiology&payorName=CGHS&sortBy=doctor`,
      )
      .expect(200);
    const [sql, values] = fixture.source.mock.calls[0]!;
    expect(values).toEqual(expect.arrayContaining(["Cardiology", "CGHS"]));
    expect(sql).toContain("ORDER BY c.doctor DESC");
    expect(fixture.audit.mock.calls.map((c) => c[0].action)).toEqual(
      expect.arrayContaining(["octa.drill.read", "octa.drill.result"]),
    );
  });
  it("answers the Department filter on Captured, Advised and Converted", async () => {
    for (const kind of ["captured", "advised", "admitted"])
      await request(app())
        .get(`/api/octa/list/${kind}?${q}&listDepartment=Cardiology`)
        .expect(200);
  });
  describe("the Compliance split bar's list", () => {
    const q2 = "from=2026-10-01&to=2026-10-31&unit=hitech";
    const held = (pages: string[], unitKeys = ["hitech"]) => {
      fixture.profile = { ...fixture.profile, pages, unitKeys };
    };
    afterEach(() => {
      fixture.profile = {
        ...fixture.profile,
        pages: ["pipeline", "conversion", "reports"],
        unitKeys: ["hitech", "nampally"],
      };
    });
    it("opens for someone with Compliance but not Conversion", async () => {
      fixture.source.mockResolvedValue([]);
      held(["compliance"]);
      await request(app())
        .get(`/api/octa/list/captured?${q2}&capturedSource=EMR&pageCohort=all`)
        .expect(200);
      await request(app())
        .get(`/api/octa/list/captured?${q2}&pageCohort=all`)
        .expect(200);
    });
    it("stays refused without it, on any other captured list, and outside the user's units", async () => {
      fixture.source.mockResolvedValue([]);
      held(["pipeline"]);
      await request(app())
        .get(`/api/octa/list/captured?${q2}&capturedSource=EMR`)
        .expect(403);
      held(["compliance"]);
      await request(app()).get(`/api/octa/list/captured?${q2}`).expect(403);
      await request(app()).get(`/api/octa/list/lost?${q2}`).expect(403);
      held(["compliance"], ["nampally"]);
      await request(app())
        .get(`/api/octa/list/captured?${q2}&capturedSource=EMR`)
        .expect(403);
    });
  });
  it("returns tiles and dropdowns with no rows", async () => {
    fixture.source.mockResolvedValue(group(POPULATION));
    const r = await request(app())
      .get(`/api/octa/list/lost?${q}&view=summary`)
      .expect(200);
    expect(r.body.summary.total).toBe(3);
    expect(r.body.rows).toEqual([]);
    expect(r.body.options.doctor).toEqual(["Dr A", "Dr B"]);
    expect(JSON.stringify(r.body)).not.toMatch(/uhid\W+\d/);
  });
  it("keeps the drill route's refusals: unit scope, doctor binding, unknown keys", async () => {
    await request(app())
      .get("/api/octa/list/lost?unit=raipur&listDepartment=X")
      .expect(403);
    await request(app()).get(`/api/octa/list/lost?${q}&nonsense=1`).expect(400);
    await request(app())
      .get(`/api/octa/list/lost?${q}&leadAge=bad`)
      .expect(400);
    await request(app())
      .get(`/api/octa/list/lost?${q}&leadAge=0-7&leadAge=8-14`)
      .expect(400);
    expect(fixture.source).not.toHaveBeenCalled();
    fixture.profile.role = "doctor";
    fixture.profile.doctorName = "Dr A";
    fixture.profile.pages = ["doctor"];
    await request(app())
      .get(`/api/octa/list/lost?${q}&payorName=CGHS`)
      .expect(200);
    const [, values] = fixture.source.mock.calls[0]!;
    expect(values).toContain("Dr A");
    await request(app())
      .get(`/api/octa/list/lost?${q}&doctor=Dr+B`)
      .expect(403);
    fixture.profile.pages = ["pipeline", "conversion", "reports"];
  });
});

describe("ticks on a download", () => {
  beforeEach(() => {
    fixture.source.mockReset().mockResolvedValue([]);
    fixture.audit.mockReset().mockResolvedValue(undefined);
    fixture.profile.role = "unit-head";
    fixture.profile.patientDetail = true;
    fixture.profile.pages = ["pipeline", "conversion", "reports"];
    delete fixture.profile.doctorName;
  });
  const send = (body: object) =>
    request(app())
      .post("/api/octa/actions/export")
      .send({
        format: "xlsx",
        kind: "lost",
        unitKey: "hitech",
        from: "2026-10-01",
        to: "2026-10-31",
        ...body,
      });

  it("narrows the read by the ticked UHIDs and audits a count, never the UHIDs", async () => {
    fixture.source.mockResolvedValue([
      { unit: "hitech", uhid: "SYN-100", name: "S" },
    ]);
    const r = await send({ uhids: ["SYN-100", "SYN-200"] }).expect(200);
    expect(r.headers["x-export-row-count"]).toBe("1");
    const [sql, values] = fixture.source.mock.calls[0]!;
    expect(sql).toContain("TRIM(c.uhid::varchar) IN ($");
    expect(values).toEqual(expect.arrayContaining(["SYN-100", "SYN-200"]));
    const audits = JSON.stringify(fixture.audit.mock.calls);
    expect(audits).toContain('"selectedCount":2');
    expect(audits).not.toContain("SYN-");
  });
  it("leaves out rows unticked after Select All", async () => {
    await send({ exceptUhids: ["SYN-1"] }).expect(200);
    const [sql, values] = fixture.source.mock.calls[0]!;
    expect(sql).toContain("NOT IN ($");
    expect(values).toContain("SYN-1");
    const audits = JSON.stringify(fixture.audit.mock.calls);
    expect(audits).toContain('"untickedCount":1');
    expect(audits).not.toContain("SYN-1");
  });
  it("holds a list of 10,000 ticks", async () => {
    const uhids = Array.from({ length: 10000 }, (_, i) => "UH" + i);
    await send({ uhids }).expect(200);
    await send({ uhids: [...uhids, "one-more"] }).expect(400);
  });
  it.each([
    ["a report", { kind: "mom", uhids: ["1"] }],
    ["masked rows", { patientDetail: false, uhids: ["1"] }],
    ["a csv", { format: "csv", uhids: ["1"] }],
    ["a custom report", { kind: "custom", uhids: ["1"] }],
    ["an empty tick list", { uhids: [] }],
  ])("refuses ticks on %s", async (_name, body) => {
    await send(body).expect(400);
    expect(fixture.source).not.toHaveBeenCalled();
  });
  it("keeps doctors out of every file", async () => {
    fixture.profile.role = "doctor";
    fixture.profile.doctorName = "Dr A";
    const r = await send({ uhids: ["1"] }).expect(403);
    expect(r.body.error).toBe("export_scope_denied");
    expect(fixture.source).not.toHaveBeenCalled();
  });
  it("carries each new filter into the file and its header", async () => {
    fixture.source.mockResolvedValue([{ unit: "hitech" }]);
    await send({
      payorName: "CGHS",
      admissionType: "Medical",
      leadAge: "8-14",
      listDepartment: "Cardiology",
    }).expect(200);
    const [, values] = fixture.source.mock.calls[0]!;
    expect(values).toEqual(
      expect.arrayContaining(["CGHS", "Medical", "Cardiology", 8, 14]),
    );
  });
});

describe("Recon lists (owner decision 2026-11-17)", () => {
  const read = async (kind: string, filter: DrillFilter = base) => {
    const source = vi.fn<Source>(async () => []);
    const result = await createDrillLoader(source)(filter, kind, 1, 10, true);
    const [sql, values] = source.mock.calls[0]! as unknown as [
      string,
      unknown[],
    ];
    // Every placeholder is bound, the per-request dates included.
    const binds = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.max(...binds)).toBe(values.length);
    return { result, sql, values };
  };
  it("billed, not captured: OPD bills with no capture of the patient within a day", async () => {
    const { result, sql, values } = await read("billedNotCap");
    expect(result.status).toBe("available");
    expect(sql).toContain("FROM care.opvisit WHERE date BETWEEN");
    // Matched by unit, patient and day (a day either side) as a plain join, one unit's rows only.
    expect(sql).toContain(
      "cap.loc=LOWER(o.location) AND cap.uhid=o.uhid AND cap.d=o.date",
    );
    expect(sql).toContain("WHERE cap.uhid IS NULL");
    expect(sql).not.toContain("NOT EXISTS");
    expect(sql).toContain("LOWER(TRIM(unitname)) IN (LOWER('HITECH CITY'))");
    expect(values).toEqual(
      expect.arrayContaining(["2026-10-01", "2026-10-31"]),
    );
  });
  it("captured, not billed: captures with no OPD bill within a day, mapped doctors only", async () => {
    const { result, sql } = await read("capNotBilled");
    expect(result.status).toBe("available");
    expect(sql).toContain("AND b.uhid IS NULL");
    expect(sql).toContain("b.d=c0.cons_date::date");
    expect(sql).toContain("AND department_bi IS NOT NULL)");
    expect(sql).not.toContain("EXISTS (");
  });
  it("admission recon: HIS admissions against converted advised leads, both ways", async () => {
    const { result, sql } = await read("recon");
    expect(result.status).toBe("available");
    expect(sql).toContain("FROM care.admission_report");
    expect(sql).toContain("WHERE a.conv=0");
    expect(sql).toContain("l.d BETWEEN a.admissiondate-45 AND a.admissiondate");
    expect(sql).toContain("'Converted in CRM, no HIS admission'");
    expect(sql).toContain("'ER-route admission'");
    // ER by its ER number, not by the admission source (owner 2026-12-05, as Power BI).
    expect(sql).toContain(
      "WHEN NULLIF(TRIM(c.ernumber::varchar),'') IS NOT NULL THEN 'ER-route admission'",
    );
    expect(sql).not.toContain("admission_from))='EMERGENCY'");
    expect(sql).toContain("UNION ALL");
    // Every admission, whoever the doctor: the doctor page filter is not applied.
    expect(sql).not.toContain("ld.k IS NOT NULL");
  });
  it("shows a list's own fields though Redshift lower-cases their names", async () => {
    const source = vi.fn<Source>(async () => [
      {
        unit: "hitech",
        reconcileremarks: "ER-route admission",
        admissionsource: "EMERGENCY",
      },
    ]);
    const r = await createDrillLoader(source)(base, "recon", 1, 10, true);
    expect(r.rows[0]).toMatchObject({
      reconcileRemarks: "ER-route admission",
      admissionSource: "EMERGENCY",
    });
  });
  it("K06: prices captured-not-billed by the doctor's consultation fee, in rupees", async () => {
    const source = vi.fn<Source>(async () => [
      { in_list: 1, n: 3, priced: 0, aged14: 0, amount_sum: 1500, amount_n: 2 },
      { in_list: 0, n: 5, priced: 0, aged14: 0, amount_sum: 9999, amount_n: 5 },
    ]);
    const r = await createListSummaryLoader(source)(base, "capNotBilled", true);
    const [sql] = source.mock.calls[0]! as unknown as [string];
    expect(sql).toContain("consult_fee");
    expect(sql).toContain("MAX(CASE WHEN fee>0 THEN fee END)");
    expect(r.summary).toMatchObject({
      total: 3,
      amount: 1500,
      amountUnpriced: 1,
    });
  });
  it("narrows admission recon by payor like any other list", async () => {
    const { result } = await read("recon", { ...base, payor: "CTI" });
    expect(result.status).toBe("available");
  });
});

describe("lists waiting on a source mapping", () => {
  const mapping: ListSource = {
    relation: "care.synthetic_calls c",
    population: "c.advised=1",
    extra: { callStatus: "c.call_status" },
    status: "c.call_status",
  };
  it("stay unavailable, read nothing, until their entry is set", async () => {
    // The three SLM lists got their entries from the SLM PBIP on 2026-11-09, the Recon lists on
    // 2026-11-17, OPP its own on 2026-11-19 (the captured row's opp flags). Billed visits have none.
    expect(LIST_SOURCES.billed ?? null).toBeNull();
    expect(LIST_SOURCES.opp?.population).toBe('c."opp"=1');
    for (const kind of ["recon", "billedNotCap", "capNotBilled"])
      expect(LIST_SOURCES[kind]?.relation).toBeTypeOf("function");
    for (const kind of ["neverCalled", "calls", "converted"])
      expect(LIST_SOURCES[kind]?.relation).toContain("care.call_center_data");
    const source = vi.fn<Source>(async () => []);
    for (const kind of ["billed"]) {
      expect(
        (await createDrillLoader(source)(base, kind, 1, 10, true)).status,
      ).toBe("unavailable");
      expect((await createExportLoader(source)(base, kind, true)).status).toBe(
        "unavailable",
      );
      expect(
        (await createListSummaryLoader(source)(base, kind, true)).status,
      ).toBe("unavailable");
    }
    expect(source).not.toHaveBeenCalled();
  });
  it("need nothing but that entry: rows, columns, tiles, filter and file all work", async () => {
    const source = vi.fn<Source>(async (sql) =>
      sql.includes("in_list")
        ? [
            {
              in_list: 1,
              facet_status: "Never Attempted",
              facet_unit: "hitech",
              n: 3,
              priced: 0,
              aged14: 1,
            },
          ]
        : [
            {
              unit: "hitech",
              uhid: "SYN-1",
              callStatus: "Never Attempted",
              unit_key: "hitech",
            },
          ],
    );
    const sources = { ...LIST_SOURCES, calls: mapping };
    const rows = await createDrillLoader(source, sources)(
      { ...base, listStatus: "Never Attempted" },
      "calls",
      1,
      10,
      true,
    );
    expect(rows.status).toBe("available");
    expect(rows.columns!.map((c) => c.key)).toContain("callStatus");
    expect(rows.rows[0]).toMatchObject({
      callStatus: "Never Attempted",
      unitKey: "hitech",
    });
    const [sql, values] = source.mock.calls[0]!;
    expect(sql).toContain("FROM care.synthetic_calls c");
    expect(sql).toContain("c.advised=1");
    expect(sql).toContain('c.call_status AS "callStatus"');
    expect(values).toContain("Never Attempted");
    const tiles = await createListSummaryLoader(source, sources)(
      base,
      "calls",
      true,
    );
    expect(tiles.summary).toMatchObject({
      total: 3,
      byStatus: { "Never Attempted": 3 },
    });
    expect(tiles.options!.status).toEqual(["Never Attempted"]);
    const file = await createExportLoader(source, sources)(base, "calls", true);
    expect(file.extraFields).toEqual(LIST_EXTRA_COLUMNS.calls);
  });
});

describe("every email link goes to the site people open", () => {
  const site = "https://site.example.test/uat/";
  const rest = "https://abc1234567.execute-api.ap-south-1.amazonaws.com";
  it("prefers the configured address, on any entry", () => {
    expect(resolveAppUrl({ OCTA_APP_URL: site, ALLOWED_ORIGIN: rest })).toBe(
      site,
    );
    expect(resolveAppUrl({ OCTA_APP_URL: site })).toBe(site);
  });
  it("never links to the execute-api host the REST entry forces", () => {
    expect(resolveAppUrl({ ALLOWED_ORIGIN: rest })).toBe("");
  });
  it("keeps the scheduled entry's site address", () => {
    expect(resolveAppUrl({ ALLOWED_ORIGIN: site })).toBe(site);
  });
  it("says so in words when no address is configured, rather than a dead link", () => {
    const before = deps.appUrl;
    deps.appUrl = "";
    expect(emailLink()).not.toMatch(/https?:/);
    deps.appUrl = site;
    expect(emailLink()).toBe(site);
    deps.appUrl = before;
  });
});
