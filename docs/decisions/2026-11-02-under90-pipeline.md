# Owner decision — 2026-11-02

Owner confirmation: **“Keep pipeline under 90 days; show older open leads separately”.**

Operational pipeline is the current-date snapshot of source-open admission leads aged 0–89 calendar days, independent of report dates. Source-open leads aged 90+ remain Open and appear in a separate older-open count and authorized drill, excluded from operational volume, value, age, stale and workload totals. No age-derived Lost status is permitted. Source actual Lost, including 60/90-day expiration reasons, stays in the separate report-window Lost/Aged out cohort. Future dates enter neither snapshot. Unit, doctor, case-mix, payor and page restrictions remain unchanged; unavailable is not zero.

This resolves the previous open-retention ambiguity. The final operational age band is displayed 61–89 days (existing aggregate key retained for compatibility). Database current_date is the snapshot clock; API labels use IST. Clock alignment and authorized live reconciliation remain acceptance gaps; synthetic tests are not live evidence.
