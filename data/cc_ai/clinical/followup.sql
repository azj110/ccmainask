  -- Lead follow-up (owner, 4 Dec 2026): one row per advised lead (duplicates out), with its OCTA ticket,
  -- calls, the next follow-up from OCTA's rescheduler only, and comments. Analysts only (comment text):
  -- not in the masked copy. A lead's ticket: same unit and patient, ticketed 3 days before to 7 days
  -- after the consult, the admission ticket (Surgery, MM, DC) first, then the closest date. Tickets with
  -- no unit (Hitech's) are not matched (owner, 4 Dec 2026), so Hitech has no ticket, calls or follow-up.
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
    FROM care.octa_list_leads c JOIN cc_ai.unit_map u ON LOWER(TRIM(c.location))=LOWER(TRIM(u.octa_location))
    WHERE c.admission=1 AND NULLIF(TRIM(c.note),'') IS NOT NULL AND c.note NOT IN ('nan','NaN','None')
    GROUP BY 1, 2, 3, 4),
  tk AS (
    SELECT l.unit_key, l.uhid, l.consult_date, l.department, t.ticket_id,
      ROW_NUMBER() OVER (PARTITION BY l.unit_key, l.uhid, l.consult_date, l.department
        ORDER BY CASE WHEN t.admission_advice IN ('Surgery','MM','DC') THEN 0 ELSE 1 END,
          ABS(DATEDIFF(day, l.consult_date, t.ticket_date)), t.ticket_date, t.ticket_id) rn
    FROM l JOIN cc_ai.octa_ticket t ON t.unit_key=l.unit_key AND t.uhid=l.uhid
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
-- Hitech has no OCTA ticket in the data: no calls, follow-up date or ticket notes there; its lead_remark still shows. A follow-up date exists only when the SLM rescheduled.
