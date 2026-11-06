import { withRedshift } from "../../redshift-source.js";
import { UNIT_BY_KEY, UNITS } from "../units.js";
import { capturedImport } from "./cohort.js";
import type { AggregateSource, DataFilter } from "./engine.js";

/**
 * Page tables the engine has no aggregate for. Each statement groups every
 * selected unit in one query, so an All-units page costs a handful of statements
 * rather than a handful per unit. Pages load these on demand; a failed statement
 * leaves only its own tables unavailable.
 *
 * Definitions follow the Hitech PBIP (table:line in opd_captured.tmdl unless noted):
 * - Coordinator: "captured by", null -> EMR, 'dr' -> 'sadhwini', Text.Proper (:1106-1110)
 * - EMR share: captured rows whose "captured by" is null (:1106)
 * - Estimate given: estimate is not blank ('Estimate Status', :767)
 * - Department and doctor labels: doc physical bi_doc and department_bi (doc.tmdl:127-130)
 * Not implemented, no validated source: recon episodes, SLM call coverage and
 * organic/inorganic conversions, OPP, LINAC. Those stay in meta.unavailable.
 */
export const SECTION_PAGES = [
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
] as const;
export type SectionPage = (typeof SECTION_PAGES)[number];
export type SectionResult = {
  schemaVersion: "v21.1";
  section: SectionPage;
  status: "available" | "partial" | "source_unavailable";
  patch: Record<string, unknown>;
  /** Tables that loaded, to clear from meta.unavailable. */
  available: string[];
  /** Tables that did not load, with the reason shown to the user. */
  unavailable: Record<string, string>;
};

