# OCTA lint environment correction — 2026-11-02

Baseline: `289e5c312b1f64bba3b68a52a478f5817da3ca0e`.
Isolated worktree: `/home/ubuntu/aster_lane_lint_20261102`.
Receipts: `/home/ubuntu/aster_lint_evidence_20261102` (not publishable assets).

## Change and verification

- Corrected only the three owned OCTA browser scripts to classic-script/browser environments; declared traced inter-script globals per consumer. No application/rules/runtime bytes changed.
- Declared Node/CommonJS for the OCTA `.cjs` harnesses. Allowed require imports only there and in the rules file's existing guarded CommonJS bridge. No substantive rule disabled globally.
- Browser globals in the two Playwright harnesses model their evaluate/waitForFunction callbacks; flat file-level configuration cannot distinguish those callback scopes from host code. This is an explicit bounded limitation, not permission to introduce host-side DOM access.
- Removed one redundant quote escape in the core safety harness; runtime fixture string is unchanged.
- Four lint configuration regression tests prove unknown-name, readonly-binding and substantive-rule failures remain, the Node-only harness does not gain DOM globals, and vendor/other public JS is not ignored.
- `npm test -- apps/api/test/octa-*.test.ts scripts/octa-mock/lint-config.test.ts scripts/security/secret-scan.test.ts --pool=forks --maxWorkers=1`: **207 tests passed, 18 files**, no skips. Includes all 196 OCTA tests, seven scanner tests and four new config tests.
- `node scripts/octa-mock/core-safety-check.cjs`: PASS (syntax, hostile input round trips, table escaping, persona guards, stale-generation checks).
- Focused ESLint on config, new tests and all three CommonJS harnesses: exit 0.
- `npm run scan:secrets`: exit 0, zero findings. `git diff --check`: exit 0.
- Full lint: exit 1, **746 errors, zero warnings**, down from 1255. It is not green. No browser execution, dependency installation, live-source access, cloud action, deployment or sending performed in this pass.

## Global provenance

- `assets/v21.html` loads Chart, rules and runtime as ordered deferred classic scripts. Runtime subsequently loads `octa-app.js` before invoking its renderer.
- Chart's UMD export provides `Chart`; rules line 611 assigns `root.OCTARules`; app line 3067 sets `window.OCTA_RENDER`; app line 1982 defines readonly getter `window.MATRIX_KPIS`; runtime line 795 assigns `window.OCTA`.
- Quoted-name harness globals were traced to app top-level declarations: `DB` 25, `go` 157, `METRIC_OWNERS` 258, `openOwnerModal` 274, `oppRows` 309, `allDeptsOpp` 330, `deptNonComplianceDoctors` 342, `renderAllDeptsModal` 352, `renderCapGapBody` 394, `refreshConvTemplateSel` 867, `renderPipeline` 918, `tableHTML` 1047, `mono` 1048, `openPipeDetail` 1081, `LOSTLEAD_ROWS` 1151, `renderLostModal` 1164, `STATUS_BANDS` 1362, `EXC_STATE` 1837, `renderSettings` 1893, `ADVISED_SERVICES` 2220, `ADVISED_DETAIL` 2223, `fillAdvDeptTable` 2260, `renderAdvised` 2347, `DIAG_CFG` 2481, `octaStoreCache` 2984.
- Only the six bindings actually replaced/restored by the quoted-name test are writable. Object property mutation does not require a writable global binding. Unknown identifiers remain errors.

## Remaining blockers

| File                                 | Errors | Rules                                                                                                                |
| ------------------------------------ | -----: | -------------------------------------------------------------------------------------------------------------------- |
| `apps/web/public/octa/chart.js`      |    603 | unused-expressions 539; no-undef 32; unused-vars 27; no-empty 1; no-fallthrough 2; no-self-assign 1; no-this-alias 1 |
| `apps/web/public/octa/octa-app.js`   |    133 | unused-vars 129; no-sparse-arrays 1; no-constant-condition 1; no-useless-catch 1; no-func-assign 1                   |
| `apps/web/public/octa/octa-rules.js` |      7 | unused-vars 6; no-sparse-arrays 1                                                                                    |
| `apps/web/public/octa/runtime.js`    |      3 | unused-vars 2; no-useless-escape 1                                                                                   |

Owned residual total: **143**. No owned no-undef or CommonJS mismatch findings remain. Unused-variable diagnostics still need source/inline-handler consumer review, not blanket deletion. Full locations/messages remain in `lint.json`. Formatting blockers from the prior inventory are not remediated here.

## Vendor decision — proposed, not silently applied

No established lint vendor-exemption policy was found. Accordingly **Chart remains linted**; no new ignore or vendor rule waiver was added. Existing strict `octa-ui-static.test.ts` integrity assertions and checked-manifest delivery tests remain intact and pass. Chart is byte-identical to the pinned baseline:

`ca8b2dea40c2dadcb94e1734e475be2ee4cb3eb81161b2c7acd169b758724b52`

The header identifies Chart.js 4.4.1/MIT. This pass verifies repository pin integrity, not independent upstream distribution provenance. Proposal for owner approval: verify the original distribution and retained license, then exempt only `apps/web/public/octa/chart.js` from authored-source lint, conditional on keeping its exact-byte hash and delivery tests mandatory. Never exempt `public/**`, all JavaScript, or owned OCTA scripts. A changed vendor version/hash requires explicit provenance/license review. Until that decision, all 603 vendor findings remain in the blocking total.
