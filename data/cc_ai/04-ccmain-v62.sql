-- Brings the connector's tables to ccmain v62 (15 Dec 2026). Owner runs it as the cluster admin, after a snapshot
-- and BEFORE deploying the connector. Writes only in cc_ai and cc_ai_m. The statements are the ones in 01-views.sql
-- and 03-daily.sql that changed. Undo: 04-ccmain-v62.undo.sql.

-- Safe when it is already there; the procedure swaps every table it builds.
CREATE TABLE IF NOT EXISTS cc_ai.feed_status (placeholder SMALLINT);

CREATE OR REPLACE VIEW cc_ai.v_admission AS
SELECT u.unit_key, u.unit, u.cluster, u.conversion_unit_key,
  a.admissiondate::date AS admission_date, TRIM(a.registrationno::varchar) AS uhid, TRIM(a.encounterno::varchar) AS encounter_no,
  UPPER(TRIM(a.speciality)) AS specialty, UPPER(REGEXP_REPLACE(TRIM(a.doctorname),' +',' ')) AS doctor,
  a.doctorname AS doctor_name_raw,
  UPPER(TRIM(COALESCE(a.admission_from,''))) AS admission_from,
  CASE WHEN NULLIF(TRIM(a.ernumber),'') IS NULL THEN 0 ELSE 1 END AS is_er,
  CASE WHEN NULLIF(TRIM(a.ernumber),'') IS NULL THEN 0 ELSE 1 END AS has_er_number,
  CASE WHEN UPPER(TRIM(COALESCE(a.admission_from,'')))='DIALYSIS' THEN 1 ELSE 0 END AS is_dialysis,
  CASE WHEN UPPER(TRIM(COALESCE(a.admission_from,'')))='OPP' THEN 1 ELSE 0 END AS is_opp,
  a.companyname AS company_name, ct.company_type,
  -- ccmain: an admission's payor is its company's type from COMPANY_TYPE (payorIs over ct.t).
  ct.company_type AS payor_type,
  CASE WHEN COALESCE(LOWER(TRIM(ct.company_type)),'') IN ('cash patient','international cash','international credit','corporate cash','corporate credit','tpa cash','tpa credit','insurance','staff','sangham','pranaam') THEN 'CTI' ELSE 'Non-CTI' END AS payor_group
FROM (SELECT spr.* FROM (SELECT * FROM (SELECT * FROM care.admission_report d1a WHERE d1a.admissiondate::date<CAST(DATEADD(minute,330,GETDATE()) AS DATE)) ndx WHERE COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS') spr WHERE spr.admissiondate::date >= COALESCE(CASE LOWER(TRIM(spr.facility)) WHEN LOWER('CARE Hospital Hi-Tech City') THEN '2025-11-06'::date WHEN LOWER('CARE Hospital Banjara Hills') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital COPC') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital,Nampally') THEN '2025-12-01'::date WHEN LOWER('CARE Hospital Malakpet') THEN '2026-05-29'::date WHEN LOWER('CARE Hospital Musheerabad') THEN '2026-05-28'::date WHEN LOWER('CARE Hospital Ramnagar-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Healthcity-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('Ramkrishna CARE Hospital-Raipur') THEN '2026-08-21'::date WHEN LOWER('CARE CHL Hospital-Indore') THEN '2026-08-17'::date END,'1900-01-01'::date) AND (spr.admissiondate::date >= '2026-12-01'::date OR COALESCE(CASE LOWER(TRIM(spr.facility)) WHEN LOWER('CARE Hospital Hi-Tech City') THEN LOWER('HITECH') WHEN LOWER('CARE Hospital Banjara Hills') THEN LOWER('BANJARA') WHEN LOWER('CARE Hospital COPC') THEN LOWER('BANJARA') WHEN LOWER('CARE Hospital,Nampally') THEN LOWER('NAMPALLY') WHEN LOWER('CARE Hospital Malakpet') THEN LOWER('Malakpet') WHEN LOWER('CARE Hospital Musheerabad') THEN LOWER('Musheerabad') WHEN LOWER('CARE Hospital Ramnagar-Vizag') THEN LOWER('Vizag') WHEN LOWER('CARE Hospital Healthcity-Vizag') THEN LOWER('Vizag') WHEN LOWER('CARE Hospital Bhubaneswar') THEN LOWER('Bhubaneswar') WHEN LOWER('Ramkrishna CARE Hospital-Raipur') THEN LOWER('Raipur') WHEN LOWER('CARE CHL Hospital-Indore') THEN LOWER('INDORE') END||'|'||LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(spr.doctorname),'[[:cntrl:]]',''),'  ',' '),'  ',' ')),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(op_doc)) FROM care.doc WHERE unit IS NOT NULL AND op_doc IS NOT NULL AND department_bi IS NOT NULL))) a JOIN cc_ai.unit_map u ON LOWER(TRIM(a.facility))=LOWER(TRIM(u.admission_facility))
LEFT JOIN cc_ai.company_type ct ON ct.company_key=LOWER(TRIM(a.companyname))
WITH NO SCHEMA BINDING;

CREATE OR REPLACE VIEW cc_ai.v_advice AS
SELECT u.unit_key, u.unit, u.cluster, u.conversion_unit_key,
  c.cons_date::date AS consult_date, TRIM(c.uhid::varchar) AS uhid, UPPER(TRIM(c.department)) AS department,
  UPPER(REGEXP_REPLACE(TRIM(c.doctor),' +',' ')) AS doctor, c.doctor AS doctor_name_raw, c."captured by" AS captured_by, TRIM(c.assigned) AS slm,
  c.admission AS admission_advised, c.admissiontype AS advice_type, CASE WHEN c.admissiontype='MM' THEN 'Medical' WHEN c.admissiontype IN ('Surgery','DC') THEN 'Surgical' ELSE 'Unclassified' END AS case_mix,
  c."admission converted" AS octa_converted, c."admission lost" AS octa_lost,
  CASE WHEN c.admission=1 AND c."admission converted"=1 THEN 'Converted'
       WHEN (c.admission=1 AND c."admission converted"=0 AND c."admission lost"=1 AND COALESCE(c.lead_lost_reason,'') NOT IN ('Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised')) THEN 'Lost'
       WHEN (c.admission=1 AND c."admission converted"=0 AND c."admission lost"=0 AND 1=0) THEN 'Aged out'
       WHEN c.admission=1 AND c."admission lost"=1 THEN 'Not counted'
       WHEN c.admission=1 THEN 'Open' END AS lead_outcome,
  CASE WHEN ((c.admission=1 AND c."admission converted"=0 AND c."admission lost"=1 AND COALESCE(c.lead_lost_reason,'') NOT IN ('Duplicate lead','Prescription not clear / Wrong prescription uploaded / Detail Mismatch','No Further Treatment Advised')) OR (c.admission=1 AND c."admission converted"=0 AND c."admission lost"=0 AND 1=0)) THEN 1 ELSE 0 END AS counted_lost,
  CASE WHEN (c.admission=1 AND c."admission converted"=0 AND c."admission lost"=0 AND 1=0) THEN 'Aged out' ELSE c.lead_lost_reason END AS lost_reason,
  c.admission_payor, c.estimate_payors, c.estimate, c.estimatevalue AS estimate_value, c.admission_rev, c.total_rev,
  c.challenge, c.lead_probability, c.lead_disposition, c.call_disposition, c.last_activity_date, c.source,
  CASE WHEN COALESCE(c.rank_in_concat,1)=1 THEN 0 ELSE 1 END AS is_duplicate,
  -- ccmain BILL_PAYOR (every page from 3 Dec 2026): the same-day visit's payor, else the captured
  -- admission payor, else the patient's census payor.
  COALESCE(vp.t,CASE WHEN LOWER(TRIM(c.admission_payor)) IN ('corporate cash','corporate credit') AND 'scheme' IN (LOWER(vp.t),LOWER(cp.t),LOWER(cp0.t)) THEN 'Scheme' ELSE c.admission_payor END,cp.t,cp0.t) AS payor_type,
  CASE WHEN COALESCE(LOWER(TRIM(COALESCE(vp.t,CASE WHEN LOWER(TRIM(c.admission_payor)) IN ('corporate cash','corporate credit') AND 'scheme' IN (LOWER(vp.t),LOWER(cp.t),LOWER(cp0.t)) THEN 'Scheme' ELSE c.admission_payor END,cp.t,cp0.t))),'') IN ('cash patient','international cash','international credit','corporate cash','corporate credit','tpa cash','tpa credit','insurance','staff','sangham','pranaam') THEN 'CTI' ELSE 'Non-CTI' END AS payor_group,
  -- Compliance before its 1 Dec 2026 cut-over counts captures (ccmain capturedImport); the pipeline's
  -- cohort is ccmain's pipelineLead (since 4 Dec 2026: every lead these rows hold).
  CASE WHEN c.rank_in_concat=1 AND COALESCE(LOWER(TRIM(c."captured by")),'') NOT IN ('purnika','sachin') THEN 1 ELSE 0 END AS counts_as_capture,
  CASE WHEN 1=1 THEN 1 ELSE 0 END AS counts_in_pipeline,
  c.opp, c.ctscan AS ct, c.usg, c."x-ray" AS xray, c.lab, c.mri, c.petct, c.pharmacy, c.followupdate AS follow_up_date,
  c."opp converted" AS opp_converted, c."ct converted" AS ct_converted, c."usg converted" AS usg_converted,
  c."x-ray converted" AS xray_converted, c."lab converted" AS lab_converted, c."mri converted" AS mri_converted,
  c."pharmacy converted" AS pharmacy_converted
