-- Undoes 001-prod-users.sql: removes production's three Redshift users. Nothing else is touched.
-- Run after the production stack is rolled back or removed, so no Lambda still signs in as them.
REVOKE EXECUTE ON PROCEDURE cc_ai.refresh_daily() FROM cc_ai_refresher_prod;
REVOKE USAGE ON SCHEMA cc_ai FROM cc_ai_refresher_prod;
DROP USER IF EXISTS cc_ai_refresher_prod;
DROP USER IF EXISTS cc_ai_reader_prod_m;
DROP USER IF EXISTS cc_ai_reader_prod;
