import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  pipelineFocusListSql,
  pipelineFocusPatch,
  pipelineFocusSql,
  PIPELINE_HIGH_VALUE,
} from "../src/octa/data/sections.js";
import {
  parsePipelineFocus,
  pipelineFocusSchema,
  type DrillFilter,
} from "../src/octa/data/drill-filter.js";
import { loadDrill, loadExport } from "../src/octa/data/drill.js";
import { DATASETS, exportMeta } from "../src/octa/platform/datasets.js";
import {
  createMetricsLoader,
  type DataFilter,
} from "../src/octa/data/engine.js";
import { buildPagePayload } from "../src/octa/data/projection.js";
import { metricFixture, statementGrid } from "./fixtures/metric-sqlite.js";

/**
 * The Pipeline page (owner-approved mockup, 2026-12-02), run as emitted over a synthetic care schema:
 * which leads are in the period's pipeline and which only in today's, who has never been called, the
 * cumulative CTI › surgical › CONGO › ₹1.5 L+ flags and the days-in-pipeline bands.
 */
// After the 1 Dec 2026 cut-over, so every open lead counts whoever the doctor (cohort.pipelineLead);
// octa-pipeline-every-lead.test.ts pins the rule before it.
const TODAY = "2027-01-15";
const day = (age: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - age * 86400000)
    .toISOString()
    .slice(0, 10);
