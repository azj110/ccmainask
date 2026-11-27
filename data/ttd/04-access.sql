-- The Ask reader: reads ttd_raw and ttd_rules, nothing else. No password (IAM temporary
-- credentials through the Data API), 120-second statement limit.
CREATE USER ttd_reader PASSWORD DISABLE;
ALTER USER ttd_reader SET statement_timeout TO 120000;
REVOKE ALL ON SCHEMA ttd_raw FROM PUBLIC;
REVOKE ALL ON SCHEMA ttd_rules FROM PUBLIC;
GRANT USAGE ON SCHEMA ttd_raw TO ttd_reader;
GRANT USAGE ON SCHEMA ttd_rules TO ttd_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA ttd_raw TO ttd_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA ttd_rules TO ttd_reader;
