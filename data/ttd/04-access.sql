-- The Ask reader: sees ttd_rules views only. No password (IAM temporary credentials through
-- GetClusterCredentials / the Data API), 30-second statement limit, never ttd_raw or ttd_secure.
CREATE USER ttd_reader PASSWORD DISABLE;
ALTER USER ttd_reader SET statement_timeout TO 30000;
REVOKE ALL ON SCHEMA ttd_secure FROM PUBLIC;
REVOKE ALL ON SCHEMA ttd_raw FROM PUBLIC;
REVOKE ALL ON SCHEMA ttd_rules FROM PUBLIC;
GRANT USAGE ON SCHEMA ttd_rules TO ttd_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA ttd_rules TO ttd_reader;
-- Views are checked against their owner for ttd_raw, so the reader needs no grant there.
