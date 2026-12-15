-- The masking job (docs/action-mcp/05-demo-mcp.md): CALL cc_demo_key.build_demo_snapshot() builds the
-- demo schema cc_demo from the cc_ai tables, in one direction only. Nothing flows back, and nothing in
-- cc_demo can be traced to the real data without the locked key (01-key.sql).
--
-- What it does, in order:
--   1. draws each unit's keep share, money factor and the units to leave out from the stored seed,
--      where the owner left them blank, and the date offset in whole weeks;
--   2. samples patients: each patient belongs to the unit where they were first seen and is kept at
--      that unit's hidden share; a kept patient keeps the whole path (visit, advice, lead, calls,
--      admission) and gets a new random ID;
--   3. swaps unit, doctor and SLM names through the alias tables, renumbers tickets and calls,
--      replaces encounter numbers, shifts every date back by the offset, scales money by the unit's
--      factor, and drops the units left out;
--   4. leaves out every free-text field (notes, comments, company names, staff names) and the tables
--      that hold free text, billing lines or clinical text; the notes in lead_notes are generated from
--      the call outcome;
--   5. rebuilds the monthly doctor, specialty and SLM tables from the sampled rows, with the same SQL
--      as the live builder (data/cc_ai/03-daily.sql), so summary tools agree with the open SQL tool.
-- A unit with no alias row stops the build. The build runs in one transaction: a failure leaves the
-- last snapshot as it was. Run by the owner as the admin that ran 01-key.sql, never by the lane.

CREATE SCHEMA IF NOT EXISTS cc_demo;

-- A uniform draw in [0, 1) from text: the seed goes in the text, so draws repeat for the same seed.
CREATE OR REPLACE FUNCTION cc_demo_key.u01(VARCHAR) RETURNS FLOAT8 IMMUTABLE AS $$
  SELECT STRTOL(SUBSTRING(MD5($1), 1, 8), 16)::FLOAT8 / 4294967296.0
$$ LANGUAGE sql;

-- The key a name is matched on: letters only, upper case.
CREATE OR REPLACE FUNCTION cc_demo_key.nkey(VARCHAR) RETURNS VARCHAR IMMUTABLE AS $$
  SELECT UPPER(REGEXP_REPLACE(COALESCE($1, ''), '[^A-Za-z]', ''))
$$ LANGUAGE sql;

CREATE OR REPLACE PROCEDURE cc_demo_key.build_demo_snapshot() AS $$
DECLARE
  s VARCHAR(24);
  off_weeks INT;
  shift INT;
  missing INT;
  pinned INT;
