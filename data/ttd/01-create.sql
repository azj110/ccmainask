-- Talk to your data: copy of OCTA + HIS for CARE Hospitals, in schemas of its own.
-- Nothing in care.*, octa.* or any other existing schema is created, altered or dropped.
-- Undo: 99-undo.sql (drops ttd_raw, ttd_rules and the ttd_reader user).
-- Before running: take a manual snapshot (see README.md, "Run order").
--
-- ttd_raw     OCTA + HIS rows with UHID and ticket id. Never copied: patient name, phone,
--             age, address (DPDP policy, owner 27 Nov 2026). Notes text and free-text
--             descriptions are also left out: they often hold names and phone numbers.
-- ttd_rules   views that apply the analysis rules (90-day HIS conversion, ER 45 days, in-hospital
--             advice, Banjara + COPC, payor at the visit).

CREATE SCHEMA IF NOT EXISTS ttd_raw;
CREATE SCHEMA IF NOT EXISTS ttd_rules;

-- Source spellings of each unit -> the unit name used everywhere (COPC inside Banjara for conversion).
CREATE TABLE IF NOT EXISTS ttd_raw.dim_unit (
  source       VARCHAR(20)  NOT NULL,   -- prescription | admission | opvisit | octa
  source_value VARCHAR(200) NOT NULL,
  unit         VARCHAR(60)  NOT NULL,   -- e.g. Banjara Hills, COPC
  conv_unit    VARCHAR(60)  NOT NULL,   -- conversion unit: COPC -> Banjara + COPC
  cluster      VARCHAR(40)  NOT NULL
);

-- HIS OPD billed visits: one row per unit, patient, day.
CREATE TABLE IF NOT EXISTS ttd_raw.opd_visit (
  unit         VARCHAR(60),
  conv_unit    VARCHAR(60),
  visit_date   DATE,
  uhid  VARCHAR(40),
  doctor       VARCHAR(200),
  payor_class  VARCHAR(10),   -- CTI (Corporate, Cash, TPA, Insurance) | Non-CTI
  scheme_flag  SMALLINT       -- Aarogyasri, EHS, PMJAY, CGHS, ECHS, ESI, BSKY ...
) SORTKEY (visit_date);

-- OCTA prescription capture (care.opd_captured_ultimate). admission_payor is left out on purpose:
-- it is set from the outcome and biases any comparison (rule Q-payor).
CREATE TABLE IF NOT EXISTS ttd_raw.prescription (
  unit            VARCHAR(60),
  conv_unit       VARCHAR(60),
  consult_date    DATE,
  uhid     VARCHAR(40),
  department      VARCHAR(200),
  doctor          VARCHAR(200),   -- normalised: upper case, no dots, no "DR"
  advised         SMALLINT,       -- 1 = admission advised
  advice_type     VARCHAR(20),    -- surgery | mm | dc | other
  slm             VARCHAR(200),
  captured_by     VARCHAR(200),
  octa_converted  SMALLINT,       -- OCTA's own converted flag
  lost_reason     VARCHAR(200),   -- reasons seen fewer than 20 times become 'Other'
  estimate        FLOAT8,
  admission_rev   FLOAT8,
  rank_in_concat  INTEGER
) SORTKEY (consult_date);

-- HIS admissions with dialysis flag and IP net amount from care.master.
CREATE TABLE IF NOT EXISTS ttd_raw.admission (
  unit            VARCHAR(60),
  conv_unit       VARCHAR(60),
  admission_date  DATE,
  uhid     VARCHAR(40),
  encounter_no   VARCHAR(40),
  er_flag         SMALLINT,
  specialty       VARCHAR(200),
  admission_from  VARCHAR(100),
  payor_class     VARCHAR(10),
  dialysis_flag   SMALLINT,
  net_amount      FLOAT8
) SORTKEY (admission_date);

-- OCTA leads (octa.ticket), latest state.
CREATE TABLE IF NOT EXISTS ttd_raw.lead (
  ticket_id         VARCHAR(40),
  uhid      VARCHAR(40),
  unit             VARCHAR(60),
  conv_unit        VARCHAR(60),
  created_date     DATE,
  created_ts_ist   TIMESTAMP,
  doctor           VARCHAR(200),
  specialty        VARCHAR(200),
  admission_advice VARCHAR(100),
  stage_name       VARCHAR(100),
  status           VARCHAR(200),
  substage_active  BOOLEAN,
  creator_name     VARCHAR(200),
  owner_name       VARCHAR(200),   -- first assigned SLM
  assigned_names   VARCHAR(1000)
) SORTKEY (created_date);

-- Every action on a lead (octa.activity_event) without the free-text detail.
CREATE TABLE IF NOT EXISTS ttd_raw.lead_event (
  ticket_id      VARCHAR(40),
  event_ts_ist  TIMESTAMP,
  event_date    DATE,
  event_type    VARCHAR(40),
  actor         VARCHAR(200),
  status_to     VARCHAR(200)
) SORTKEY (event_date);

CREATE TABLE IF NOT EXISTS ttd_raw.lead_call (
  ticket_id       VARCHAR(40),
  call_ts_ist    TIMESTAMP,
  call_date      DATE,
  duration_sec   FLOAT8,
  has_recording  BOOLEAN
) SORTKEY (call_date);

