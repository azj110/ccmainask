/**
 * Compliance's capture keys (owner decision 2026-12-01, Ritesh Mittal): a billed visit counts as captured
 * when an OCTA capture exists on the recon key, location + UHID + date + doctor, the bill's doctor read in
 * OCTA's spelling through care.doc (op_doc -> octa_doc). The doctor carries the department, so the
 * department is not compared (owner request 2026-12-05): care.doc's octa_dep kept old short names
 * ("ctvs", "gynaecology") while captures carry the full ones, and no capture matched there.
 *
 * Each statement can build the keys itself (inline: about 1.5 s over twelve months on the leads summary,
 * far more on the live view), or read them from care.octa_capture_keys, rebuilt by the warm-up through
 * care.refresh_octa_capture_keys() (docs/sql/octa-capture-keys.sql). A statement carries both forms: the
 * inline one as SQL, the stored one base64 in a comment beside it. withLeadSource picks the stored one
 * while the table is there and fresh, and falls back to the inline one otherwise or on an error.
 *
 * Either form is a CTE named cap_his: one row per (loc, du, uhid, d, k), the capture's location, the
 * HIS doctor master unit, UHID, consult date and the HIS doctor key the bill would carry. A billed visit
 * joins it once at most, so it never multiplies a visit, and matched <= billed by construction.
 */
import { capturedImport, HIS_DOCTOR } from "./cohort.js";

export const CAPTURE_KEYS_TABLE = "care.octa_capture_keys";
/** Keys older than this read as stale: the statement builds its own. */
export const CAPTURE_KEYS_FRESH_MS = 2 * 3600 * 1000;
const LIVE = "care.opd_captured_ultimate";
/**
 * Marks the inline keys' leads source. withLeadSource swaps the live view's name for the summary as it
 * does everywhere; where it would read the live view itself, the keys read the lists' copy instead
 * (care.octa_list_leads, same rows and columns), because the live view is what timed the warm-up out.
 */
export const CAPTURE_SOURCE_MARK = "/*octa-ck:src*/";
/** A doctor name as the recon key compares it: lower case, single spaces, trimmed. */
export const matchDoctor = (column: string) =>
  `LOWER(REGEXP_REPLACE(TRIM(${column}),' +',' '))`;

const INLINE_OPEN = "/*octa-ck:inline*/";
const INLINE_CLOSE = "/*octa-ck:end*/";
const STORED =
  /\/\*octa-ck:inline\*\/([\s\S]*?)\/\*octa-ck:end\*\/\/\*octa-ck:stored:([A-Za-z0-9+/=]+)\*\//g;
export const CAPTURE_KEYS_MARK = INLINE_OPEN;

/** The keys as one select over a leads source: capture keys mapped to the HIS doctor that would bill them. */
const capHisFrom = (source: string, where: string) =>
  `SELECT DISTINCT ck.loc,hd.du,ck.uhid,ck.d,hd.k FROM (SELECT DISTINCT LOWER(TRIM(x.location)) loc,TRIM(x.uhid::varchar) uhid,x.cons_date::date d,${matchDoctor("x.doctor")} doc FROM ${source} x WHERE ${capturedImport("x.")}${where}) ck JOIN (${HIS_DOCTOR}) hd ON ${matchDoctor("hd.octa")}=ck.doc`;

/**
 * The cap_his CTE for captures at the locations in locs (an SQL list or subquery, lower-cased) between
 * lo and hi, in both forms. Referenced once per statement.
 */
export const captureKeysCte = (locs: string, lo: string, hi: string) => {
  const inline = `cap_his AS (${capHisFrom(LIVE + CAPTURE_SOURCE_MARK, ` AND x.cons_date::date BETWEEN ${lo} AND ${hi} AND LOWER(TRIM(x.location)) IN (${locs})`)})`;
  const stored = `cap_his AS (SELECT loc,du,uhid,d,k FROM ${CAPTURE_KEYS_TABLE} WHERE d BETWEEN ${lo} AND ${hi} AND loc IN (${locs}))`;
  return `${INLINE_OPEN}${inline}${INLINE_CLOSE}/*octa-ck:stored:${Buffer.from(stored).toString("base64")}*/`;
};

/**
 * Joins a billed visit row (alias visit, a care.opvisit row) to cap_his. docUnit and loc are SQL
 * expressions already lower-cased: the visit's care.doc unit and its captured location.
 */
export const captureMatchJoin = (docUnit: string, loc: string, visit = "o") =>
  `LEFT JOIN cap_his ck ON ck.loc=${loc} AND ck.du=${docUnit} AND ck.uhid=TRIM(${visit}.registrationno::varchar) AND ck.d=${visit}.date::date AND ck.k=${matchDoctor(`${visit}.doctorname`)}`;
