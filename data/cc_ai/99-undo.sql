-- Removes everything 01-views.sql and 02-access.sql created. Nothing else in the cluster is touched.
REVOKE ALL ON ALL TABLES IN SCHEMA cc_ai FROM GROUP cc_ai_readers;
REVOKE USAGE ON SCHEMA cc_ai FROM GROUP cc_ai_readers;
ALTER DEFAULT PRIVILEGES IN SCHEMA cc_ai REVOKE SELECT ON TABLES FROM GROUP cc_ai_readers;
DROP USER IF EXISTS cc_ai_reader;
DROP GROUP cc_ai_readers;
DROP SCHEMA IF EXISTS cc_ai CASCADE;
