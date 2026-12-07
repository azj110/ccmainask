-- OCTA payor filter (CTI / Non-CTI) on HIS admissions: each company name's payor type, stored.
--
-- Why: an HIS admission (care.admission_report) has only a company name. Its payor type is the one
-- type care.master gives that name (cohort.ts COMPANY_TYPE). Working that out groups all of care.master
-- (about 14 M rows, about 12 s) in every statement that reads it, so CTI / Non-CTI pages ran past the
-- app's time limit.
--
-- What it changes: it ADDS one table (care.octa_company_type: company name key k, payor type t, upto,
-- refreshed_at; no patient data) and one procedure (care.refresh_octa_company_type). It touches
-- nothing else.
--
-- Same result as the statement's own: the SELECT below is COMPANY_TYPE exactly as the app sends it,
-- billing before the D-1 day (d1.ts), with that day as day_to and kept in upto. The app reads the table
-- only while upto is the current D-1 day; otherwise, or while the table is missing, every statement
-- works the types out itself as before.
--
-- How it stays fresh: the app's warm-up calls the procedure, with the D-1 day, each time it rebuilds the
-- lists' table (at every update) and whenever upto is not the current D-1 day, and builds it if missing.
--
-- To install: run this file once (as the census payor procedure was installed). Nothing else to run.
-- To remove: DROP PROCEDURE care.refresh_octa_company_type(date); DROP TABLE care.octa_company_type;
-- (statements then work the types out themselves, as before).

CREATE OR REPLACE PROCEDURE care.refresh_octa_company_type(day_to date) AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_company_type_next;
  CREATE TABLE care.octa_company_type_next (k VARCHAR(1024), t VARCHAR(1024), upto DATE, refreshed_at TIMESTAMP) DISTSTYLE ALL SORTKEY (k);
  INSERT INTO care.octa_company_type_next
  SELECT q.k, q.t, day_to, GETDATE()
  FROM (SELECT LOWER(TRIM("company name")) k,CASE WHEN COUNT(DISTINCT LOWER(TRIM(CASE WHEN LOWER(TRIM("company type")) IN ('corporate cash','corporate credit') AND UPPER("company name") ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE "company type" END)))=1 THEN MIN(CASE WHEN LOWER(TRIM("company type")) IN ('corporate cash','corporate credit') AND UPPER("company name") ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE "company type" END) END t FROM (SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<day_to) d1m_ GROUP BY 1) q;
  DROP TABLE IF EXISTS care.octa_company_type;
  ALTER TABLE care.octa_company_type_next RENAME TO octa_company_type;
END;
$$ LANGUAGE plpgsql;