BEGIN
  SELECT seed::VARCHAR INTO s FROM cc_demo_key.params;
  IF s IS NULL THEN
    RAISE EXCEPTION 'cc_demo_key.params has no seed';
  END IF;
  SELECT COUNT(*) INTO missing FROM cc_ai.unit_map m
    LEFT JOIN cc_demo_key.unit_alias a ON a.real_unit_key = m.unit_key
    WHERE a.real_unit_key IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'every unit needs a row in cc_demo_key.unit_alias';
  END IF;

  -- 1. Draws.
  UPDATE cc_demo_key.unit_alias
    SET keep_share = p.share_min + (p.share_max - p.share_min) * cc_demo_key.u01(s || ':share:' || real_unit_key)
    FROM cc_demo_key.params p WHERE keep_share IS NULL;
  UPDATE cc_demo_key.unit_alias
    SET money_factor = p.factor_min + (p.factor_max - p.factor_min) * cc_demo_key.u01(s || ':money:' || real_unit_key)
    FROM cc_demo_key.params p WHERE money_factor IS NULL;
  SELECT COUNT(*) INTO pinned FROM cc_demo_key.unit_alias WHERE left_out IS NOT NULL;
  IF pinned = 0 THEN
    UPDATE cc_demo_key.unit_alias
      SET left_out = r.rn <= p.units_left_out
      FROM (SELECT real_unit_key AS k, ROW_NUMBER() OVER (ORDER BY cc_demo_key.u01(s || ':out:' || real_unit_key)) AS rn
            FROM cc_demo_key.unit_alias) r, cc_demo_key.params p
      WHERE r.k = cc_demo_key.unit_alias.real_unit_key;
  END IF;
  UPDATE cc_demo_key.unit_alias SET left_out = FALSE WHERE left_out IS NULL;
  SELECT COALESCE(date_offset_weeks,
           offset_weeks_min + FLOOR(cc_demo_key.u01(s || ':offset') * (offset_weeks_max - offset_weeks_min + 1))::INT)
    INTO off_weeks FROM cc_demo_key.params;
  shift := -7 * off_weeks;

  -- 2. Patients kept, by the unit where each was first seen, with new IDs.
  TRUNCATE cc_demo_key.patient_keep;
  INSERT INTO cc_demo_key.patient_keep (real_id, demo_id)
  SELECT h.pid, 'P' || UPPER(SUBSTRING(MD5(s || ':pid:' || h.pid), 1, 11))
  FROM (SELECT pid, unit_key, ROW_NUMBER() OVER (PARTITION BY pid ORDER BY d, unit_key) AS rn
        FROM (SELECT uhid::VARCHAR AS pid, unit_key, visit_date AS d FROM cc_ai.opd_visit
              UNION ALL SELECT uhid::VARCHAR, unit_key, consult_date FROM cc_ai.advice
              UNION ALL SELECT uhid::VARCHAR, unit_key, admission_date FROM cc_ai.admission) x
        WHERE pid IS NOT NULL AND pid <> '') h
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = h.unit_key
  WHERE h.rn = 1 AND NOT a.left_out AND cc_demo_key.u01(s || ':keep:' || h.pid) < a.keep_share;

  -- 3. Aliases: the same real name always becomes the same demo name (pool first, then a code).
  TRUNCATE cc_demo_key.doctor_alias;
  INSERT INTO cc_demo_key.doctor_alias (real_doctor, demo_doctor)
  SELECT d.k, COALESCE(p.name, 'Dr Demo ' || LPAD(d.rn::VARCHAR, 4, '0'))
  FROM (SELECT k, ROW_NUMBER() OVER (ORDER BY MD5(s || ':doc:' || k)) AS rn
        FROM (SELECT DISTINCT cc_demo_key.nkey(COALESCE(NULLIF(doctor_label, '(unmapped)'), doctor)) AS k FROM cc_ai.opd_visit
              UNION SELECT cc_demo_key.nkey(COALESCE(NULLIF(doctor_label, '(unmapped)'), doctor)) FROM cc_ai.admission
              UNION SELECT cc_demo_key.nkey(COALESCE(NULLIF(doctor_label, '(unmapped)'), doctor)) FROM cc_ai.advice
              UNION SELECT cc_demo_key.nkey(doctor) FROM cc_ai.octa_ticket
              UNION SELECT cc_demo_key.nkey(doctor_label) FROM cc_ai.lead_followup) n
        WHERE k <> '') d
  LEFT JOIN (SELECT name, ROW_NUMBER() OVER (ORDER BY MD5(s || ':docname:' || name)) AS rn
             FROM cc_demo_key.name_pool WHERE kind = 'doctor') p ON p.rn = d.rn;

  TRUNCATE cc_demo_key.slm_alias;
  INSERT INTO cc_demo_key.slm_alias (real_slm, demo_slm)
  SELECT d.k, COALESCE(p.name, 'SLM ' || LPAD(d.rn::VARCHAR, 3, '0'))
  FROM (SELECT k, ROW_NUMBER() OVER (ORDER BY MD5(s || ':slm:' || k)) AS rn
        FROM (SELECT DISTINCT cc_demo_key.nkey(slm) AS k FROM cc_ai.advice
              UNION SELECT cc_demo_key.nkey(slm) FROM cc_ai.lead_followup) n
        WHERE k <> '') d
  LEFT JOIN (SELECT name, ROW_NUMBER() OVER (ORDER BY MD5(s || ':slmname:' || name)) AS rn
             FROM cc_demo_key.name_pool WHERE kind = 'slm') p ON p.rn = d.rn;

  TRUNCATE cc_demo_key.ticket_map;
  INSERT INTO cc_demo_key.ticket_map (real_ticket_id, demo_ticket_id)
  SELECT t.ticket_id::VARCHAR, ROW_NUMBER() OVER (ORDER BY MD5(s || ':ticket:' || t.ticket_id::VARCHAR))
  FROM (SELECT DISTINCT ticket_id FROM cc_ai.octa_ticket) t;

  -- 4. The demo tables. Unit columns come from the alias table only; no source spelling is copied.
  DROP TABLE IF EXISTS cc_demo.unit_map;
  CREATE TABLE cc_demo.unit_map AS
  SELECT demo_unit_key AS unit_key, demo_label AS unit, demo_cluster AS cluster, demo_unit_key AS conversion_unit_key
  FROM cc_demo_key.unit_alias WHERE NOT left_out;

  DROP TABLE IF EXISTS cc_demo.opd_visit;
  CREATE TABLE cc_demo.opd_visit DISTKEY(uhid) SORTKEY(visit_date) AS
  SELECT a.demo_unit_key AS unit_key, a.demo_label AS unit, a.demo_cluster AS cluster, a.demo_unit_key AS conversion_unit_key,
    DATEADD(day, shift, t.visit_date)::DATE AS visit_date, k.demo_id AS uhid,
    'E' || UPPER(SUBSTRING(MD5(s || ':enc:' || t.encounter_no::VARCHAR), 1, 11)) AS encounter_no,
    t.opip, t.sex, CAST(NULL AS VARCHAR(20)) AS doctor_code, dd.demo_doctor AS doctor, dd.demo_doctor AS doctor_name_raw,
    t.specialty, t.case_type, t.consult_type, CAST(NULL AS VARCHAR(100)) AS company_name, t.company_type, t.payor_type,
    t.payor_group, t.is_captured, t.counts_as_billed, t.headline_eligible, t.department_label,
    CASE WHEN t.doctor_label = '(unmapped)' THEN '(unmapped)' ELSE dd.demo_doctor END AS doctor_label
  FROM cc_ai.opd_visit t
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = t.unit_key AND NOT a.left_out
  JOIN cc_demo_key.patient_keep k ON k.real_id = t.uhid::VARCHAR
  LEFT JOIN cc_demo_key.doctor_alias dd ON dd.real_doctor = cc_demo_key.nkey(COALESCE(NULLIF(t.doctor_label, '(unmapped)'), t.doctor));

  DROP TABLE IF EXISTS cc_demo.admission;
  CREATE TABLE cc_demo.admission DISTKEY(uhid) SORTKEY(admission_date) AS
  SELECT a.demo_unit_key AS unit_key, a.demo_label AS unit, a.demo_cluster AS cluster, a.demo_unit_key AS conversion_unit_key,
    DATEADD(day, shift, t.admission_date)::DATE AS admission_date, k.demo_id AS uhid,
    'E' || UPPER(SUBSTRING(MD5(s || ':enc:' || t.encounter_no::VARCHAR), 1, 11)) AS encounter_no,
    t.specialty, dd.demo_doctor AS doctor, dd.demo_doctor AS doctor_name_raw, t.admission_from, t.is_er, t.has_er_number,
    t.is_dialysis, t.is_opp, CAST(NULL AS VARCHAR(100)) AS company_name, t.company_type, t.payor_type, t.payor_group,
    t.headline_eligible, t.er_only, t.attribution_unknown, t.department_label,
    CASE WHEN t.doctor_label = '(unmapped)' THEN '(unmapped)' ELSE dd.demo_doctor END AS doctor_label
  FROM cc_ai.admission t
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = t.unit_key AND NOT a.left_out
  JOIN cc_demo_key.patient_keep k ON k.real_id = t.uhid::VARCHAR
  LEFT JOIN cc_demo_key.doctor_alias dd ON dd.real_doctor = cc_demo_key.nkey(COALESCE(NULLIF(t.doctor_label, '(unmapped)'), t.doctor));

  DROP TABLE IF EXISTS cc_demo.advice;
  CREATE TABLE cc_demo.advice DISTKEY(uhid) SORTKEY(consult_date) AS
  SELECT a.demo_unit_key AS unit_key, a.demo_label AS unit, a.demo_cluster AS cluster, a.demo_unit_key AS conversion_unit_key,
    DATEADD(day, shift, t.consult_date)::DATE AS consult_date, k.demo_id AS uhid, t.department,
    dd.demo_doctor AS doctor, dd.demo_doctor AS doctor_name_raw, sa.demo_slm AS slm,
    t.admission_advised, t.advice_type, t.case_mix, t.octa_converted, t.octa_lost, t.lead_outcome, t.counted_lost, t.lost_reason,
    t.counts_as_capture, t.counts_in_pipeline, t.is_duplicate, t.payor_type, t.payor_group, t.admission_payor,
    ROUND(t.estimate_value * a.money_factor, 0) AS estimate_value, ROUND(t.admission_rev * a.money_factor, 0) AS admission_rev,
    ROUND(t.total_rev * a.money_factor, 0) AS total_rev, t.lead_probability, t.lead_disposition, t.call_disposition,
    DATEADD(day, shift, t.last_activity_date)::DATE AS last_activity_date, t.source,
    t.opp, t.ct, t.usg, t.xray, t.lab, t.mri, t.petct, t.pharmacy,
    DATEADD(day, shift, t.follow_up_date)::DATE AS follow_up_date, t.department_label,
    CASE WHEN t.doctor_label = '(unmapped)' THEN '(unmapped)' ELSE dd.demo_doctor END AS doctor_label
  FROM cc_ai.advice t
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = t.unit_key AND NOT a.left_out
  JOIN cc_demo_key.patient_keep k ON k.real_id = t.uhid::VARCHAR
  LEFT JOIN cc_demo_key.doctor_alias dd ON dd.real_doctor = cc_demo_key.nkey(COALESCE(NULLIF(t.doctor_label, '(unmapped)'), t.doctor))
  LEFT JOIN cc_demo_key.slm_alias sa ON sa.real_slm = cc_demo_key.nkey(t.slm);

  DROP TABLE IF EXISTS cc_demo.octa_ticket;
  CREATE TABLE cc_demo.octa_ticket DISTKEY(uhid) SORTKEY(unit_key, ticket_date) AS
  SELECT tm.demo_ticket_id AS ticket_id, k.demo_id AS uhid, CAST(NULL AS VARCHAR(60)) AS octa_unit,
    a.demo_unit_key AS unit_key, a.demo_label AS unit, t.unit_source, DATEADD(day, shift, t.ticket_date)::DATE AS ticket_date,
    t.stage_name, t.substage_code, t.status, t.probability, t.specialty, dd.demo_doctor AS doctor, t.admission_advice,
    CAST(NULL AS VARCHAR(200)) AS assigned_names, CAST(NULL AS VARCHAR(100)) AS creator_name,
    DATEADD(day, shift, t.modified_ist) AS modified_ist, DATEADD(day, shift, t.last_activity) AS last_activity
  FROM cc_ai.octa_ticket t
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = t.unit_key AND NOT a.left_out
  JOIN cc_demo_key.patient_keep k ON k.real_id = t.uhid::VARCHAR
  JOIN cc_demo_key.ticket_map tm ON tm.real_ticket_id = t.ticket_id::VARCHAR
  LEFT JOIN cc_demo_key.doctor_alias dd ON dd.real_doctor = cc_demo_key.nkey(t.doctor);

  DROP TABLE IF EXISTS cc_demo.octa_activity;
  CREATE TABLE cc_demo.octa_activity AS
  SELECT tm.demo_ticket_id AS ticket_id, t.event_type, DATEADD(day, shift, t.event_ist) AS event_ist,
    DATEADD(day, shift, t.event_date)::DATE AS event_date, CAST(NULL AS VARCHAR(100)) AS actor, t.status_to
  FROM cc_ai.octa_activity t
  JOIN cc_demo_key.ticket_map tm ON tm.real_ticket_id = t.ticket_id::VARCHAR
  WHERE tm.demo_ticket_id IN (SELECT ticket_id FROM cc_demo.octa_ticket);

  DROP TABLE IF EXISTS cc_demo.octa_call;
  CREATE TABLE cc_demo.octa_call AS
  SELECT ROW_NUMBER() OVER (ORDER BY MD5(s || ':call:' || t.call_id::VARCHAR)) AS call_id, tm.demo_ticket_id AS ticket_id,
    DATEADD(day, shift, t.call_ist) AS call_ist, DATEADD(day, shift, t.call_date)::DATE AS call_date,
    t.total_duration_sec, t.has_recording
  FROM cc_ai.octa_call t
  JOIN cc_demo_key.ticket_map tm ON tm.real_ticket_id = t.ticket_id::VARCHAR
  WHERE tm.demo_ticket_id IN (SELECT ticket_id FROM cc_demo.octa_ticket);

  -- Follow-up per lead; the remark and the latest comment are free text, so they become a note
  -- generated from the call outcome.
  DROP TABLE IF EXISTS cc_demo.lead_followup;
  CREATE TABLE cc_demo.lead_followup DISTKEY(uhid) SORTKEY(consult_date) AS
  SELECT a.demo_unit_key AS unit_key, a.demo_unit_key AS conversion_unit_key, DATEADD(day, shift, t.consult_date)::DATE AS consult_date,
    k.demo_id AS uhid, t.department_label,
    CASE WHEN t.doctor_label = '(unmapped)' THEN '(unmapped)' ELSE dd.demo_doctor END AS doctor_label,
    sa.demo_slm AS slm, t.lead_outcome, t.lead_disposition, tm.demo_ticket_id AS ticket_id,
    DATEADD(day, shift, t.last_activity_date)::DATE AS last_activity_date, t.last_call_disposition,
    DATEADD(day, shift, t.last_call_at) AS last_call_at, t.calls_total, t.has_followup,
    DATEADD(day, shift, t.next_followup_at) AS next_followup_at, t.followup_reason, t.reschedules, t.followup_completed,
    t.followup_overdue_days,
    cc_demo_key.synthetic_note(COALESCE(t.last_call_disposition, t.lead_disposition, t.lead_outcome)) AS lead_remark,
    cc_demo_key.synthetic_note(COALESCE(t.last_call_disposition, t.lead_disposition, t.lead_outcome)) AS latest_comment,
    CASE WHEN COALESCE(t.last_call_disposition, t.lead_disposition) IS NULL THEN 0 ELSE 1 END AS comments_count
  FROM cc_ai.lead_followup t
  JOIN cc_demo_key.unit_alias a ON a.real_unit_key = t.unit_key AND NOT a.left_out
  JOIN cc_demo_key.patient_keep k ON k.real_id = t.uhid::VARCHAR
  LEFT JOIN cc_demo_key.ticket_map tm ON tm.real_ticket_id = t.ticket_id::VARCHAR
  LEFT JOIN cc_demo_key.doctor_alias dd ON dd.real_doctor = cc_demo_key.nkey(t.doctor_label)
  LEFT JOIN cc_demo_key.slm_alias sa ON sa.real_slm = cc_demo_key.nkey(t.slm);

  DROP TABLE IF EXISTS cc_demo.lead_notes;
  CREATE TABLE cc_demo.lead_notes AS
  SELECT unit_key, uhid, consult_date, department_label, slm, ticket_id, last_call_at AS note_at, slm AS author,
    'synthetic note' AS source, lead_remark AS note_text
  FROM cc_demo.lead_followup WHERE comments_count > 0;

  -- 5. Summaries from the sampled rows: the same SQL as data/cc_ai/03-daily.sql, on cc_demo.
  DROP TABLE IF EXISTS cc_demo.doctor_month;
  CREATE TABLE cc_demo.doctor_month SORTKEY(unit_key, month_start) AS
  WITH o AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', visit_date)::date month_start, MAX(department_label) department_label,
      SUM(counts_as_billed) consults, SUM(CASE WHEN counts_as_billed=1 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_consults, SUM(headline_eligible) headline_billed
    FROM cc_demo.opd_visit GROUP BY 1, 2, 3),
  a AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', admission_date)::date month_start, MAX(department_label) department_label,
      SUM(CASE WHEN is_dialysis=0 AND is_opp=0 THEN 1 ELSE 0 END) admissions, SUM(CASE WHEN is_dialysis=0 AND is_opp=0 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_admissions,
      SUM(headline_eligible) headline_admitted
    FROM cc_demo.admission GROUP BY 1, 2, 3),
  d AS (SELECT unit_key, doctor_label, DATE_TRUNC('month', consult_date)::date month_start, MAX(department_label) department_label,
      SUM(admission_advised) advised, SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) advice_converted,
      SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) advice_lost, SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) advice_open
    FROM cc_demo.advice WHERE is_duplicate=0 GROUP BY 1, 2, 3),
  k AS (SELECT unit_key, doctor_label, month_start FROM o UNION SELECT unit_key, doctor_label, month_start FROM a UNION SELECT unit_key, doctor_label, month_start FROM d)
  SELECT k.unit_key, um.conversion_unit_key, k.doctor_label AS doctor, k.month_start, COALESCE(o.department_label, a.department_label, d.department_label) AS department,
    COALESCE(o.consults, 0) consults, COALESCE(o.cti_consults, 0) cti_consults, COALESCE(o.headline_billed, 0) headline_billed,
    COALESCE(a.admissions, 0) admissions, COALESCE(a.cti_admissions, 0) cti_admissions, COALESCE(a.headline_admitted, 0) headline_admitted,
    COALESCE(d.advised, 0) advised, COALESCE(d.advice_converted, 0) advice_converted, COALESCE(d.advice_lost, 0) advice_lost, COALESCE(d.advice_open, 0) advice_open
  FROM k JOIN cc_demo.unit_map um ON um.unit_key=k.unit_key
  LEFT JOIN o ON o.unit_key=k.unit_key AND o.doctor_label=k.doctor_label AND o.month_start=k.month_start
  LEFT JOIN a ON a.unit_key=k.unit_key AND a.doctor_label=k.doctor_label AND a.month_start=k.month_start
  LEFT JOIN d ON d.unit_key=k.unit_key AND d.doctor_label=k.doctor_label AND d.month_start=k.month_start;

  DROP TABLE IF EXISTS cc_demo.specialty_month;
  CREATE TABLE cc_demo.specialty_month SORTKEY(unit_key, month_start) AS
  WITH o AS (SELECT unit_key, department_label, DATE_TRUNC('month', visit_date)::date month_start,
      SUM(counts_as_billed) consults, SUM(CASE WHEN counts_as_billed=1 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_consults, SUM(headline_eligible) headline_billed
    FROM cc_demo.opd_visit GROUP BY 1, 2, 3),
  a AS (SELECT unit_key, department_label, DATE_TRUNC('month', admission_date)::date month_start,
      SUM(CASE WHEN is_dialysis=0 AND is_opp=0 THEN 1 ELSE 0 END) admissions, SUM(CASE WHEN is_dialysis=0 AND is_opp=0 AND payor_group='CTI' THEN 1 ELSE 0 END) cti_admissions,
      SUM(headline_eligible) headline_admitted
    FROM cc_demo.admission GROUP BY 1, 2, 3),
  d AS (SELECT unit_key, department_label, DATE_TRUNC('month', consult_date)::date month_start,
      SUM(admission_advised) advised, SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) advice_converted,
      SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) advice_lost, SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) advice_open
    FROM cc_demo.advice WHERE is_duplicate=0 GROUP BY 1, 2, 3),
  k AS (SELECT unit_key, department_label, month_start FROM o UNION SELECT unit_key, department_label, month_start FROM a UNION SELECT unit_key, department_label, month_start FROM d)
  SELECT k.unit_key, um.conversion_unit_key, k.department_label AS department, k.month_start,
    COALESCE(o.consults, 0) consults, COALESCE(o.cti_consults, 0) cti_consults, COALESCE(o.headline_billed, 0) headline_billed,
    COALESCE(a.admissions, 0) admissions, COALESCE(a.cti_admissions, 0) cti_admissions, COALESCE(a.headline_admitted, 0) headline_admitted,
    COALESCE(d.advised, 0) advised, COALESCE(d.advice_converted, 0) advice_converted, COALESCE(d.advice_lost, 0) advice_lost, COALESCE(d.advice_open, 0) advice_open
  FROM k JOIN cc_demo.unit_map um ON um.unit_key=k.unit_key
  LEFT JOIN o ON o.unit_key=k.unit_key AND o.department_label=k.department_label AND o.month_start=k.month_start
  LEFT JOIN a ON a.unit_key=k.unit_key AND a.department_label=k.department_label AND a.month_start=k.month_start
  LEFT JOIN d ON d.unit_key=k.unit_key AND d.department_label=k.department_label AND d.month_start=k.month_start;

  DROP TABLE IF EXISTS cc_demo.slm_month;
  CREATE TABLE cc_demo.slm_month SORTKEY(unit_key, month_start) AS
  SELECT unit_key, MAX(conversion_unit_key) conversion_unit_key, LOWER(TRIM(slm)) slm_key, MAX(slm) slm,
    DATE_TRUNC('month', consult_date)::date month_start, COUNT(*) advised,
    SUM(CASE WHEN lead_outcome='Converted' THEN 1 ELSE 0 END) converted, SUM(CASE WHEN lead_outcome='Lost' THEN 1 ELSE 0 END) lost,
    SUM(CASE WHEN lead_outcome='Aged out' THEN 1 ELSE 0 END) aged_out, SUM(CASE WHEN lead_outcome='Not counted' THEN 1 ELSE 0 END) not_counted,
    SUM(CASE WHEN lead_outcome='Open' AND counts_in_pipeline=1 THEN 1 ELSE 0 END) open_leads
  FROM cc_demo.advice WHERE admission_advised=1 AND is_duplicate=0 AND COALESCE(TRIM(slm), '') <> '' GROUP BY 1, 3, 5;

  DROP TABLE IF EXISTS cc_demo.refresh_log;
  CREATE TABLE cc_demo.refresh_log AS
  SELECT GETDATE() AS refreshed_at, (SELECT MAX(visit_date) FROM cc_demo.opd_visit) AS opd_through,
    (SELECT MAX(admission_date) FROM cc_demo.admission) AS admission_through, (SELECT MAX(consult_date) FROM cc_demo.advice) AS advice_through;

  DROP TABLE IF EXISTS cc_demo.data_status;
  CREATE TABLE cc_demo.data_status AS
  SELECT 'opd_visit'::VARCHAR(20) AS source, MAX(visit_date) AS latest_date FROM cc_demo.opd_visit
  UNION ALL SELECT 'admission', MAX(admission_date) FROM cc_demo.admission
  UNION ALL SELECT 'advice', MAX(consult_date) FROM cc_demo.advice
  UNION ALL SELECT 'octa', MAX(ticket_date) FROM cc_demo.octa_ticket;

  UPDATE cc_demo_key.params SET built_at = GETDATE();
