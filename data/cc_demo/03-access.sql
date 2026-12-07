-- The demo server's database user (docs/action-mcp/05-demo-mcp.md): it can read schema cc_demo and
-- nothing else. No grant on cc_ai, cc_ai_m, ttd, the source schemas or the locked key cc_demo_key.
-- The demo stack signs in as this user through IAM (redshift:GetClusterCredentials for this user
-- only), so it has no password. Run as the admin that ran 01-key.sql and 02-build.sql. Never by the lane.

CREATE GROUP cc_demo_readers;
CREATE USER cc_demo_reader PASSWORD DISABLE IN GROUP cc_demo_readers;
ALTER USER cc_demo_reader SET statement_timeout TO 120000;         -- 120 s per query
ALTER USER cc_demo_reader SET query_group TO 'cc_demo';             -- for a WLM queue of its own
ALTER USER cc_demo_reader SET search_path TO cc_demo;               -- table names work unqualified

REVOKE ALL ON SCHEMA public FROM cc_demo_reader;
REVOKE ALL ON SCHEMA cc_demo_key FROM cc_demo_reader;
GRANT USAGE ON SCHEMA cc_demo TO GROUP cc_demo_readers;
GRANT SELECT ON ALL TABLES IN SCHEMA cc_demo TO GROUP cc_demo_readers;
ALTER DEFAULT PRIVILEGES IN SCHEMA cc_demo GRANT SELECT ON TABLES TO GROUP cc_demo_readers;
