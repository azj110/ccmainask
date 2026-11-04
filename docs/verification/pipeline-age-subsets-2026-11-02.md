# Pipeline age subsets — offline verification (2026-11-02)

Base: `17c1fba382598b32e6042847fb01cd4bb4596f58`; isolated VM worktree
`/home/ubuntu/aster_pipeline_age_subsets_20261102`. No source credentials, live
patient reads, AWS changes, push, deployment or mail.

## Delivered

- Shared typed `ageSubset` allowlist for GET drill and POST CSV: `stale`
  (14–89), `0-14`, `15-30`, `31-60`, `61-89`, `over30` (31–89).
  All intersect existing source-open 0–89 predicates; `olderOpen` remains 90+,
  separate from source Lost. SQL bounds are bound integers, not client predicates.
- Existing paginated drill and one-read export use the same `readRows` path;
  export still captures at most 10001 rows and rejects overflow, not truncates.
  Trusted deadlines, source cleanup, masking and audit-before-release remain.
- Runtime carries exact clicked unit/doctor/subset through pagination and CSV.
  Stale card/league, age chart, native age-band and over-30 buttons use that path.
  Unknown/conflicting age inputs, department, SLM, arbitrary predicates and other
  unsupported selections fail explicitly without issuing a broader request.
- Drill rechecks session/profile after source/result-audit waits, before release,
  denying unit/page/role/doctor/PHI revocation. CSV keeps its existing repeated
  checks. Browser downloads remain identifier-masked.

## Evidence

- New backend tests execute emitted SQL with a narrow SQLite integer-calendar /
  cast adapter and synthetic fixtures, through real HTTP list/export routes.
  Edges: future, 0, 13, 14, 15, 30, 31, 60, 61, 89, 90, 91, null dates; band totals,
  scope, null source, invalid inputs, doctor binding, revocation, 10000/10001 rows.
- New renderer/runtime tests exercise actual handlers and pagination/download
  transport. Existing UI/HTTP expectations updated from unsupported-age behavior
  to typed subset behavior; unsupported filters remain denied.
- Root portable suite: **1145 passed, 2 intentionally skipped restricted-source
  tests, 0 failed**, 1147 total. Includes export deadline and real-pg cleanup tests.
- `npm run typecheck`, `npm run build`, scoped API/test ESLint, secret scan and
  `git diff --check` pass. Build emits existing dependency annotation warnings.
- Whole-repository lint still has 743 errors in legacy/vendor JS. No lint/vendor
  edits. Touched JS compared with exact base: runtime 2→2, app 131→131, zero new
  rule/message findings. Separate lint lane owns remediation.
- Full JSON suite receipts preserved outside Git at
  `/home/ubuntu/aster_pipeline_age_subsets_evidence_20261102/`.

## Acceptance boundaries

These are offline executable proofs, not live Redshift syntax/numeric acceptance,
real-browser visual/a11y UAT or release approval. Database `current_date` remains
the approved snapshot clock; its alignment with API IST labels is unverified.
List and export share predicates, not a transaction across requests: intervening
source changes can change rows/counts. Source-view snapshot coverage and feed
completeness remain unverified. Unsupported detail-field mappings, departmental/
SLM subsets and U13 decisions are not invented or marked complete here.
