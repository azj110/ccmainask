-- The demo MCP's locked key (docs/action-mcp/05-demo-mcp.md): the alias tables, the sampling share
-- and money factor per unit, the date offset and the random seed. Only the masking job reads it:
-- the schema is owned by the admin that runs the job, and no user or group is granted anything on it,
-- least of all cc_demo_reader (03-access.sql). Run once, as that admin. Never by the lane that wrote it.
--
-- Parameters and their defaults (from the spec). The owner may change any of them before a build:
--   share_min, share_max     the hidden share of patients kept per unit       (0.70 to 0.90)
--   factor_min, factor_max   the hidden money factor per unit                 (0.85 to 1.15)
--   units_left_out           how many units are dropped entirely              (3; the spec says 2 or 3)
--   offset_weeks_min, _max   the range the date offset is drawn from, weeks   (4 to 26, shifted back)
--   date_offset_weeks        a fixed offset in weeks; NULL = drawn from the seed
--   seed                     drawn at random here and stored, so a rebuild gives the same numbers
--                            unless the owner changes it on purpose; never written in any file
-- Per unit, unit_alias.keep_share, money_factor and left_out may be set by hand; NULL = drawn from the seed.

CREATE SCHEMA IF NOT EXISTS cc_demo_key;
REVOKE ALL ON SCHEMA cc_demo_key FROM PUBLIC;

CREATE TABLE IF NOT EXISTS cc_demo_key.params (
  seed BIGINT NOT NULL,
  share_min DECIMAL(5,4) NOT NULL DEFAULT 0.70,
  share_max DECIMAL(5,4) NOT NULL DEFAULT 0.90,
  factor_min DECIMAL(5,4) NOT NULL DEFAULT 0.85,
  factor_max DECIMAL(5,4) NOT NULL DEFAULT 1.15,
  units_left_out INT NOT NULL DEFAULT 3,
  offset_weeks_min INT NOT NULL DEFAULT 4,
  offset_weeks_max INT NOT NULL DEFAULT 26,
  date_offset_weeks INT,
  built_at TIMESTAMP
);
-- One row only. The seed is random at creation; the job reads it, nothing else does.
INSERT INTO cc_demo_key.params (seed)
SELECT CAST(FLOOR(RANDOM() * 2147483646) + 1 AS BIGINT)
WHERE NOT EXISTS (SELECT 1 FROM cc_demo_key.params);

-- One row per real unit. The owner fills demo_unit_key, demo_label and demo_cluster with invented
-- values (the same keys as the demo stack's catalogue); the job fills the NULL draws.
CREATE TABLE IF NOT EXISTS cc_demo_key.unit_alias (
  real_unit_key VARCHAR(40) NOT NULL,
  demo_unit_key VARCHAR(40) NOT NULL,
  demo_label VARCHAR(60) NOT NULL,
  demo_cluster VARCHAR(40) NOT NULL,
  keep_share DECIMAL(5,4),
  money_factor DECIMAL(5,4),
  left_out BOOLEAN
);

-- Invented names the owner loads (kind 'doctor' or 'slm'), each checked by the leak test's alias
-- check so none matches a real doctor, SLM or unit. The job hands them out in seeded order.
CREATE TABLE IF NOT EXISTS cc_demo_key.name_pool (
  kind VARCHAR(10) NOT NULL,
  name VARCHAR(100) NOT NULL
);

-- Filled by the job: the same real name always becomes the same demo name.
CREATE TABLE IF NOT EXISTS cc_demo_key.doctor_alias (
  real_doctor VARCHAR(300) NOT NULL,
  demo_doctor VARCHAR(100) NOT NULL
);
CREATE TABLE IF NOT EXISTS cc_demo_key.slm_alias (
  real_slm VARCHAR(300) NOT NULL,
  demo_slm VARCHAR(100) NOT NULL
);
-- Patients kept by the sampling, with their new IDs; and the renumbered tickets.
CREATE TABLE IF NOT EXISTS cc_demo_key.patient_keep (
  real_id VARCHAR(64) NOT NULL,
  demo_id VARCHAR(16) NOT NULL
);
CREATE TABLE IF NOT EXISTS cc_demo_key.ticket_map (
  real_ticket_id VARCHAR(64) NOT NULL,
  demo_ticket_id BIGINT NOT NULL
);

REVOKE ALL ON ALL TABLES IN SCHEMA cc_demo_key FROM PUBLIC;
