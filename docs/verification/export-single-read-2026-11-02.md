# Bounded single-read CSV export — offline verification

Base: `e23ade285b5835e1b174f1bf48123f9f9c30c686`. Development worktree: `/home/ubuntu/aster_export_single_read_20261102`. No live source, credentials, AWS, deployment, push, email or patient data was used.

## Contract

- Export-only loader shares drill filters, SQL projection and row whitelist, but issues one SELECT with a bound LIMIT of **10001**, with **no OFFSET**. Existing public drill pagination and its maximum page size of 500 stay unchanged.
- The HTTP route accepts the captured result only if its status is available/partial and it contains at most **10000** rows. An overflow sentinel rejects the whole request with HTTP 413 before CSV serialization/release. Source duplicate multiplicity is preserved; no inferred unique key, cursor or deduplication is introduced.
- Capturing one query result removes the demonstrated cross-page insertion/deletion duplication/omission. It does **not** establish native/external/federated view snapshot coverage, source/feed completeness, deterministic view dependencies or CURRENT_DATE timezone alignment. These require separately authorized metadata/source validation.
- Existing PHI/scope enforcement, reauthorization before and after release audit, audit gating, trusted invocation deadline, source client cancellation/cleanup, CSV formula defenses, 4,000,000 raw-byte and 5,500,000 encoded-byte bounds remain. Results below the row ceiling may still fail byte/time bounds. Supported candidate kinds and filters are unchanged; no browser subset filters were added.

## Browser integration hold (no UI edits in this slice)

Successful response and release audit now use consistency **`single-query-source-snapshot-unverified`**, not the inaccurate old `source-offset-not-snapshot`. The compatibility field `X-Export-Pagination: complete` and audit `pagination: complete` mean the entire accepted bounded query result was encoded, **not** clinical/source completeness or a snapshot guarantee. `X-Export-Row-Count` is the captured result count; source status remains available/partial and retains missing-field semantics.

The base browser `apps/web/public/octa/runtime.js` accepts only the old consistency label. Its owner must update that exact allowlist and display language to the new literal before integration/release. A legacy browser will fail closed rather than save the changed response. This backend commit alone is intentionally **not end-to-end UI-ready**. No broader selected-subset, arbitrary-size, XLSX/PDF or cross-download snapshot promise is made.

## Runnable checks

Use pinned Node `/home/ubuntu/opt/node-v24.22.0-linux-x64/bin` and the existing shared dependencies; heavy checks serialize through `/home/ubuntu/aster_hermes/kanban/aster_build.lock`.

```
node node_modules/vitest/vitest.mjs run \
  apps/api/test/export-single-read.test.ts \
  apps/api/test/octa-export.test.ts \
  apps/api/test/invocation-export-deadline.test.ts \
  apps/api/test/octa-drill-deadline.test.ts \
  apps/api/test/octa-data-drill.test.ts \
  apps/api/test/octa-data-older-open.test.ts \
  apps/api/test/octa-data-source-status-review.test.ts \
  --pool=forks --maxWorkers=1
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json --noEmit
node node_modules/typescript/bin/tsc -p apps/web/tsconfig.json --noEmit
```

**85 tests passed across 7 files.** The new 12-check loader/HTTP suite exercises the actual shared SQL builder through an injected synthetic source: one invocation, no OFFSET, bound10001, predicate/masking parity for pipeline/olderOpen/lost, unchanged public page cap, 0/10000/10001, duplicate multiplicity under later insertion/deletion, malformed/null/unavailable source, and sanitized failures. Existing HTTP and invocation suites were migrated to the export-only loader contract; required-audit failure and 10000/10001 checks were added. Existing timeout/real-pg loopback cleanup, auth/PHI revocation, byte-bound and formula-defense tests passed unchanged in behavior.

API and web no-emit typechecks passed. Scoped lint/format and diff checks passed after correcting unused parameters in the new test. No full repository suite, live Redshift execution, server cancellation, source snapshot, actual Lambda deployment, browser download or release-readiness claim.

Receipts outside Git: `/home/ubuntu/aster_export_single_read_red.log`, `/home/ubuntu/aster_export_single_read_green.log`, `/home/ubuntu/aster_export_single_read_checks.log`. Initial RED failed at the missing export-loader seam on the unmodified base (test collection), not a behavioral database test. The supplied prior reviewer characterization demonstrates the old insert/delete page drift. Independent native-agent read-only diff review reported no concrete correctness/security bug and retained the same source/UI ceilings.
