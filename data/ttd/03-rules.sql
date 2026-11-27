-- ttd_rules: the November 2026 analysis rules, as views over ttd_raw. The Ask reader sees only this
-- schema. No view outputs a patient or lead key; keys are used inside the joins only.
--
-- Rules (owner decisions 27 Nov 2026 and the analysis):
--   R1 Conversion is checked in HIS: first non-dialysis admission at the same conversion unit
--      0-90 days after the consult; ER admissions count 0-45 days. 21 days is the early read.
--   R2 Banjara Hills and COPC are one conversion unit (conv_unit).
--   R3 In-hospital advice (patient admitted at that unit 1-15 days before the consult) is reported
--      separately and left out of the clean rate.
--   R4 Payor is the payor at the OPD visit (opvisit), never OCTA's admission_payor.
--   R5 A month is matured only when every consult in it has its full 90 days in the data.
--   R6 Doctor names are normalised (upper case, no dots, no "DR").
--   R7 No department exclusions (owner decision 27 Nov: "don't exclude anything").

CREATE OR REPLACE VIEW ttd_rules.data_status AS
SELECT 'opd_visit' AS source, MIN(visit_date) AS first_date, MAX(visit_date) AS last_date FROM ttd_raw.opd_visit
UNION ALL SELECT 'prescription', MIN(consult_date), MAX(consult_date) FROM ttd_raw.prescription
UNION ALL SELECT 'admission', MIN(admission_date), MAX(admission_date) FROM ttd_raw.admission
UNION ALL SELECT 'octa_lead', MIN(created_date), MAX(created_date) FROM ttd_raw.lead
UNION ALL SELECT 'octa_activity', MIN(event_date), MAX(event_date) FROM ttd_raw.lead_event
UNION ALL SELECT 'octa_call', MIN(call_date), MAX(call_date) FROM ttd_raw.lead_call
UNION ALL SELECT 'staff_snapshot', MIN(snapshot_date), MAX(snapshot_date) FROM ttd_raw.staff_day
UNION ALL SELECT 'last_refresh', MAX(refreshed_at)::date, MAX(refreshed_at)::date FROM ttd_raw.refresh_log;

-- One row per admission advice (Surgery, MM, Day care), de-duplicated as in the analysis.
CREATE OR REPLACE VIEW ttd_rules.advice_outcome AS
WITH adv AS (
  SELECT * FROM (
    SELECT p.*, ROW_NUMBER() OVER (
             PARTITION BY p.conv_unit, p.patient_key, p.consult_date, p.doctor
             ORDER BY p.rank_in_concat) AS rn
    FROM ttd_raw.prescription p
    WHERE p.advised = 1 AND p.advice_type IN ('surgery', 'mm', 'dc')) x
  WHERE rn = 1),
adm AS (SELECT * FROM ttd_raw.admission WHERE dialysis_flag = 0),
outcome AS (
  SELECT a.conv_unit, a.patient_key, a.consult_date, a.doctor,
         d.admission_date, d.er_flag, d.specialty, d.net_amount,
         ROW_NUMBER() OVER (PARTITION BY a.conv_unit, a.patient_key, a.consult_date, a.doctor
                            ORDER BY d.admission_date) AS k
  FROM adv a JOIN adm d
    ON d.conv_unit = a.conv_unit AND d.patient_key = a.patient_key
   AND DATEDIFF(day, a.consult_date, d.admission_date) BETWEEN 0
       AND CASE WHEN d.er_flag = 1 THEN 45 ELSE 90 END),
inhosp AS (
  SELECT DISTINCT a.conv_unit, a.patient_key, a.consult_date
  FROM adv a JOIN adm d
    ON d.conv_unit = a.conv_unit AND d.patient_key = a.patient_key
   AND DATEDIFF(day, d.admission_date, a.consult_date) BETWEEN 1 AND 15),
asof AS (SELECT MAX(admission_date) AS last_adm FROM adm)
SELECT a.conv_unit, a.unit, a.consult_date,
       DATE_TRUNC('month', a.consult_date)::date AS consult_month,
       a.department, a.doctor, a.advice_type, a.slm,
       COALESCE(v.payor_class, 'Unknown') AS payor_class,
       CASE WHEN h.patient_key IS NULL THEN 0 ELSE 1 END AS in_hospital_advice,
       a.octa_converted,
       CASE WHEN o.admission_date IS NULL THEN 0 ELSE 1 END AS admitted_90d,
       CASE WHEN o.admission_date IS NOT NULL
             AND DATEDIFF(day, a.consult_date, o.admission_date) <= 21 THEN 1 ELSE 0 END AS admitted_21d,
       DATEDIFF(day, a.consult_date, o.admission_date) AS days_to_admission,
       o.er_flag AS admission_er, o.specialty AS admission_specialty, o.net_amount AS admission_amount,
       a.lost_reason,
       CASE WHEN a.consult_date <= DATEADD(day, -90, s.last_adm) THEN 1 ELSE 0 END AS matured_90d
