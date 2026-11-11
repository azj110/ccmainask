-- OCTA patient lists: their own hourly copy of the captured leads.
--
-- Why: patient lists (Pipeline, Advised, Lost, SLM call lists and the rest) read the live view
-- care.opd_captured_ultimate, which recomputes from care.master on every read and takes 7-10 s,
-- close to the app's 12 s limit. This builds a separate table for them only.
--
-- What it changes: it ADDS one table (care.octa_list_leads) and one procedure
-- (care.refresh_octa_list_leads). It does not touch care.opd_captured_ultimate,
-- care.captured_leads_summary or its refresh, or anything Power BI reads.
--
-- How the app uses it: the app reads it only when it exists and holds rows. Until then, and
-- whenever it cannot be read, lists behave exactly as they do today. No app change is needed when
-- it is created. Each list footer shows the copy's refresh time, and "refresh overdue" after 3 hours.
--
-- Contents: every column of the live view, for the rows every list reads (rank_in_concat = 1),
-- plus refreshed_at. It holds patient name, UHID and remarks, as the live view already does. Grant
-- SELECT only to the database user the app connects as (the same users that read the live view).
--
-- To set up (someone with CREATE rights on schema care):
--   1. Run the CREATE PROCEDURE statement below.
--   2. Run: CALL care.refresh_octa_list_leads();
--   3. Grant read to the app's database user: GRANT SELECT ON care.octa_list_leads TO <app user>;
--      The table is rebuilt by rename, so repeat the grant inside the procedure if your setup needs
--      it (see the commented line), or grant through a default privilege on the schema.
--   4. Schedule step 2 hourly, as a Redshift scheduled query, next to the existing summary refresh.
--
-- To remove: DROP PROCEDURE care.refresh_octa_list_leads(); DROP TABLE care.octa_list_leads;
-- The app goes back to reading lists from the live view on its own.

CREATE OR REPLACE PROCEDURE care.refresh_octa_list_leads() AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_list_leads_next;
  CREATE TABLE care.octa_list_leads_next DISTKEY (uhid) SORTKEY (cons_date) AS
  SELECT v.*, GETDATE() AS refreshed_at
  FROM care.opd_captured_ultimate v
  WHERE v.rank_in_concat = 1;
  DROP TABLE IF EXISTS care.octa_list_leads;
  ALTER TABLE care.octa_list_leads_next RENAME TO octa_list_leads;
  -- GRANT SELECT ON care.octa_list_leads TO <app user>;
END;
$$ LANGUAGE plpgsql;
