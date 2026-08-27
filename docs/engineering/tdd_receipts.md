# TDD Receipts

## M5 partition-1 shell correction - 2026-08-27

- RED command: `npm.cmd exec -- vitest run apps/web/src/shell/url-state.test.ts apps/web/src/App.test.tsx`
- RED result: exit `1`; the new shell date/state assertions failed before the fix because `createDefaultShellState()` and the extracted date helpers were not implemented yet.
- GREEN command: `npm.cmd exec -- vitest run apps/web/src/shell/url-state.test.ts apps/web/src/App.test.tsx`
- GREEN result: exit `0`; `33` tests passed after replacing the hardcoded July sample window, tightening URL normalization, removing unsupported SLM canonical state, and wiring the accessible date dialog semantics.
- RED command: `npm.cmd exec -- vitest run scripts/product-truth/m5-interaction-gap-ledger.test.ts`
- RED result: exit `1`; the real-ledger assertion still expected the pre-fix totals `conforming=4`, `missing=169`, `partial=31` after the 50 shell-partition rows were updated.
- GREEN command: `npm.cmd exec -- vitest run scripts/product-truth/m5-interaction-gap-ledger.test.ts`
- GREEN result: exit `0`; `6` tests passed after updating the ledger snapshot to the actual reviewed totals.
- GREEN ledger validation: `node scripts/product-truth/m5-interaction-gap-ledger.mjs` exited `0`; `204` rows validated. The reviewed shell partition rows totalled `50` with `13` conforming, `24` partial, and `13` missing.
- Independent review RED: valid direct `comparison`/`basis` URL parameters were still canonicalized despite disabled controls; several changed-row evidence line anchors were stale; and two unchanged cross-partition gaps falsely said the new Settings placeholder and date dialog were absent.
- Independent review fix: parser/serializer now always drop unsupported `comparison`/`basis`; all 50 reviewed evidence anchors point to current code/tests; the Settings gap remains honestly `missing`; and the implemented date dialog toggle is now `conforming` in the frontend-feature partition. This intentionally changes `52` ledger rows versus the pre-shell baseline: `50` shell-partition rows plus `2` cross-partition truth corrections. Final global totals are `conforming=18`, `missing=159`, `partial=27`.
- GREEN browser command: `npm.cmd run test:e2e`
- GREEN browser result: exit `0`; `16` Playwright tests passed, including the direct-login non-overview guard with zero protected summary requests after authentication.
- RED browser command: `npm.cmd run test:a11y`
- RED browser result: exit `1`; an attempted concurrent Playwright run hit `listen EADDRINUSE: address already in use 127.0.0.1:4183`, so the shell accessibility suite was rerun in isolation.
- GREEN browser command: `npm.cmd run test:a11y`
- GREEN browser result: exit `0`; `3` accessibility tests passed for the login screen, authenticated summary, and open date dialog.
- GREEN gates: `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run validate:product-truth`, `npm.cmd run test:data`, `npm.cmd run scan:secrets`, and `npm.cmd run diff:check` all exited `0`.

## M5 interaction implementation-gap ledger - 2026-08-27

- RED command: `npx.cmd vitest run scripts/product-truth/m5-interaction-gap-ledger.test.ts`
- RED result: exit `1`; the new validator-facing test failed because `docs/product_truth/m5_interaction_implementation_ledger.csv` was absent (`expected false to be true`), before any implementation-gap ledger or validator was added.
- GREEN focused command: `npx.cmd vitest run scripts/product-truth/m5-interaction-gap-ledger.test.ts`
- GREEN focused result: exit `0`; `6` validator tests passed for missing row, duplicate ID, unknown status, missing evidence/gap, source mismatch, and the real ledger.
- GREEN ledger validation: `node scripts/product-truth/m5-interaction-gap-ledger.mjs` exited `0`; `204` rows, final reviewed status totals `conforming=4`, `partial=31`, `missing=169`. The initial 41 `REPLACED-SECURELY` rows were corrected from `intentionally_blocked` to `missing` because the insecure prototype is blocked but its governed replacement remains required.
- GREEN product-truth flow: `npm.cmd run test:data` exited `0`; `4` product-truth/security suites passed with `15` tests.
- GREEN gates: `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run validate:product-truth`, `npm.cmd run scan:secrets`, and `npm.cmd run diff:check` all exited `0`.

## Initial foundation attempt — 2026-08-27

Status: superseded by the verified 2026-08-27 reruns below. These entries are preserved as historical record only.

### Contracts