-- Who wrote a note and when; never the text.
CREATE TABLE IF NOT EXISTS ttd_raw.lead_note (
  ticket_id   VARCHAR(40),
  author     VARCHAR(200),
  note_date  DATE
) SORTKEY (note_date);

CREATE TABLE IF NOT EXISTS ttd_raw.lead_lost (
  ticket_id     VARCHAR(40),
  lost_date    DATE,
  drop_reason  VARCHAR(200)   -- reasons seen fewer than 20 times become 'Other'
) SORTKEY (lost_date);

CREATE TABLE IF NOT EXISTS ttd_raw.lead_callback (
  ticket_id        VARCHAR(40),
  scheduled_date  DATE,
  reason          VARCHAR(200),  -- reasons seen fewer than 20 times become 'Other'
  completed       BOOLEAN
) SORTKEY (scheduled_date);

-- Staff snapshot by day (no phone, email or password ever loaded).
CREATE TABLE IF NOT EXISTS ttd_raw.staff_day (
  snapshot_date          DATE,
  staff_name             VARCHAR(200),
  role                   VARCHAR(60),
  unit                   VARCHAR(60),
  last_login_ist         TIMESTAMP,
  lead_assignment_count  INTEGER,
  lead_assigned_count    INTEGER
) SORTKEY (snapshot_date);

-- Each refresh, per table: rows, for audit and the data-status answer.
CREATE TABLE IF NOT EXISTS ttd_raw.refresh_log (
  refreshed_at  TIMESTAMP DEFAULT GETDATE(),
  table_name    VARCHAR(60),
  rows_loaded   BIGINT
);

-- Unit spellings, from the November 2026 analysis (his.py LOC / FAC / OPU) and Command Center units.ts.
DELETE FROM ttd_raw.dim_unit;
INSERT INTO ttd_raw.dim_unit (source, source_value, unit, conv_unit, cluster) VALUES
 ('prescription','hitech','Hitech City','Hitech City','Hyderabad'),
 ('prescription','nampally','Nampally','Nampally','Hyderabad'),
 ('prescription','banjaraip','Banjara Hills','Banjara + COPC','Hyderabad'),
 ('prescription','banjaracopc','COPC','Banjara + COPC','Hyderabad'),
 ('prescription','malakpet','Malakpet','Malakpet','Hyderabad'),
 ('prescription','musheerabad','Musheerabad','Musheerabad','Hyderabad'),
 ('prescription','care chl hospital-indore','Indore','Indore','Central'),
 ('prescription','care hospital bhubaneswar','Bhubaneswar','Bhubaneswar','Odisha'),
 ('prescription','ramkrishna care hospital-raipur','Raipur','Raipur','Central'),
 ('prescription','vizag_healthcity','Vizag Health City','Vizag Health City','Andhra Pradesh'),
 ('prescription','vizag_ramnagar','Vizag Ramnagar','Vizag Ramnagar','Andhra Pradesh'),
 ('admission','CARE HOSPITAL HI-TECH CITY','Hitech City','Hitech City','Hyderabad'),
 ('admission','CARE HOSPITAL,NAMPALLY','Nampally','Nampally','Hyderabad'),
 ('admission','CARE HOSPITAL BANJARA HILLS','Banjara Hills','Banjara + COPC','Hyderabad'),
 ('admission','CARE HOSPITAL COPC','COPC','Banjara + COPC','Hyderabad'),
 ('admission','CARE HOSPITAL MALAKPET','Malakpet','Malakpet','Hyderabad'),
 ('admission','CARE HOSPITAL MUSHEERABAD','Musheerabad','Musheerabad','Hyderabad'),
 ('admission','CARE CHL HOSPITAL-INDORE','Indore','Indore','Central'),
 ('admission','CARE HOSPITAL BHUBANESWAR','Bhubaneswar','Bhubaneswar','Odisha'),
 ('admission','RAMKRISHNA CARE HOSPITAL-RAIPUR','Raipur','Raipur','Central'),
 ('admission','CARE HOSPITAL HEALTHCITY-VIZAG','Vizag Health City','Vizag Health City','Andhra Pradesh'),
 ('admission','CARE HOSPITAL RAMNAGAR-VIZAG','Vizag Ramnagar','Vizag Ramnagar','Andhra Pradesh'),
 ('opvisit','HITECH CITY','Hitech City','Hitech City','Hyderabad'),
 ('opvisit','NAMPALLY','Nampally','Nampally','Hyderabad'),
 ('opvisit','BANJARA','Banjara Hills','Banjara + COPC','Hyderabad'),
 ('opvisit','COPC','COPC','Banjara + COPC','Hyderabad'),
 ('opvisit','MALAKPET','Malakpet','Malakpet','Hyderabad'),
 ('opvisit','MSRD','Musheerabad','Musheerabad','Hyderabad'),
 ('opvisit','CARECHL','Indore','Indore','Central'),
 ('opvisit','BBSR2','Bhubaneswar','Bhubaneswar','Odisha'),
 ('opvisit','RAIPUR','Raipur','Raipur','Central'),
 ('opvisit','VIZAGHC','Vizag Health City','Vizag Health City','Andhra Pradesh'),
 ('opvisit','VISAKHA1','Vizag Ramnagar','Vizag Ramnagar','Andhra Pradesh');
-- OCTA ticket.unit spellings are added after the first dry run lists them (README, step 4).
