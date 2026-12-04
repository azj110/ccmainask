/**
 * Owner decision 2026-12-04 (client release): figures before 1 Dec 2026 match the units' Power BI —
 * each unit from its go-live, no blank or unmapped doctors, and no 90-day ageing of leads advised
 * before 1 Dec. On in the app. The older unit tests turn it off (test/setup-reported-rules.ts) because
 * their synthetic data predates every go-live; test/octa-reported-rules.test.ts checks it on.
 */
export const reportedRules = { on: true };
export const REPORTED_RULES_TO = "2026-12-01";