/** True on a billed visit row joined by captureMatchJoin that has a capture. */
export const CAPTURE_MATCHED = "ck.uhid IS NOT NULL";

/**
 * Compliance's cut-over (owner decision 2026-12-03). Months before December 2026 were reported with
 * the old formula, captured ÷ billed, and must not change. So Compliance's numerator ("matched") is
 * the captures consulted before this day plus the billed visits with a capture from this day on, and
 * a range across the day is split by day. Billed is the same on both sides.
 */
export const COMPLIANCE_CUTOVER = "2026-12-01";
/** A billed visit (alias visit) that counts in Compliance's numerator: captured, from the cut-over. */
export const matchedVisit = (visit = "o") =>
  `(${CAPTURE_MATCHED} AND ${visit}.date::date >= '${COMPLIANCE_CUTOVER}')`;
/** A capture (its consult date expression) that counts in the numerator: one before the cut-over. */
export const capturedBeforeCutover = (consDate: string) =>
  `${consDate}::date < '${COMPLIANCE_CUTOVER}'`;

/** The statement with its capture keys read inline, or from the stored table. */
export const swapCaptureKeys = (sql: string, stored: boolean) =>
  sql.replace(STORED, (_, inline: string, encoded: string) =>
    stored ? Buffer.from(encoded, "base64").toString("utf8") : inline,
  );

export const CAPTURE_KEYS_PROCEDURE_SQL = `SELECT 1 present FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='care' AND p.proname='refresh_octa_capture_keys'`;
export const CAPTURE_KEYS_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='octa_capture_keys'`;
export const CAPTURE_KEYS_STAMP_SQL = `SELECT TO_CHAR(MAX(refreshed_at),'YYYY-MM-DD"T"HH24:MI:SS"Z"') refreshed_at FROM ${CAPTURE_KEYS_TABLE}`;
export const CAPTURE_KEYS_REFRESH_SQL = "CALL care.refresh_octa_capture_keys()";

/** The SQL file that creates care.refresh_octa_capture_keys() (docs/sql/octa-capture-keys.sql). */
export const captureKeysProcedureSql =
  () => `-- OCTA compliance: the capture keys, stored.
--
-- Why: compliance % = billed OPD visits with a capture on the same location, UHID, date and doctor
-- ÷ OPD billed (owner decision 2026-12-01; department dropped 2026-12-05). Building those keys inside every statement
-- added about 1.5 s to each over the leads summary, and far more whenever the app reads the live
-- view, which timed the warm-up out. This builds them once.
--
-- What it changes: it ADDS one table (care.octa_capture_keys: location, HIS doctor unit, UHID, consult
-- date, HIS doctor key, refreshed_at; no names or remarks) and one procedure
-- (care.refresh_octa_capture_keys). It reads care.captured_leads_summary, care.doc. It touches nothing
-- else, and nothing Power BI reads.
--
-- How the app uses it: only when it exists and was rebuilt in the last 2 hours. Until then, and
-- whenever it cannot be read, each statement builds the keys itself, as it does today. The app's
-- warm-up (every hour) rebuilds it when it is older than the leads summary. For the closest figures,
-- also CALL it at the end of the leads summary's own refresh.
--
-- To set up (someone with CREATE rights on schema care):
--   1. Run the CREATE PROCEDURE statement below.
--   2. Replace <app user> in the GRANT line with the database user the app connects as, then run
--      CALL care.refresh_octa_capture_keys(); once.
--
-- Generated from apps/api/src/octa/data/capture-keys.ts by scripts/sql/octa-capture-keys.mjs: edit there.
--
-- To remove: DROP PROCEDURE care.refresh_octa_capture_keys(); DROP TABLE care.octa_capture_keys;
-- (statements then build the keys themselves again).

CREATE OR REPLACE PROCEDURE care.refresh_octa_capture_keys() AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_capture_keys_next;
  CREATE TABLE care.octa_capture_keys_next DISTKEY (uhid) SORTKEY (d, loc) AS
  SELECT q.loc, q.du, q.uhid, q.d, q.k, GETDATE() AS refreshed_at
  FROM (${capHisFrom("care.captured_leads_summary", " AND x.cons_date::date >= DATEADD(month,-15,DATE_TRUNC('month',CURRENT_DATE))")}) q;
  DROP TABLE IF EXISTS care.octa_capture_keys;
  ALTER TABLE care.octa_capture_keys_next RENAME TO octa_capture_keys;
  GRANT SELECT ON care.octa_capture_keys TO <app user>;
END;
$$ LANGUAGE plpgsql;
`;
