-- Nightly rebuild of ttd_raw from care.* and octa.*, after the OCTA D-1 load (05:00 IST).
-- One transaction: readers see yesterday's rows until COMMIT. DELETE, not TRUNCATE (TRUNCATE commits).
-- Rebuilding from source every night is also how erasure works: a row removed or corrected at
-- source is gone from ttd_raw by the next morning (DPDP s.8(7)).
-- Keys: LEFT(SHA2(salt | value), 32). The salt never leaves ttd_secure.

BEGIN;

DELETE FROM ttd_raw.opd_visit;
INSERT INTO ttd_raw.opd_visit
SELECT u.unit, u.conv_unit, v."date"::date,
       LEFT(SHA2(s.salt || '|' || TRIM(v.registrationno), 256), 32),
       MAX(REGEXP_REPLACE(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(UPPER(v.doctorname), '[.]', ' '), '\\s+', ' ')), '^DR ', '')),
       CASE WHEN MAX(CASE WHEN UPPER(v.companyname) SIMILAR TO '%(AROGYA|AAROGYA|EHS|EMPLOYEE HEALTH SCHEME|AYUSHMAN|PMJAY|BSKY|CGHS|ECHS|ESI)%' THEN 1 ELSE 0 END) = 1
            THEN 'Non-CTI' ELSE 'CTI' END,
       MAX(CASE WHEN UPPER(v.companyname) SIMILAR TO '%(AROGYA|AAROGYA|EHS|EMPLOYEE HEALTH SCHEME|AYUSHMAN|PMJAY|BSKY|CGHS|ECHS|ESI)%' THEN 1 ELSE 0 END)
FROM care.opvisit v
JOIN ttd_raw.dim_unit u ON u.source = 'opvisit' AND u.source_value = UPPER(TRIM(v.unitname))
CROSS JOIN ttd_secure.salt s
WHERE v.registrationno IS NOT NULL AND v."date" >= '2025-01-01'
GROUP BY 1, 2, 3, 4;

DELETE FROM ttd_raw.prescription;
INSERT INTO ttd_raw.prescription
SELECT u.unit, u.conv_unit, p.cons_date::date,
       LEFT(SHA2(s.salt || '|' || TRIM(p.uhid), 256), 32),
       UPPER(TRIM(p.department)),
       REGEXP_REPLACE(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(UPPER(p.doctor), '[.]', ' '), '\\s+', ' ')), '^DR ', ''),
       CASE WHEN p.admission = 1 THEN 1 ELSE 0 END,
       CASE WHEN LOWER(p.admissiontype) IN ('surgery', 'mm', 'dc') THEN LOWER(p.admissiontype) ELSE 'other' END,
       NULLIF(TRIM(p.assigned), ''),
       NULLIF(TRIM(p."captured by"), ''),
       CASE WHEN p."admission converted" = 1 THEN 1 ELSE 0 END,
       CASE WHEN p.lead_lost_reason IS NULL OR TRIM(p.lead_lost_reason) = '' THEN NULL
            WHEN COUNT(*) OVER (PARTITION BY TRIM(p.lead_lost_reason)) >= 20 THEN LEFT(TRIM(p.lead_lost_reason), 200)
            ELSE 'Other' END,
       p.estimate, p.admission_rev, p.rank_in_concat
FROM care.opd_captured_ultimate p
JOIN ttd_raw.dim_unit u ON u.source = 'prescription' AND u.source_value = LOWER(TRIM(p.location))
CROSS JOIN ttd_secure.salt s
WHERE p.uhid IS NOT NULL;

DELETE FROM ttd_raw.admission;
INSERT INTO ttd_raw.admission
WITH mm AS (
  SELECT TRIM("encounter no") e,
         MAX(CASE WHEN UPPER("admission billing category") LIKE 'DIALY%' THEN 1 ELSE 0 END) dia,
         SUM("net amount") amt
  FROM care.master WHERE opip = 'IPD' GROUP BY 1)
SELECT u.unit, u.conv_unit, a.admissiondate::date,
       LEFT(SHA2(s.salt || '|' || TRIM(a.registrationno::varchar), 256), 32),
       LEFT(SHA2(s.salt || '|enc|' || TRIM(a.encounterno), 256), 32),
       CASE WHEN NULLIF(TRIM(a.ernumber), '') IS NULL THEN 0 ELSE 1 END,
       UPPER(TRIM(a.speciality)),
       UPPER(TRIM(a.admission_from)),
       CASE WHEN UPPER(a.companyname) SIMILAR TO '%(AROGYA|AAROGYA|EHS|EMPLOYEE HEALTH SCHEME|AYUSHMAN|PMJAY|BSKY|CGHS|ECHS|ESI)%' THEN 'Non-CTI' ELSE 'CTI' END,
       CASE WHEN COALESCE(mm.dia, 0) = 1 OR UPPER(a.speciality) LIKE '%DIALY%' THEN 1 ELSE 0 END,
       mm.amt
FROM care.admission_report a
JOIN ttd_raw.dim_unit u ON u.source = 'admission' AND u.source_value = UPPER(TRIM(a.facility))
LEFT JOIN mm ON mm.e = TRIM(a.encounterno)
CROSS JOIN ttd_secure.salt s
WHERE a.registrationno IS NOT NULL;

