-- Undo for the feed completeness table (lane am-feedgate). Needs the owner's go-ahead and a snapshot, like every
-- cc_ai change. Order matters:
-- 1. Re-create cc_ai.refresh_daily() without the feed block: run the 03-daily.sql from before this lane, e.g.
--      git show 1636b3b:data/cc_ai/03-daily.sql > 03-daily-before-feedgate.sql
--    and run only its CREATE OR REPLACE PROCEDURE cc_ai.refresh_daily() statement (the CREATE USER/GROUP lines
--    in that file already ran once and would fail again).
-- 2. Then drop the feed tables below. Nothing else in the cluster is touched.
DROP TABLE IF EXISTS cc_ai.feed_status_next;
DROP TABLE IF EXISTS cc_ai.feed_status_old;
DROP TABLE IF EXISTS cc_ai.feed_status;
DROP TABLE IF EXISTS cc_ai_m.feed_status_next;
DROP TABLE IF EXISTS cc_ai_m.feed_status;
