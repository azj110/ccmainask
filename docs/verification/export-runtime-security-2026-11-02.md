# Server CSV export runtime/security evidence — 2026-11-02

Status: **code-only hardening verified; not rollout approval**. Base commit: `e494fd56f7bed5f222c91a189540b140cd105880`. Scope is export route, its regression tests, and this evidence. No source connection, credentials, AWS change, deployment, push, email, dependency installation, UI edit, or data-lane edit was performed.

## Actual transport and bounds

| Constraint                                                                                    | Source inspected                                          | Consequence                                                                                                           |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Lambda timeout is 15 seconds                                                                  | `infra/cdk/src/stacks/rest-url-stack.ts:102`              | Former 30-second export deadline could never deliver its timeout response in this runtime.                            |
| REST integration is buffered `AWS_PROXY`                                                      | Same file, `:159`; binary media `*/*` at `:32`            | No response-streaming integration is configured.                                                                      |
| UTF-8 CSV stays a text body                                                                   | `apps/api/src/nonclinical-lambda.ts:253-278`              | CSV quotes, slashes and controls expand during JSON serialization; base64 alone is not the correct size calculation.  |
| REST preserves bridge body/encoding                                                           | `apps/api/src/nonclinical-rest.ts:265-295`                | The serialized proxy envelope, not merely downloaded CSV, must fit Lambda's synchronous response limit.               |
| Synchronous Lambda request/response payload limit is 6 MB                                     | AWS Lambda quotas, retrieved 2026-11-02 (reference below) | Former 10,000,000-byte CSV limit was unsafe even before JSON/base64 overhead.                                         |
| REST payload is 10 MB; Regional integration default ceiling is 29 seconds (increase possible) | AWS REST quotas, retrieved 2026-11-02                     | These larger API Gateway limits do not relax this Lambda's smaller bounds. No quota increase is assumed or requested. |

New limits: **10,000 rows, 4,000,000 raw UTF-8 bytes, 5,500,000 JSON-encoded body bytes, 10,000 ms route budget**. Raw sizing includes BOM and CRLF; encoded sizing includes JSON string quotes, escaped CSV quotes/control characters, BOM and escaped CRLF. The encoded budget leaves at least 500,000 decimal bytes beneath 6 MB for the existing small proxy headers/envelope. The raw budget also bounds base64 should the transport change encoding; tests serialize both representations.

The deadline starts before the first session restoration and bounds every route-owned session/profile/source/audit await. Failure-audit attempts share that same deadline rather than delaying the error after expiry. A stalled attempt or release audit never releases CSV. A timed-out audit may still settle later; no failure-audit durability is asserted. No new pagination operation starts after timeout. Existing query cancellation is **not** claimed.

## Security and correctness

- Preserved profile export/page/unit authorization, doctor-role denial, restored-principal identity/permission checks and the intersection of profile patient detail, principal patient detail and principal PHI-export permissions. Rechecks occur between pages and after release-audit persistence.
- Preserved exact captured-unit and optional doctor checks on returned rows, the fixed column allowlist, name/UHID masking, conservative reason masking, formula neutralization, and canonical-unit/validated-date filename construction. Added defensive bucket masking for non-PHI requests: free text from a regressed source cannot escape through that column.
- Fixed real `pg` DATE representation: the installed parser returns a JavaScript Date for SQL DATE, which the old scalar whitelist rejected. Export now emits the parser's local calendar components, not UTC-converted date (which shifts IST midnight backward). Regression uses the actual installed parser and passed with `TZ=Asia/Kolkata`.
- Independent source review caught an introduced `return deny(...)` / `finally` timer-cleanup bug; `return await deny(...)` and a stalled-CSRF-denial regression fix it.
- Preserved `X-Export-Source-Status: partial` when any page is partial, `X-Export-Pagination: complete` only when page traversal ends, and `X-Export-Consistency: source-offset-not-snapshot`. Complete traversal is **not** a snapshot or guarantee of every row under concurrent mutation.

## Verified checks

All fixtures are synthetic; no patient data was queried.