type Row = Record<string, unknown>;
const num = (row: Row, key: string): number | null => {
  const v = row[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = (row: Row, key: string) => String(row[key] ?? "(blank)");
const pct = (n: number | null, d: number | null) =>
  n === null || d === null || d === 0 ? null : (n / d) * 100;
const sum = (rows: Row[], key: string): number | null =>
  rows.length && rows.every((r) => num(r, key) !== null)
    ? rows.reduce((n, r) => n + num(r, key)!, 0)
    : null;

const FAILED = "Source not available";
const BAD_LOST =
  "'Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised'";
const lostLead = (p = "") =>
  `${p}admission=1 AND ${p}"admission converted"=0 AND ${p}"admission lost"=1 AND COALESCE(${p}lead_lost_reason,'') NOT IN (${BAD_LOST})`;
const OPEN = `admission=1 AND "admission converted"=0 AND "admission lost"=0 AND cons_date::date > current_date-90 AND cons_date::date <= current_date`;

/** COPC conversion rolls into Banjara, so neither half is a complete cohort alone. */
export function conversionGap(filter: DataFilter): string | null {
  for (const key of filter.unitKeys) {
    const parent = UNIT_BY_KEY.get(key)?.conversionInto;
    if (parent && !filter.unitKeys.includes(parent))
      return "Conversion metrics rolled into Banjara; OPD volume remains separate";
    const child = UNITS.find((u) => u.conversionInto === key);
    if (child && !filter.unitKeys.includes(child.key))
      return "Banjara conversion requires COPC in the authorized selection";
  }
  return null;
}

function scopeCtes(filter: DataFilter, values: unknown[]) {
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const scope = filter.unitKeys
    .map((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      return `SELECT ${bind(unit.opvisit)}::varchar op,${bind(unit.captured)}::varchar loc,${bind(unit.doc)}::varchar doc_unit,${bind(unit.arpd)}::varchar arpd_unit`;
    })
    .join(" UNION ALL ");
  const mix = bind(filter.casemix);
  const leads = `SELECT s.op,s.doc_unit,s.arpd_unit,c.* FROM care.opd_captured_ultimate c JOIN scope s ON LOWER(TRIM(c.location))=LOWER(s.loc) WHERE ${capturedImport("c.")} AND (${mix}::varchar='All' OR (${mix}='Medical' AND c.admissiontype='MM') OR (${mix}='Surgical' AND c.admissiontype IN ('Surgery','DC')))`;
  // A doctor without one single mapped value goes to the unmapped row, keeping totals additive.
  const single = (column: string, alias: string) =>
    `CASE WHEN COUNT(${column})=COUNT(*) AND COUNT(DISTINCT LOWER(${column}))=1 THEN MIN(INITCAP(${column})) END ${alias}`;
  const mapping = (key: string) =>
    `SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(${key}),' +',' ')) k,${single("bi_doc", "department")},${single("department_bi", "doctor")} FROM care.doc GROUP BY 1,2`;
  return {
    bind,
    ctes: `WITH scope AS (${scope}),
 lead_map AS (${mapping("octa_doc")}),
 visit_map AS (${mapping("op_doc")}),
 leads AS (${leads})`,
  };
}
const DEPARTMENT = "COALESCE(m.department,'(unmapped)')";
const DOCTOR = "COALESCE(m.doctor,'(unmapped)')";
const LEAD_JOIN =
  "LEFT JOIN lead_map m ON m.doc_unit=LOWER(TRIM(l.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(l.doctor),' +',' '))";
const VISIT_JOIN =
  "LEFT JOIN visit_map m ON m.doc_unit=LOWER(TRIM(s.doc_unit)) AND m.k=LOWER(REGEXP_REPLACE(TRIM(o.doctorname),' +',' '))";

function matrixSql(filter: DataFilter, from: string, to: string) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(from),
    t = bind(to);
  return {
    values,
    sql: `${ctes},
 b AS (SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(o.registrationno) billed FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=LOWER(s.op) ${VISIT_JOIN} WHERE o.date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2),
 c AS (SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(l.uhid) captured,SUM(CASE WHEN l."captured by" IS NULL THEN 1 ELSE 0 END) emr,COALESCE(SUM(l.admission),0) advised,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted,SUM(CASE WHEN ${lostLead("l.")} THEN 1 ELSE 0 END) lost FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2)
 SELECT COALESCE(b.department,c.department) department,COALESCE(b.doctor,c.doctor) doctor,COALESCE(b.billed,0) billed,COALESCE(c.captured,0) captured,COALESCE(c.emr,0) emr,COALESCE(c.advised,0) advised,COALESCE(c.admitted,0) admitted,COALESCE(c.lost,0) lost FROM b FULL OUTER JOIN c ON b.department=c.department AND b.doctor=c.doctor ORDER BY 1,2`,
  };
}

// Snapshot: no report dates anywhere (D-47), same cohort as the engine's p.
function pipelineSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { ctes } = scopeCtes(filter, values);
  return {
    values,
    sql: `${ctes},
 p AS (SELECT * FROM leads WHERE ${OPEN}),
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY 1,2),
 ar AS (SELECT LOWER(TRIM(unit)) arpd_unit,LOWER(TRIM(odep)) dept,MAX(arpd::float) price FROM care.arpd GROUP BY 1,2)
 SELECT COALESCE(NULLIF(TRIM(l.assigned),''),'(unassigned)') slm,${DEPARTMENT} department,${DOCTOR} doctor,COUNT(*) leads,SUM(ar.price)/1e5 value_l,AVG((current_date-l.cons_date::date)::float) avg_age,COUNT(l.estimate) estimate_yes,SUM(CASE WHEN current_date-l.cons_date::date>=14 THEN 1 ELSE 0 END) stale,SUM(CASE WHEN current_date-l.cons_date::date>=14 THEN ar.price END)/1e5 stale_value_l,AVG(CASE WHEN current_date-l.cons_date::date>=14 THEN (current_date-l.cons_date::date)::float END) stale_avg_age FROM p l ${LEAD_JOIN} LEFT JOIN price_doc d ON d.doc_unit=LOWER(TRIM(l.doc_unit)) AND d.k=LOWER(l.doctor) LEFT JOIN ar ON ar.arpd_unit=LOWER(TRIM(l.arpd_unit)) AND ar.dept=d.dept GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

function challengeSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { ctes } = scopeCtes(filter, values);
  return {
    values,
    sql: `${ctes} SELECT COALESCE(NULLIF(TRIM(challenge),''),'(blank)') challenge,COUNT(*) leads FROM leads WHERE ${OPEN} GROUP BY 1 ORDER BY 2 DESC,1`,
  };
}

function coordinatorSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT INITCAP(REPLACE(COALESCE(l."captured by",'EMR'),'dr','sadhwini')) coordinator,${DEPARTMENT} department,${DOCTOR} doctor,COUNT(l.uhid) captured FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2,3 ORDER BY 1,2,3`,
  };
}

function slmSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  const name = "COALESCE(NULLIF(TRIM(assigned),''),'(unassigned)')";
  return {
    values,
    sql: `${ctes},
 w AS (SELECT ${name} slm,COUNT(uhid) captured,COALESCE(SUM(admission),0) advised,COALESCE(SUM(CASE WHEN admission=1 THEN "admission converted" ELSE 0 END),0) won,SUM(CASE WHEN ${lostLead()} THEN 1 ELSE 0 END) lost FROM leads WHERE cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1),
 p AS (SELECT ${name} slm,COUNT(*) pipeline FROM leads WHERE ${OPEN} GROUP BY 1)
 SELECT COALESCE(w.slm,p.slm) slm,COALESCE(w.captured,0) captured,COALESCE(w.advised,0) advised,COALESCE(w.won,0) won,COALESCE(w.lost,0) lost,COALESCE(p.pipeline,0) pipeline FROM w FULL OUTER JOIN p ON w.slm=p.slm ORDER BY 1`,
  };
}

// Advice flags only: PS item 5 keeps billing-window conversion in the engine,
// so per-doctor conversion here is left null rather than read from CRM flags.
const SERVICE_FLAGS = [
  ["ct", "ctscan"],
  ["mri", "mri"],
  ["pet", "petct"],
  ["pharm", "pharmacy"],
  ["lab", "lab"],
] as const;
function serviceSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT ${DEPARTMENT} department,${DOCTOR} doctor,COUNT(l.uhid) captured,COALESCE(SUM(l.admission),0) opip,COALESCE(SUM(CASE WHEN l.admission=1 THEN l."admission converted" ELSE 0 END),0) admitted,${SERVICE_FLAGS.map(([id, flag]) => `COALESCE(SUM(l."${flag}"),0) ${id}`).join(",")} FROM leads l ${LEAD_JOIN} WHERE l.cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1,2 ORDER BY 1,2`,
  };
}
function procedureSql(filter: DataFilter) {
  const values: unknown[] = [];
  const { bind, ctes } = scopeCtes(filter, values);
  const f = bind(filter.from),
    t = bind(filter.to);
  return {
    values,
    sql: `${ctes} SELECT TRIM(servicename) service,COUNT(*) leads FROM leads WHERE admission=1 AND NULLIF(TRIM(servicename),'') IS NOT NULL AND cons_date::date BETWEEN ${f}::date AND ${t}::date GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 5`,
  };
}

/** Previous month, same day-of-month, clamped; the Flash report's LMTD window. */
function previousMonth(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, end.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

const by = (rows: Row[], key: string) => {
  const groups = new Map<string, Row[]>();
  for (const row of rows)
    groups.set(text(row, key), [...(groups.get(text(row, key)) ?? []), row]);
  return groups;
};
const doctorKey = (row: Row) =>
  `${text(row, "department")}|${text(row, "doctor")}`;

/** maskOpdVolume: the selection holds COPC for conversion only; no OPD count may show. */
export type SectionOptions = { maskOpdVolume?: boolean };
export function createSectionLoader(source: AggregateSource) {
  return async (
    section: SectionPage,
    filter: DataFilter,
    { maskOpdVolume = false }: SectionOptions = {},
  ): Promise<SectionResult> => {
    const available: string[] = [];
    const unavailable: Record<string, string> = {};
    const finish = (patch: Record<string, unknown>): SectionResult => ({
      schemaVersion: "v21.1",
      section,
      status: !Object.keys(unavailable).length
        ? "available"
        : available.length
          ? "partial"
          : "source_unavailable",
      patch,
      available,
      unavailable,
    });
    const blocked = (keys: string[], reason: string) => {
      for (const key of keys) unavailable[key] = reason;
      return finish({});
    };
    const tables: Record<SectionPage, string[]> = {
      compliance: ["complianceDepartments", "coordinators", "emrOctaSplit"],
      conversion: ["departmentTables"],
      advised: ["advisedDetail", "advisedProcedures"],
      pipeline: [
        "pipelineAssignments",
        "pipelineEstimates",
        "pipelineChallenges",
      ],
      slm: ["slmReport"],
      reports: ["reportsFlash"],
    };
    if (filter.payor !== "All")
      return blocked(
        tables[section],
        "CTI/Non-CTI payor source-column mapping is not validated",
      );
    if (section !== "compliance") {
      const gap = conversionGap(filter);
      if (gap) return blocked(tables[section], gap);
    }
    // One failed statement only blanks the tables it feeds.
    const read = async ({
      sql,
      values,
    }: {
      sql: string;
      values: unknown[];
    }) => {
      try {
        return await source(sql, values);
      } catch {
        return null;
      }
    };
    const lostOpBase = filter.casemix !== "All";
    if (section === "compliance") {
      const matrix = await read(matrixSql(filter, filter.from, filter.to));
      const coordinators = await read(coordinatorSql(filter));
      const compliance: Record<string, unknown> = {};
      if (matrix) {
        const departments = [...by(matrix, "department")];
        compliance.depts = departments.map(([name, rows]) => [
          name,
          sum(rows, "billed"),
          sum(rows, "captured"),
        ]);
        compliance.deptDoctors = Object.fromEntries(
          departments.map(([name, rows]) => [
            name,
            rows.map((r) => [
              text(r, "doctor"),
              num(r, "billed"),
              num(r, "captured"),
            ]),
          ]),
        );
        const captured = sum(matrix, "captured");
        const emr = sum(matrix, "emr");
        compliance.emrOctaSplit = {
          octa: captured === null || emr === null ? null : captured - emr,
          emr,
        };
        available.push("complianceDepartments", "emrOctaSplit");
      } else
        unavailable.complianceDepartments = unavailable.emrOctaSplit = FAILED;
      if (coordinators && matrix) {
        const billed = new Map(
          matrix.map((r) => [doctorKey(r), num(r, "billed")]),
        );
        compliance.coordinators = coordinators.map((r) => [
          text(r, "coordinator"),
          text(r, "department"),
          text(r, "doctor"),
          billed.get(doctorKey(r)) ?? null,
          num(r, "captured"),
        ]);
        available.push("coordinators");
      } else unavailable.coordinators = FAILED;
      return finish({ db: { compliance } });
    }
    if (section === "conversion") {
      const matrix = await read(matrixSql(filter, filter.from, filter.to));
      if (!matrix) return blocked(tables.conversion, FAILED);
      available.push("departmentTables");
      return finish({
        db: {
          conversion: {
            depts: [...by(matrix, "department")].map(([name, rows]) => {
              const billed =
                lostOpBase || maskOpdVolume ? null : sum(rows, "billed");
              const captured = sum(rows, "captured");
              const advised = sum(rows, "advised");
              const admitted = sum(rows, "admitted");
              const lost = sum(rows, "lost");
              return [
                name,
                billed,
                null,
                null,
                null,
                captured,
                pct(captured, billed),
                advised,
                pct(advised, captured),
                admitted,
                pct(admitted, advised),
                lost,
                pct(lost, advised),
                null,
                null,
                null,
              ];
            }),
          },
        },
      });
    }
    if (section === "advised") {
      const rows = await read(serviceSql(filter));
      const procedures = await read(procedureSql(filter));
      const detail: Record<string, unknown> = {};
      if (rows) {
        const captured = sum(rows, "captured");
        const row = (id: string, label: string, fulfilled: string | null) => {
          const advised = sum(rows, id);
          const share = pct(advised, captured);
          detail[id] = {
            fulfilledLabel: label,
            funnel: {
              captured,
              advised,
              fulfilled: fulfilled ? sum(rows, fulfilled) : null,
            },
            deptDoc: rows.map((r) => [
              text(r, "department"),
              text(r, "doctor"),
              num(r, "captured"),
              num(r, id),
              pct(num(r, id), num(r, "captured")),
              fulfilled ? pct(num(r, fulfilled), num(r, id)) : null,
              null,
              fulfilled ? num(r, fulfilled) : null,
            ]),
            breakup: {
              title: "Advised share of captured",
              centerLbl: "Advised",
              aLbl: "Advised",
              aVal: share === null ? null : Number(share.toFixed(1)),
              bLbl: "Not advised",
              bVal: share === null ? null : Number((100 - share).toFixed(1)),
              bestLbl: "BIC",
              bestVal: null,
              bestName: FAILED,
            },
            status: "available",
          };
        };
        row("opip", "Admitted", "admitted");
        for (const [id] of SERVICE_FLAGS) row(id, "Billed", null);
        available.push("advisedDetail");
      } else unavailable.advisedDetail = FAILED;
      if (procedures && rows) {
        (detail.opip as Record<string, unknown>).topProc = procedures.map(
          (r) => [text(r, "service"), "Advised leads", num(r, "leads")],
        );
        available.push("advisedProcedures");
      } else unavailable.advisedProcedures = FAILED;
      return finish({ advised: { detail } });
    }
    if (section === "pipeline") {
      const rows = await read(pipelineSql(filter));
      const challenges = await read(challengeSql(filter));
      const pipeline: Record<string, unknown> = {};
      if (rows) {
        const leads = sum(rows, "leads");
        const value = sum(rows, "value_l");
        const yes = sum(rows, "estimate_yes");
        pipeline.slmRows = rows.map((r) => [
          text(r, "slm"),
          text(r, "department"),
          text(r, "doctor"),
          num(r, "leads"),
          pct(num(r, "leads"), leads),
          num(r, "value_l"),
          pct(num(r, "value_l"), value),
          num(r, "avg_age"),
        ]);
        pipeline.estimate = {
          yes,
          no: leads === null || yes === null ? null : leads - yes,
        };
        // "Stale & valuable": the five most valuable stale pockets.
        pipeline.staleHot = rows
          .filter((r) => (num(r, "stale") ?? 0) > 0)
          .sort(
            (a, b) =>
              (num(b, "stale_value_l") ?? -1) -
                (num(a, "stale_value_l") ?? -1) ||
              (num(b, "stale") ?? 0) - (num(a, "stale") ?? 0),
          )
          .slice(0, 5)
          .map((r) => [
            text(r, "slm"),
            text(r, "doctor"),
            text(r, "department"),
            num(r, "stale"),
            num(r, "stale_value_l"),
            num(r, "stale_avg_age"),
          ]);
        available.push("pipelineAssignments", "pipelineEstimates");
      } else
        unavailable.pipelineAssignments = unavailable.pipelineEstimates =
          FAILED;
      if (challenges) {
        pipeline.challenges = challenges.map((r) => [
          text(r, "challenge"),
          num(r, "leads"),
        ]);
        available.push("pipelineChallenges");
      } else unavailable.pipelineChallenges = FAILED;
      return finish({ db: { pipeline } });
    }
    if (section === "slm") {
      const rows = await read(slmSql(filter));
      if (!rows) return blocked(tables.slm, FAILED);
      available.push("slmReport");
      const total = (key: string) => sum(rows, key);
      return finish({
        db: {
          slm: {
            report: rows.map((r) => [
              text(r, "slm"),
              num(r, "captured"),
              num(r, "advised"),
              num(r, "won"),
              pct(num(r, "won"), num(r, "advised")),
              num(r, "lost"),
              pct(num(r, "lost"), num(r, "advised")),
              num(r, "pipeline"),
              null,
              null,
            ]),
            reportTotal: {
              captured: total("captured"),
              advised: total("advised"),
              won: total("won"),
              wonPct: pct(total("won"), total("advised")),
              lost: total("lost"),
              lostPct: pct(total("lost"), total("advised")),
              pipe: total("pipeline"),
              pipePct: null,
              rxCap: null,
            },
          },
        },
      });
    }
    const current = await read(matrixSql(filter, filter.from, filter.to));
    const prior = await read(
      matrixSql(filter, previousMonth(filter.from), previousMonth(filter.to)),
    );
    const open = await read(pipelineSql(filter));
    if (!current || !prior || !open) return blocked(tables.reports, FAILED);
    const priorRows = new Map(prior.map((r) => [doctorKey(r), r]));
    const openRows = new Map<string, { leads: number; value: number | null }>();
    for (const r of open) {
      const key = doctorKey(r);
      const entry = openRows.get(key) ?? { leads: 0, value: 0 };
      entry.leads += num(r, "leads") ?? 0;
      entry.value =
        entry.value === null || num(r, "value_l") === null
          ? null
          : entry.value + num(r, "value_l")!;
      openRows.set(key, entry);
    }
    available.push("reportsFlash");
    return finish({
      reports: {
        flash: current.map((r) => {
          const last = priorRows.get(doctorKey(r));
          const mtd = pct(num(r, "admitted"), num(r, "advised"));
          const lmtd = last
            ? pct(num(last, "admitted"), num(last, "advised"))
            : null;
          const pipe = openRows.get(doctorKey(r));
          return [
            text(r, "department"),
            text(r, "doctor"),
            maskOpdVolume ? null : num(r, "billed"),
            num(r, "advised"),
            num(r, "admitted"),
            pipe?.leads ?? 0,
            pipe ? pipe.value : 0,
            mtd,
            lmtd,
            null,
            null,
            mtd === null || lmtd === null ? null : mtd - lmtd,
            num(r, "lost"),
            pct(num(r, "lost"), num(r, "advised")),
          ];
        }),
      },
    });
  };
}

/** Lazy source: one connection and one database budget for the page's statements. */
export const loadSection = (
  section: SectionPage,
  filter: DataFilter,
  options: SectionOptions = {},
): Promise<SectionResult> =>
  withRedshift((query) =>
    createSectionLoader((sql, values) => query(sql, values))(
      section,
      filter,
      options,
    ),
  );
