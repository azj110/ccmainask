/**
 * Owner rule, 2026-12-05: every admission base leaves out admissions whose source (admission_from) is
 * DIALYSIS, whatever else they carry, an ER number included. Applied to every statement the app sends
 * to Redshift (redshift-source.ts withRedshift), after every other rewrite, so no card, table, list,
 * export, warm-up or alert counts one, and no other rewrite can reach inside it.
 */
export const NOT_DIALYSIS = `COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS'`;

const BASE = `(SELECT * FROM care.admission_report ndx WHERE ${NOT_DIALYSIS})`;
/**
 * The table name, unless already narrowed here (alias ndx) or used as a qualifier. A keyword, a closing
 * bracket or the end right after it means the statement gave it no alias: the narrowed table then needs one.
 */
const TABLE =
  /care\.admission_report\b(?!\.)(?!\s+ndx\b)(\s+(?:WHERE|GROUP|JOIN|LEFT|INNER|UNION|ORDER)\b|\s*\))?/gi;

export function withoutDialysis(sql: string): string {
  return sql.replace(
    TABLE,
    (all: string, next: string | undefined, at: number, whole: string) =>
      next !== undefined
        ? `${BASE} ndx${next}`
        : whole.slice(at + all.length).trim() === ""
          ? `${BASE} ndx`
          : BASE,
  );
}