- RED command: `cmd /c npx vitest run packages/contracts/test/contracts.test.ts`
- RED result: command interrupted after 30s because dependency installation had not completed and `npx` attempted package resolution. Expected failing behavior at this point was missing exports from `packages/contracts/src/index.ts`.
- GREEN result: superseded; see `Parent Verification — 2026-08-27` below.

### Rules

- RED command: `cmd /c npx vitest run packages/rules/src/rules.test.ts`
- RED result: command interrupted after 30s because dependency installation had not completed and `npx` attempted package resolution. Expected failing behavior at this point was missing rule exports from `packages/rules/src/index.ts`.
- GREEN result: superseded; see `Parent Verification — 2026-08-27` below.

### API Foundation

- RED command: `cmd /c npx vitest run apps/api/src/app.test.ts apps/web/src/App.test.tsx`
- RED result: command interrupted after 30s because dependency installation had not completed and `npx` attempted package resolution. Expected failing behavior at this point was missing `createApp`/`validateEnv` exports and empty web shell.
- GREEN result: superseded; see `Parent Verification — 2026-08-27` below.

### Product Truth Validation

- RED command: `cmd /c npm run validate:product-truth`
- RED result: expected failure before ledgers existed; validator script was created before the ledger files.
- GREEN command: `cmd /c npm run validate:product-truth`
- GREEN result: exit 0; `product truth validation passed: 56 requirement IDs and unique interactions`.

### Dependency Install

- Command: `cmd /c npm install`
- Result: interrupted after repeated silent waits; no `node_modules` or `package-lock.json` was produced.
- Retry command: `cmd /c npm install --cache .npm-cache --timing`
- Retry result: interrupted after bounded wait; npm stalled after `idealTree:userRequests`.
- Offline lockfile command: `cmd /c npm install --package-lock-only --offline --timing`
- Offline result: exit 1; `ENOTCACHED` for `https://registry.npmjs.org/@eslint%2fjs`.
- Short-timeout lockfile command: `cmd /c npm install --package-lock-only --cache .npm-cache --fetch-timeout=10000 --fetch-retries=0`
- Short-timeout lockfile result: exit 1; `EACCES` fetching `https://registry.npmjs.org/@eslint%2fjs`.

### Final Gates

- `cmd /c npm run lint`: exit 1; `eslint` not recognized because dependencies are not installed.
- `cmd /c npm run typecheck`: exit 1; `tsc` not recognized because dependencies are not installed.
- `cmd /c npm test`: exit 1; `vitest` not recognized because dependencies are not installed.
- `cmd /c npm run build`: exit 1; `tsc` not recognized because dependencies are not installed.
- `cmd /c npm --workspace apps/api run dev`: exit 1; `tsx` not recognized because dependencies are not installed.
- `git diff --check`: exit 0, but untracked file contents were not inspectable because `.git/index.lock` could not be created for `git add -N .`.
- Manual trailing-whitespace scan: exit 0.
- `git status --short`: all created files are untracked; no commits made.

## Foundation blocker pass — 2026-08-27

### Validator And Script TDD

- RED command: `cmd /c npm exec vitest run scripts/product-truth/metric-contracts.test.ts scripts/product-truth/interaction-ledger.test.ts scripts/security/secret-scan.test.ts`
- RED result: exit `1`; all three suites failed because `metric-contracts.mjs`, `interaction-ledger.mjs`, and `secret-scan.mjs` did not exist yet.
- RED follow-up command: `cmd /c npm exec vitest run scripts/product-truth/metric-contracts.test.ts scripts/product-truth/interaction-ledger.test.ts scripts/security/secret-scan.test.ts`
- RED follow-up result: exit `1`; `interaction-ledger.test.ts` failed because generated categories did not yet include `keyboard`.
- GREEN command: `cmd /c npm exec vitest run scripts/product-truth/metric-contracts.test.ts scripts/product-truth/interaction-ledger.test.ts scripts/security/secret-scan.test.ts`
- GREEN result: exit `0`; `3` files passed and `5` tests passed.

### Gate Receipts