DELETE FROM ttd_raw.lead;
INSERT INTO ttd_raw.lead
SELECT LEFT(SHA2(s.salt || '|lead|' || t.ticket_id, 256), 32),
       CASE WHEN NULLIF(TRIM(t.uhid), '') IS NULL THEN NULL
            ELSE LEFT(SHA2(s.salt || '|' || TRIM(t.uhid), 256), 32) END,
       COALESCE(u.unit, 'Unmapped: ' || LEFT(t.unit, 40)), COALESCE(u.conv_unit, 'Unmapped'),
       (t.created_utc + INTERVAL '330 minutes')::date,
       t.created_utc + INTERVAL '330 minutes',
       REGEXP_REPLACE(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(UPPER(t.doctor_name), '[.]', ' '), '\\s+', ' ')), '^DR ', ''),
       UPPER(TRIM(t.specialty)), t.admission_advice, t.stage_name, t.status, t.substage_active,
       t.creator_name,
       NULLIF(TRIM(SPLIT_PART(t.assigned_names, ',', 1)), ''),
       t.assigned_names
FROM octa.ticket t
LEFT JOIN ttd_raw.dim_unit u ON u.source = 'octa' AND u.source_value = TRIM(t.unit)
CROSS JOIN ttd_secure.salt s;

DELETE FROM ttd_raw.lead_event;
INSERT INTO ttd_raw.lead_event
SELECT LEFT(SHA2(s.salt || '|lead|' || e.ticket_id, 256), 32),
       e.event_ts_utc + INTERVAL '330 minutes', e.event_date_ist, e.event_type,
       NULLIF(TRIM(e.actor), ''), e.status_to
FROM octa.activity_event e CROSS JOIN ttd_secure.salt s;

DELETE FROM ttd_raw.lead_call;
INSERT INTO ttd_raw.lead_call
SELECT LEFT(SHA2(s.salt || '|lead|' || c.ticket_id, 256), 32),
       c.call_utc + INTERVAL '330 minutes', c.call_date_ist, c.total_duration_sec, c.has_recording
FROM octa.call c CROSS JOIN ttd_secure.salt s
WHERE c.ticket_id IS NOT NULL;

DELETE FROM ttd_raw.lead_note;
INSERT INTO ttd_raw.lead_note
WITH names AS (
  SELECT rep_id, full_name FROM (
    SELECT rep_id, full_name, ROW_NUMBER() OVER (PARTITION BY rep_id ORDER BY snapshot_date DESC) rn
    FROM octa.representative_daily) WHERE rn = 1)
SELECT LEFT(SHA2(s.salt || '|lead|' || n.ticket_id, 256), 32),
       COALESCE(r.full_name, 'Unknown'), (n.note_utc + INTERVAL '330 minutes')::date
FROM octa.note n LEFT JOIN names r ON r.rep_id = n.creator_id
CROSS JOIN ttd_secure.salt s
WHERE n.ticket_id IS NOT NULL;

DELETE FROM ttd_raw.lead_lost;
INSERT INTO ttd_raw.lead_lost
SELECT LEFT(SHA2(s.salt || '|lead|' || p.ticket_id, 256), 32),
       (p.created_utc + INTERVAL '330 minutes')::date,
       CASE WHEN p.drop_reason IS NULL OR TRIM(p.drop_reason) = '' THEN NULL
            WHEN COUNT(*) OVER (PARTITION BY TRIM(p.drop_reason)) >= 20 THEN LEFT(TRIM(p.drop_reason), 200)
            ELSE 'Other' END
FROM octa.patient_status p CROSS JOIN ttd_secure.salt s
WHERE p.ticket_id IS NOT NULL;

DELETE FROM ttd_raw.lead_callback;
INSERT INTO ttd_raw.lead_callback
SELECT LEFT(SHA2(s.salt || '|lead|' || r.ticket_id, 256), 32),
       (r.scheduled_utc + INTERVAL '330 minutes')::date,
       CASE WHEN r.reason IS NULL OR TRIM(r.reason) = '' THEN NULL
            WHEN COUNT(*) OVER (PARTITION BY TRIM(r.reason)) >= 20 THEN LEFT(TRIM(r.reason), 200)
            ELSE 'Other' END,
       r.completed
FROM octa.rescheduler r CROSS JOIN ttd_secure.salt s
WHERE r.ticket_id IS NOT NULL;

DELETE FROM ttd_raw.staff_day;
INSERT INTO ttd_raw.staff_day
SELECT d.snapshot_date, d.full_name, d.role, d.location,
       d.last_login_utc + INTERVAL '330 minutes', d.lead_assignment_count, d.lead_assigned_count
FROM octa.representative_daily d;

INSERT INTO ttd_raw.refresh_log (table_name, rows_loaded)
SELECT 'opd_visit', COUNT(*) FROM ttd_raw.opd_visit UNION ALL
SELECT 'prescription', COUNT(*) FROM ttd_raw.prescription UNION ALL
SELECT 'admission', COUNT(*) FROM ttd_raw.admission UNION ALL
SELECT 'lead', COUNT(*) FROM ttd_raw.lead UNION ALL
SELECT 'lead_event', COUNT(*) FROM ttd_raw.lead_event UNION ALL
SELECT 'lead_call', COUNT(*) FROM ttd_raw.lead_call UNION ALL
SELECT 'lead_note', COUNT(*) FROM ttd_raw.lead_note UNION ALL
SELECT 'lead_lost', COUNT(*) FROM ttd_raw.lead_lost UNION ALL
SELECT 'lead_callback', COUNT(*) FROM ttd_raw.lead_callback UNION ALL
SELECT 'staff_day', COUNT(*) FROM ttd_raw.staff_day;

COMMIT;
