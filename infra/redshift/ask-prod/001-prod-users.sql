-- Production's own Redshift users for the ccmainask deployment (Action MCP, US-0.12).
-- They have no password: the production Lambdas sign in through IAM (redshift:GetClusterCredentials
-- for these three users only, granted by infra/cdk/src/stacks/ask-prod-stack.ts).
-- They join the groups data/cc_ai/02-access.sql and 03-daily.sql made, so they read exactly what the
-- UAT users read and nothing more.
-- Run by the owner as the cluster admin, after a snapshot, before the first production deploy.
-- Undo: 001-prod-users.undo.sql.
CREATE USER cc_ai_reader_prod PASSWORD DISABLE IN GROUP cc_ai_readers;
ALTER USER cc_ai_reader_prod SET statement_timeout TO 120000;
ALTER USER cc_ai_reader_prod SET query_group TO 'cc_ai';
ALTER USER cc_ai_reader_prod SET search_path TO cc_ai;
REVOKE ALL ON SCHEMA public FROM cc_ai_reader_prod;

CREATE USER cc_ai_reader_prod_m PASSWORD DISABLE IN GROUP cc_ai_readers_m;
ALTER USER cc_ai_reader_prod_m SET statement_timeout TO 120000;
ALTER USER cc_ai_reader_prod_m SET search_path TO cc_ai_m;
REVOKE ALL ON SCHEMA public FROM cc_ai_reader_prod_m;

CREATE USER cc_ai_refresher_prod PASSWORD DISABLE;
GRANT USAGE ON SCHEMA cc_ai TO cc_ai_refresher_prod;
GRANT EXECUTE ON PROCEDURE cc_ai.refresh_daily() TO cc_ai_refresher_prod;
