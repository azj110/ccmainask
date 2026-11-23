-- OCTA payor filter (CTI / Non-CTI): each patient's payor type from the service census, stored.
--
-- Why: a lead's payor comes from its admission payor, then its same-day OP visit's company type. Where
-- both are blank, the service census (care.master, the revenue report) still knows the patient's
-- company type. Reading it on every page took about 12 s, the app's limit.
--
-- What it changes: it ADDS one table (care.octa_census_payor: registration no, company type,
-- refreshed_at) and one procedure (care.refresh_octa_census_payor). It touches nothing else.
--
-- How it stays fresh: the app's warm Lambda calls the procedure each time it rebuilds the lists'
-- table (9 am, noon, 3, 6 and 9 pm IST), and builds it if it is missing.
--
-- To remove: DROP PROCEDURE care.refresh_octa_census_payor(); DROP TABLE care.octa_census_payor;
-- (the CTI / Non-CTI filter then fails until it is rebuilt).

CREATE OR REPLACE PROCEDURE care.refresh_octa_census_payor() AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_census_payor_next;
  CREATE TABLE care.octa_census_payor_next DISTKEY (r) SORTKEY (r) AS
  SELECT q.r, q.t, GETDATE() AS refreshed_at
  FROM (SELECT TRIM("registration no"::varchar) r,CASE WHEN COUNT(DISTINCT LOWER(TRIM("company type")))=1 THEN MIN("company type") ELSE SPLIT_PART(MAX(TO_CHAR("invoice date",'YYYYMMDD')||'|'||"company type"),'|',2) END t FROM care.master WHERE "invoice date">=current_date-365 AND NULLIF(TRIM("company type"),'') IS NOT NULL AND NULLIF(TRIM("registration no"::varchar),'') IS NOT NULL GROUP BY 1) q;
  DROP TABLE IF EXISTS care.octa_census_payor;
  ALTER TABLE care.octa_census_payor_next RENAME TO octa_census_payor;
END;
$$ LANGUAGE plpgsql;