END;
$$ LANGUAGE plpgsql;

-- Synthetic notes from the call outcome: a few fixed sentences, no name, no free text copied.
CREATE OR REPLACE FUNCTION cc_demo_key.synthetic_note(VARCHAR) RETURNS VARCHAR IMMUTABLE AS $$
  SELECT CASE
    WHEN $1 IS NULL THEN NULL
    WHEN LOWER($1) LIKE '%cost%' OR LOWER($1) LIKE '%expens%' OR LOWER($1) LIKE '%afford%' THEN 'Patient raised a cost concern; estimate shared.'
    WHEN LOWER($1) LIKE '%second opinion%' THEN 'Wants a second opinion before deciding.'
    WHEN LOWER($1) LIKE '%insur%' OR LOWER($1) LIKE '%tpa%' OR LOWER($1) LIKE '%approval%' THEN 'Waiting for insurance approval.'
    WHEN LOWER($1) LIKE '%not reach%' OR LOWER($1) LIKE '%no answer%' OR LOWER($1) LIKE '%rnr%' OR LOWER($1) LIKE '%switched off%' THEN 'Not reachable; will call again.'
    WHEN LOWER($1) LIKE '%call back%' OR LOWER($1) LIKE '%callback%' THEN 'Asked for a call back.'
    WHEN LOWER($1) LIKE '%another hospital%' OR LOWER($1) LIKE '%other hospital%' THEN 'Chose another hospital.'
    WHEN LOWER($1) LIKE '%convert%' OR LOWER($1) LIKE '%admit%' THEN 'Admitted.'
    WHEN LOWER($1) LIKE '%lost%' OR LOWER($1) LIKE '%not interested%' THEN 'Not going ahead for now.'
    ELSE 'Follow-up call made.'
  END
$$ LANGUAGE sql;