- RED: JSON-escaping overflow returned 200 instead of 413; four stalled storage/audit cases exceeded their test deadline; actual pg DATE returned 503; untrusted bucket text escaped masking; stalled CSRF-denial audit exceeded its test deadline.
- GREEN: export + actual Lambda bridge + REST adapter suites: **42 passed** (26 export, 12 Lambda, 4 REST), no skips. Includes near-limit ASCII, multi-byte UTF-8, quote-heavy and control-heavy CSV through both real adapters, full serialized response below 6,000,000 bytes, alternate base64 envelope below the same bound, raw/encoded overflow, late source settlement, revocation, filename injection, formula prefixes, audit failures and empty/partial pages.
- Real wall-clock stalled-source check: **10,004 ms** in the final portable run, emits 504 `export_timeout`, no artifact; test asserts elapsed under 12 seconds. Other stalled dependency cases use Vitest's clock/timer controls rather than adding wall-clock waits.
- Full root portable suite: **70 files passed; 968 tests passed, 2 intentionally skipped restricted-source tests (970 total)**. This is not strict restricted-source parity, infra test coverage, browser E2E, or live source acceptance.
- `npm run typecheck` and `npm run build`: passed. Initial typecheck with a 768 MiB V8 heap failed from heap exhaustion; after checking free memory/no surviving task compiler, the bounded 1536 MiB rerun passed under the shared heavy-gate lock. No global/runtime memory setting was changed. Build emitted existing Zod/Rollup annotation warnings.
- Export-file ESLint, scoped Prettier, `git diff --check`, secret scan: passed; secret scan **0 findings**.
- Full `npm run lint`: **fails with 745 errors in unchanged OCTA browser/vendor files**. Those files and ESLint config match the base commit; no unrelated lint cleanup or waiver was applied.

Reproduction (existing pinned Node/shared dependencies, no install):

```sh
export PATH=/home/ubuntu/opt/node-v24.22.0-linux-x64/bin:$PATH
TZ=Asia/Kolkata node node_modules/vitest/vitest.mjs run apps/api/test/octa-export.test.ts apps/api/test/nonclinical-lambda.test.ts apps/api/test/nonclinical-rest.test.ts --pool=forks --maxWorkers=1
ASTER_PRODUCT_TRUTH_MODE=portable npm test -- --pool=forks --maxWorkers=1
```

## Remaining rollout holds / explicit ceilings

1. **Invocation-wide deadline still needs runtime ownership.** `apps/api/src/nonclinical-rest-entry.ts:30-67` awaits admission/config/dependency initialization before Express. A 10-second route budget leaves 5 seconds nominal headroom but cannot guarantee a response within 15 seconds if pre-route work consumes it. The entry does not pass Lambda remaining time to this route. Verify/propagate a real invocation-wide deadline in a separately scoped adapter/runtime change; do not silently extend the Lambda timeout.
2. **Cancellation requires the data owner.** `apps/api/src/octa/data/drill.ts:186-211` has no abort/cancel seam; it awaits credentials, then uses 8-second connection and 12-second query/statement timeouts and finally closes the client. An already-started operation can outlive the 10-second HTTP budget. No further pages launch, but Promise racing does not cancel SQL. The synthetic Lambda socket cannot observe a real viewer disconnect. Add and verify deadline-aware credential/connection/query cancellation and server-side statement budgets before claiming bounded source work.
3. **OFFSET is not snapshot consistency.** `data/drill.ts:135-136` sorts and uses OFFSET across separate source calls/connections, with no transaction snapshot/stable unique cursor contract. Concurrent changes may duplicate/omit rows; do not deduplicate by displayed fields because legitimate rows can match. A complete consistent export requires a data-lane snapshot/stable cursor seam or separately approved asynchronous artifact job.
4. **Full XLSX/PDF remains unimplemented.** CSV-only request validation still rejects other formats. Add reviewed maintained format tooling, source-backed full-row semantics, PHI/audit controls and transport/async delivery bounds when those formats are explicitly scoped. Do not handroll ZIP/XLSX/PDF libraries or relabel HTML/CSV as another format.
5. No hosted runtime, live audit durability, cold-start performance, live Redshift cancellation, source completeness, cloud quota or deployed-SHA claim follows from these offline tests. Full-tree lint and normal release/security approvals remain outstanding.

Public primary references (retrieved 2026-11-02):

- AWS Lambda quotas: `https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html`
- REST API execution quotas: `https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-execution-service-limits-table.html`
