-- OCTA compliance: the capture keys, stored.
--
-- Why: compliance % = billed OPD visits with a capture on the same location, UHID, date, doctor and
-- department ÷ OPD billed (owner decision 2026-12-01). Building those keys inside every statement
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
  FROM (SELECT DISTINCT ck.loc,hd.du,ck.uhid,ck.d,hd.k FROM (SELECT DISTINCT LOWER(TRIM(x.location)) loc,TRIM(x.uhid::varchar) uhid,x.cons_date::date d,LOWER(REGEXP_REPLACE(TRIM(x.doctor),' +',' ')) doc,LOWER(TRIM(x.department)) dep FROM care.captured_leads_summary x WHERE x.rank_in_concat=1 AND COALESCE(LOWER(TRIM(x."captured by")),'') NOT IN ('purnika','sachin') AND x.cons_date::date >= DATEADD(month,-15,DATE_TRUNC('month',CURRENT_DATE))) ck JOIN (SELECT LOWER(TRIM(unit)) du,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,MAX(octa_doc) octa,MAX(bi_doc) dept,MAX(LOWER(TRIM(octa_dep))) odep FROM care.doc WHERE op_doc IS NOT NULL GROUP BY 1,2) hd ON LOWER(REGEXP_REPLACE(TRIM(hd.octa),' +',' '))=ck.doc AND hd.odep=ck.dep) q;
  DROP TABLE IF EXISTS care.octa_capture_keys;
  ALTER TABLE care.octa_capture_keys_next RENAME TO octa_capture_keys;
  GRANT SELECT ON care.octa_capture_keys TO <app user>;
END;
$$ LANGUAGE plpgsql;