const filter: DataFilter = {
  from: day(31),
  to: TODAY,
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
type Lead = {
  uhid: string;
  doctor: string;
  age: number;
  type?: string;
  payor?: string | null;
  converted?: number;
  slm?: string;
  challenge?: string;
  note?: string;
};
// uhid, doctor, age, case mix, payor; calls below.
const LEADS: Lead[] = [
  {
    uhid: "U1",
    doctor: "Dr Heart",
    age: 0,
    type: "Surgery",
    payor: "Cash Patient",
    slm: "Asha",
    challenge: "Cost",
    note: "asked for package",
  },
  {
    uhid: "U2",
    doctor: "Dr Heart",
    age: 1,
    type: "MM",
    payor: "Cash Patient",
    slm: "Asha",
  },
  {
    uhid: "U3",
    doctor: "Dr Chest",
    age: 7,
    type: "Surgery",
    payor: null,
    slm: "Bala",
    challenge: "Cost",
  },
  {
    uhid: "U4",
    doctor: "Dr Chest",
    age: 8,
    type: "Surgery",
    payor: "TPA Credit",
    slm: "Bala",
  },
  {
    uhid: "U5",
    doctor: "Dr Bone",
    age: 14,
    type: "DC",
    payor: "Insurance",
    slm: "Asha",
    challenge: "Not Marked",
  },
  {
    uhid: "U6",
    doctor: "Dr Heart",
    age: 15,
    type: "Surgery",
    payor: "Cash Patient",
    slm: "Asha",
  },
  {
    uhid: "U7",
    doctor: "Dr Heart",
    age: 30,
    type: "Surgery",
    payor: "Corporate Credit",
    slm: "Chitra",
    challenge: "Cost",
  },
  {
    uhid: "U8",
    doctor: "Dr Heart",
    age: 31,
    type: "Surgery",
    payor: "Cash Patient",
    slm: "Chitra",
  },
  // Advised before the period: today's pipeline only.
  {
    uhid: "U9",
    doctor: "Dr Heart",
    age: 40,
    type: "Surgery",
    payor: "Cash Patient",
    slm: "Asha",
  },
  // Not open: converted and aged out.
  { uhid: "U10", doctor: "Dr Heart", age: 5, converted: 1 },
  { uhid: "U11", doctor: "Dr Heart", age: 95 },
  { uhid: "U12", doctor: "Dr Chest", age: 3, type: "MM", payor: null, slm: "" },
  // Open, though its doctor is in a non-admitting department: every open lead counts (2026-12-02).
  {
    uhid: "U13",
    doctor: "Dr Skin",
    age: 2,
    type: "Surgery",
    payor: "Cash Patient",
    slm: "Asha",
  },
];
// Dispositions on the lead's UHID, doctor and consult date. U12's blank one is no attempt.
const CALLS: [string, string, number, string | null, string][] = [
  ["U1", "Dr Heart", 0, "DNP", `${TODAY} 10:00:00`],
  ["U3", "Dr Chest", 7, "Call Completed", "2026-11-26 09:15:00"],
  ["U3", "Dr Chest", 7, "DNP", "2026-11-27 18:40:00"],
  ["U5", "Dr Bone", 14, "Wrong Number", "2026-11-20 12:00:00"],
  ["U7", "Dr Heart", 30, "Rescheduled Call", "2026-11-05 11:00:00"],
  ["U12", "Dr Chest", 3, null, "2026-11-30 10:00:00"],
  // Another lead's call (other consult date) never makes U2 worked.
  ["U2", "Dr Heart", 9, "Call Completed", "2026-11-23 10:00:00"],
];
function fixture() {
  const f = metricFixture(TODAY);
  f.db.function("left", (v: unknown, n: unknown) =>
    v === null ? null : String(v).slice(0, Number(n)),
  );
  f.db.exec(
    "CREATE TABLE care.call_center_data(uhid,doctor,date,disposition,activity_date)",
  );
  // unit, op_doc, octa_doc, bi_doc, department_bi
  f.insert("doc", [
    ["HITECH", "Dr Heart", "Dr Heart", "Cardiology", "Dr Heart"],
    ["HITECH", "Dr Chest", "Dr Chest", "Pulmonology", "Dr Chest"],
    ["HITECH", "Dr Bone", "Dr Bone", "Orthopaedics", "Dr Bone"],
    ["HITECH", "Dr Skin", "Dr Skin", "Dermatology", "Dr Skin"],
  ]);
  // Cardiology at the ₹1.5 L line and above; orthopaedics has no ARPD.
  f.insert("arpd", [
    ["Hi-Tech", "Cardiology", PIPELINE_HIGH_VALUE],
    ["Hi-Tech", "Pulmonology", 50000],
  ]);
  const put = f.db.prepare(
    `INSERT INTO care.opd_captured_ultimate(location,rank_in_concat,"captured by",doctor,admissiontype,cons_date,uhid,admission,"admission converted","admission lost",assigned,department,admission_payor,name,challenge,note) VALUES ('hitech',1,'normal',?,?,?,?,1,?,0,?,'X',?,?,?,?)`,
  );
  for (const l of LEADS)
    put.run(
      l.doctor,
      l.type ?? "MM",
      day(l.age),
      l.uhid,
      l.converted ?? 0,
      l.slm ?? "Asha",
      l.payor ?? null,
      "Patient " + l.uhid,
      l.challenge ?? null,
      l.note ?? null,
    );
  const call = f.db.prepare(
    "INSERT INTO care.call_center_data VALUES (?,?,?,?,?)",
  );
  for (const [uhid, doctor, age, disposition, at] of CALLS)
    call.run(uhid, doctor, day(age), disposition, at);
  return f;
}
const read = async () => {
  const f = fixture();
  const { sql, values } = pipelineFocusSql(filter);
  return pipelineFocusPatch(await f.source(sql, values));
};
type FocusRow = [
  string,
  number,
  number,
  number,
  number,
  string,
  string,
  string,
  number,
  number | null,
  number,
  number,
];
const total = (rows: FocusRow[], keep: (r: FocusRow) => boolean = () => true) =>
  rows.filter(keep).reduce((n, r) => n + r[8], 0);

describe("the Pipeline page's grouped read", () => {
  it("counts the period's open leads, and every open lead as today's pipeline", async () => {
    const p = await read();
    const rows = p.rows as FocusRow[];
    // U1–U8, U12 and U13: advised in the dates, open today, whoever the doctor.
    expect(total(rows)).toBe(10);
    // Plus U9, advised before the dates. Converted and aged-out leads are in neither.
    expect(p.overall.leads).toBe(11);
    // ₹ L, priced leads only: U5 (orthopaedics) and U13 (dermatology) have no ARPD.
    expect(p.overall.valueL).toBeCloseTo(6 * 1.5 + 3 * 0.5, 6);
    expect(p.overall.unpriced).toBe(2);
    expect(p.highValueL).toBe(1.5);
  });
  it("splits never worked from under work on any attempted or completed call", async () => {
    const rows = (await read()).rows as FocusRow[];
    // U2's call is on another consult date; U12's has no disposition.
    expect(total(rows, (r) => r[0] === "never")).toBe(6);
    expect(total(rows, (r) => r[0] === "under")).toBe(4);
    const under = rows.filter((r) => r[0] === "under");
    expect(new Set(under.map((r) => r[7]))).toEqual(
      new Set(["Asha", "Bala", "Chitra"]),
    );
  });
  it("tags CTI, surgical, CONGO and ₹1.5 L+ so each step narrows the one before", async () => {
    const rows = (await read()).rows as FocusRow[];
    const steps = (track: string) => {
      const out = [rows.filter((r) => r[0] === track)];
      [1, 2, 3, 4].forEach((i) =>
        out.push(out.at(-1)!.filter((r) => r[i] === 1)),
      );
      return out.map((s) => total(s));
    };
    // Under work: U1 U3 U5 U7 › CTI drops U3 (no payor) › all surgical (DC counts) › CONGO
    // (cardiology, orthopaedics) › ₹1.5 L+ drops U5 (no ARPD).
    expect(steps("under")).toEqual([4, 3, 3, 3, 2]);
    // Never worked: U2 U4 U6 U8 U12 U13 › CTI drops U12 › surgical drops U2 › CONGO drops U4, U13.
    expect(steps("never").slice(0, 4)).toEqual([6, 5, 4, 2]);
  });
  it("bands days in the pipeline at under 1, 1–7, 8–14, 15–30 and over 30", async () => {
    const rows = (await read()).rows as FocusRow[];
    const band = (b: string) => total(rows, (r) => r[5] === b);
    expect({
      "0": band("0"),
      "1-7": band("1-7"),
      "8-14": band("8-14"),
      "15-30": band("15-30"),
      "30+": band("30+"),
    }).toEqual({ "0": 1, "1-7": 4, "8-14": 2, "15-30": 2, "30+": 1 });
    // Days summed for the average age; the source's two Not marked spellings are one challenge.
    expect(total(rows, (r) => r[6] === "Not marked")).toBe(1);
    expect(rows.reduce((n, r) => n + r[11], 0)).toBe(
      0 + 1 + 7 + 8 + 14 + 15 + 30 + 31 + 3 + 2,
    );
  });
  it("binds the dates and reads only the calls and visits an open lead can match", () => {
    const { sql, values } = pipelineFocusSql(filter);
    expect(values).toEqual(expect.arrayContaining([filter.from, filter.to]));
    // Every open lead from 1 Dec 2026; the Pipeline page doctor rule only before it (2026-12-03).
    expect(sql).toContain(
      "(l.cons_date::date >= '2026-12-01' OR COALESCE(ld.pipeline_page,0)=1)",
    );
    expect(sql).toContain(
      "FROM care.call_center_data WHERE date::date>current_date-90",
    );
    expect(sql).toMatch(
      /END t FROM care\.opvisit o JOIN scope s .* WHERE o\.date::date>current_date-90/,
    );
    expect(sql).not.toMatch(/\bmatched\b/i);
    // Never a patient identifier in the grouped read.
    expect(sql.split("SELECT CASE WHEN")[1]).not.toMatch(/c\.(name|note)\b/);
  });
});

describe("the Pipeline page's patient list", () => {
  const list = async (
    focus: string,
    extra: { challenge?: string; slm?: string } = {},
    patientDetail = true,
  ) => {
    const f = fixture();
    const { sql, values } = pipelineFocusListSql(
      { ...filter, ...extra },
      parsePipelineFocus(focus),
      patientDetail,
      501,
    );
    return f.source(sql, values);
  };
  it("holds exactly the leads its row counts, highest value first", async () => {
    expect((await list("under.0.all")).map((r) => r.uhid)).toEqual([
      // ₹2 L first (older first among equals), then ₹0.5 L, then no ARPD.
      "U7",
      "U1",
      "U3",
      "U5",
    ]);
    expect((await list("under.4.all")).map((r) => r.uhid)).toEqual([
      "U7",
      "U1",
    ]);
    expect((await list("never.3.all")).map((r) => r.uhid)).toEqual([
      "U8",
      "U6",
    ]);
    expect((await list("never.0.1-7")).map((r) => r.uhid).sort()).toEqual([
      "U12",
      "U13",
      "U2",
    ]);
    expect(
      (await list("under.0.all", { challenge: "Cost", slm: "Asha" })).map(
        (r) => r.uhid,
      ),
    ).toEqual(["U1"]);
    // A never-worked lead has no challenge to narrow by.
    expect((await list("never.0.all", { challenge: "Cost" })).length).toBe(6);
    expect(
      (await list("never.0.all", { slm: "(unassigned)" })).map((r) => r.uhid),
    ).toEqual(["U12"]);
  });
  it("shows payor, days open, value, last attempt and the last comment", async () => {
    const [row] = await list("under.0.0");
    expect(row).toMatchObject({
      uhid: "U1",
      name: "Patient U1",
      department: "Cardiology",
      doctor: "Dr Heart",
      payor: "CTI",
      lead_age: 0,
      value_l: 1.5,
      last_attempt: `${TODAY} 10:00:00`,
      remarks: "asked for package",
    });
    const [u3] = await list("under.0.1-7");
    expect(u3).toMatchObject({ uhid: "U3", payor: "Non-CTI" });
    // The latest of its attempted and completed calls.
    expect(u3!.last_attempt).toBe("2026-11-27 18:40:00");
  });
  it("masks names, UHIDs and comments without patient detail", async () => {
    const rows = await list("under.0.all", {}, false);
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.uhid).toBeNull();
      expect(r.name).toBeNull();
      expect(r.remarks).toBeNull();
    }
  });
});

