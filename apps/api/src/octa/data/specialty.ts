import { UNITS } from "../units.js";
import { REPORTED_RULES_TO, reportedRules } from "./reported-rules.js";
import type { AggregateSource } from "./engine.js";
import { OVERVIEW_LINES, SHEET_NON_ADMITTING } from "./overview.js";

/**
 * The Specialty filter (review meeting 2026-11-25): CONGO, admitting or non-admitting specialties, on
 * every page. It narrows the three source tables themselves to the doctors of those specialties, so
 * every figure, trend, table and list built on them narrows by one rule, whatever statement reads them.
 *
 * A doctor's specialty is his one care.doc bi_doc label, as the department tables name it. Admitting is
 * every doctor who is not non-admitting, a doctor with no single label included, so Admitting and
 * Non-admitting always add up to All. CONGO is the Overview table's CONGO lines.
 */
export const SPECIALTIES = [
  "All",
  "CONGO",
  "Admitting",
  "Non-admitting",
] as const;
export type Specialty = (typeof SPECIALTIES)[number];

const text = (s: string) => `'${s.replace(/'/g, "''")}'`;
const list = (labels: readonly string[]) => labels.map(text).join(",");
const CONGO = OVERVIEW_LINES.filter((l) => l.group === "congo").flatMap(
  (l) => l.labels,
);
const nameKey = (column: string) =>
  `LOWER(REGEXP_REPLACE(TRIM(${column}),' +',' '))`;
const unitCase = (
  column: string,
  field: "opvisit" | "captured" | "admission",
) =>
  `CASE LOWER(TRIM(${column})) ${UNITS.map((u) => `WHEN LOWER(${text(u[field])}) THEN LOWER(${text(u.doc)})`).join(" ")} END`;
/** "doc unit|doctor" of every doctor with one specialty, and that one in labels. */
const doctorSet = (column: "op_doc" | "octa_doc", labels: readonly string[]) =>
  `(SELECT LOWER(TRIM(unit))||'|'||${nameKey(column)} FROM care.doc WHERE unit IS NOT NULL AND ${column} IS NOT NULL GROUP BY 1 HAVING COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 AND MIN(LOWER(TRIM(bi_doc))) IN (${list(labels)}))`;
const keep = (
  specialty: Exclude<Specialty, "All">,
  unit: string,
  doctor: string,
  column: "op_doc" | "octa_doc",
) => {
  const key = `COALESCE(${unit}||'|'||${nameKey(doctor)},'')`;
  return specialty === "CONGO"
    ? `${key} IN ${doctorSet(column, CONGO)}`
    : `${key} ${specialty === "Admitting" ? "NOT IN" : "IN"} ${doctorSet(column, SHEET_NON_ADMITTING)}`;
};
const TABLES = {
  "care.opvisit": {
    unit: "unitname",
    field: "opvisit",
    doctor: "doctorname",
    column: "op_doc",
  },
  "care.admission_report": {
    unit: "facility",
    field: "admission",
    doctor: "doctorname",
    column: "op_doc",
  },
  "care.opd_captured_ultimate": {
    unit: "location",
    field: "captured",
    doctor: "doctor",
    column: "octa_doc",
  },
  "care.octa_list_leads": {
    unit: "location",
    field: "captured",
    doctor: "doctor",
    column: "octa_doc",
  },
} as const;
/**
 * The tables where a statement counts from them. Left alone: the visit that only tells a lead's payor,
 * the admission found by a patient's number for a lead already counted, and the first day of a feed.
 */
const SWAP =
  /(?<!END t FROM )(?<!\bd FROM )(care\.(?:opvisit|admission_report|opd_captured_ultimate|octa_list_leads))\b(?! \w+ ON TRIM\(\w+\.registrationno)(\s+(?:WHERE|GROUP|JOIN|LEFT)\b|\s*\))?/g;

export function narrowSql(sql: string, specialty: Specialty): string {
  if (specialty === "All") return sql;
  return sql.replace(
    SWAP,
    (_all, table: keyof typeof TABLES, next: string | undefined) => {
      const t = TABLES[table];
      return `(SELECT spx.* FROM ${table} spx WHERE ${keep(specialty, unitCase(`spx.${t.unit}`, t.field), `spx.${t.doctor}`, t.column)})${next === undefined ? "" : ` spx${next}`}`;
    },
  );
}
/**
 * Billing (care.master, alias m) by the same rule: a row is its advising doctor's, keyed as a visit is
 * (care.doc op_doc under the unit's doctor master). A join and a test, so a statement can narrow only
 * the counts it means to and keep its feed rows whole. Null under All.
 */