FROM adv a
CROSS JOIN asof s
LEFT JOIN outcome o ON o.k = 1 AND o.conv_unit = a.conv_unit AND o.patient_key = a.patient_key
       AND o.consult_date = a.consult_date AND o.doctor = a.doctor
LEFT JOIN inhosp h ON h.conv_unit = a.conv_unit AND h.patient_key = a.patient_key
       AND h.consult_date = a.consult_date
LEFT JOIN ttd_raw.opd_visit v ON v.unit = a.unit AND v.patient_key = a.patient_key
       AND v.visit_date = a.consult_date;

-- The funnel by conversion unit and month: OPD -> captured -> advised -> admitted (90 days).
CREATE OR REPLACE VIEW ttd_rules.funnel_unit_month AS
WITH opd AS (
  SELECT conv_unit, DATE_TRUNC('month', visit_date)::date AS month, COUNT(*) AS opd_billed
  FROM ttd_raw.opd_visit GROUP BY 1, 2),
cap AS (
  SELECT conv_unit, DATE_TRUNC('month', consult_date)::date AS month,
         COUNT(DISTINCT patient_key || consult_date::varchar) AS captured
  FROM ttd_raw.prescription GROUP BY 1, 2),
adv AS (
  SELECT conv_unit, consult_month AS month,
         COUNT(*) AS advised,
         SUM(in_hospital_advice) AS in_hospital_advice,
         SUM(1 - in_hospital_advice) AS advised_clean,
         SUM(admitted_90d) AS admitted_90d,
         SUM(CASE WHEN in_hospital_advice = 0 THEN admitted_90d ELSE 0 END) AS admitted_90d_clean,
         SUM(admitted_21d) AS admitted_21d,
         SUM(octa_converted) AS octa_converted,
         MIN(matured_90d) AS matured
  FROM ttd_rules.advice_outcome GROUP BY 1, 2),
ip AS (
  SELECT conv_unit, DATE_TRUNC('month', admission_date)::date AS month, COUNT(*) AS admissions
  FROM ttd_raw.admission WHERE dialysis_flag = 0 GROUP BY 1, 2)
SELECT COALESCE(o.conv_unit, a.conv_unit) AS conv_unit, COALESCE(o.month, a.month) AS month,
       o.opd_billed, c.captured, a.advised, a.in_hospital_advice, a.advised_clean,
       a.admitted_90d, a.admitted_90d_clean, a.admitted_21d, a.octa_converted, i.admissions,
       ROUND(100.0 * c.captured / NULLIF(o.opd_billed, 0), 2) AS capture_pct,
       ROUND(100.0 * a.advised / NULLIF(c.captured, 0), 2) AS advise_pct,
       ROUND(100.0 * a.admitted_90d_clean / NULLIF(a.advised_clean, 0), 2) AS adv_to_ip_90d_clean_pct,
       ROUND(100.0 * a.admitted_90d / NULLIF(a.advised, 0), 2) AS adv_to_ip_90d_pct,
       ROUND(100.0 * a.octa_converted / NULLIF(a.advised, 0), 2) AS octa_flag_pct,
       ROUND(1000.0 * i.admissions / NULLIF(o.opd_billed, 0), 1) AS ip_per_1000_opd,
       COALESCE(a.matured, 0) AS matured_90d
FROM opd o
FULL JOIN adv a ON a.conv_unit = o.conv_unit AND a.month = o.month
LEFT JOIN cap c ON c.conv_unit = COALESCE(o.conv_unit, a.conv_unit) AND c.month = COALESCE(o.month, a.month)
LEFT JOIN ip i ON i.conv_unit = COALESCE(o.conv_unit, a.conv_unit) AND i.month = COALESCE(o.month, a.month);

-- One row per OCTA lead: who worked it, how fast, and whether the patient was admitted in 90 days.
CREATE OR REPLACE VIEW ttd_rules.lead_work AS
WITH ev AS (
  SELECT e.lead_key,
         MIN(e.event_ts_ist) AS first_action_ts,
         SUM(CASE WHEN DATEDIFF(day, l.created_date, e.event_date) BETWEEN 0 AND 3 THEN 1 ELSE 0 END) AS actions_d3,
         SUM(CASE WHEN e.event_type = 'OutboundCall'
                   AND DATEDIFF(day, l.created_date, e.event_date) BETWEEN 0 AND 3 THEN 1 ELSE 0 END) AS calls_d3,
         COUNT(*) AS actions_total
  FROM ttd_raw.lead_event e JOIN ttd_raw.lead l ON l.lead_key = e.lead_key
  WHERE e.event_type NOT IN ('ticketcreated', 'DuplicateUpdate')
  GROUP BY 1),
calls AS (
  SELECT lead_key, COUNT(*) AS calls_logged, SUM(duration_sec) AS call_seconds
  FROM ttd_raw.lead_call GROUP BY 1),
