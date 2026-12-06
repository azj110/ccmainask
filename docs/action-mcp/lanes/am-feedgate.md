# Lane am-feedgate (Wave 1, Phase 0)

**Stories:** US-0.4, US-0.5, US-0.6, US-0.11 in `02-prd-phase-0.md`. **Depends on:** contracts (on base).

## Build

- `data/cc_ai/feed_status.sql` (+ `feed_status.undo.sql`): a daily table built inside `cc_ai.refresh_daily()`, holding one row per unit, day and feed with the row count and its floor. Proposed rule: a unit-day is incomplete when any of its four feeds has no rows, or its volume is under half its average for that weekday over the last 4 weeks. The threshold is a setting. **Don't apply the SQL.** Ship it as files, and prove it with the existing SQL test harness or fixtures. Read the Redshift procedure gotchas in the memory notes cited in `CLAUDE.md` (one open cursor, `month` is reserved, variable names can't match table aliases).
- `action/feed-gate.ts`: `IsActionable` and `UnitDayStatus` from the contracts. An unknown or not-yet-checked day is **not actionable**.
- A connector tool, `data_status` (one marked block in `talk/tools.ts`), that everyone can read and that is scoped.
- A warning line on any tool answer whose date range covers an incomplete unit-day (US-0.5). Put this in one shared helper that tools call, and wire it into the existing tools within that block.
- Alarm job: a failed refresh, a parity gap or an incomplete feed emails the named recipients within 5 minutes. Reuse `platform/smtp.ts`, take recipients from a setting, and use a fake mailer in tests.

## Not in this lane

Detection, proposals, scope logic (use `ScopeCheck` through a stub until am-scope merges).

## Done when

A simulated missing day blocks `IsActionable`, shows in `data_status`, adds the warning line, and sends one alarm. Late data clears it on the next check. A refresh that didn't run marks every unit.