export function masterSpecialty(
  specialty: Specialty | undefined,
  alias = "m",
): { join: string; keep: string } | null {
  if (!specialty || specialty === "All") return null;
  const unit = `CASE LOWER(TRIM(${alias}."facility name")) ${UNITS.filter(
    (u) => u.master,
  )
    .map((u) => `WHEN LOWER(${text(u.master!)}) THEN LOWER(${text(u.doc)})`)
    .join(" ")} END`;
  const labels = specialty === "CONGO" ? CONGO : SHEET_NON_ADMITTING;
  const set = doctorSet("op_doc", labels).replace(
    /^\(SELECT (.*?) FROM care\.doc/,
    "(SELECT $1 k FROM care.doc",
  );
  return {
    join: `LEFT JOIN ${set} spm ON spm.k=COALESCE(${unit}||'|'||${nameKey(`${alias}."advising doctor"`)},'')`,
    keep: specialty === "Admitting" ? "spm.k IS NULL" : "spm.k IS NOT NULL",
  };
}
/** Every statement of a read, narrowed. The lead source's own swap runs after it, on the inner name. */
export const withSpecialty = (
  source: AggregateSource,
  specialty: Specialty | undefined,
): AggregateSource =>
  !specialty || specialty === "All"
    ? source
    : (sql, values) => source(narrowSql(sql, specialty), values);

/**
 * Owner decision 2026-12-04 (client release): every figure before 1 Dec 2026 matches the units' Power BI.
 * Power BI counts a unit from its go-live date and leaves out rows whose doctor has no department in
 * care.doc (blank or unmapped doctors). Each source table a statement counts from is narrowed to that,
 * so every card, table, list and trend follows one rule. From 1 Dec every billed doctor counts (the
 * "(unmapped)" rows), as decided on 3 Dec. The go-live applies to every date.
 */
const RULE_TABLES = {
  "care.opvisit": { ...TABLES["care.opvisit"], date: "date" },
  "care.admission_report": {
    ...TABLES["care.admission_report"],
    date: "admissiondate",
  },
  "care.opd_captured_ultimate": {
    ...TABLES["care.opd_captured_ultimate"],
    date: "cons_date",
  },
  "care.octa_list_leads": {
    ...TABLES["care.octa_list_leads"],
    date: "cons_date",
  },
} as const;
const goLiveCase = (
  column: string,
  field: "opvisit" | "captured" | "admission" | "master",
) =>
  `COALESCE(CASE LOWER(TRIM(${column})) ${UNITS.filter((u) => u[field])
    .map((u) => `WHEN LOWER(${text(u[field]!)}) THEN ${text(u.goLive)}::date`)
    .join(" ")} END,'1900-01-01'::date)`;
/** unit|doctor keys with a department: the same test that keeps a doctor off the "(unmapped)" row. */
const mappedSet = (column: "op_doc" | "octa_doc") =>
  `(SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(${column})) FROM care.doc WHERE unit IS NOT NULL AND ${column} IS NOT NULL AND department_bi IS NOT NULL)`;
const MASTER =
  /(?<!\bt FROM )care\.master\b(?! \w+ ON TRIM)(\s+(?:WHERE|GROUP|JOIN|LEFT)\b|\s*\))?/g;
export function reportedSql(sql: string): string {
  const swapped = sql.replace(
    SWAP,
    (_all, table: keyof typeof RULE_TABLES, next: string | undefined) => {
      const t = RULE_TABLES[table];
      const day = `spr.${t.date}::date`;
      // The same doctor clean-up the counts use (cohort.ts opDoctor, admissionDoctor, mappedLeadJoin).
      const name = `spr.${t.doctor}`;
      const cleaned =
        table === "care.opvisit"
          ? `LOWER(REPLACE(REPLACE(TRIM(${name}),'  ',' '),'  ',' '))`
          : table === "care.admission_report"
            ? `LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(${name}),'[[:cntrl:]]',''),'  ',' '),'  ',' '))`
            : `LOWER(RTRIM(${name}))`;
      const key = `COALESCE(${unitCase(`spr.${t.unit}`, t.field)}||'|'||${cleaned},'')`;
      return `(SELECT spr.* FROM ${table} spr WHERE ${day} >= ${goLiveCase(`spr.${t.unit}`, t.field)} AND (${day} >= '${REPORTED_RULES_TO}'::date OR ${key} IN ${mappedSet(t.column)}))${next === undefined ? "" : ` spr${next}`}`;
    },
  );
  // Billing (CT, MRI, PET and the rest) has no doctor rule here; only the go-live.
  return swapped.replace(
    MASTER,
    (_all, next: string | undefined) =>
      `(SELECT sprm.* FROM care.master sprm WHERE sprm."invoice date"::date >= ${goLiveCase('sprm."facility name"', "master")})${next === undefined ? "" : ` sprm${next}`}`,
  );
}
/** Every statement of a read, narrowed to what Power BI counts (see reportedSql). */
export const withReportedRules =
  (source: AggregateSource): AggregateSource =>
  (sql, values) =>
    source(reportedRules.on ? reportedSql(sql) : sql, values);
