  -- Feed completeness (Action MCP, lane am-feedgate; US-0.4). One row per unit, IST day and feed for the
  -- last 14 full days: rows seen, the average for that weekday over the 4 weeks before, and the floor
  -- (that average x the floor % per feed). Every unit x day x feed is listed, so a feed with no rows is a
  -- 0, never a missing row. The app judges the day with the floor % from its own setting (feed-gate.ts);
  -- floor_rows here uses the defaults the generator was run with. Counts only: no patient column.
  -- Redshift procedure rules: no cursor here, no alias named month, no alias equal to a variable name.
  DROP TABLE IF EXISTS cc_ai.feed_status_next;
  CREATE TABLE cc_ai.feed_status_next SORTKEY(unit_key, status_day) AS
  WITH ist_today AS (SELECT CONVERT_TIMEZONE('Asia/Kolkata', GETDATE())::date AS d),
  offsets AS (
    SELECT wk.w * 7 + dy.x AS n FROM
      (SELECT 0 AS w UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) wk
      CROSS JOIN (SELECT 0 AS x UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) dy),
  cal AS (SELECT DATEADD(day, -o.n, t.d)::date AS cal_day FROM ist_today t CROSS JOIN offsets o WHERE o.n BETWEEN 1 AND 42),
  feeds AS (
    SELECT 'opd'::varchar(12) AS feed UNION ALL SELECT 'admission' UNION ALL SELECT 'advice' UNION ALL SELECT 'crm'),
  counts AS (
    SELECT ov.unit_key, ov.visit_date AS cal_day, 'opd'::varchar(12) AS feed, COUNT(*) AS row_count
      FROM cc_ai.opd_visit_next ov WHERE ov.visit_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT ad.unit_key, ad.admission_date, 'admission', COUNT(*)
      FROM cc_ai.admission_next ad WHERE ad.admission_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT av.unit_key, av.consult_date, 'advice', COUNT(*)
      FROM cc_ai.advice_next av WHERE av.consult_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2
    UNION ALL SELECT tk.unit_key, tk.ticket_date, 'crm', COUNT(*)
      FROM cc_ai.octa_ticket_next tk WHERE tk.ticket_date >= (SELECT d - 42 FROM ist_today) GROUP BY 1, 2),
  grid AS (
    SELECT um.unit_key, c.cal_day, f.feed, COALESCE(k.row_count, 0) AS row_count
    FROM cc_ai.unit_map um CROSS JOIN cal c CROSS JOIN feeds f
    LEFT JOIN counts k ON k.unit_key = um.unit_key AND k.cal_day = c.cal_day AND k.feed = f.feed),
  baseline AS (
    SELECT g.unit_key, g.cal_day, g.feed,
      CASE WHEN COUNT(p.cal_day) = 4 AND SUM(p.row_count) > 0 THEN SUM(p.row_count)::float / 4 END AS baseline_avg
    FROM grid g LEFT JOIN grid p ON p.unit_key = g.unit_key AND p.feed = g.feed
      AND p.cal_day IN (g.cal_day - 7, g.cal_day - 14, g.cal_day - 21, g.cal_day - 28)
    GROUP BY 1, 2, 3)
  SELECT g.unit_key, g.cal_day AS status_day, g.feed, g.row_count,
    ROUND(b.baseline_avg::decimal(14,3), 1)::decimal(12,1) AS baseline_avg,
    ROUND(b.baseline_avg::decimal(14,3) * CASE g.feed {{FLOOR_PCT_CASES}} END / 100.0, 1)::decimal(12,1) AS floor_rows,
    GETDATE() AS checked_at
  FROM grid g JOIN baseline b ON b.unit_key = g.unit_key AND b.cal_day = g.cal_day AND b.feed = g.feed
  WHERE g.cal_day >= (SELECT d - 14 FROM ist_today);
