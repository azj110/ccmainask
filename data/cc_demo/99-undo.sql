-- Removes everything the demo MCP's SQL created. Nothing else in the cluster is touched.
-- undoes: 01-key.sql
-- undoes: 02-build.sql
-- undoes: 03-access.sql
REVOKE ALL ON ALL TABLES IN SCHEMA cc_demo FROM GROUP cc_demo_readers;
REVOKE USAGE ON SCHEMA cc_demo FROM GROUP cc_demo_readers;
ALTER DEFAULT PRIVILEGES IN SCHEMA cc_demo REVOKE SELECT ON TABLES FROM GROUP cc_demo_readers;
DROP USER IF EXISTS cc_demo_reader;
DROP GROUP cc_demo_readers;
DROP SCHEMA IF EXISTS cc_demo CASCADE;
DROP PROCEDURE cc_demo_key.build_demo_snapshot();
DROP FUNCTION cc_demo_key.synthetic_note(VARCHAR);
DROP FUNCTION cc_demo_key.nkey(VARCHAR);
DROP FUNCTION cc_demo_key.u01(VARCHAR);
DROP SCHEMA IF EXISTS cc_demo_key CASCADE;