describe("the focus a list is asked for", () => {
  it.each(["never.0.all", "never.3.30+", "under.4.0", "under.2.15-30"])(
    "accepts %s",
    (focus) => expect(pipelineFocusSchema.safeParse(focus).success).toBe(true),
  );
  it.each(["never.4.all", "under.5.all", "under.1.31-60", "all.0.all", ""])(
    "refuses %s",
    (focus) => expect(pipelineFocusSchema.safeParse(focus).success).toBe(false),
  );
  it("is refused before any connection without a focus, past page 1 or with another list's filter", async () => {
    const base: DrillFilter = { ...filter, focus: "under.0.all" };
    await expect(
      loadDrill({ ...filter }, "pipelineFocus", 1, 500, true),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      loadDrill(base, "pipelineFocus", 2, 500, true),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      loadDrill({ ...base, ageSubset: "stale" }, "pipelineFocus", 1, 500, true),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      loadDrill(
        { ...base, focus: "never.4.all" },
        "pipelineFocus",
        1,
        500,
        true,
      ),
    ).rejects.toThrow();
  });
});

/** The page itself: the real renderer over the grouped read above, in a bare document. */
async function page() {
  const result = await createMetricsLoader(async (sql, params) =>
    statementGrid(sql, params).unitKeys.map((unit_key) => ({
      unit_key,
      pipeline: 10,
    })),
  )(filter);
  const payload = buildPagePayload(
    result,
    filter,
    {
      role: "unit-head",
      unitKeys: filter.unitKeys,
      admin: false,
      patientDetail: true,
      exportAndEmail: false,
      pages: ["pipeline"],
    },
    "MoM",
    TODAY,
  );
  (payload.db.pipeline as Record<string, unknown>).focus = await read();
  const nodes = new Map<string, { innerHTML: string }>();
  const element = () => ({
    innerHTML: "",
    getContext: () => ({}),
    classList: { add() {}, remove() {}, toggle() {} },
    style: {},
  });
  const document = {
    getElementById(id: string) {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id)!;
    },
    querySelector: () => element(),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const context = createContext({
    document,
    OCTA_PAYLOAD: payload,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
    console,
  });
  context.window = context;
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/octa-app.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  const run = (code: string) => {
    runInContext(`state.view="pipeline"; ${code}; renderPipeline()`, context);
    return nodes.get("view-pipeline")!.innerHTML.replace(/\s+/g, " ");
  };
  return { run, context };
}
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the Pipeline page", () => {
  it("shows the period's pipeline beside today's, and the never-worked share of it", async () => {
    const { run } = await page();
    const t = text(run(""));
    expect(t).toContain("Pipeline 10 ₹9.0 L");
    expect(t).toContain("Overall pipeline till date: 11 (₹10.5 L)");
    expect(t).toContain("Never worked 6 ₹5.5 L 60% of the pipeline");
    expect(t).toContain("Under work 4 ₹3.5 L at least one call attempted");
  });
  it("narrows each focus row by the one above it, and adds value for leads under work", async () => {
    const { run } = await page();
    let t = text(run("pfTrack('never')"));
    expect(t).toContain("Never worked 6 · ₹5.5 L Total in this bucket");
    expect(t).toContain("CTI 5 · ₹5.0 L");
    expect(t).toContain("CTI › Surgical 4 · ₹3.5 L");
    expect(t).toContain("CTI › Surgical › CONGO 2 · ₹3.0 L");
    expect(t).not.toContain("₹1.5 L+");
    expect(t).not.toContain("Why they're stuck");
    t = text(run("pfTrack('under')"));
    expect(t).toContain("CTI 3 · ₹3.0 L");
    expect(t).toContain("CTI › Surgical › CONGO 3 · ₹3.0 L");
    expect(t).toContain("CTI › Surgical › CONGO › ₹1.5 L+ 2 · ₹3.0 L");
    expect(t).toContain("Why they're stuck");
    // The SLMs and bands follow the chosen row.
    t = text(run("pfDepth(4)"));
    expect(t).toContain("Who holds them: 2 patients · top 3 SLMs hold 100%");
    expect(t).toContain("Under work › CTI › Surgical › CONGO › ₹1.5 L+");
  });
  it("filters the SLMs by days in the pipeline and by challenge", async () => {
    const { run } = await page();
    let t = text(run("pfTrack('under')"));
    // All ages carries the value; each band its share of the row.
    expect(t).toContain("All ages 4 ₹3.5 L");
    expect(t).toContain("Under 1 day 1 25%");
    expect(t).toContain("1–7 days 1 25%");
    expect(t).toContain("8–14 days 1 25%");
    expect(t).toContain("15–30 days 1 25%");
    expect(t).toContain("Over 30 days 0 0%");
    t = text(run("pfAge(4)"));
    expect(t).toContain("Who holds them: 1 patients");
    expect(t).toContain("1. Chitra 1");
    t = text(run("pfAge(0); pfChal(PF.chals.indexOf('Cost'))"));
    expect(t).toContain("Who holds them: 3 patients");
    expect(t).toContain("Under work › Cost");
  });
});