adm AS (
  SELECT l.lead_key, MIN(d.admission_date) AS admission_date
  FROM ttd_raw.lead l JOIN ttd_raw.admission d
    ON d.conv_unit = l.conv_unit AND d.patient_key = l.patient_key AND d.dialysis_flag = 0
   AND DATEDIFF(day, l.created_date, d.admission_date) BETWEEN 0
       AND CASE WHEN d.er_flag = 1 THEN 45 ELSE 90 END
  GROUP BY 1),
lost AS (SELECT lead_key, MAX(drop_reason) AS drop_reason FROM ttd_raw.lead_lost GROUP BY 1)
SELECT l.conv_unit, l.unit, l.created_date, DATE_TRUNC('month', l.created_date)::date AS created_month,
       l.doctor, l.specialty, l.admission_advice, l.stage_name, l.status, l.owner_name,
       COALESCE(ev.actions_d3, 0) AS actions_d3, COALESCE(ev.calls_d3, 0) AS calls_d3,
       COALESCE(ev.actions_total, 0) AS actions_total,
       DATEDIFF(hour, l.created_ts_ist, ev.first_action_ts) AS hours_to_first_action,
       COALESCE(c.calls_logged, 0) AS calls_logged, COALESCE(c.call_seconds, 0) AS call_seconds,
       CASE WHEN COALESCE(ev.actions_d3, 0) > 0 THEN 1 ELSE 0 END AS worked_by_d3,
       CASE WHEN a.admission_date IS NULL THEN 0 ELSE 1 END AS admitted_90d,
       DATEDIFF(day, l.created_date, a.admission_date) AS days_to_admission,
       x.drop_reason
FROM ttd_raw.lead l
LEFT JOIN ev ON ev.lead_key = l.lead_key
LEFT JOIN calls c ON c.lead_key = l.lead_key
LEFT JOIN adm a ON a.lead_key = l.lead_key
LEFT JOIN lost x ON x.lead_key = l.lead_key;

-- What each staff member did each day. Calls log only a first name: when it is the lead owner's
-- first name, the action is credited to the owner (analysis rule; the full resolver is in names.py).
CREATE OR REPLACE VIEW ttd_rules.staff_activity_day AS
SELECT CASE WHEN l.owner_name IS NOT NULL AND e.actor IS NOT NULL
             AND (UPPER(l.owner_name) = UPPER(e.actor) OR UPPER(l.owner_name) LIKE UPPER(e.actor) || ' %')
            THEN l.owner_name ELSE e.actor END AS staff_name,
       l.conv_unit, e.event_date,
       COUNT(*) AS actions,
       SUM(CASE WHEN e.event_type = 'OutboundCall' THEN 1 ELSE 0 END) AS calls,
       SUM(CASE WHEN e.event_type = 'Status' THEN 1 ELSE 0 END) AS status_changes,
       SUM(CASE WHEN e.event_type = 'note' THEN 1 ELSE 0 END) AS notes,
       SUM(CASE WHEN e.event_type = 'Rescheduler' THEN 1 ELSE 0 END) AS callbacks_set,
       COUNT(DISTINCT e.lead_key) AS leads_touched
FROM ttd_raw.lead_event e JOIN ttd_raw.lead l ON l.lead_key = e.lead_key
WHERE e.event_type NOT IN ('ticketcreated', 'DuplicateUpdate') AND e.actor IS NOT NULL
GROUP BY 1, 2, 3;

-- Latest login per staff member (history exists only from 26 Nov 2026).
CREATE OR REPLACE VIEW ttd_rules.staff_login AS
SELECT staff_name, role, unit AS location, last_login_ist,
       DATEDIFF(day, last_login_ist, GETDATE()) AS days_since_login,
       lead_assignment_count, lead_assigned_count, snapshot_date
FROM (SELECT s.*, ROW_NUMBER() OVER (PARTITION BY staff_name ORDER BY snapshot_date DESC) rn
      FROM ttd_raw.staff_day s) WHERE rn = 1;

-- What each view means, for the Ask assistant (read with the views; small, so cheap in tokens).
CREATE OR REPLACE VIEW ttd_rules.catalog AS
SELECT 'funnel_unit_month' AS view_name, 'Funnel by conversion unit and month: opd_billed, captured, advised, in-hospital advice, admitted in 90 days (clean = without in-hospital advice), OCTA flag, IP per 1,000 OPD. Use matured_90d = 1 months for conversion.' AS meaning
UNION ALL SELECT 'advice_outcome', 'One row per admission advice: unit, date, department, doctor, advice type, SLM, payor at visit, in-hospital flag, admitted in 21 / 90 days, days to admission. Aggregate it; never list rows.'
UNION ALL SELECT 'lead_work', 'One row per OCTA lead: owner SLM, actions and calls by day 3, hours to first action, call seconds, admitted in 90 days, drop reason. Aggregate it.'
UNION ALL SELECT 'staff_activity_day', 'Per staff member per day: actions, calls, status changes, notes, call-backs set, leads touched.'
UNION ALL SELECT 'staff_login', 'Latest login per staff member and days since; history from 26 Nov 2026 only.'
UNION ALL SELECT 'data_status', 'First and last date in each source, and the last refresh.';
