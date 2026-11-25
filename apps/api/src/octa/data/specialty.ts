import { UNITS } from "../units.js";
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
/** Every statement of a read, narrowed. The lead source's own swap runs after it, on the inner name. */
export const withSpecialty = (
  source: AggregateSource,
  specialty: Specialty | undefined,
): AggregateSource =>
  !specialty || specialty === "All"
    ? source
    : (sql, values) => source(narrowSql(sql, specialty), values);