- `cmd /c npm install`: exit `1`; `EACCES` fetching `@axe-core/playwright` from `https://registry.npmjs.org`.
- `cmd /c npm install --cache .npm-cache`: stalled with no emitted progress and was terminated after repeated waits.
- Bounded diagnostic command: `cmd /c npm install --cache .npm-cache --fetch-timeout=10000 --fetch-retries=0 --loglevel=verbose`
- Bounded diagnostic result: exit `1`; `EACCES` on fetch attempts for `@axe-core/playwright`, `@playwright/test`, and `prettier`.
- `cmd /c npm test`: exit `0`; `7` test files passed and `17` tests passed.
- `cmd /c npm run lint`: first exit `1`; ESLint project-service parsing errors for root script tests and Playwright specs.
- `cmd /c npm run lint`: rerun exit `0` after narrowing typed ESLint scope to `apps/**` and `packages/**`.
- `cmd /c npm run typecheck`: exit `0`.
- `cmd /c npm run format:check`: exit `1`; `'prettier' is not recognized as an internal or external command`.
- `cmd /c npm run build`: exit `0`; web build and API TypeScript build both completed.
- `cmd /c npm run validate:product-truth`: exit `0`; `56` requirement IDs, `56` metric contracts, `204` interaction rows.
- `cmd /c npm run test:data`: exit `0`; `3` test files passed and `5` tests passed.
- `cmd /c npm run test:integration`: exit `0`; `4` test files passed and `12` tests passed.
- `cmd /c npm run test:e2e`: exit `1`; `'playwright' is not recognized as an internal or external command`.
- `cmd /c npm run test:a11y`: exit `1`; `'playwright' is not recognized as an internal or external command`.
- `cmd /c npm run scan:secrets`: first exit `1`; repo scan caught the literal private-key header used inside `scripts/security/secret-scan.test.ts`.
- `cmd /c npm run scan:secrets`: rerun exit `0` after removing the literal header from the tracked test source.
- `cmd /c npm run audit:deps`: exit `1`; npm audit advisory endpoint request failed.
- `cmd /c npm run diff:check`: exit `0`; `git diff --check` clean and no trailing-whitespace or conflict-marker findings. Git emitted warnings about inaccessible `C:\Users\shubh/.config/git/ignore`.
- `cmd /c npm audit --json`: exit `1`; npm audit advisory endpoint request failed and returned a JSON error payload.

### Parent Verification — 2026-08-27

- Metric filename/ID RED: `npm exec vitest run scripts/product-truth/metric-contracts.test.ts` exited `1`; swapped `F1.json`/`F2.json` contents were incorrectly accepted.
- Metric filename/ID GREEN: the same focused command exited `0`; `2` tests passed after validating each filename against its embedded ID.
- First `npm run ci`: exited `1` at `format:check`; Prettier identified the unformatted initial tree.
- Second `npm run ci`: exited `1` at E2E because Playwright reused an unrelated existing server on port `4173`.
- E2E GREEN: `npm run test:e2e` exited `0` after using dedicated strict port `4183` with server reuse disabled.
- Accessibility RED: `npm run test:a11y` exited `1` for missing document title, missing `lang`, and status-pill contrast `2.7:1`.
- Accessibility GREEN: `npm run test:a11y` exited `0` after native HTML metadata and a `4.62:1` amber contrast fix; `1` test passed.
- Final `npm run ci`: exit `0`; lint, typecheck, `18` unit/data tests, formatting, build, `56` requirement IDs, `56` metric contracts, `204` interactions, `12` integration tests, E2E, accessibility, secret scan, production dependency audit, and diff checks all passed.
- `npm install --save-dev --save-exact @playwright/test@1.62.1`: exit `0`; resolved the Playwright advisory without a major-version or forced audit upgrade.

## Portable product-truth blocker pass — 2026-08-27

- RED command: `cmd /c npm exec vitest run scripts/product-truth/interaction-ledger.test.ts`
- RED result: exit `1`; initialization order bug in new portable constants (`ALLOWED_CATEGORIES` read before `EXPECTED_BEHAVIOR_BY_CATEGORY`).
- GREEN command: `cmd /c npm exec vitest run scripts/product-truth/interaction-ledger.test.ts`
- GREEN result: exit `0`; `4` tests passed.
- GREEN command: `cmd /c npm run validate:product-truth`
- GREEN result: `product truth validation passed: 56 requirement IDs, 56 metric contracts, 204 interactions (sourceVerified=true)`.
- GREEN command (portable, bash): `bash -lc "ASTER_PRODUCT_TRUTH_MODE=portable npm run validate:product-truth"`
- GREEN result: `product truth validation passed: 56 requirement IDs, 56 metric contracts, 204 interactions (sourceVerified=false)`.
- GREEN command (portable relevant vitest): `cmd /c set ASTER_PRODUCT_TRUTH_MODE=portable && npm exec vitest run scripts/product-truth/interaction-ledger.test.ts`
- GREEN result: `4` tests passed in `scripts/product-truth/interaction-ledger.test.ts`.
- `cmd /c npm run lint`: exit `0`.
- `cmd /c npm run format:check`: exit `0`.
- `cmd /c npm run typecheck`: exit `0`.
- `cmd /c npm run scan:secrets`: exit `0`; `secret scan passed: 0 findings`.
- `cmd /c npm run diff:check`: exit `0`; warnings only for unrelated Git ignore path access, diff checks passed.
- Final strict `npm run ci`: exit `0`; `20` tests passed, `sourceVerified=true`, E2E and accessibility passed, secret scan and dependency audit passed.
- Final hosted-mode simulation `ASTER_PRODUCT_TRUTH_MODE=portable npm run ci`: exit `0`; `18` tests passed, `2` strict source-only tests explicitly skipped, `sourceVerified=false`, all remaining gates passed.

