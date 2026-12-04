import { UNIT_GROUPS, UNIT_BY_KEY } from "../units.js";
import type { AggregateSource } from "./engine.js";

/**
 * Member views of a split group (owner decision 2026-12-03, docs/combined-units-spec.md): an admission
 * belongs to the OPD that saw the patient, the latest visit at a member's OPD in the 45 days before it;
 * one with no such visit stays with its facility. Every statement of the read sees admission_report
 * with its facility re-labelled that way, so each unit's admissions join as they always do and the
 * members add up to the pair.
 */
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const COLUMNS = [
  "registrationno",
  "patientname",
  "mobileno",
  "encounterno",
  "companyname",
  "admissiondate",
  "speciality",
  "doctorname",
  "admission_from",
  "ernumber",
];
/** Far enough back for a year's trend and its comparison window. */
const LOOKBACK_DAYS = 800;

export function attributedAdmissions(from: string): string {
  const members = UNIT_GROUPS.filter((g) => g.split).flatMap((g) =>
    g.members.map((m) => UNIT_BY_KEY.get(m.key)!),
  );
  const since = `${lit(from)}::date-${LOOKBACK_DAYS}`;
  const facilities = members.map((u) => `LOWER(${lit(u.admission)})`).join(",");
  const ops = members.map((u) => `LOWER(${lit(u.opvisit)})`).join(",");
  const fac = `CASE LOWER(TRIM(o.unitname)) ${members.map((u) => `WHEN LOWER(${lit(u.opvisit)}) THEN ${lit(u.admission)}`).join(" ")} END`;
  return `(SELECT COALESCE(atr.fac,ax.facility) facility,${COLUMNS.map((c) => `ax.${c}`).join(",")} FROM care.admission_report ax LEFT JOIN (SELECT registrationno,admissiondate,facility,fac FROM (SELECT a.registrationno,a.admissiondate,a.facility,${fac} fac,ROW_NUMBER() OVER (PARTITION BY a.registrationno,a.admissiondate,a.facility ORDER BY o.date DESC,CASE WHEN LOWER(${fac})=LOWER(TRIM(a.facility)) THEN 0 ELSE 1 END) rn FROM care.admission_report a JOIN care.opvisit o ON TRIM(o.registrationno)=a.registrationno::varchar AND o.date BETWEEN a.admissiondate-45 AND a.admissiondate WHERE LOWER(TRIM(a.facility)) IN (${facilities}) AND LOWER(TRIM(o.unitname)) IN (${ops}) AND a.admissiondate>=${since} AND o.date>=${since}-45) z WHERE rn=1) atr ON atr.registrationno=ax.registrationno AND atr.admissiondate=ax.admissiondate AND atr.facility=ax.facility)`;
}

const TABLE =
  /care\.admission_report\b(\s+(?:WHERE|GROUP|JOIN|LEFT)\b|\s*\))?/g;
export function splitSql(sql: string, from: string): string {
  const derived = attributedAdmissions(from);
  return sql.replace(TABLE, (_all, next: string | undefined) =>
    next === undefined ? derived : `${derived} spa${next}`,
  );
}

/** Every statement of a split read sees the attributed admissions; any other read is untouched. */
export const withSplit = (
  source: AggregateSource,
  filter: { split?: true; from: string },
): AggregateSource =>
  filter.split
    ? (sql, values) => source(splitSql(sql, filter.from), values)
    : source;
