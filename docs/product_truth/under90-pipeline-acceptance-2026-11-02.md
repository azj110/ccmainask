# Under-90 pipeline increment — 2026-11-02

Decision: `docs/decisions/2026-11-02-under90-pipeline.md`.

Coverage: scoped aggregate SQL → olderOpen fact → C6/U7/D4 metric and per-unit ruleInput.olderOpenN → payload db.pipeline.olderOpen → page projection → unit/group/doctor display. Existing authorized drill route gains olderOpen, bound to pipeline permission (doctor persona to doctor permission). Unit and case-mix parameters, doctor binding, audit gate, pagination and principal/profile PHI intersection are unchanged. No report-date filter applies to either snapshot. Existing Lost/expiry cohorts remain report-window source-status cohorts.

Regression evidence: synthetic SQLite execution of emitted age/status predicates tests 89, 90, 91, future, converted and already Lost/expired leads; injected aggregate tests cover null/zero, failed source, unsupported payor, COPC masking, metric/payload/page projection. HTTP checks cover unit/page/doctor restrictions. UI VM checks cover visible count, scoped real runtime transport, group null propagation and doctor-role rendering.

Acceptance limits: no raw/live rows or credentials accessed; no full Redshift SQL execution, live numeric/PBI reconciliation, browser UAT or deployment. Database current_date versus IST API labels still requires clock validation. Selected-doctor cards for non-doctor personas omit the drill because the existing drill API has no authorized selected-doctor selector; the aggregate remains doctor-scoped. Unknown consultation dates cannot be age-classified. Existing partial detail source mappings remain partial.

Verification on the isolated candidate: 103 focused tests passed (11 files); API suite excluding independently owned static hash gate: 361 tests passed (25 files). Root typecheck and production build passed; scoped ESLint and git diff --check passed. Build emits upstream Zod annotation warnings only. Static hash test still expects the old rules extraction hash and is assigned to the separate validation lane; current rules SHA-256 is babeee58a010d13bb5bfc9676a27277bc051561a0e4a9b904a5601b6c6eb643f.
