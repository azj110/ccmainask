-- Removes everything 01-04 created. Touches nothing else (care.*, octa.* untouched).
DROP SCHEMA IF EXISTS ttd_rules CASCADE;
DROP SCHEMA IF EXISTS ttd_raw CASCADE;
DROP SCHEMA IF EXISTS ttd_secure CASCADE;
DROP USER IF EXISTS ttd_reader;