describe("the patient list's download", () => {
  it("is an audited Pipeline-page export, named by its focus and advice dates", () => {
    expect(DATASETS.pipelineFocus).toEqual({
      label: "Pipeline patient list",
      page: "pipeline",
      shape: "patient",
    });
    const meta = exportMeta({
      title: "Pipeline patient list",
      dataset: "pipelineFocus",
      filter: {
        ...filter,
        focus: "under.3.15-30",
        challenge: "Cost",
        slm: "Asha",
      },
      status: "available",
    });
    expect(meta).toContain(
      `Period: Advised ${filter.from} to ${filter.to}, still open on ${meta.at(-1)!.replace("Generated: ", "").replace(" IST", "")}`,
    );
    const filters = meta.find((l) => l.startsWith("Filters: "))!;
    expect(filters).toContain(
      "Focus=Under work > CTI > Surgical > CONGO, 15-30 days",
    );
    expect(filters).toContain("Challenge=Cost");
    expect(filters).toContain("SLM=Asha");
  });
  it("reads nothing without a valid focus, or with a filter the list can't honor", async () => {
    await expect(
      loadExport({ ...filter }, "pipelineFocus", true),
    ).rejects.toThrow("Invalid drill request");
    await expect(
      loadExport(
        { ...filter, focus: "under.0.all", uhids: ["U1"] },
        "pipelineFocus",
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
  });
});
