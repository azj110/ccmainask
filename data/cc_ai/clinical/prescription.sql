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
