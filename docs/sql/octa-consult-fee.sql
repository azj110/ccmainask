-- OCTA K06 (revenue leakage): each doctor's billed consultation charge, stored.
--
-- Why: where care.doc has no consultation tariff (Nampally and Indore carry none), leakage prices a
-- captured-not-billed visit at the doctor's median billed first-consultation charge over the last
-- 180 days, from care.master. Reading that on every list open took 7-12 s, at the app's 12 s limit.
--
-- What it changes: it ADDS one table (care.octa_consult_fee: location, doctor key, fee, refreshed_at;
-- no patient data) and one procedure (care.refresh_octa_consult_fee). It touches nothing else.
--
-- How it stays fresh: the app's warm Lambda calls the procedure each time it rebuilds the lists'
-- table (9 am, noon, 3, 6 and 9 pm IST), and builds it if it is missing.
--
-- Generated from apps/api/src/octa/data/drill.ts by scripts/sql/octa-consult-fee.mjs: edit there.
--
-- To remove: DROP PROCEDURE care.refresh_octa_consult_fee(); DROP TABLE care.octa_consult_fee;
-- (captured-not-billed lists then report unavailable until it is rebuilt).

CREATE OR REPLACE PROCEDURE care.refresh_octa_consult_fee() AS $$
BEGIN
  DROP TABLE IF EXISTS care.octa_consult_fee_next;
  CREATE TABLE care.octa_consult_fee_next DISTSTYLE ALL SORTKEY (loc, k) AS
  SELECT q.loc, q.k, q.fee, GETDATE() AS refreshed_at
  FROM (SELECT dm.loc,dm.k,MEDIAN(bm.fee) fee FROM (SELECT LOWER(TRIM("facility name")) fac,LOWER(REGEXP_REPLACE(TRIM("rendering doctor"),' +',' ')) hk,"gross amount" fee FROM care.master WHERE opip='OPD' AND "invoice date">=current_date-180 AND "gross amount">100 AND UPPER("service name") LIKE '%CONSULTATION%' AND UPPER("service name") NOT LIKE '%FOLLOW%' AND UPPER("service name") NOT LIKE '%PRE-ANAESTHESIA%' AND UPPER("service name") NOT LIKE '%DIETICIAN%') bm JOIN (SELECT DISTINCT u.loc,u.fac,LOWER(REGEXP_REPLACE(TRIM(d.octa_doc),' +',' ')) k,LOWER(REGEXP_REPLACE(TRIM(d.op_doc),' +',' ')) hk FROM care.doc d JOIN (SELECT LOWER('HITECH') du,LOWER('hitech') loc,LOWER('CARE Hospital Hi-Tech City') fac UNION ALL SELECT LOWER('BANJARA') du,LOWER('banjaraip') loc,LOWER('CARE Hospital Banjara Hills') fac UNION ALL SELECT LOWER('BANJARA') du,LOWER('banjaracopc') loc,LOWER('CARE Hospital COPC') fac UNION ALL SELECT LOWER('NAMPALLY') du,LOWER('nampally') loc,LOWER('CARE Hospital Nampally') fac UNION ALL SELECT LOWER('Malakpet') du,LOWER('malakpet') loc,LOWER('CARE Hospital Malakpet') fac UNION ALL SELECT LOWER('Musheerabad') du,LOWER('musheerabad') loc,LOWER('CARE Hospital Musheerabad') fac UNION ALL SELECT LOWER('Vizag') du,LOWER('vizag_ramnagar') loc,LOWER('CARE Hospital Ramnagar-Vizag') fac UNION ALL SELECT LOWER('Vizag') du,LOWER('vizag_healthcity') loc,LOWER('CARE Hospital Healthcity-Vizag') fac UNION ALL SELECT LOWER('Bhubaneswar') du,LOWER('care hospital bhubaneswar') loc,LOWER('CARE Hospital Bhubaneswar') fac UNION ALL SELECT LOWER('Raipur') du,LOWER('ramkrishna care hospital-raipur') loc,LOWER('Ramkrishna CARE Hospital-Raipur') fac UNION ALL SELECT LOWER('INDORE') du,LOWER('care chl hospital-indore') loc,LOWER('CARE CHL Hospital-Indore') fac) u ON u.du=LOWER(TRIM(d.unit)) WHERE d.octa_doc IS NOT NULL AND d.op_doc IS NOT NULL) dm ON dm.fac=bm.fac AND dm.hk=bm.hk GROUP BY 1,2) q;
  DROP TABLE IF EXISTS care.octa_consult_fee;
  ALTER TABLE care.octa_consult_fee_next RENAME TO octa_consult_fee;
END;
$$ LANGUAGE plpgsql;
