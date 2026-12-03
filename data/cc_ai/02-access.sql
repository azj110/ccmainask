-- Reader for the Claude connector's open SQL (query_data). It can read schema cc_ai and nothing else:
-- no care, octa, other clients' schemas (med, medanta, paras, sharda, star, aster) or system tables.
-- Plain views and the materialised view run with their owner's rights, so no grant on care.* or octa.*
-- is needed. Run as the admin that ran 01-views.sql. The app signs in through IAM
-- (redshift:GetClusterCredentials for this user only), so the user has no password.

CREATE GROUP cc_ai_readers;
CREATE USER cc_ai_reader PASSWORD DISABLE IN GROUP cc_ai_readers;
ALTER USER cc_ai_reader SET statement_timeout TO 120000;          -- 120 s per query
ALTER USER cc_ai_reader SET query_group TO 'cc_ai';                -- for a WLM queue of its own
ALTER USER cc_ai_reader SET search_path TO cc_ai;                  -- view names work unqualified

REVOKE ALL ON SCHEMA public FROM cc_ai_reader;
GRANT USAGE ON SCHEMA cc_ai TO GROUP cc_ai_readers;
GRANT SELECT ON ALL TABLES IN SCHEMA cc_ai TO GROUP cc_ai_readers;
ALTER DEFAULT PRIVILEGES IN SCHEMA cc_ai GRANT SELECT ON TABLES TO GROUP cc_ai_readers;

-- WLM (cluster parameter group, done in the console): a manual queue for user group cc_ai_readers /
-- query group 'cc_ai', concurrency 2, so connector questions cannot slow Command Center.
