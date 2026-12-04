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
