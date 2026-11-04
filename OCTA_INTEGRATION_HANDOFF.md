# OCTA merged integration verification — 2026-11-02

**Local integration increment only; not product completion or release approval.** No deployment, push, AWS changes, credential access, live Redshift/patient queries, email or dependency install.

## Artifact and preserved history

- Worktree: `/home/ubuntu/aster_lane_integration_20261102`
- Branch: `lane-integration-20261102`
- Base: `aed91fa0e3915846dffd9ec0d50c746ee42ca867`
- Data history, all preserved: `31b22719d2e7a23d57fe01d20a231b83b7016c02` (aggregate engine), `42084abc46e087443fb922f30147dc912ca625dd` (drill source), `0ac67152590eb98f2408305065fc598f2bbe9ace` (HTTP/payload).
- Platform: `cea95a53ca0b417c8c881aad82028847d4b287b6`.
- UI: **original** `90333fab26acbcec172d40cb450a9b2789596666`. Concurrent UI remediation is NOT included; merge and reverify its final commit separately.
- Merge commits: data `5f7ba62`, platform `6ab4db1`, UI `ae66dae` (all no-ff, from the base). Original lane worktrees were not edited.
- Shared existing node_modules used. No dependency installation.

## Bounded corrections

1. Data routes now enforce additive `profile.pages` for payload, doctor and all six drill siblings before audit/source access. Doctor page access remains bound to the profile doctor on all routes. Other drill requirements: recon=compliance; lost=conversion; pipeline=pipeline; calls/neverCalled/converted=slm.
2. **Fail-closed ceiling:** non-doctor bundled payload requires compliance/conversion/advised/pipeline/slm/doctor when an explicit pages list exists. A pipeline-only user can use the authorized pipeline drill but receives 403 for the bundled payload. Implement a reviewed page-specific payload projection before claiming narrowed-profile UI works; do not bypass this guard merely to unblock boot.
3. Matrix actuals are fractions, matching UI percentage formatting; canonical metric values remain percentage points. Pharmacy matrix key is `oppharm`.
4. Payload explicitly reports `config.targetApproved=false` and `meta.unavailable.targets`. No approved-target source/approval workflow was invented. This metadata alone does not cure legacy client rule defaults.

Added `apps/api/test/octa-merged-security.test.ts`: actual HTTP via supertest, real platform resolver/audit and real SQL builders with **test-only injected** memory DB and synthetic source responses. Credential loader and mail transport throw. Checks page/unit/doctor scope, unknown/disabled/corrupt profiles, PHI masking despite profile permission, pre-read/post-read audit failures, unavailable drill/doctor responses, matrix units and target metadata. This is not authentication-provider, persistence-service or Redshift execution UAT.

Regression tests first reproduced page disclosure (200 instead of 403), then matrix 80 instead of 0.8; passed after correction. Independent read-only reviewer found no concrete blocker in the bounded correction; noted explicit doctor `pages:["doctor"]` positive-case coverage could be extended.

## Executed verification

All commands from integration worktree unless noted:

```sh
export PATH=/home/ubuntu/opt/node-v24.22.0-linux-x64/bin:$PATH
./node_modules/.bin/vitest run apps/api/test/octa-data* apps/api/test/octa-platform* apps/api/test/octa-ui-static.test.ts
# Initial merged lanes: 7 files, 78 tests passed.
./node_modules/.bin/vitest run apps/api/test/octa-merged-security.test.ts
# After corrections: 7 tests passed.
./node_modules/.bin/vitest run apps/api/test packages/contracts/test packages/runtime/test scripts/security/secret-scan.test.ts
# 25 files, 463 tests passed; /home/ubuntu/octa-integration-focused-tests.log
./node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit
# exit 0
./node_modules/.bin/eslint apps/api/src/octa/data-routes.ts apps/api/src/octa/data/payload.ts apps/api/test/octa-merged-security.test.ts
# exit 0 (scoped, NOT repository-wide lint)
./node_modules/.bin/vitest run
# 52 files passed, 1 failed; 784 tests passed, 2 failed, 786 collected.
# /home/ubuntu/octa-integration-full-tests.log
 git diff --check
# exit 0
```

Full-suite failures: the two strict-source tests in `scripts/product-truth/interaction-ledger.test.ts` require absent `C:\Users\shubh\AppData\Local\hermes\attachments\OCTA-Command-Center-Dashboard__v20.html` on Linux. Independently reproduced unchanged failures in a NEW detached base worktree `/home/ubuntu/aster_lane_baseline_verify_20261102` at `aed91fa`, with `./node_modules/.bin/vitest run scripts/product-truth/interaction-ledger.test.ts` (3 pass, 2 fail; `/home/ubuntu/octa-integration-base-ledger.log`). No fabricated fixture, skipping flag or source-path bypass used. Baseline worktree retained clean for evidence.

## Remaining contract/security acceptance gaps

Read `apps/api/src/octa/platform/README.md`, `apps/api/src/octa/data/README.md` and `scripts/octa-mock/ACCEPTANCE.md` together. The data README's baseline-platform-stub paragraph is superseded by this merged artifact: real platform profile and durable-audit adapter are wired and exercised using injected storage; live storage remains unverified.

Independent audit of **original UI commit** found these blockers (UI sibling owns remediation):

- Non-admin boot unconditionally reads admin-only settings, receives 403 and leaves loading active. Do not weaken backend settings authorization.
- Filters send display labels (`Hitech City`) instead of authorized keys (`hitech`); "All units" must omit unit. Payload/drill/doctor then 403.
- Doctor UI expects `available/cards/rows`, backend returns `status/units[].metrics`; non-doctor doctor requests also need an explicit `name`.
- Drill UI ignores `status:source_unavailable` and calls unavailable empty rows "No rows". Pagination uses page/pageSize/hasMore, no invented total/cursor.
- UI basis defaults advised but omitted request `base`; transport must send `advised|op` and refetch on basis changes. Backend matrix scale/key correction is included here.
- Legacy rules merge hardcoded targets from an empty config, producing unapproved priority claims. Missing values still become false 0% and null units get ranked. Explicit unavailable metadata must be honored throughout UI.
- Full contextual escaping/hostile-name handling, all-role/page browser acceptance, responsive/accessibility/export fidelity remain unproven.

Data gaps retained: exact OP-base headline exclusions; payor source mapping; OPP service-ID mapping; LINAC; configured service windows/capabilities; complete period trends/rollups and positional department tables; patient/payor/activity/estimate fields; recon/calls/converted/neverCalled source semantics; doctor procedure/peer datasets; target approval integration; rules/diagnostics and metric owners. All 56 IDs exist, but not all 56 metrics are implemented/reconciled. Require approved aggregate-only SQL execution and owner reconciliation before numeric acceptance.

Platform gaps retained: approved mail/action-data/report-renderer wiring, native XLSX/PDF, trusted scheduler entrypoint/IAM and provider approval, uncertain-send reconciliation, CarePro/directory/identity lifecycle, all-role end-to-end acceptance. Passing synthetic scheduler tests is not live scheduled delivery evidence.