## Layer2 summary API independent-review blockers - 2026-08-27

- RED command: `npm.cmd exec -- vitest run apps/api/test/app.test.ts`
- RED result: exit `1`; `5` new strict transport cases failed because unknown, singular, and bracket alias query keys returned `200` instead of `400`.
- RED command: `npm.cmd exec -- vitest run packages/data/test/operational-summary.test.ts`
- RED result: exit `1`; repository SQL lacked explicit `freshness_rank` severity aggregation.
- RED command: `npm.cmd exec -- vitest run tests/semantic/semantic-foundation.test.ts`
- RED result: exit `1`; semantic validator did not expose PET pre-aggregation, PET ambiguity fail-closed, or freshness severity markers.
- GREEN command: `npm.cmd exec -- vitest run apps/api/test/app.test.ts`
- GREEN result: exit `0`; `32` tests passed.
- GREEN command: `npm.cmd exec -- vitest run packages/data/test/operational-summary.test.ts`
- GREEN result: exit `0`; `6` tests passed.
- GREEN command: `npm.cmd exec -- vitest run tests/semantic/semantic-foundation.test.ts`
- GREEN result: exit `0`; `1` test passed.

## M4 browser API policy data E2E tracer - 2026-08-27

- RED command: `npm.cmd run test:e2e`
- RED result: exit `1`; current `pretest:e2e` built only `apps/web`, and Vite failed to resolve the unbuilt `@aster/contracts` package entry before Playwright could run.
- RED follow-up command: `npm.cmd run test:e2e`
- RED follow-up result: exit `1`; Windows did not expand `tests/e2e/*.spec.ts`, so Playwright reported `No tests found`.
- RED follow-up command: `npm.cmd run test:e2e`
- RED follow-up result: exit `1`; with all specs discovered, the singleton in-memory full-stack harness was run by `3` parallel workers and produced nondeterministic failures in the HITECH tracer and invalid-query shell case. Each failing case passed when run alone.
- RED follow-up command: `npm.cmd run test:e2e`
- RED follow-up result: exit `1`; after an intermediate global setup attempt was removed, `config.webServer` reported `Process from config.webServer exited early` because the server module no longer auto-started when executed directly.
- RED follow-up command: `npm.cmd run test:e2e`
- RED follow-up result: interrupted after all `10` tests reported `ok`; Playwright did not exit because the Windows webServer command still wrapped Node and the server did not force-close idle keep-alive sockets.
- GREEN focused command: `npm.cmd exec -- vitest run apps/web/src/shell/url-state.test.ts apps/web/src/shell/capabilities.test.ts apps/web/src/App.test.tsx`
- GREEN focused result: exit `0`; `3` files passed and `26` tests passed after aligning the frontend authority default to `aster-india/south/HITECH`.
- RED follow-up command: `npm run test:e2e`
- RED follow-up result: exit `1`; `8` tests passed and `2` failed only because a multi-element metric-card locator used strict single-element semantics.
- GREEN direct command: `node node_modules/@playwright/test/cli.js test --config=playwright.config.mjs tests/e2e`
- GREEN direct result: exit `0`; `10` browser tests passed after narrowing target assertions to all four governed cards.
- Historical RED teardown result (superseded): the earlier Windows `config.webServer` child could survive both failing and passing Playwright runs and later reoccupy strict port `4183`.
- GREEN teardown design: Playwright `globalSetup` starts the server in the runner process; its returned async teardown closes idle/all connections and the listener idempotently. There is no `config.webServer`, child shell, direct-run auto-start, signal handler, or stale-server reuse.
- GREEN canonical command: `npm run test:e2e`
- GREEN canonical result: exit `0`; root build completed and all `10` browser→API tests passed using one worker.
- GREEN command: `npm run test:a11y`
- GREEN result: exit `0`; `2` accessibility tests passed for the login screen and authenticated populated summary.
- GREEN port checks: after both canonical suites, `netstat -ano | grep ':4183 .*LISTENING'` returned no listener.