FROM (SELECT spr.* FROM care.octa_list_leads spr WHERE spr.cons_date::date >= COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN '2025-11-06'::date WHEN LOWER('banjaraip') THEN '2026-05-22'::date WHEN LOWER('banjaracopc') THEN '2026-05-22'::date WHEN LOWER('nampally') THEN '2025-12-01'::date WHEN LOWER('malakpet') THEN '2026-05-29'::date WHEN LOWER('musheerabad') THEN '2026-05-28'::date WHEN LOWER('vizag_ramnagar') THEN '2026-08-24'::date WHEN LOWER('vizag_healthcity') THEN '2026-08-24'::date WHEN LOWER('care hospital bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('ramkrishna care hospital-raipur') THEN '2026-08-21'::date WHEN LOWER('care chl hospital-indore') THEN '2026-08-17'::date END,'1900-01-01'::date) AND (spr.cons_date::date >= '2026-12-01'::date OR COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN LOWER('HITECH') WHEN LOWER('banjaraip') THEN LOWER('BANJARA') WHEN LOWER('banjaracopc') THEN LOWER('BANJARA') WHEN LOWER('nampally') THEN LOWER('NAMPALLY') WHEN LOWER('malakpet') THEN LOWER('Malakpet') WHEN LOWER('musheerabad') THEN LOWER('Musheerabad') WHEN LOWER('vizag_ramnagar') THEN LOWER('Vizag') WHEN LOWER('vizag_healthcity') THEN LOWER('Vizag') WHEN LOWER('care hospital bhubaneswar') THEN LOWER('Bhubaneswar') WHEN LOWER('ramkrishna care hospital-raipur') THEN LOWER('Raipur') WHEN LOWER('care chl hospital-indore') THEN LOWER('INDORE') END||'|'||LOWER(RTRIM(spr.doctor)),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(octa_doc)) FROM care.doc WHERE unit IS NOT NULL AND octa_doc IS NOT NULL AND department_bi IS NOT NULL))) c JOIN cc_ai.unit_map u ON LOWER(TRIM(c.location))=LOWER(TRIM(u.octa_location))
LEFT JOIN (SELECT s.unit_key,TRIM(o.registrationno::varchar) r,o.date dt,CASE WHEN COUNT(DISTINCT LOWER(TRIM(CASE WHEN LOWER(TRIM(o.comptype)) IN ('corporate cash','corporate credit') AND UPPER(o.companyname) ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE o.comptype END)))=1 THEN MIN(CASE WHEN LOWER(TRIM(o.comptype)) IN ('corporate cash','corporate credit') AND UPPER(o.companyname) ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE o.comptype END) END t FROM care.opvisit o JOIN (SELECT unit_key, LOWER(TRIM(opvisit_unit)) op FROM cc_ai.unit_map) s ON LOWER(TRIM(o.unitname))=s.op GROUP BY s.unit_key,TRIM(o.registrationno::varchar),o.date) vp ON vp.unit_key=u.unit_key AND vp.r=TRIM(c.uhid::varchar) AND vp.dt=c.cons_date
LEFT JOIN care.octa_census_payor cp ON cp.r=TRIM(c.uhid::varchar) LEFT JOIN care.octa_census_payor cp0 ON cp0.r=TRIM(c.uhid::varchar)||'.0'
-- Late-binding: Command Center rebuilds care's octa_list_leads hourly by DROP and RENAME, which a bound
-- view blocks (it did from 3 to 4 Dec 2026).
WITH NO SCHEMA BINDING;

CREATE OR REPLACE VIEW cc_ai.billing AS
SELECT u.unit_key, u.unit, u.cluster, u.conversion_unit_key,
  TRIM(m."registration no"::varchar) AS uhid, TRIM(m."encounter no"::varchar) AS encounter_no, m.opip,
  m."invoice date"::date AS invoice_date, m."admission date"::date AS admission_date, m."discharge date"::date AS discharge_date, m.los,
  m."revenue head" AS revenue_head, m."department name" AS department, m."sub department name" AS sub_department,
  m."service name" AS service_name, m."under package" AS under_package, m."package name" AS package_name,
  m."advising doctor" AS advising_doctor, m."rendering doctor" AS rendering_doctor, m."consulting doctor" AS consulting_doctor,
  m."consulting specialisation" AS consulting_specialty,
  m."admission billing category" AS admission_billing_category, m."service billing category" AS service_billing_category,
  m."company name" AS company_name, m."company type" AS company_type,
  CASE WHEN LOWER(TRIM(m."company type")) IN ('corporate cash','corporate credit') AND UPPER(m."company name") ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE m."company type" END AS payor_type, CASE WHEN COALESCE(LOWER(TRIM(CASE WHEN LOWER(TRIM(m."company type")) IN ('corporate cash','corporate credit') AND UPPER(m."company name") ~ 'AROG|PMJAY|AYUSHMAN|CGHS|ECHS|ESIC|EMPLOYEE HEALTH SCHEME|JOURNALIST HEALTH|(^|[^A-Z])(EHS|JHS)([^A-Z]|$)' THEN 'Scheme' ELSE m."company type" END)),'') IN ('cash patient','international cash','international credit','corporate cash','corporate credit','tpa cash','tpa credit','insurance','staff','sangham','pranaam') THEN 'CTI' ELSE 'Non-CTI' END AS payor_group,
  m."gross amount" AS gross_amount, m."total disc" AS discount, m."net amount" AS net_amount, m."state name" AS state
FROM (SELECT sprm.* FROM (SELECT * FROM care.master d1m WHERE d1m."invoice date"::date<CAST(DATEADD(minute,330,GETDATE()) AS DATE)) sprm WHERE sprm."invoice date"::date >= COALESCE(CASE LOWER(TRIM(sprm."facility name")) WHEN LOWER('CARE Hospital Hi-Tech City') THEN '2025-11-06'::date WHEN LOWER('CARE Hospital Banjara Hills') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital COPC') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital Nampally') THEN '2025-12-01'::date WHEN LOWER('CARE Hospital Malakpet') THEN '2026-05-29'::date WHEN LOWER('CARE Hospital Musheerabad') THEN '2026-05-28'::date WHEN LOWER('CARE Hospital Ramnagar-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Healthcity-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('Ramkrishna CARE Hospital-Raipur') THEN '2026-08-21'::date WHEN LOWER('CARE CHL Hospital-Indore') THEN '2026-08-17'::date END,'1900-01-01'::date)) m JOIN cc_ai.unit_map u ON LOWER(TRIM(m."facility name"))=LOWER(TRIM(u.billing_facility))
-- Late-binding: these views read care's doctor map and source tables through ccmain's Power BI rule, and
-- a bound view would block Command Center rebuilding any of them.
WITH NO SCHEMA BINDING;

CREATE OR REPLACE PROCEDURE cc_ai.refresh_daily() SECURITY DEFINER AS $$
DECLARE
  mask_c RECORD;
  mask_cols VARCHAR(65535);
  mask_all VARCHAR(65535);
  mask_part VARCHAR(65535);
  mask_prev VARCHAR(128);
  mask_salt VARCHAR(64);
  mask_n INTEGER;
  mask_i INTEGER;
BEGIN
  -- OPD visits: compliance's capture flag (capture-keys.ts), OPD billed's doctor rule (countedDoctor: a doctor
  -- listed in the doctor master without a department is out), the headline cohort's eligible specialty
  -- (VISIT_ELIGIBLE, which has no doctor rule) and the doctor master's labels.
  DROP TABLE IF EXISTS cc_ai.opd_visit_next;
  DROP TABLE IF EXISTS cc_ai.capture_keys_next;
  CREATE TABLE cc_ai.capture_keys_next DISTKEY(uhid) AS SELECT loc, du, uhid, d, k FROM (SELECT DISTINCT ck.loc,hd.du,ck.uhid,ck.d,hd.k FROM (SELECT DISTINCT LOWER(TRIM(x.location)) loc,TRIM(x.uhid::varchar) uhid,x.cons_date::date d,LOWER(REGEXP_REPLACE(TRIM(x.doctor),' +',' ')) doc FROM care.captured_leads_summary x WHERE x.rank_in_concat=1 AND COALESCE(LOWER(TRIM(x."captured by")),'') NOT IN ('purnika','sachin') AND x.cons_date::date >= DATEADD(month,-15,DATE_TRUNC('month',CURRENT_DATE))) ck JOIN (SELECT LOWER(TRIM(unit)) du,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,MAX(octa_doc) octa,MAX(bi_doc) dept,MAX(LOWER(TRIM(octa_dep))) odep FROM care.doc WHERE op_doc IS NOT NULL GROUP BY 1,2) hd ON LOWER(REGEXP_REPLACE(TRIM(hd.octa),' +',' '))=ck.doc) q;
  CREATE TABLE cc_ai.opd_visit_next DISTKEY(uhid) SORTKEY(visit_date) AS
  WITH headline_specialty AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(op_doc) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(LOWER(bi_doc)) END v,CASE WHEN COUNT(DISTINCT LOWER(bi_doc))>1 OR (COUNT(bi_doc)>0 AND COUNT(bi_doc)<COUNT(*)) THEN 1 ELSE 0 END conflict FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(op_doc)), mapped_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,'op'::varchar side,LOWER(RTRIM(op_doc)) k,MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) counted FROM care.doc WHERE op_doc IS NOT NULL GROUP BY 1,2,3
 UNION ALL SELECT LOWER(TRIM(unit)),'octa'::varchar,LOWER(RTRIM(octa_doc)),MAX(CASE WHEN department_bi IS NOT NULL THEN 1 ELSE 0 END) FROM care.doc WHERE octa_doc IS NOT NULL GROUP BY 1,2,3)
  SELECT v.*, CASE WHEN ck.uhid IS NOT NULL THEN 1 ELSE 0 END AS is_captured,
    CASE WHEN (mv.k IS NULL OR mv.counted=1) THEN 1 ELSE 0 END AS counts_as_billed,
    CASE WHEN (hs.v IS NULL OR hs.v NOT IN ('anaesthesiology','clinical psychology','dental','dermatology','dietetics','dietician','dietitian','endocrinology','diabetology','interventional radiology','nuclear medicine','physiotherapy','psychiatry')) THEN 1 ELSE 0 END AS headline_eligible, COALESCE(vm.department,'(unmapped)') AS department_label, COALESCE(vm.doctor,'(unmapped)') AS doctor_label
  FROM cc_ai.v_opd_visit v JOIN (SELECT unit_key, LOWER(TRIM(octa_location)) loc, LOWER(TRIM(admission_facility)) adm, LOWER(TRIM(doctor_master_unit)) doc_unit FROM cc_ai.unit_map) s ON s.unit_key=v.unit_key
  LEFT JOIN headline_specialty hs ON hs.doc_unit=s.doc_unit AND hs.k=LOWER(REPLACE(REPLACE(TRIM(v.doctor_name_raw),'  ',' '),'  ',' '))
  LEFT JOIN mapped_doc mv ON mv.side='op' AND mv.doc_unit=s.doc_unit AND mv.k=LOWER(REPLACE(REPLACE(TRIM(v.doctor_name_raw),'  ',' '),'  ',' '))
  LEFT JOIN (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doctor FROM care.doc GROUP BY 1,2) vm ON vm.doc_unit=s.doc_unit AND vm.k=LOWER(REGEXP_REPLACE(TRIM(v.doctor_name_raw),' +',' '))
  LEFT JOIN cc_ai.capture_keys_next ck ON ck.loc=s.loc AND ck.du=s.doc_unit AND ck.uhid=v.uhid AND ck.d=v.visit_date AND ck.k=LOWER(v.doctor);
  DROP TABLE cc_ai.capture_keys_next;

  -- Admissions: the headline cohort exactly as ccmain classifies it (headlineCtes: eligible specialty,
  -- OPP and DIALYSIS out, ER only with a captured advice in the same specialty 0-45 days before).
  DROP TABLE IF EXISTS cc_ai.admission_headline_next;
  CREATE TABLE cc_ai.admission_headline_next AS
  WITH headline_specialty AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(op_doc) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(LOWER(bi_doc)) END v,CASE WHEN COUNT(DISTINCT LOWER(bi_doc))>1 OR (COUNT(bi_doc)>0 AND COUNT(bi_doc)<COUNT(*)) THEN 1 ELSE 0 END conflict FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(op_doc)),
 er_department AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(LOWER(bi_doc)) END v,CASE WHEN COUNT(DISTINCT LOWER(bi_doc))>1 OR (COUNT(bi_doc)>0 AND COUNT(bi_doc)<COUNT(*)) THEN 1 ELSE 0 END conflict FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)),
 admission_scope AS (SELECT s.unit_key, s.doc_unit, a.registrationno, a.encounterno, a.admissiondate, a.facility, a.admission_from, a.ernumber, a.doctorname, a.speciality FROM (SELECT spr.* FROM (SELECT * FROM (SELECT * FROM care.admission_report d1a WHERE d1a.admissiondate::date<CAST(DATEADD(minute,330,GETDATE()) AS DATE)) ndx WHERE COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS') spr WHERE spr.admissiondate::date >= COALESCE(CASE LOWER(TRIM(spr.facility)) WHEN LOWER('CARE Hospital Hi-Tech City') THEN '2025-11-06'::date WHEN LOWER('CARE Hospital Banjara Hills') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital COPC') THEN '2026-05-22'::date WHEN LOWER('CARE Hospital,Nampally') THEN '2025-12-01'::date WHEN LOWER('CARE Hospital Malakpet') THEN '2026-05-29'::date WHEN LOWER('CARE Hospital Musheerabad') THEN '2026-05-28'::date WHEN LOWER('CARE Hospital Ramnagar-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Healthcity-Vizag') THEN '2026-08-24'::date WHEN LOWER('CARE Hospital Bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('Ramkrishna CARE Hospital-Raipur') THEN '2026-08-21'::date WHEN LOWER('CARE CHL Hospital-Indore') THEN '2026-08-17'::date END,'1900-01-01'::date) AND (spr.admissiondate::date >= '2026-12-01'::date OR COALESCE(CASE LOWER(TRIM(spr.facility)) WHEN LOWER('CARE Hospital Hi-Tech City') THEN LOWER('HITECH') WHEN LOWER('CARE Hospital Banjara Hills') THEN LOWER('BANJARA') WHEN LOWER('CARE Hospital COPC') THEN LOWER('BANJARA') WHEN LOWER('CARE Hospital,Nampally') THEN LOWER('NAMPALLY') WHEN LOWER('CARE Hospital Malakpet') THEN LOWER('Malakpet') WHEN LOWER('CARE Hospital Musheerabad') THEN LOWER('Musheerabad') WHEN LOWER('CARE Hospital Ramnagar-Vizag') THEN LOWER('Vizag') WHEN LOWER('CARE Hospital Healthcity-Vizag') THEN LOWER('Vizag') WHEN LOWER('CARE Hospital Bhubaneswar') THEN LOWER('Bhubaneswar') WHEN LOWER('Ramkrishna CARE Hospital-Raipur') THEN LOWER('Raipur') WHEN LOWER('CARE CHL Hospital-Indore') THEN LOWER('INDORE') END||'|'||LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(spr.doctorname),'[[:cntrl:]]',''),'  ',' '),'  ',' ')),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(op_doc)) FROM care.doc WHERE unit IS NOT NULL AND op_doc IS NOT NULL AND department_bi IS NOT NULL))) a JOIN (SELECT unit_key, LOWER(TRIM(octa_location)) loc, LOWER(TRIM(admission_facility)) adm, LOWER(TRIM(doctor_master_unit)) doc_unit FROM cc_ai.unit_map) s ON LOWER(TRIM(a.facility))=s.adm),
 admission_keys AS (SELECT a.*,a.admissiondate::date a_date,LOWER(TRIM(a.facility)) a_facility,COALESCE(LOWER(REPLACE(REPLACE(REGEXP_REPLACE(TRIM(a.doctorname),'[[:cntrl:]]',''),'  ',' '),'  ',' ')),'') a_doctor,COALESCE(LOWER(a.speciality),'') a_speciality,CASE WHEN NULLIF(TRIM(a.ernumber::varchar),'') IS NOT NULL THEN 1 ELSE 0 END is_er FROM admission_scope a),
 er_keys AS (SELECT DISTINCT unit_key,doc_unit,a_doctor,registrationno,a_date,a_facility,a_speciality FROM admission_keys WHERE is_er=1 AND registrationno IS NOT NULL),
 er_captured AS (SELECT s.unit_key,s.adm,CASE WHEN REGEXP_INSTR(TRIM(e.uhid::varchar),'^[0-9]{1,18}$')>0 THEN CAST(TRIM(e.uhid::varchar) AS BIGINT) END uhid_num,e.cons_date,sp.v dept_,COALESCE(sp.conflict,0) lookup_conflict FROM (SELECT spr.* FROM care.opd_captured_ultimate spr WHERE spr.cons_date::date >= COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN '2025-11-06'::date WHEN LOWER('banjaraip') THEN '2026-05-22'::date WHEN LOWER('banjaracopc') THEN '2026-05-22'::date WHEN LOWER('nampally') THEN '2025-12-01'::date WHEN LOWER('malakpet') THEN '2026-05-29'::date WHEN LOWER('musheerabad') THEN '2026-05-28'::date WHEN LOWER('vizag_ramnagar') THEN '2026-08-24'::date WHEN LOWER('vizag_healthcity') THEN '2026-08-24'::date WHEN LOWER('care hospital bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('ramkrishna care hospital-raipur') THEN '2026-08-21'::date WHEN LOWER('care chl hospital-indore') THEN '2026-08-17'::date END,'1900-01-01'::date) AND (spr.cons_date::date >= '2026-12-01'::date OR COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN LOWER('HITECH') WHEN LOWER('banjaraip') THEN LOWER('BANJARA') WHEN LOWER('banjaracopc') THEN LOWER('BANJARA') WHEN LOWER('nampally') THEN LOWER('NAMPALLY') WHEN LOWER('malakpet') THEN LOWER('Malakpet') WHEN LOWER('musheerabad') THEN LOWER('Musheerabad') WHEN LOWER('vizag_ramnagar') THEN LOWER('Vizag') WHEN LOWER('vizag_healthcity') THEN LOWER('Vizag') WHEN LOWER('care hospital bhubaneswar') THEN LOWER('Bhubaneswar') WHEN LOWER('ramkrishna care hospital-raipur') THEN LOWER('Raipur') WHEN LOWER('care chl hospital-indore') THEN LOWER('INDORE') END||'|'||LOWER(RTRIM(spr.doctor)),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(octa_doc)) FROM care.doc WHERE unit IS NOT NULL AND octa_doc IS NOT NULL AND department_bi IS NOT NULL))) e JOIN (SELECT unit_key, LOWER(TRIM(octa_location)) loc, LOWER(TRIM(admission_facility)) adm, LOWER(TRIM(doctor_master_unit)) doc_unit FROM cc_ai.unit_map) s ON LOWER(TRIM(e.location))=s.loc LEFT JOIN er_department sp ON sp.doc_unit=s.doc_unit AND sp.k=LOWER(e.doctor) WHERE e.rank_in_concat=1 AND COALESCE(LOWER(TRIM(e."captured by")),'') NOT IN ('purnika','sachin') AND e.admission=1 AND e.cons_date::date BETWEEN (SELECT MIN(admissiondate)::date-45 FROM admission_scope) AND (SELECT MAX(admissiondate)::date FROM admission_scope)),
 er_match AS (SELECT a.unit_key,a.registrationno r,a.a_date ad,a.a_facility fac,a.a_speciality spec_key,
 MAX(CASE WHEN e.dept_ IS NOT NULL AND e.dept_=ad.v THEN 1 ELSE 0 END) op_match,
 MAX(CASE WHEN e.lookup_conflict>0 THEN 1 ELSE 0 END) unknown_match
 FROM er_keys a LEFT JOIN headline_specialty ad ON ad.doc_unit=a.doc_unit AND ad.k=a.a_doctor JOIN er_captured e ON e.unit_key=a.unit_key AND e.adm=a.a_facility AND e.uhid_num=a.registrationno AND e.cons_date::date BETWEEN a.a_date-45 AND a.a_date GROUP BY a.unit_key,a.registrationno,a.a_date,a.a_facility,a.a_speciality),
 er_attribution AS (SELECT a.*,s.v headline_specialty,COALESCE(s.conflict,0) specialty_conflict,COALESCE(m.op_match,0) op_match,COALESCE(m.unknown_match,0) unknown_match
 FROM admission_keys a LEFT JOIN er_match m ON m.unit_key=a.unit_key AND m.r=a.registrationno AND m.ad=a.a_date AND m.fac=a.a_facility AND m.spec_key=a.a_speciality LEFT JOIN headline_specialty s ON s.doc_unit=a.doc_unit AND s.k=a.a_doctor),
 classified_admissions AS (SELECT a.*,
 CASE WHEN is_er=1 AND op_match=0 AND unknown_match=0 THEN 1 ELSE 0 END er_only,
 CASE WHEN is_er=1 AND op_match=0 AND unknown_match=1 THEN 1 ELSE 0 END attribution_unknown
 FROM er_attribution a),
 headline_admissions AS (SELECT a.*,CASE WHEN (headline_specialty IS NULL OR headline_specialty NOT IN ('anaesthesiology','clinical psychology','dental','dermatology','dietetics','dietician','dietitian','endocrinology','diabetology','interventional radiology','nuclear medicine','physiotherapy','psychiatry')) AND COALESCE(UPPER(TRIM(admission_from)),'') NOT IN ('OPP','DIALYSIS') AND er_only=0 AND attribution_unknown=0 THEN 1 ELSE 0 END eligible FROM classified_admissions a)
  SELECT unit_key, TRIM(encounterno::varchar) encounter_no, MAX(eligible) headline_eligible, MAX(er_only) er_only,
    MAX(attribution_unknown) attribution_unknown, MAX(headline_specialty) headline_specialty
  FROM headline_admissions GROUP BY 1, 2;
  DROP TABLE IF EXISTS cc_ai.admission_next;
  CREATE TABLE cc_ai.admission_next DISTKEY(uhid) SORTKEY(admission_date) AS
  SELECT a.*, COALESCE(h.headline_eligible, 0) AS headline_eligible, COALESCE(h.er_only, 0) AS er_only,
    COALESCE(h.attribution_unknown, 0) AS attribution_unknown, COALESCE(vm.department,'(unmapped)') AS department_label, COALESCE(vm.doctor,'(unmapped)') AS doctor_label
  FROM cc_ai.v_admission a JOIN (SELECT unit_key, LOWER(TRIM(octa_location)) loc, LOWER(TRIM(admission_facility)) adm, LOWER(TRIM(doctor_master_unit)) doc_unit FROM cc_ai.unit_map) s ON s.unit_key=a.unit_key
  LEFT JOIN cc_ai.admission_headline_next h ON h.unit_key=a.unit_key AND h.encounter_no=a.encounter_no
  LEFT JOIN (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(op_doc),' +',' ')) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doctor FROM care.doc GROUP BY 1,2) vm ON vm.doc_unit=s.doc_unit AND vm.k=LOWER(REGEXP_REPLACE(TRIM(a.doctor_name_raw),' +',' '));
  DROP TABLE cc_ai.admission_headline_next;

  -- OCTA advice with care.doc labels (lead side: octa_doc).
  DROP TABLE IF EXISTS cc_ai.advice_next;
  CREATE TABLE cc_ai.advice_next DISTKEY(uhid) SORTKEY(consult_date) AS
  SELECT c.*, COALESCE(lm.department,'(unmapped)') AS department_label, COALESCE(lm.doctor,'(unmapped)') AS doctor_label
  FROM cc_ai.v_advice c JOIN (SELECT unit_key, LOWER(TRIM(octa_location)) loc, LOWER(TRIM(admission_facility)) adm, LOWER(TRIM(doctor_master_unit)) doc_unit FROM cc_ai.unit_map) s ON s.unit_key=c.unit_key
  LEFT JOIN (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(REGEXP_REPLACE(TRIM(octa_doc),' +',' ')) k,CASE WHEN COUNT(bi_doc)=COUNT(*) AND COUNT(DISTINCT LOWER(bi_doc))=1 THEN MIN(INITCAP(bi_doc)) END department,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doctor FROM care.doc GROUP BY 1,2) lm ON lm.doc_unit=s.doc_unit AND lm.k=LOWER(REGEXP_REPLACE(TRIM(c.doctor_name_raw),' +',' '));

  -- Doctor by month, by ccmain's doctor label: consults, CTI consults, headline billed (eligible visits),
  -- admissions (OPP and dialysis out), headline admitted, advice and its outcomes.
  DROP TABLE IF EXISTS cc_ai.doctor_month_next;
  CREATE TABLE cc_ai.doctor_month_next SORTKEY(unit_key, month_start) AS
  WITH o AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', visit_date)::date month_start, MAX(department_label) department_label,
      SUM(counts_as_billed) consults, SUM(CASE WHEN counts_as_billed=1 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_consults, SUM(headline_eligible) headline_billed
    FROM cc_ai.opd_visit_next GROUP BY 1, 2, 3),
  a AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', admission_date)::date month_start, MAX(department_label) department_label,
      SUM(CASE WHEN is_dialysis=0 AND is_opp=0 THEN 1 ELSE 0 END) admissions, SUM(CASE WHEN is_dialysis=0 AND is_opp=0 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_admissions,
      SUM(headline_eligible) headline_admitted
    FROM cc_ai.admission_next GROUP BY 1, 2, 3),
  d AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', consult_date)::date month_start, MAX(department_label) department_label,
      SUM(admission_advised) advised, SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) advice_converted,
      SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) advice_lost, SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) advice_open
    FROM cc_ai.advice_next WHERE is_duplicate=0 GROUP BY 1, 2, 3),
  k AS (SELECT unit_key, doctor_label, month_start FROM o UNION SELECT unit_key, doctor_label, month_start FROM a UNION SELECT unit_key, doctor_label, month_start FROM d)
  SELECT k.unit_key, um.conversion_unit_key, k.doctor_label AS doctor, k.month_start, COALESCE(o.department_label, a.department_label, d.department_label) AS department,
    COALESCE(o.consults, 0) consults, COALESCE(o.cti_consults, 0) cti_consults, COALESCE(o.headline_billed, 0) headline_billed,
    COALESCE(a.admissions, 0) admissions, COALESCE(a.cti_admissions, 0) cti_admissions, COALESCE(a.headline_admitted, 0) headline_admitted,
    COALESCE(d.advised, 0) advised, COALESCE(d.advice_converted, 0) advice_converted, COALESCE(d.advice_lost, 0) advice_lost, COALESCE(d.advice_open, 0) advice_open
  FROM k JOIN cc_ai.unit_map um ON um.unit_key=k.unit_key
  LEFT JOIN o ON o.unit_key=k.unit_key AND o.doctor_label=k.doctor_label AND o.month_start=k.month_start
  LEFT JOIN a ON a.unit_key=k.unit_key AND a.doctor_label=k.doctor_label AND a.month_start=k.month_start
  LEFT JOIN d ON d.unit_key=k.unit_key AND d.doctor_label=k.doctor_label AND d.month_start=k.month_start;

  -- Department by month, by ccmain's department label: the same measures.
  DROP TABLE IF EXISTS cc_ai.specialty_month_next;
  CREATE TABLE cc_ai.specialty_month_next SORTKEY(unit_key, month_start) AS
  WITH o AS (SELECT unit_key, department_label, DATE_TRUNC('month', visit_date)::date month_start,
      SUM(counts_as_billed) consults, SUM(CASE WHEN counts_as_billed=1 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_consults, SUM(headline_eligible) headline_billed
    FROM cc_ai.opd_visit_next GROUP BY 1, 2, 3),
  a AS (SELECT unit_key, department_label, DATE_TRUNC('month', admission_date)::date month_start,
      SUM(CASE WHEN is_dialysis=0 AND is_opp=0 THEN 1 ELSE 0 END) admissions, SUM(CASE WHEN is_dialysis=0 AND is_opp=0 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_admissions,
      SUM(headline_eligible) headline_admitted
    FROM cc_ai.admission_next GROUP BY 1, 2, 3),
  d AS (SELECT unit_key, department_label, DATE_TRUNC('month', consult_date)::date month_start,
      SUM(admission_advised) advised, SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) advice_converted,
      SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) advice_lost, SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) advice_open
    FROM cc_ai.advice_next WHERE is_duplicate=0 GROUP BY 1, 2, 3),
  k AS (SELECT unit_key, department_label, month_start FROM o UNION SELECT unit_key, department_label, month_start FROM a UNION SELECT unit_key, department_label, month_start FROM d)
  SELECT k.unit_key, um.conversion_unit_key, k.department_label AS department, k.month_start,
    COALESCE(o.consults, 0) consults, COALESCE(o.cti_consults, 0) cti_consults, COALESCE(o.headline_billed, 0) headline_billed,
    COALESCE(a.admissions, 0) admissions, COALESCE(a.cti_admissions, 0) cti_admissions, COALESCE(a.headline_admitted, 0) headline_admitted,
    COALESCE(d.advised, 0) advised, COALESCE(d.advice_converted, 0) advice_converted, COALESCE(d.advice_lost, 0) advice_lost, COALESCE(d.advice_open, 0) advice_open
  FROM k JOIN cc_ai.unit_map um ON um.unit_key=k.unit_key
  LEFT JOIN o ON o.unit_key=k.unit_key AND o.department_label=k.department_label AND o.month_start=k.month_start
  LEFT JOIN a ON a.unit_key=k.unit_key AND a.department_label=k.department_label AND a.month_start=k.month_start
  LEFT JOIN d ON d.unit_key=k.unit_key AND d.department_label=k.department_label AND d.month_start=k.month_start;

  -- SLM by advice month: ccmain's lead outcomes only (duplicates out, pipeline cohort rule).
  DROP TABLE IF EXISTS cc_ai.slm_month_next;
  CREATE TABLE cc_ai.slm_month_next SORTKEY(unit_key, month_start) AS
  SELECT unit_key, MAX(conversion_unit_key) conversion_unit_key, LOWER(TRIM(slm)) slm_key, MAX(slm) slm,
    DATE_TRUNC('month', consult_date)::date month_start, COUNT(*) advised,
    SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) converted, SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) lost,
    SUM(CASE WHEN lead_outcome='Aged out' THEN 1 ELSE 0 END) aged_out, SUM(CASE WHEN lead_outcome='Not counted' THEN 1 ELSE 0 END) not_counted,
    SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) open_leads
  FROM cc_ai.advice_next WHERE admission_advised=1 AND is_duplicate=0 AND COALESCE(TRIM(slm), '') <> '' GROUP BY 1, 3, 5;

  DROP TABLE IF EXISTS cc_ai.refresh_log_next;
  CREATE TABLE cc_ai.refresh_log_next AS
  SELECT GETDATE() AS refreshed_at, (SELECT MAX(visit_date) FROM cc_ai.opd_visit_next) AS opd_through,
    (SELECT MAX(admission_date) FROM cc_ai.admission_next) AS admission_through, (SELECT MAX(consult_date) FROM cc_ai.advice_next) AS advice_through;

  -- EMR consultation notes (owner, 4 Dec 2026): the clinical text for analysts and admins only. Not in
  -- the masked copy. Patient name, date of birth and phone are left out (age in years instead), and a
  -- phone number written inside the text is replaced by [phone].
  DROP TABLE IF EXISTS cc_ai.emr_note_next;
  CREATE TABLE cc_ai.emr_note_next DISTKEY(uhid) SORTKEY(encounter_date) AS
  SELECT u.unit_key, u.unit, u.cluster, u.conversion_unit_key, e.encounterdate::date AS encounter_date,
    TRIM(e.registrationno::varchar) AS uhid, e.gender AS sex,
    CASE WHEN e.dateofbirth IS NOT NULL THEN DATEDIFF(year, e.dateofbirth, e.encounterdate) END AS age_years,
    UPPER(REGEXP_REPLACE(TRIM(e.doctorname),' +',' ')) AS doctor, UPPER(TRIM(e.department)) AS department,
    REGEXP_REPLACE(e.chiefcomplaints,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS chief_complaints,
    REGEXP_REPLACE(e.history,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS history,
    REGEXP_REPLACE(e.pasthistory,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS past_history,
    REGEXP_REPLACE(e.examination,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS examination,
    REGEXP_REPLACE(e.provisionaldiagnosis,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS provisional_diagnosis,
    REGEXP_REPLACE(e.diagnosis,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS diagnosis,
    REGEXP_REPLACE(e.planofcare,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS plan_of_care,
    REGEXP_REPLACE(e.medicationadvice,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS medication_advice,
    e.surgery_name, e.admission_advised_type, e.follow_up_date,
    e.lab_advised, e.ct_scan_advised, e.mri_advised, e.pet_scan_advised, e.usg_advised, e.xray_advised
  FROM care.emr e JOIN cc_ai.unit_map u ON LOWER(TRIM(e.facilityname))=LOWER(TRIM(u.admission_facility));

  -- OCTA tickets, CARE units only. The unit is OCTA's own; when OCTA left it blank (130,373 tickets to
  -- 3 Dec 2026, almost all Hitech's) it comes from the patient's prescription capture (care.vision) 3 days
  -- before to 7 days after the ticket, when that names one unit, else the creator's latest OCTA location.
  -- On tickets that do carry a unit both rules agree with it 99.98% of the time (owner, 4 Dec 2026:
  -- map in the connector tables only; octa.ticket is not changed).
  DROP TABLE IF EXISTS cc_ai.octa_ticket_next;
  CREATE TABLE cc_ai.octa_ticket_next DISTKEY(uhid) SORTKEY(unit_key, ticket_date) AS
  WITH t AS (
    SELECT t.*, NULLIF(TRIM(t.unit),'') AS raw_unit, TRIM(t.uhid::varchar) AS uh, DATEADD(minute,330,t.ticket_date_utc)::date AS td
    FROM octa.ticket t),
  vm AS (
    SELECT t.ticket_id, MIN(v.location) AS loc
    FROM t JOIN (SELECT DISTINCT TRIM(uhid::varchar) AS uhid, "date"::date AS d, TRIM(location) AS location FROM care.vision) v
      ON v.uhid=t.uh AND v.d BETWEEN t.td-3 AND t.td+7
    WHERE t.raw_unit IS NULL GROUP BY 1 HAVING COUNT(DISTINCT LOWER(v.location))=1),
  rep AS (
    SELECT rep_id, location FROM (SELECT rep_id, NULLIF(TRIM(location),'') AS location,
      ROW_NUMBER() OVER (PARTITION BY rep_id ORDER BY snapshot_date DESC) rn FROM octa.representative_daily) x WHERE rn=1),
  m AS (
    SELECT t.*, COALESCE(t.raw_unit, vm.loc, rep.location) AS mapped_unit,
      CASE WHEN t.raw_unit IS NOT NULL THEN 'octa' WHEN vm.loc IS NOT NULL THEN 'prescription' WHEN rep.location IS NOT NULL THEN 'creator' END AS unit_source
    FROM t LEFT JOIN vm ON vm.ticket_id=t.ticket_id LEFT JOIN rep ON rep.rep_id=t.creator_id)
  SELECT m.ticket_id, m.uh AS uhid, m.raw_unit AS octa_unit, u.unit_key, u.unit, m.unit_source::varchar(12) AS unit_source,
    m.td AS ticket_date, m.stage_name, m.substage_code, m.status, m.probability,
    m.specialty, UPPER(REGEXP_REPLACE(TRIM(m.doctor_name),' +',' ')) AS doctor, m.admission_advice,
    m.assigned_names, m.creator_name, DATEADD(minute,330,m.modified_utc) AS modified_ist, m.last_activity
  FROM m JOIN cc_ai.unit_map u ON LOWER(TRIM(m.mapped_unit))=LOWER(TRIM(u.octa_location));

  -- Prescription reads (care.vision: OCTA's Vision AI read of each captured prescription). Analysts
  -- only, not in the masked copy. Name, phone and gender left out; remarks are the doctor's written
  -- plan/advice, with <br/> turned into ' / ' and phone numbers replaced by [phone]. Lead columns come
  -- from cc_ai.advice on unit, UHID, consult date and doctor (admission-advised leads, duplicates out).
  DROP TABLE IF EXISTS cc_ai.prescription_read_next;
  CREATE TABLE cc_ai.prescription_read_next DISTKEY(uhid) SORTKEY(consult_date) AS
  SELECT DISTINCT u.unit_key, u.unit, u.cluster, u.conversion_unit_key, v."date"::date AS consult_date,
    TRIM(v.uhid::varchar) AS uhid, UPPER(REGEXP_REPLACE(TRIM(v.doctor),' +',' ')) AS doctor, UPPER(TRIM(v.department)) AS department,
    NULLIF(TRIM(v.admissiontype),'None') AS admission_type,
    CASE WHEN v.admissiontype IN ('Surgery','MM','DC') THEN 1 ELSE 0 END AS admission_advised,
    CASE WHEN v.ctscan='1' THEN 1 ELSE 0 END AS ct, CASE WHEN v.mri='1' THEN 1 ELSE 0 END AS mri,
    CASE WHEN v.petct='1' THEN 1 ELSE 0 END AS petct, CASE WHEN v.usg='1' THEN 1 ELSE 0 END AS usg,
    CASE WHEN v.xray='1' THEN 1 ELSE 0 END AS xray, CASE WHEN v.lab='1' THEN 1 ELSE 0 END AS lab,
    CASE WHEN v.ispharmacy='Pharmacy Advised' THEN 1 ELSE 0 END AS pharmacy,
    NULLIF(TRIM(v.service_name),'') AS service_name,
    CASE WHEN LOWER(TRIM(COALESCE(v.remarks,''))) IN ('','none','nil','-','.','..','no','1','na','n/a') THEN NULL
      ELSE REGEXP_REPLACE(REGEXP_REPLACE(TRIM(v.remarks),'<br */?>',' / '),'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') END AS remarks,
    a.lead_outcome, a.slm, CASE WHEN a.unit_key IS NOT NULL THEN 1 ELSE 0 END AS has_capture
  FROM care.vision v JOIN cc_ai.unit_map u ON LOWER(TRIM(v.location))=LOWER(TRIM(u.octa_location))
  LEFT JOIN (SELECT unit_key, uhid, consult_date, doctor,
      MAX(CASE WHEN admission_advised=1 AND is_duplicate=0 THEN lead_outcome END) AS lead_outcome, MAX(slm) AS slm
    FROM cc_ai.advice_next GROUP BY 1, 2, 3, 4) a
    ON a.unit_key=u.unit_key AND a.uhid=TRIM(v.uhid::varchar) AND a.consult_date=v."date"::date
    AND a.doctor=UPPER(REGEXP_REPLACE(TRIM(v.doctor),' +',' '));

  -- One row per advised service on a prescription read: the named procedure (service_name, mostly on
  -- Surgery advice) with its family, plus each diagnostic/pharmacy flag as its own row.
  DROP TABLE IF EXISTS cc_ai.prescription_service_next;
  CREATE TABLE cc_ai.prescription_service_next DISTKEY(uhid) SORTKEY(consult_date) AS
  WITH p AS (SELECT * FROM cc_ai.prescription_read_next)
  SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type,
    lead_outcome, slm, service_name AS service,
    CASE
      WHEN UPPER(service_name) ~ 'PTCA|ANGIOPLASTY|STENT IMPLANTATION|CORONARY STENT' THEN 'PTCA'
      WHEN UPPER(service_name) ~ 'ANGIOGRAM|ANGIOGRAPHY|CHECK ANGIO|(^|[^A-Z])CAG([^A-Z]|$)' THEN 'CAG / angiogram'
      WHEN UPPER(service_name) ~ '(^|[^A-Z])(EPS|RFA)([^A-Z]|$)|EP STUDY|(CARDIAC|AF|SVT|VT) ABLATION' THEN 'EP study'
      WHEN UPPER(service_name) ~ 'CABG|(^|[^A-Z])(MVR|AVR|DVR|MICS|VSD)([^A-Z]|$)|VALVE REPLACEMENT|BENTALL|OPEN HEART|ASD SURGICAL' THEN 'CABG / cardiac surgery'
      WHEN UPPER(service_name) ~ 'PACEMAKER|AICD|(^|[^A-Z])(ICD|PPI|CRT-?[DP]?)([^A-Z]|$)|PG CHANGE|ASD CLOSURE|DEVICE CLOSURE|TAVI|TAVR' THEN 'Device'
      ELSE 'Other surgery' END AS service_family
  FROM p WHERE service_name IS NOT NULL
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'CT', 'CT' FROM p WHERE ct=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'MRI', 'MRI' FROM p WHERE mri=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'PET-CT', 'PET' FROM p WHERE petct=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'USG', 'USG' FROM p WHERE usg=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'X-ray', 'X-ray' FROM p WHERE xray=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'Lab', 'Lab' FROM p WHERE lab=1
  UNION ALL SELECT unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, doctor, department, admission_type, lead_outcome, slm, 'Pharmacy', 'Pharmacy' FROM p WHERE pharmacy=1;

-- SWAP: prescription_read, prescription_service   (analysts only; do NOT add to MASKED)
-- DOC: prescription_read (analysts only): one row per OCTA Vision AI prescription read (care.vision, Nov 2025 on; units from their OCTA start). unit_key, consult_date, uhid, doctor, department, admission_type (Surgery/MM/DC/OPP), admission_advised, ct, mri, petct, usg, xray, lab, pharmacy (0/1), service_name (named procedure, mostly on Surgery advice), remarks (doctor's written plan/advice, ' / ' separated), lead_outcome, slm (from advice when an admission lead matches), has_capture. prescription_service: one row per advised service: same keys + service, service_family (PTCA, CAG / angiogram, EP study, CABG / cardiac surgery, Device, Other surgery, CT, MRI, PET, USG, X-ray, Lab, Pharmacy). PTCA advice = service_family='PTCA'. Search remarks with ILIKE after filtering unit, department and dates.

  -- Lead follow-up (owner, 4 Dec 2026): one row per advised lead (duplicates out), with its OCTA ticket,
  -- calls, the next follow-up from OCTA's rescheduler only, and comments. Analysts only (comment text):
  -- not in the masked copy. A lead's ticket: same unit and patient, ticketed 3 days before to 7 days
  -- after the consult, the admission ticket (Surgery, MM, DC) first, then the closest date. Tickets OCTA
  -- left without a unit (mostly Hitech's) carry the unit octa_ticket gives them.
  -- The next follow-up is the latest-created rescheduler row of the ticket (= OCTA's ticket.rescheduler_utc).
  DROP TABLE IF EXISTS cc_ai.lead_followup_next;
  CREATE TABLE cc_ai.lead_followup_next DISTKEY(uhid) SORTKEY(unit_key, consult_date) AS
  WITH l AS (
    SELECT unit_key, conversion_unit_key, consult_date, uhid, department, department_label, doctor_label, slm,
      lead_outcome, last_activity_date, call_disposition, lead_disposition
    FROM cc_ai.advice_next WHERE admission_advised=1 AND is_duplicate=0),
  ln AS (
    SELECT u.unit_key, TRIM(c.uhid::varchar) uhid, c.cons_date::date consult_date, UPPER(TRIM(c.department)) department,
      MAX(TRIM(c.note)) note
    FROM (SELECT spr.* FROM care.octa_list_leads spr WHERE spr.cons_date::date >= COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN '2025-11-06'::date WHEN LOWER('banjaraip') THEN '2026-05-22'::date WHEN LOWER('banjaracopc') THEN '2026-05-22'::date WHEN LOWER('nampally') THEN '2025-12-01'::date WHEN LOWER('malakpet') THEN '2026-05-29'::date WHEN LOWER('musheerabad') THEN '2026-05-28'::date WHEN LOWER('vizag_ramnagar') THEN '2026-08-24'::date WHEN LOWER('vizag_healthcity') THEN '2026-08-24'::date WHEN LOWER('care hospital bhubaneswar') THEN '2026-08-29'::date WHEN LOWER('ramkrishna care hospital-raipur') THEN '2026-08-21'::date WHEN LOWER('care chl hospital-indore') THEN '2026-08-17'::date END,'1900-01-01'::date) AND (spr.cons_date::date >= '2026-12-01'::date OR COALESCE(CASE LOWER(TRIM(spr.location)) WHEN LOWER('hitech') THEN LOWER('HITECH') WHEN LOWER('banjaraip') THEN LOWER('BANJARA') WHEN LOWER('banjaracopc') THEN LOWER('BANJARA') WHEN LOWER('nampally') THEN LOWER('NAMPALLY') WHEN LOWER('malakpet') THEN LOWER('Malakpet') WHEN LOWER('musheerabad') THEN LOWER('Musheerabad') WHEN LOWER('vizag_ramnagar') THEN LOWER('Vizag') WHEN LOWER('vizag_healthcity') THEN LOWER('Vizag') WHEN LOWER('care hospital bhubaneswar') THEN LOWER('Bhubaneswar') WHEN LOWER('ramkrishna care hospital-raipur') THEN LOWER('Raipur') WHEN LOWER('care chl hospital-indore') THEN LOWER('INDORE') END||'|'||LOWER(RTRIM(spr.doctor)),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(octa_doc)) FROM care.doc WHERE unit IS NOT NULL AND octa_doc IS NOT NULL AND department_bi IS NOT NULL))) c JOIN cc_ai.unit_map u ON LOWER(TRIM(c.location))=LOWER(TRIM(u.octa_location))
    WHERE c.admission=1 AND NULLIF(TRIM(c.note),'') IS NOT NULL AND c.note NOT IN ('nan','NaN','None')
    GROUP BY 1, 2, 3, 4),
  tk AS (
    SELECT l.unit_key, l.uhid, l.consult_date, l.department, t.ticket_id,
      ROW_NUMBER() OVER (PARTITION BY l.unit_key, l.uhid, l.consult_date, l.department
        ORDER BY CASE WHEN t.admission_advice IN ('Surgery','MM','DC') THEN 0 ELSE 1 END,
          ABS(DATEDIFF(day, l.consult_date, t.ticket_date)), t.ticket_date, t.ticket_id) rn
    FROM l JOIN cc_ai.octa_ticket_next t ON t.unit_key=l.unit_key AND t.uhid=l.uhid
      AND t.ticket_date BETWEEN l.consult_date-3 AND l.consult_date+7),
  tk1 AS (SELECT * FROM tk WHERE rn=1),
  rs AS (
    SELECT ticket_id, DATEADD(minute,330,scheduled_utc) next_followup_at, completed, title,
      COUNT(*) OVER (PARTITION BY ticket_id) reschedules,
      ROW_NUMBER() OVER (PARTITION BY ticket_id ORDER BY created_utc DESC, scheduled_utc DESC) rn
    FROM octa.rescheduler WHERE ticket_id IN (SELECT ticket_id FROM tk1)),
  ca AS (
    SELECT ticket_id, COUNT(*) calls_total, MAX(DATEADD(minute,330,call_utc)) last_call_at
    FROM octa.call WHERE ticket_id IN (SELECT ticket_id FROM tk1) GROUP BY 1),
  nt AS (
    SELECT ticket_id, note_text, COUNT(*) OVER (PARTITION BY ticket_id) ticket_notes,
      ROW_NUMBER() OVER (PARTITION BY ticket_id ORDER BY note_utc DESC, note_id DESC) rn
    FROM octa.note WHERE ticket_id IN (SELECT ticket_id FROM tk1) AND NULLIF(TRIM(note_text),'') IS NOT NULL)
  SELECT l.unit_key, l.conversion_unit_key, l.consult_date, l.uhid, l.department_label, l.doctor_label, l.slm,
    l.lead_outcome, l.lead_disposition, tk1.ticket_id, l.last_activity_date, l.call_disposition AS last_call_disposition,
    ca.last_call_at, COALESCE(ca.calls_total, 0) AS calls_total,
    CASE WHEN rs.ticket_id IS NOT NULL THEN 1 ELSE 0 END AS has_followup,
    rs.next_followup_at, rs.title AS followup_reason, COALESCE(rs.reschedules, 0) AS reschedules,
    CASE WHEN rs.completed THEN 1 ELSE 0 END AS followup_completed,
    CASE WHEN rs.ticket_id IS NOT NULL AND NOT rs.completed AND l.lead_outcome='Open'
      AND rs.next_followup_at::date < DATEADD(minute,330,GETDATE())::date
      THEN DATEDIFF(day, rs.next_followup_at::date, DATEADD(minute,330,GETDATE())::date) ELSE 0 END AS followup_overdue_days,
    REGEXP_REPLACE(ln.note,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS lead_remark,
    REGEXP_REPLACE(COALESCE(nt.note_text, ln.note),'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]') AS latest_comment,
    (CASE WHEN ln.note IS NOT NULL THEN 1 ELSE 0 END) + COALESCE(nt.ticket_notes, 0) AS comments_count
  FROM l
  LEFT JOIN ln ON ln.unit_key=l.unit_key AND ln.uhid=l.uhid AND ln.consult_date=l.consult_date AND ln.department=l.department
  LEFT JOIN tk1 ON tk1.unit_key=l.unit_key AND tk1.uhid=l.uhid AND tk1.consult_date=l.consult_date AND tk1.department=l.department
  LEFT JOIN rs ON rs.ticket_id=tk1.ticket_id AND rs.rn=1
  LEFT JOIN ca ON ca.ticket_id=tk1.ticket_id
  LEFT JOIN nt ON nt.ticket_id=tk1.ticket_id AND nt.rn=1;

  -- Lead comments, one row each: the captured row's remark (no time or author in the source) and the
  -- OCTA ticket's notes with their author. Analysts only. Phone numbers become [phone].
  DROP TABLE IF EXISTS cc_ai.lead_notes_next;
  CREATE TABLE cc_ai.lead_notes_next DISTKEY(uhid) SORTKEY(unit_key, consult_date) AS
  WITH rep AS (
    SELECT rep_id, full_name FROM (SELECT rep_id, full_name,
      ROW_NUMBER() OVER (PARTITION BY rep_id ORDER BY snapshot_date DESC) rn FROM octa.representative_daily) x WHERE rn=1)
  SELECT f.unit_key, f.uhid, f.consult_date, f.department_label, f.slm, f.ticket_id, NULL::timestamp AS note_at,
    NULL::varchar(256) AS author, 'lead remark'::varchar(16) AS source, f.lead_remark AS note_text
  FROM cc_ai.lead_followup_next f WHERE f.lead_remark IS NOT NULL
  UNION ALL
  SELECT f.unit_key, f.uhid, f.consult_date, f.department_label, f.slm, f.ticket_id, DATEADD(minute,330,n.note_utc),
    COALESCE(rep.full_name, n.creator_id), 'ticket note',
    REGEXP_REPLACE(n.note_text,'([+]?91[- ]?)?[6-9][0-9]{9}','[phone]')
  FROM cc_ai.lead_followup_next f JOIN octa.note n ON n.ticket_id=f.ticket_id
  LEFT JOIN rep ON rep.rep_id=n.creator_id
  WHERE NULLIF(TRIM(n.note_text),'') IS NOT NULL;

-- DOC:
-- Follow-up and comments (analysts only; tables lead_followup, lead_notes, rebuilt daily).
-- lead_followup: one row per advised lead (duplicates out): unit_key, consult_date, uhid, department_label, doctor_label, slm, lead_outcome, lead_disposition, ticket_id, last_activity_date, last_call_disposition, last_call_at, calls_total, has_followup, next_followup_at (OCTA rescheduler only, IST), followup_reason, reschedules, followup_completed, followup_overdue_days (open leads), lead_remark, latest_comment, comments_count.
-- lead_notes: unit_key, uhid, consult_date, department_label, slm, ticket_id, note_at, author, source ('lead remark' has no time or author; 'ticket note'), note_text.
-- A follow-up date exists only when the SLM rescheduled.

-- Builder B: clinical procedure views for cc_ai.refresh_daily(). Place AFTER emr_note_next, advice_next,
-- admission_next and opd_visit_next are built. Add procedure_billed, lead_procedure, patient_journey to TABLES.
-- Calibrated 4 Dec 2026: Hitech, invoices 1-30 Nov 2026, PTCA = 38 encounters, procedure net 55,18,813
-- (1VD 26, 2VD 9, 3VD 1, other 2; CTI 31), matching Ritesh's 4 Dec analysis. POBA (4) is its own family.
-- care's master UHIDs carry '.0' or 'nan'; normalised with SPLIT_PART(uhid,'.',1).
--
-- DOC:
-- procedure_billed (analysts): one row per encounter x procedure_family from billing procedure lines
--   (cardiology, CTVS, vascular, neuro-intervention; stents, wires and consumables excluded):
--   PTCA, POBA, CAG, Device, EP study/ablation, IVUS/OCT/FFR/IVL, Cardiac surgery, Peripheral intervention,
--   Neuro intervention, Vascular surgery. vessels 1VD/2VD/3VD from the service name; procedure_net = net of
--   those lines only (not the whole bill); first_invoice_date; rendering/advising/consulting doctor; payor_group.
-- lead_procedure: each advised lead (is_duplicate=0) with what the patient had billed at the same conversion
--   unit from 15 days before to 90 days after the consult: first_procedure_family, vessels, days_to_procedure
--   (negative = billed before the advice was logged), procedure_families, had_ptca, admitted.
-- patient_journey: one row per unit and UHID: first_seen, consults, admissions, advice, procedures, ptca,
--   total_billed_net (from Nov 2025), last payor, emr_notes. History starts Nov 2025.
--
-- MASKED: patient_journey, lead_procedure (no text, no billing lines). procedure_billed analysts only.

  DROP TABLE IF EXISTS cc_ai.procedure_billed_next;
  CREATE TABLE cc_ai.procedure_billed_next DISTKEY(uhid) SORTKEY(first_invoice_date) AS
  WITH f AS (
    SELECT b.unit_key, b.conversion_unit_key, NULLIF(SPLIT_PART(b.uhid, '.', 1), 'nan') AS uhid, b.encounter_no, b.opip, b.invoice_date, b.admission_date, b.department,
      b.under_package, b.rendering_doctor, b.advising_doctor, b.consulting_doctor, b.payor_type, b.payor_group, b.net_amount,
      CASE
      WHEN b.service_name ~* 'guide wire|additional|implantation charges|equipment|rent|asst cardiologist|maint|physiotherapy' THEN NULL
      WHEN b.service_name ~* '(^|[^a-z])poba([^a-z]|$)' THEN 'POBA'
      WHEN b.service_name ~* 'ptca|coronary (balloon )?angioplasty|angiography with angioplasty' AND b.service_name !~* 'peripheral' THEN 'PTCA'
      WHEN b.service_name ~* 'ivus|i v u s|optical coherence|(^|[^a-z])oct([^a-z]|$)|(^|[^a-z])ffr([^a-z]|$)|(^|[^a-z])ivl([^a-z]|$)|lithotripsy' THEN 'IVUS/OCT/FFR/IVL'
      WHEN b.service_name ~* 'pacemaker|pace maker|pacing|aicd|(^|[^a-z])crt|combo device|device|asd|vsd|(^|[^a-z])pda([^a-z]|$)|pg change' AND b.service_name !~* '(^|[^a-z])tpi' THEN 'Device'
      WHEN b.department='CARDIOLOGY' AND b.service_name ~* 'ep study|(^|[^a-z])eps([^a-z]|$)|ablation|mapping' THEN 'EP study/ablation'
      WHEN b.service_name ~* 'cabg|(^|[^a-z])(mvr|avr|dvr)([^a-z]|$)|valve replacement|bentall|tavi|tavr' THEN 'Cardiac surgery'
      WHEN b.service_name ~* 'peripheral|(^|[^a-z])pta([^a-z]|$)|fistuloplasty' THEN 'Peripheral intervention'
      WHEN b.service_name ~* 'cerebral angio|coil|embolis|thrombectomy' THEN 'Neuro intervention'
      WHEN b.department='CARDIOLOGY' AND b.service_name ~* 'angiogra|angio[. ]|(^|[^a-z])cag([^a-z]|$)|(^|[^a-z])lhc([^a-z]|$)|dx cat' THEN 'CAG'
      WHEN b.department='VASCULAR & ENDOVASCULAR SURGERY' AND b.service_name ~* 'surgeon[)]|fistula|varicose|cat [0-9]+' AND b.service_name !~* 'asst|anesthetist|operation theatre' THEN 'Vascular surgery'
    END AS procedure_family,
      CASE WHEN b.service_name ~* '3 ?vd|triple' THEN 3 WHEN b.service_name ~* '2 ?vd|2 stent|double vessel' THEN 2 WHEN b.service_name ~* '1 ?vd|single vessel|1 stent' THEN 1 END AS vrank
    FROM cc_ai.billing b
    WHERE b.invoice_date >= '2025-11-01'
      AND b.department IN ('CARDIOLOGY','CARDIOTHORACIC SURGERY','VASCULAR & ENDOVASCULAR SURGERY','INTERVENTION NEURO RADIOLOGY'))
  SELECT unit_key, MAX(conversion_unit_key) AS conversion_unit_key, uhid, encounter_no, MAX(opip) AS opip,
    MIN(invoice_date) AS first_invoice_date, MIN(admission_date) AS admission_date, procedure_family,
    CASE MAX(vrank) WHEN 3 THEN '3VD' WHEN 2 THEN '2VD' WHEN 1 THEN '1VD' END AS vessels,
    UPPER(TRIM(MAX(rendering_doctor))) AS rendering_doctor, UPPER(TRIM(MAX(advising_doctor))) AS advising_doctor,
    UPPER(TRIM(MAX(consulting_doctor))) AS consulting_doctor, MAX(department) AS department,
    MAX(payor_type) AS payor_type, MAX(payor_group) AS payor_group, COUNT(*) AS lines,
    SUM(net_amount) AS procedure_net, MAX(CASE WHEN under_package='Yes' THEN 1 ELSE 0 END) AS under_package
  FROM f WHERE procedure_family IS NOT NULL
  GROUP BY unit_key, uhid, encounter_no, procedure_family
  ;

  DROP TABLE IF EXISTS cc_ai.lead_procedure_next;
  CREATE TABLE cc_ai.lead_procedure_next DISTKEY(uhid) SORTKEY(consult_date) AS
  WITH a AS (
    SELECT unit_key, conversion_unit_key, consult_date, uhid, department, doctor, department_label, doctor_label, slm,
      advice_type, lead_outcome, estimate_value, payor_group
    FROM cc_ai.advice_next WHERE admission_advised=1 AND is_duplicate=0),
  m AS (
    SELECT a.unit_key, a.consult_date, a.uhid, a.department, a.doctor, p.procedure_family, p.vessels, p.procedure_net,
      COALESCE(p.admission_date, p.first_invoice_date) AS procedure_date,
      ROW_NUMBER() OVER (PARTITION BY a.unit_key, a.consult_date, a.uhid, a.department, a.doctor
        ORDER BY COALESCE(p.admission_date, p.first_invoice_date), CASE p.procedure_family WHEN 'PTCA' THEN 1 WHEN 'Cardiac surgery' THEN 2 WHEN 'Device' THEN 3 ELSE 9 END) AS rn
    FROM a JOIN cc_ai.procedure_billed_next p ON p.conversion_unit_key=a.conversion_unit_key AND p.uhid=a.uhid
      AND COALESCE(p.admission_date, p.first_invoice_date) BETWEEN a.consult_date-15 AND a.consult_date+90),
  agg AS (
    SELECT unit_key, consult_date, uhid, department, doctor, COUNT(*) AS procedures,
      LISTAGG(DISTINCT procedure_family, ', ') WITHIN GROUP (ORDER BY procedure_family) AS procedure_families,
      MAX(CASE WHEN procedure_family='PTCA' THEN 1 ELSE 0 END) AS had_ptca, SUM(procedure_net) AS procedure_net_total
    FROM m GROUP BY 1, 2, 3, 4, 5),
  adm AS (
    SELECT DISTINCT a.unit_key, a.consult_date, a.uhid, a.department, a.doctor
    FROM a JOIN cc_ai.admission_next x ON x.conversion_unit_key=a.conversion_unit_key AND x.uhid=a.uhid
      AND x.admission_date BETWEEN a.consult_date-15 AND a.consult_date+90 AND x.is_dialysis=0 AND x.is_opp=0)
  SELECT a.*, f.procedure_family AS first_procedure_family, f.vessels AS first_procedure_vessels,
    f.procedure_date AS first_procedure_date, DATEDIFF(day, a.consult_date, f.procedure_date) AS days_to_procedure,
    COALESCE(g.procedures, 0) AS procedures, g.procedure_families, COALESCE(g.had_ptca, 0) AS had_ptca,
    g.procedure_net_total, CASE WHEN d.uhid IS NOT NULL THEN 1 ELSE 0 END AS admitted
  FROM a
  LEFT JOIN m f ON f.rn=1 AND f.unit_key=a.unit_key AND f.consult_date=a.consult_date AND f.uhid=a.uhid AND f.department=a.department AND f.doctor=a.doctor
  LEFT JOIN agg g ON g.unit_key=a.unit_key AND g.consult_date=a.consult_date AND g.uhid=a.uhid AND g.department=a.department AND g.doctor=a.doctor
  LEFT JOIN adm d ON d.unit_key=a.unit_key AND d.consult_date=a.consult_date AND d.uhid=a.uhid AND d.department=a.department AND d.doctor=a.doctor
  ;

  DROP TABLE IF EXISTS cc_ai.patient_journey_next;
  CREATE TABLE cc_ai.patient_journey_next DISTKEY(uhid) SORTKEY(unit_key) AS
  WITH v AS (
    SELECT unit_key, uhid, MIN(visit_date) AS first_visit, MAX(visit_date) AS last_visit, COUNT(*) AS consults
    FROM cc_ai.opd_visit_next GROUP BY 1, 2),
  vp AS (
    SELECT unit_key, uhid, payor_type, payor_group FROM (
      SELECT unit_key, uhid, payor_type, payor_group, ROW_NUMBER() OVER (PARTITION BY unit_key, uhid ORDER BY visit_date DESC) AS rn
      FROM cc_ai.opd_visit_next) z WHERE rn=1),
  a AS (
    SELECT unit_key, uhid, MIN(admission_date) AS first_admission, MAX(admission_date) AS last_admission_date, COUNT(*) AS admissions
    FROM cc_ai.admission_next WHERE is_dialysis=0 AND is_opp=0 GROUP BY 1, 2),
  d AS (
    SELECT unit_key, uhid, MIN(consult_date) AS first_advice, MAX(consult_date) AS last_advice, COUNT(*) AS advice_count,
      SUM(admission_advised) AS admission_advised
    FROM cc_ai.advice_next WHERE is_duplicate=0 GROUP BY 1, 2),
  p AS (
    SELECT unit_key, uhid, COUNT(*) AS procedures,
      SUM(CASE WHEN procedure_family IN ('PTCA','POBA','CAG','Device','EP study/ablation','IVUS/OCT/FFR/IVL') THEN 1 ELSE 0 END) AS cath_procedures,
      SUM(CASE WHEN procedure_family='PTCA' THEN 1 ELSE 0 END) AS ptca, MAX(first_invoice_date) AS last_procedure_date,
      SUM(procedure_net) AS procedure_net
    FROM cc_ai.procedure_billed_next GROUP BY 1, 2),
  bl AS (
    SELECT unit_key, NULLIF(SPLIT_PART(uhid, '.', 1), 'nan') AS uhid, SUM(net_amount) AS total_billed_net
    FROM cc_ai.billing WHERE invoice_date >= '2025-11-01' GROUP BY 1, 2),
  e AS (
    SELECT unit_key, uhid, COUNT(*) AS emr_notes, MIN(encounter_date) AS first_emr_date, MAX(encounter_date) AS last_emr_date FROM cc_ai.emr_note_next GROUP BY 1, 2),
  k AS (
    SELECT unit_key, uhid FROM v UNION SELECT unit_key, uhid FROM a UNION SELECT unit_key, uhid FROM d
    UNION SELECT unit_key, uhid FROM p UNION SELECT unit_key, uhid FROM e)
  SELECT k.unit_key, um.conversion_unit_key, k.uhid,
    LEAST(COALESCE(v.first_visit, '2099-12-31'), COALESCE(a.first_admission, '2099-12-31'), COALESCE(d.first_advice, '2099-12-31'), COALESCE(e.first_emr_date, '2099-12-31'))::date AS first_seen,
    GREATEST(COALESCE(v.last_visit, '1900-01-01'), COALESCE(a.last_admission_date, '1900-01-01'), COALESCE(d.last_advice, '1900-01-01'), COALESCE(e.last_emr_date, '1900-01-01'))::date AS last_seen,
    v.first_visit, COALESCE(v.consults, 0) AS consults, COALESCE(a.admissions, 0) AS admissions, a.first_admission, a.last_admission_date,
    COALESCE(d.advice_count, 0) AS advice_count, COALESCE(d.admission_advised, 0) AS admission_advised,
    COALESCE(p.procedures, 0) AS procedures, COALESCE(p.cath_procedures, 0) AS cath_procedures, COALESCE(p.ptca, 0) AS ptca,
    p.last_procedure_date, p.procedure_net, bl.total_billed_net, vp.payor_type AS last_payor_type, vp.payor_group AS last_payor_group,
    COALESCE(e.emr_notes, 0) AS emr_notes
  FROM k JOIN cc_ai.unit_map um ON um.unit_key=k.unit_key
  LEFT JOIN v ON v.unit_key=k.unit_key AND v.uhid=k.uhid
  LEFT JOIN vp ON vp.unit_key=k.unit_key AND vp.uhid=k.uhid
  LEFT JOIN a ON a.unit_key=k.unit_key AND a.uhid=k.uhid
  LEFT JOIN d ON d.unit_key=k.unit_key AND d.uhid=k.uhid
  LEFT JOIN p ON p.unit_key=k.unit_key AND p.uhid=k.uhid
  LEFT JOIN bl ON bl.unit_key=k.unit_key AND bl.uhid=k.uhid
  LEFT JOIN e ON e.unit_key=k.unit_key AND e.uhid=k.uhid
  WHERE k.uhid IS NOT NULL
  ;

  -- How fresh each source is, read once a day.
  DROP TABLE IF EXISTS cc_ai.data_status_next;
  CREATE TABLE cc_ai.data_status_next AS
  SELECT 'opd_visit'::varchar(16) AS source, MAX("date")::date AS latest_date FROM care.opvisit
  UNION ALL SELECT 'admission', MAX(admissiondate)::date FROM care.admission_report
  UNION ALL SELECT 'advice', MAX(cons_date)::date FROM care.octa_list_leads
  UNION ALL SELECT 'billing', MAX("invoice date")::date FROM care.master
  UNION ALL SELECT 'emr', MAX(encounterdate)::date FROM care.emr
  UNION ALL SELECT 'vision', MAX("date")::date FROM care.vision
  UNION ALL SELECT 'octa', MAX(d1_date)::date FROM octa.load_log WHERE status='ok';

  -- Feed completeness (Action MCP, lane am-feedgate; US-0.4). One row per unit, IST day and feed for the
  -- last 14 full days: rows seen, the average for that weekday over the 4 weeks before, and the floor
  -- (that average x the floor % per feed). Every unit x day x feed is listed, so a feed with no rows is a
  -- 0, never a missing row. The app judges the day with the floor % from its own setting (feed-gate.ts);
  -- floor_rows here uses the defaults the generator was run with. Counts only: no patient column.
  -- Redshift procedure rules: no cursor here, no alias named month, no alias equal to a variable name.
  DROP TABLE IF EXISTS cc_ai.feed_status_next;
  CREATE TABLE cc_ai.feed_status_next SORTKEY(unit_key, status_day) AS
  WITH ist_today AS (SELECT CONVERT_TIMEZONE('Asia/Kolkata', GETDATE())::date AS d),
  offsets AS (
    SELECT wk.w * 7 + dy.x AS n FROM
      (SELECT 0 AS w UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) wk
      CROSS JOIN (SELECT 0 AS x UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) dy),
  cal AS (SELECT DATEADD(day, -o.n, t.d)::date AS cal_day FROM ist_today t CROSS JOIN offsets o WHERE o.n BETWEEN 1 AND 42),
  feeds AS (
    SELECT 'opd'::varchar(12) AS feed UNION ALL SELECT 'admission' UNION ALL SELECT 'advice' UNION ALL SELECT 'crm'),
  counts AS (
    SELECT ov.unit_key, ov.visit_date AS cal_day, 'opd'::varchar(12) AS feed, COUNT(*) AS row_count
      FROM cc_ai.opd_visit_next ov WHERE ov.visit_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT ad.unit_key, ad.admission_date, 'admission', COUNT(*)
      FROM cc_ai.admission_next ad WHERE ad.admission_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT av.unit_key, av.consult_date, 'advice', COUNT(*)
      FROM cc_ai.advice_next av WHERE av.consult_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT tk.unit_key, tk.ticket_date, 'crm', COUNT(*)
      FROM cc_ai.octa_ticket_next tk WHERE tk.ticket_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2),
  grid AS (
    SELECT um.unit_key, c.cal_day, f.feed, COALESCE(k.row_count, 0) AS row_count
    FROM cc_ai.unit_map um CROSS JOIN cal c CROSS JOIN feeds f
    LEFT JOIN counts k ON k.unit_key = um.unit_key AND k.cal_day = c.cal_day AND k.feed = f.feed),
  baseline AS (
    SELECT g.unit_key, g.cal_day, g.feed,
      CASE WHEN COUNT(p.cal_day) = 4 AND SUM(p.row_count) > 0 THEN SUM(p.row_count)::float / 4 END AS baseline_avg
    FROM grid g LEFT JOIN grid p ON p.unit_key = g.unit_key AND p.feed = g.feed
      AND p.cal_day IN (g.cal_day - 7, g.cal_day - 14, g.cal_day - 21, g.cal_day - 28)
    GROUP BY 1, 2, 3)
  SELECT g.unit_key, g.cal_day AS status_day, g.feed, g.row_count,
    ROUND(b.baseline_avg::decimal(14,3), 1)::decimal(12,1) AS baseline_avg,
    ROUND(b.baseline_avg::decimal(14,3) * CASE g.feed WHEN 'opd' THEN 50 WHEN 'admission' THEN 50 WHEN 'advice' THEN 50 WHEN 'crm' THEN 50 END / 100.0, 1)::decimal(12,1) AS floor_rows,
    GETDATE() AS checked_at
  FROM grid g JOIN baseline b ON b.unit_key = g.unit_key AND b.cal_day = g.cal_day AND b.feed = g.feed
  WHERE g.cal_day >= (SELECT d - 14 FROM ist_today);

  DROP TABLE IF EXISTS cc_ai.opd_visit_old;
  ALTER TABLE cc_ai.opd_visit RENAME TO opd_visit_old;
  ALTER TABLE cc_ai.opd_visit_next RENAME TO opd_visit;
  DROP TABLE cc_ai.opd_visit_old;
  GRANT SELECT ON cc_ai.opd_visit TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.admission_old;
  ALTER TABLE cc_ai.admission RENAME TO admission_old;
  ALTER TABLE cc_ai.admission_next RENAME TO admission;
  DROP TABLE cc_ai.admission_old;
  GRANT SELECT ON cc_ai.admission TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.advice_old;
  ALTER TABLE cc_ai.advice RENAME TO advice_old;
  ALTER TABLE cc_ai.advice_next RENAME TO advice;
  DROP TABLE cc_ai.advice_old;
  GRANT SELECT ON cc_ai.advice TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.doctor_month_old;
  ALTER TABLE cc_ai.doctor_month RENAME TO doctor_month_old;
  ALTER TABLE cc_ai.doctor_month_next RENAME TO doctor_month;
  DROP TABLE cc_ai.doctor_month_old;
  GRANT SELECT ON cc_ai.doctor_month TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.specialty_month_old;
  ALTER TABLE cc_ai.specialty_month RENAME TO specialty_month_old;
  ALTER TABLE cc_ai.specialty_month_next RENAME TO specialty_month;
  DROP TABLE cc_ai.specialty_month_old;
  GRANT SELECT ON cc_ai.specialty_month TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.slm_month_old;
  ALTER TABLE cc_ai.slm_month RENAME TO slm_month_old;
  ALTER TABLE cc_ai.slm_month_next RENAME TO slm_month;
  DROP TABLE cc_ai.slm_month_old;
  GRANT SELECT ON cc_ai.slm_month TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.refresh_log_old;
  ALTER TABLE cc_ai.refresh_log RENAME TO refresh_log_old;
  ALTER TABLE cc_ai.refresh_log_next RENAME TO refresh_log;
  DROP TABLE cc_ai.refresh_log_old;
  GRANT SELECT ON cc_ai.refresh_log TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.data_status_old;
  ALTER TABLE cc_ai.data_status RENAME TO data_status_old;
  ALTER TABLE cc_ai.data_status_next RENAME TO data_status;
  DROP TABLE cc_ai.data_status_old;
  GRANT SELECT ON cc_ai.data_status TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.emr_note_old;
  ALTER TABLE cc_ai.emr_note RENAME TO emr_note_old;
  ALTER TABLE cc_ai.emr_note_next RENAME TO emr_note;
  DROP TABLE cc_ai.emr_note_old;
  GRANT SELECT ON cc_ai.emr_note TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.prescription_read_old;
  ALTER TABLE cc_ai.prescription_read RENAME TO prescription_read_old;
  ALTER TABLE cc_ai.prescription_read_next RENAME TO prescription_read;
  DROP TABLE cc_ai.prescription_read_old;
  GRANT SELECT ON cc_ai.prescription_read TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.prescription_service_old;
  ALTER TABLE cc_ai.prescription_service RENAME TO prescription_service_old;
  ALTER TABLE cc_ai.prescription_service_next RENAME TO prescription_service;
  DROP TABLE cc_ai.prescription_service_old;
  GRANT SELECT ON cc_ai.prescription_service TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.octa_ticket_old;
  ALTER TABLE cc_ai.octa_ticket RENAME TO octa_ticket_old;
  ALTER TABLE cc_ai.octa_ticket_next RENAME TO octa_ticket;
  DROP TABLE cc_ai.octa_ticket_old;
  GRANT SELECT ON cc_ai.octa_ticket TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.lead_followup_old;
  ALTER TABLE cc_ai.lead_followup RENAME TO lead_followup_old;
  ALTER TABLE cc_ai.lead_followup_next RENAME TO lead_followup;
  DROP TABLE cc_ai.lead_followup_old;
  GRANT SELECT ON cc_ai.lead_followup TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.lead_notes_old;
  ALTER TABLE cc_ai.lead_notes RENAME TO lead_notes_old;
  ALTER TABLE cc_ai.lead_notes_next RENAME TO lead_notes;
  DROP TABLE cc_ai.lead_notes_old;
  GRANT SELECT ON cc_ai.lead_notes TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.procedure_billed_old;
  ALTER TABLE cc_ai.procedure_billed RENAME TO procedure_billed_old;
  ALTER TABLE cc_ai.procedure_billed_next RENAME TO procedure_billed;
  DROP TABLE cc_ai.procedure_billed_old;
  GRANT SELECT ON cc_ai.procedure_billed TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.lead_procedure_old;
  ALTER TABLE cc_ai.lead_procedure RENAME TO lead_procedure_old;
  ALTER TABLE cc_ai.lead_procedure_next RENAME TO lead_procedure;
  DROP TABLE cc_ai.lead_procedure_old;
  GRANT SELECT ON cc_ai.lead_procedure TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.patient_journey_old;
  ALTER TABLE cc_ai.patient_journey RENAME TO patient_journey_old;
  ALTER TABLE cc_ai.patient_journey_next RENAME TO patient_journey;
  DROP TABLE cc_ai.patient_journey_old;
  GRANT SELECT ON cc_ai.patient_journey TO GROUP cc_ai_readers;
  DROP TABLE IF EXISTS cc_ai.feed_status_old;
  ALTER TABLE cc_ai.feed_status RENAME TO feed_status_old;
  ALTER TABLE cc_ai.feed_status_next RENAME TO feed_status;
  DROP TABLE cc_ai.feed_status_old;
  GRANT SELECT ON cc_ai.feed_status TO GROUP cc_ai_readers;

  -- One pass over the catalogue (Redshift allows one open cursor), then one statement set per object.
  SELECT salt INTO mask_salt FROM cc_ai_secret.salt LIMIT 1;
  mask_prev := '';
  mask_cols := '';
  mask_all := '';
  -- svv_columns, not information_schema: it also lists late-binding views (octa_activity, octa_call),
  -- which information_schema leaves out, so their masked copies stopped refreshing on 4 Dec 2026.
  FOR mask_c IN SELECT table_name::varchar AS tn, column_name::varchar AS cn FROM svv_columns
      WHERE table_schema = 'cc_ai' AND table_name IN ('unit_map', 'opd_visit', 'admission', 'advice', 'doctor_month', 'specialty_month', 'slm_month', 'refresh_log', 'emr_advice', 'octa_ticket', 'octa_activity', 'octa_call', 'octa_staff_day', 'data_status', 'lead_procedure', 'patient_journey', 'feed_status')
      ORDER BY table_name, ordinal_position LOOP
    IF mask_c.tn <> mask_prev AND mask_prev <> '' THEN
      mask_all := mask_all || mask_prev || '^' || mask_cols || '~';
      mask_cols := '';
    END IF;
    mask_prev := mask_c.tn;
    mask_cols := mask_cols || CASE WHEN mask_cols = '' THEN '' ELSE ', ' END ||
      CASE WHEN mask_c.cn = 'uhid' THEN 'SUBSTRING(MD5(uhid || ' || quote_literal(mask_salt) || '), 1, 16) AS uhid' ELSE quote_ident(mask_c.cn) END;
  END LOOP;
  mask_all := mask_all || mask_prev || '^' || mask_cols || '~';
  mask_n := REGEXP_COUNT(mask_all, '~');
  FOR mask_i IN 1..mask_n LOOP
    mask_part := SPLIT_PART(mask_all, '~', mask_i);
    mask_prev := SPLIT_PART(mask_part, '^', 1);
    mask_cols := SPLIT_PART(mask_part, '^', 2);
    EXECUTE 'DROP TABLE IF EXISTS cc_ai_m.' || mask_prev || '_next';
    EXECUTE 'CREATE TABLE cc_ai_m.' || mask_prev || '_next AS SELECT ' || mask_cols || ' FROM cc_ai.' || mask_prev;
    EXECUTE 'DROP TABLE IF EXISTS cc_ai_m.' || mask_prev;
    EXECUTE 'ALTER TABLE cc_ai_m.' || mask_prev || '_next RENAME TO ' || mask_prev;
    EXECUTE 'GRANT SELECT ON cc_ai_m.' || mask_prev || ' TO GROUP cc_ai_readers_m';
  END LOOP;
END;
$$ LANGUAGE plpgsql;

-- Rebuild today's tables now (about 2 minutes); later runs stay on the daily schedule.
CALL cc_ai.refresh_daily();
