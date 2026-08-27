# TDD Receipts

## Final arbiter frontend baseline access blocker - 2026-08-27

- Scope: fixed only frontend Reports/Settings shell access gating in `apps/web/src/shell/access.ts`, `apps/web/src/shell/access.test.ts`, and this receipt section. No unrelated edits, commit, push, network, browser, AWS, API, contract, data, auth, governance, infra, or package work was done.
- RED command: `npm.cmd exec -- vitest run apps/web/src/shell/access.test.ts`; exit `1`; `2` expected failures proved Reports stayed visible without `dashboard.read` despite exact `report.read`, `export.run`, report IDs, and export IDs, and Settings stayed visible without `dashboard.read` despite `admin.write` plus `scope.admin`.
- GREEN focused command: `npm.cmd exec -- vitest run apps/web/src/shell/access.test.ts`; exit `0`; `11` tests passed after both `canAccessReports` and `canAccessSettings` required the shared baseline `dashboard.read` check while preserving exact report/export ID and admin checks.
- Full `npm.cmd test`: exit `0`; `350` tests passed across `24` files.
- `npm.cmd run validate:product-truth`: exit `0`; `56` requirement IDs, `56` metric contracts, `204` interactions, `204` m5 classifications, and `204` partitioned interactions validated with `sourceVerified=true`.
- `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, `npm.cmd run scan:history-secrets`, and `npm.cmd run diff:check` exited `0`. Current secret scan reported `0 findings`; history scan reported `findingCount:0` and digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`. `diff:check` emitted only the existing denied user-level Git ignore warnings.

## Runtime/security three-blocker correction - 2026-08-27

- Scope: fixed only the final secret-scan fixture-prefix blocker and the two requested documentation blockers in the dirty runtime branch. No commit, push, network, AWS, deployment, frontend/package/CDK, auth, governance, readiness, runtime source, or package edits were made.
- Secret scan regression receipt: prefix fixture allowlisting was replaced by exact deterministic fixture value matching while retaining ARN and placeholder handling. RED command `npm.cmd exec -- vitest run scripts/security/secret-scan.test.ts` exited `1`; the new credential-looking `0123456789abcdef...` prefix sibling was incorrectly ignored. Final focused command `npm.cmd exec -- vitest run scripts/security/secret-scan.test.ts` exited `0`; `7` scanner/history tests passed and reports stayed value-redacted.
- Aggregate checks: `npm.cmd test` exited `0` with `312` tests passed. `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, `npm.cmd run scan:history-secrets`, and `npm.cmd run diff:check` exited `0`. Current scan reported `0 findings`; history scan reported `findingCount:0` and digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`. `diff:check` emitted only the existing user-level Git ignore permission warning.
- Production remains NO-GO: bootstrap must still create canonical `USER#ID#<userId>/PRINCIPAL` records without credential material; durable governance provider/outbox reconciliation is not implemented; provider/email/export workers remain blocked; and no live AWS/DB/CDK origin verification was performed.

## Integrated-main runtime/security audit remediation - 2026-08-27

- Scope: remediated only isolated worktree runtime/security findings under `packages/runtime`, `packages/auth`, `packages/governance`, `apps/api`, `scripts/security`, and related runtime/security docs/tests. No commit, push, AWS, live DB, provider/email/export execution, deployment, package manifest edit, CDK edit, or networked dependency audit was performed.
- Redshift RED: `npx.cmd vitest run packages/runtime/test/runtime.test.ts -t "Redshift Data API SQL executor"` exited `1`; `2` intended assertions failed because parameters still used nested `stringValue`/`booleanValue`/numeric objects. GREEN rerun exited `0`; `19` tests passed.
- Session restoration RED: `npx.cmd vitest run packages/auth/test/index.test.ts packages/runtime/test/runtime.test.ts -t "stale|strongly consistent|bootstrap user"` exited `1`; `3` intended assertions failed for stale principal acceptance, GSI lookup, and missing bootstrap write contract. GREEN rerun exited `0`; `4` tests passed.
- Login throttle RED/GREEN: auth focused RED exited `1` with `1` intended global-lock failure; auth GREEN passed `4` source-bucket tests, followed by a focused malformed-source guard. API focused RED exited `1` with `1` intended different-source lock failure; API GREEN passed `3` route tests. Runtime source-key GREEN passed `3` repository tests.
- Governance RED: `npx.cmd vitest run packages/governance/test/governance.test.ts -t "truthful pending"` exited `1`; the service still returned `service_unavailable` after provider enqueue plus accepted-persistence failure. GREEN rerun exited `0`; `1` test passed and the public status remains truthfully `pending`.
- Secret scan RED: `npx.cmd vitest run scripts/security/secret-scan.test.ts` exited `1`; `2` intended assertions failed for missing redaction/provider/unquoted dotenv collection. GREEN rerun exited `0`; `5` scanner/history tests passed.
- Readiness RED: `npx.cmd vitest run apps/api/test/app.test.ts -t "readiness|stale ready|diagnostics"` exited `1`; `2` intended assertions failed for cache-boundary request blocking and missing diagnostics. GREEN rerun exited `0`; `8` readiness tests passed.
- Focused owned suite: `npx.cmd vitest run packages/auth/test/index.test.ts packages/runtime/test/runtime.test.ts packages/governance/test/governance.test.ts apps/api/test/app.test.ts scripts/security/secret-scan.test.ts` exited `0`; `143` tests passed.
- Aggregate gates: `npm.cmd test` exited `0`; `304` tests passed. `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, `npm.cmd run scan:history-secrets`, and `git diff --check` exited `0`. History secret scan reported `findingCount:0` and digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`.
- Blockers retained: durable governance provider/outbox reconciliation is not implemented; provider/email/export workers remain blocked; bootstrap must create canonical `USER#ID#<userId>/PRINCIPAL` records without credential material; no live AWS/DB/CDK origin verification was performed. Current CDK docs still describe an internal ALB behind CloudFront/VPC origin, but this pass did not touch CDK.

## Bootstrap payload size preflight - 2026-08-27

- Scope: fixed only the offline DynamoDB bootstrap payload size preflight blocker in the dirty deployment worktree. No commit, push, AWS, network, live bootstrap, runtime/auth/api/frontend/package, or infra edit was performed. Production remains NO-GO.
- RED command: `npm.cmd exec -- vitest run scripts/deployment/m8-gates.test.ts`; exit `1`; `4` expected failures proved there was no bootstrap size preflight helper for oversized single principal/config items, aggregate oversized transactions under `100` actions, near-normal payload acceptance, or secret-safe size error text.
- GREEN focused command: `npm.cmd exec -- vitest run scripts/deployment/m8-gates.test.ts`; exit `0`; `37` deployment gate tests passed after adding deterministic sorted-JSON `Buffer.byteLength` checks.
- Correction: the bootstrap gate now rejects any `Put.Item` above `350 KiB` and the full `TransactWriteItems` payload above `3.5 MiB` before output is written. These are conservative offline limits below DynamoDB's `400 KiB` item and `4 MiB` transaction hard limits, leaving `50 KiB` and `0.5 MiB` margins for JSON/request-shape overhead. Error text names only indexes and limits, not payload values.

## Canonical auth bootstrap split - 2026-08-27

- Scope: fixed only the offline DynamoDB bootstrap payload mismatch in the dirty deployment/recovery worktree. Existing migration/rollback changes were preserved. No commit, push, AWS, network, live bootstrap, runtime/auth/api/frontend, or infra edit was performed. Production remains NO-GO.
- RED command: `npm.cmd exec -- vitest run scripts/deployment/m8-gates.test.ts`; exit `1`; `2` expected failures proved the bootstrap gate still emitted the old single auth `BatchWrite` item and no `TransactWriteItems` credential/principal pair.
- GREEN focused command: `npm.cmd exec -- vitest run scripts/deployment/m8-gates.test.ts`; exit `0`; `33` deployment gate tests passed after emitting one transactional bootstrap payload with `USER#USERNAME#<canonical>/CREDENTIAL` and `USER#ID#<userId>/PRINCIPAL` records.
- Correction: principal auth records now contain `principal` only, with no `passwordHash`, credential alias, username, `gsi1pk`, or `gsi1sk` fields. The bootstrap gate fails closed if all writes cannot fit in one DynamoDB transaction.
- Verification: `npm.cmd run test:gates`, `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, `npm.cmd run scan:history-secrets`, and `git diff --check` exited `0`. The first `format:check` attempt exited `1` on `scripts/deployment/m8-gates.test.ts`; `npm.cmd exec -- prettier scripts/deployment/bootstrap-payload.mjs scripts/deployment/m8-gates.test.ts docs/engineering/m8_deployment_gates_runbook.md docs/engineering/tdd_receipts.md --write` formatted the touched test file before the final pass.

## Integrated-main deployment/recovery audit remediation - 2026-08-27

- Scope: remediated only current deployment/recovery audit survivors in this isolated worktree. No commit, push, AWS CLI/API/auth/bootstrap, live database, deployment, CDK diff, browser smoke against live infrastructure, or network registry call was performed.
- RED focused command: `npm.cmd exec vitest run scripts/deployment/m8-gates.test.ts`; exit `1`; `6` expected failures proved `redshift-migration-gate --apply` still accepted wrong/unavailable authority and rollback still omitted/ignored normalized migration targets.
- RED no-output follow-up command: `npm.cmd exec vitest run scripts/deployment/m8-gates.test.ts`; exit `1`; `1` expected failure proved failed rollback target validation had no writer-injected no-output proof.
- GREEN focused command: `npm.cmd exec vitest run scripts/deployment/m8-gates.test.ts`; exit `0`; `30` deployment gate tests passed.
- GREEN aggregate gate command: `npm.cmd run test:gates`; exit `0`; `30` deployment gate tests and `19` CDK tests passed. Existing CDK deprecation and deterministic offline AZ warnings were emitted.
- GREEN dry-run migration gate: `npm.cmd run gate:migrations -- --stage nonprod --account 417675911859 --region ap-south-1 --database astercc`; exit `0`; produced a dry-run plan for `6` pending migrations and did not call AWS.
- GREEN pipeline-context gate: `npm.cmd run gate:pipeline-context`; exit `0`; returned `enabled:false`, `ready:false`, and `validationState:"missing_context"`.
- GREEN root gates: `npm.cmd test` exited `0` with `295` tests; `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, `npm.cmd run scan:history-secrets`, and `npm.cmd run diff:check` exited `0`. History secret scan reported `findingCount:0` and digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`; `diff:check` still emitted the existing denied user-level Git ignore warnings.
- Dependency receipt: an earlier offline/cache-only STS install attempt exited `1` with `ENOTCACHED`; parent later added exact direct dev dependency `@aws-sdk/client-sts@3.1119.0` via npm in `package.json`/`package-lock.json` and verified `npm.cmd ci` exit `0`.
- Corrections: Redshift apply now validates authoritative STS caller account `417675911859`, rejects the account root ARN, requires a complete Redshift Secrets Manager ARN, and requires secret account/region to match the asserted target before executor creation or SQL/bootstrap submission. Tests inject identity/client/module functions and remain offline; no live STS result is claimed.
- Corrections: rollback validation now returns normalized migration targets and blocks any current/previous stage, account, region, or database mismatch before plan creation. Prod rollback targets must remain stage `prod`, account `417675911859`, and region `ap-south-1`.
- Existing infra confirmation: current CDK source already retains only untagged ECR images and sets `RunningTaskCount` `TreatMissingData` to `breaching`; this pass did not edit `infra/cdk`.
- Remaining blockers: external release signing/attestation verification, immutable external registry digest capture, live STS/account proof, live rollback/restore execution evidence, live database migration/restore validation, and deployment remain external and unverified from this worktree.

## Exact org tuple frontend access filter - 2026-08-27

- Scope: fixed only principal-scoped frontend shell filtering for exact organization/cluster/unit tuples. No commit, push, network, browser, API, contract, data, auth, governance, infra, package, or unrelated file work was done.
- RED command: `npm.cmd exec -- vitest run apps/web/src/shell/access.test.ts`.
- RED result: exit `1`; the new wrong-org regression exposed `foreign-org/south/HITECH` as an authorized HITECH unit because access used only `clusterId::unitId`.
- GREEN command: `npm.cmd exec -- vitest run apps/web/src/shell/access.test.ts`.
- GREEN result: exit `0`; `9` tests passed after keying allowed tuples as `orgId::clusterId::unitId`, comparing against `authority.group.id::cluster.id::unit.id`, and forcing empty scoped authority normalization to group scope with no cluster, unit, or doctor.
- Full `npm.cmd test`: exit `0`; `309` tests passed across `24` files.
- `npm.cmd run validate:product-truth`: exit `0`; `56` requirement IDs, `56` metric contracts, `204` interactions, `204` m5 classifications, and `204` partitioned interactions validated with `sourceVerified=true`.
- `npm.cmd run lint`: exit `0`.
- `npm.cmd run typecheck`: exit `0`.
- `npm.cmd run build`: exit `0`; TypeScript, web Vite, and API builds completed.
- Initial `npm.cmd run format:check`: exit `1`; Prettier flagged only `apps/web/src/shell/access.test.ts`. It was formatted within the allowed file set before final format rerun.
- `npm.cmd run scan:secrets`: exit `0`; `0` findings.
- `npm.cmd run scan:history-secrets`: exit `0`; `0` findings, digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`.
- `npm.cmd run diff:check`: exit `0`; warnings only for denied user-level Git ignore access, diff checks passed.

## M8 release gate Windows command hotfix - 2026-08-27

- Real clean-main release generation initially failed before gates with `npm --version failed`; bare `npm` and then `npm.cmd` could not run under Windows `spawnSync(..., shell:false)`.
- Fix: Windows npm/npx commands execute through `process.execPath` plus the absolute `npm_execpath`/sibling `npx-cli.js`; non-Windows, Git, Docker, and Node remain direct; shell stays disabled; error text exposes command name/status only.
- Parent focused tests: `22` deployment gate tests passed. Actual npm-context probe returned npm `11.9.0`, a `40`-character commit, and boolean clean-tree state. Direct Node without npm context fails closed.
- Independent static/no-write review passed all code criteria; its overall verdict was FAIL only because the read-only sandbox could not create Vitest/Vite temp files (`EPERM`). Parent execution is the test evidence.

## M5 partition-3 Reports and Settings draft surfaces - 2026-08-27

- Scope: implemented local draft/preview-only Reports, Settings, and Conversion configuration surfaces for the `27` partition-3 interactions. No API, persistence, export, email, admin write, storage, clipboard, or governed action was enabled.
- Initial independent high review: FAIL on wrong Reset evidence, report-unit option provenance, missing runtime side-effect proof, and same-view scope reset behavior.
- Corrections: source-faithful local `Reset (all columns)`; report Unit disabled as `Not configured`; browser instrumentation proves no post-bootstrap fetch/storage/history/console/clipboard/mail/download/navigation side effects; Reports/Conversion/Settings drafts reset on same-view scope changes while unrelated mode persists.
- Parent final `npm run ci`: exit `0`; `257` unit, `91` integration, `27` E2E, and `5` accessibility tests passed. Product truth remained `204/204`; secret scan and dependency audit reported `0`; lint, typecheck, format, build, and diff checks passed.
- Ledger: exactly `27` configuration rows changed: `9` conforming, `8` partial, `10` missing. Global totals: `40` conforming, `105` missing, `59` partial. Governed generate/save/send/apply/admin/persist remains blocked; no m5/m7 completion claim.
- Final independent code delta was clean; its only follow-up was this missing exact parent CI receipt.

## M8 deployment gates final bounded correction - 2026-08-27

- Scope: fixed only the second-review deployment gate blockers. No commit, push, AWS CLI/API/auth/bootstrap, live database, deployment, or production runtime action was run.
- Corrections: removed Redshift Data API `ExecutionMode` input and rely on the API default transaction; split migration SQL into lexer-aware executable statements; validate final applied migration `version`, `file_name`, `sha256`, and `manifest_sha256`; added git-history patch secret scan; split generated local release evidence from imported deploy-readiness validation; forced pipeline context `enabled:false` / `ready:false`; restricted rollback and CDK runtime evidence to exact `aster-cdk-release-evidence-manifest/v1` manifests with digest recomputation.
- Focused deployment gate command: `npm.cmd exec vitest run scripts/deployment/m8-gates.test.ts`; exit `0`, `20` tests passed.
- Aggregate gate command: `npm.cmd run test:gates`; exit `0`, `20` deployment gate tests and `16` CDK tests passed. Existing CDK deprecation and deterministic offline AZ/default-certificate warnings were emitted.
- Static gates: `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check`, `npm.cmd run scan:secrets`, and `npm.cmd run diff:check` exited `0`. `diff:check` still emitted the existing denied user-level Git ignore warnings.
- Actual history scan: `npm.cmd run scan:history-secrets`; exit `0`; status `passed`, `findingCount:0`, digest `9b9bd05f62cf9a85991b3a6cb2bc4152e89d88c8988a1906e0b27a3a476a3d65`. The scanner prints counts/digests only, never matched values.
- Parent final `npm run ci`: exit `0`; lint, typecheck, `261` Vitest tests, format, build, product-truth validation, `15` data tests, `90` integration tests, `20` E2E tests, `4` accessibility tests, workspace secret scan, dependency audit, and diff checks passed.
- False-mode synths: `npm.cmd run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false` exited `0`; `npm.cmd run synth:infra:prod -- -c account=417675911859 -c region=ap-south-1 -c webDomainNames=command.example.com -c cloudFrontCertificateArn=... -c apiRuntimeReady=false` exited `0`. The first parallel nonprod synth attempt failed only because another CDK CLI process was writing `cdk.out`; the sequential rerun passed.
- Allowed nonprod unsigned runtime template synth: `npm.cmd run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=true -c releaseEvidenceManifestPath=<temp-outside-repo-json> -c unsignedLocalTemplateSmoke=true ...`; exit `0`. This is unsigned local template smoke only, not deploy readiness.
- Exact blockers after this correction: deployment pipeline remains disabled/not ready because no role/workflow/resource verification exists; production runtime remains blocked until release evidence signature/attestation verification exists; release generation remains `local_only_not_deploy_ready` without external registry digest/signing; imported JSON validation remains `validation_only_not_deploy_ready`; no AWS/live DB/deploy verification was performed.
- Independent final delta review: PASS. Batch migration transactions, lexer-aware splitting, actual history patch scanning, local-only evidence generation, always-not-ready pipeline context, exact rollback/CDK manifest consistency, bootstrap invariants/chunking, and explicit external blockers were verified read-only.

## M5 partition-4 help focus and keyboard semantics - 2026-08-27

- Scope: audited all `15` partition-4 interaction IDs against `docs/product_truth/m5_execution_partitions.md` and the authoritative `OCTA-Command-Center-Dashboard__v20.html` attachment, then implemented only source-proven help tooltip and Escape behaviors on current React shell or feature controls. No commit, push, API, contract, data, auth, governance, infra, package, dependency, AWS, or GUI work was done.
- RED unit command: `npm.cmd exec -- vitest run apps/web/src/features/help-tooltips/help-tooltip.test.tsx apps/web/src/features/keyboard-shortcuts/document-escape.test.ts`
- RED unit result: exit `1`; the new `help-tooltip` and `document-escape` modules did not exist yet.
- GREEN focused unit command: `npm.cmd exec -- vitest run apps/web/src/features/help-tooltips/help-tooltip.test.tsx apps/web/src/features/keyboard-shortcuts/document-escape.test.ts apps/web/src/App.test.tsx`
- GREEN focused unit result: exit `0`; `22` tests passed, including tooltip sanitization, described-by semantics, Escape suppression for editable targets, and the existing non-overview summary-fetch guard.
- Build gate: `npm.cmd run build` first failed on typed EventTarget test stubs, then exited `0` after narrowing the stubs and formatting the touched files.
- RED browser command: `npm.cmd exec -- playwright test --config=playwright.config.mjs tests/e2e/v20-help-keyboard.spec.ts tests/e2e/shell.a11y.spec.ts`
- RED browser result: initial runs failed on missing build artifacts, a non-overview accessibility test incorrectly waiting for overview summary fetches, a flaky modal assertion, and a mojibake dialog-name locator. The tests were corrected to the actual current route semantics rather than relaxing runtime behavior.
- GREEN browser command: `npm.cmd exec -- playwright test --config=playwright.config.mjs tests/e2e/v20-help-keyboard.spec.ts tests/e2e/shell.a11y.spec.ts`
- GREEN browser result: exit `0`; `8` Playwright and Axe tests passed, covering hover, focus, mobile tooltip overflow, non-authoritative Escape suppression, authoritative dialog Escape, date-dialog Escape with focus return, and non-overview zero-summary-fetch proof.
- GREEN ledger validation: `node scripts/product-truth/m5-interaction-gap-ledger.mjs` exited `0`; `204` rows validated. Partition 4 now totals `15` reviewed rows with `6` conforming and `9` missing. Global totals are `conforming=31`, `missing=122`, `partial=51`.
- Blockers retained exactly: `INT-L2516-B15BEDD18F`, `INT-L3029-EEABE63AC7`, `INT-L3116-E2F30357C5`, `INT-L3117-1EF0760FC5`, `INT-L3118-41AF7FA1E8`, `INT-L3122-AB5FC36AD9`, `INT-L3123-E29C3AE143`, `INT-L3635-B1AE5E4758`, and `INT-L3636-9E26090E8C` remain `missing` because their source insight, click-through, SLM row-level tooltip, or KPI status/info controls do not exist in the current shell slice.
- Parent final `npm run ci`: exit `0`; `247` unit, `90` integration, `25` E2E, and `5` accessibility tests passed. Product truth remained `204/204`; secret scan and dependency audit reported `0`; lint, typecheck, format, build, and diff checks passed.
- Independent high review found two blockers: source punctuation used a hyphen instead of the authoritative em dash, and hidden tooltip text stayed referenced while closed with no local Escape dismissal. Both were corrected; focused trigger Escape now closes locally and preserves focus. Independent code delta was clean; the only follow-up was this missing parent receipt.

## M8 runtime final independent-review blockers - 2026-08-27

- Scope: fixed only readiness cancellation, login-threshold conditional contention, and governed config ID fail-closed validation in the uncommitted runtime worktree. No commit, push, AWS, live DB, deployment, frontend implementation, ledger change, or new dependency was made.
- Focused runtime RED/GREEN command: `node node_modules/vitest/vitest.mjs run packages/runtime/test/runtime.test.ts`. First run exited `1` with `8` intended config-ID failures because malformed approved rows still resolved `null`; final run exited `0` with `43` tests passed.
- Focused API command: `node node_modules/vitest/vitest.mjs run apps/api/test/app.test.ts apps/api/test/governance.test.ts`; exit `0`, `51` tests passed. Readiness timeout now aborts and waits for the in-flight check to settle before allowing another probe.
- Focused auth/data/governance/contracts command: `node node_modules/vitest/vitest.mjs run packages/auth/test/index.test.ts packages/data/test/operational-summary.test.ts packages/governance/test/governance.test.ts packages/contracts/test/contracts.test.ts`; exit `0`, `82` tests passed.
- Infra command: `npm.cmd --workspace infra/cdk run test`; exit `0`, `13` tests passed. Existing CDK deprecation and deterministic AZ validation warnings were emitted.
- Gates: `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check`, and `npm.cmd run build` exited `0`. Initial lint/format/build reruns caught only the new sleep/test formatting/narrowing issues before final green runs.
- Install gate: ports `3000` and `5173` had no listeners; `npm.cmd ci` exited `0`, adding `385` packages from the lockfile and warning only that `eslint@9.34.0` is no longer supported.

## M8 production runtime wiring - 2026-08-27

- Initial independent review: FAIL. Blockers were missing production AWS SDK modules and a no-op governance rate limiter; high findings covered readiness fan-out, non-SQL-aware placeholder rewriting, and shell PID 1; medium findings covered malformed lockout state, session races, config identity/effective dates, outcome integrity, Redshift status/number handling, and provisioned DbUser IAM mismatch.
- Corrections: exact AWS SDK v3 production dependencies; atomic DynamoDB rate limiter; cached/single-flight/timed readiness; SQL-aware placeholder lexer; direct Node PID 1 with graceful shutdown; fail-closed auth/config/outcome checks; secret-only Redshift modes; account/region-bound FIFO queues; reduced API image.
- Parent final gates: `230` unit, `90` integration, `16` E2E, `3` accessibility, and `13` CDK tests passed. Lint, typecheck, format, build, product truth, secret scan, dependency audit, and diff checks passed.
- Offline template smoke: false/runtime nonprod/prod synths exited `0` with placeholder-format context only; no AWS call/deploy occurred.
- Real container: Docker build exited `0`; incomplete-env run exited `1` before listen; image inspection proved nonroot direct Node command, installed AWS SDK, and absence of source/tests/web/CDK artifacts.
- Parent synth correction: ECS deployments now set `MinimumHealthyPercent=100` and `MaximumPercent=200`; focused CDK assertion added.
- Final high review found three blockers: timed readiness left Redshift work detached, login threshold contention could 500, and config identifiers allowed free text into SQS. Bounded corrections landed with focused tests; final independent delta review: PASS.

## M5 partition-2 feature interaction surfaces - 2026-08-27

- RED: route component and Playwright tests failed before Compliance, Conversion, Advised, Pipeline, and SLM surfaces existed.
- GREEN: source-faithful non-data interaction shells implemented with React/CSS only; governed rows, PHI detail, targets, exports, and actions remain unavailable.
- Parent full CI: `188` unit, `85` integration, `20` E2E, and `4` accessibility tests passed; product truth `204/204`; secret/dependency findings `0`; lint, typecheck, format, build, and diff checks passed.
- Independent high review: FAIL on new-column sort direction, four overstated doctor drills, stale advised drill state, missing Pipeline mode evidence, and modal title mismatches.
- Corrections: new columns default descending; no-real-row sorting and unavailable drills are `partial`; service switch collapses prior drill; Pipeline mode has direct E2E; source modal titles/punctuation restored without data.
- Final independent delta review: PASS. Ledger changed exactly `31` frontend-feature rows: `7` conforming and `24` partial. Global status is `25` conforming, `128` missing, `51` partial; no parity/UAT/live-data claim.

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

## M8 AWS CDK foundation - 2026-08-27

- Scope: bounded m8 security correction only. No commit, push, AWS CLI/API, bootstrap, diff, or deploy commands were run.
- Dependency status: parent-installed CDK versions were retained: `aws-cdk-lib@2.266.0`, `constructs@10.8.1`, and `aws-cdk@2.1139.0`.
- RED command: `npm.cmd run test:infra`.
- RED result: exit `1`; new assertions failed because runtime config did not require `albOriginHostname` / `albOriginHostedZoneId` / `albOriginHostedZoneName`, CloudFront still used ALB DNS for the custom origin, Route53 alias records were absent, and `X-Governed-Mutation` was not forwarded. The CDK upgrade also exposed existing synthesis blockers for `Authorization` in `OriginRequestPolicy` and the hand-rolled S3 origin binding.
- GREEN command: `npm.cmd run test:infra`.
- GREEN result: exit `0`; `1` file passed and `10` tests passed. Warnings only: CDK deprecations for ECS `containerInsights` and ALB target-group metric helpers, plus template validation warnings for deterministic offline AZ names in runtime-mode tests.
- `npm.cmd run lint`: exit `0`.
- `npm.cmd run typecheck`: first exit `1` on CDK 2.266.0 API drift (`cooldown` removed from `CpuUtilizationScalingProps`) and stale test assumptions for `GroupId.Ref`; rerun exit `0`.
- `npm.cmd run format:check`: first exit `1` because generated `infra/cdk/cdk.out` from synth was not ignored and `infra/cdk/src/config.ts` needed formatting; rerun exit `0`.
- `npm.cmd run build`: exit `0`; root TypeScript build, web Vite build, and API TypeScript build completed.
- `npm.cmd run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false`: exit `0`; warning only that `minimumProtocolVersion` has no effect without a custom CloudFront certificate.
- `npm.cmd run synth:infra:prod -- -c account=417675911859 -c region=ap-south-1 -c webDomainNames=command.example.com -c cloudFrontCertificateArn=... -c apiRuntimeReady=false`: exit `0`; prod now fails closed without both inputs and no longer uses CloudFront's legacy default-certificate TLS policy.
- `npm.cmd run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=true ...`: exit `0` with placeholder shape-only ARNs/domain/zone; warnings only for CDK deprecations and default ECS `minHealthyPercent`.
- Runtime origin DNS status: runtime-true config now fails closed without a concrete origin hostname, hosted-zone ID, and hosted-zone name; rejects wildcard/protocol/path/out-of-zone hostnames; creates A and AAAA alias records to the ALB; and makes CloudFront use the custom origin hostname.
- Header status: CloudFront forwards the API's `X-Aster-CSRF` header and `X-Governed-Mutation` along with the existing safe request headers. `Authorization` was removed from the L2 allow-list because `aws-cdk-lib@2.266.0` rejects it in `OriginRequestPolicy`.
- Deployability status: not claimed. Runtime-true synth with placeholder ARNs/domain/zone is template smoke only and does not prove live DNS, hosted-zone ownership, ACM issuance, certificate SAN coverage, or ALB reachability.
- Parent RED: runtime-true smoke exited `1` because an incomplete Secrets Manager ARN passed config validation but `Secret.fromSecretCompleteArn` rejected it; prod false-mode also emitted the default-certificate TLS warning.
- Parent GREEN: config now requires a complete Secrets Manager ARN suffix and mandatory prod web domain/us-east-1 certificate. Final rerun: `10/10` infra tests, lint/typecheck/build/format/secret/diff, `npm audit` with `0` vulnerabilities, false-mode nonprod/prod synth, and runtime-true nonprod/prod template synth all exited `0`. Nonprod without a custom certificate still emits the explicitly accepted default-certificate warning; no production synth does.
- Final review RED: bare `/m2` was reserved from SPA rewriting but lacked an ALB behavior; runtime used an S3 interface endpoint although private ECR image layers require S3 gateway routing.
- Final review fix: CloudFront now routes both `m2` and `m2/*`; isolated subnets receive an S3 gateway endpoint and task egress is limited to that endpoint's prefix list on TCP 443. Focused template assertions cover both.
- Parent correction required and validates an explicit regional `s3PrefixListId`; the CDK L2 gateway endpoint exposes no usable prefix-list token, so no ID is guessed or live-looked-up. This removed the invalid `DestinationPrefixListId: undefined` synthesis warning.
- Post-review gates: `10/10` infra tests, lint/typecheck/build/format/secret/diff, `npm audit` with `0` vulnerabilities, and false/runtime nonprod/prod synths all exited `0`. Runtime synths used placeholder-format context only; no AWS call or deployment occurred.
- Final narrow delta review: PASS; both `m2` behaviors, SPA exclusion, S3 gateway route, validated prefix-list egress, `X-Aster-CSRF`, complete secret ARN, and prod custom certificate gates were present with focused assertions.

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

## M7 governed export/action-email server slice - 2026-08-27

- Scope: first secure vertical slice only: shared contracts, auth policy, server orchestration, API routes, tests, and security/data docs. No frontend, Redshift SQL, live DB, AWS, real export rendering, or email delivery.
- RED command: `cmd /c npm exec vitest run packages/contracts/test/contracts.test.ts packages/auth/test/index.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- RED result: exit `1`; governed schemas were missing, `phiExport`/`actionIds` policy fields were missing, and `@aster/governance`/API route wiring did not exist.
- GREEN command: `cmd /c npm exec vitest run packages/contracts/test/contracts.test.ts packages/auth/test/index.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- GREEN result: exit `0`; `64` tests passed across contracts, auth, governance orchestration, and API route coverage.
- GREEN command: `cmd /c npm run lint`
- GREEN result: exit `0`.
- GREEN command: `cmd /c npm run typecheck`
- GREEN result: exit `0`.
- Initial format command: `cmd /c npm run format:check`
- Initial format result: exit `1`; Prettier reported touched TypeScript files needing formatting.
- Format command: `cmd /c npm exec prettier -- apps/api/src/app.ts apps/api/test/governance.test.ts packages/auth/test/index.test.ts packages/contracts/src/index.ts packages/governance/src/index.ts packages/governance/test/governance.test.ts --write`
- Format result: exit `0`; only touched TypeScript files were formatted.
- Final focused GREEN command: `cmd /c npm exec vitest run packages/contracts/test/contracts.test.ts packages/auth/test/index.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- Final focused GREEN result: exit `0`; `64` tests passed.
- Final `npm test`: exit `0`; `146` tests passed across `14` files.
- Final `npm run lint`: exit `0`.
- Final `npm run typecheck`: exit `0`.
- Final `npm run format:check`: exit `0`.
- Final `npm run build`: exit `0`.
- Final `npm run scan:secrets`: exit `0`; `secret scan passed: 0 findings`.
- Final `npm run diff:check`: exit `0`; warnings only for denied access to the user-level Git ignore file, diff checks passed.
- Final `npm run validate:product-truth`: exit `0`; `56` requirement IDs, `56` metric contracts, `204` interactions, `sourceVerified=true`.
- Audit command: `cmd /c npm run audit:deps`
- Audit result: exit `1`; npm advisory endpoint request failed under the restricted network. Retried once with the same endpoint failure.
- Implementation note: `npm install --ignore-scripts --audit=false --fund=false --offline` updated local workspace resolution for the new dependency-free `@aster/governance` workspace package.
- Blocker: real CSV/XLSX/PDF generation and action-email delivery remain blocked until parent approval of governed datasets, templates, effective-dated allowlists, recipient group mappings, and a durable atomic governance journal/store.

## M7 governed actions independent-review fixes - 2026-08-27

- Scope: fix five independent review findings in the isolated governed-actions worktree. No commit, push, AWS, live provider, new dependency, download URL, file body, email body, recipient, or provider-detail exposure.
- RED command: `npm.cmd exec -- vitest run packages/contracts/test/contracts.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- RED result: exit `1`; pending was missing from the public status schema and the service still required the obsolete split job repository/audit ports instead of the atomic journal port.
- GREEN command: `npm.cmd exec -- vitest run packages/contracts/test/contracts.test.ts packages/auth/test/index.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- GREEN result: exit `0`; `74` tests passed across contracts, auth, governance orchestration, and governed API routes.
- Full `npm.cmd test`: exit `0`; `156` tests passed across `14` files.
- Full `npm.cmd run lint`: exit `0`.
- Full `npm.cmd run typecheck`: exit `0`.
- Initial `npm.cmd run format:check`: exit `1`; Prettier reported `apps/api/test/test-auth-fixtures.ts` and `packages/governance/src/index.ts`.
- Format command: `npm.cmd exec -- prettier apps/api/test/test-auth-fixtures.ts packages/governance/src/index.ts --write`
- Final `npm.cmd run format:check`: exit `0`.
- Full `npm.cmd run build`: exit `0`; TypeScript build, Vite web build, and API build completed.
- Full `npm.cmd run validate:product-truth`: exit `0`; `56` requirement IDs, `56` metric contracts, `204` interactions, `sourceVerified=true`.
- Full `npm.cmd run scan:secrets`: exit `0`; `secret scan passed: 0 findings`.
- Full `npm.cmd run diff:check`: exit `0`; warnings only for denied access to `C:\Users\shubh/.config/git/ignore`, diff checks passed.

## M7 governed actions final-review blockers - 2026-08-27

- Scope: fix only the two final-review blockers in the uncommitted governed-actions tree. No commit, push, new dependency, or live provider.
- RED command: `npm.cmd exec -- vitest run packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- RED result: exit `1`; `5` intended failures showed the service trusted noncompliant existing journal records with mismatched request hashes and governance routes returned Express `500` instead of safe JSON `503` for throwing rate limiter, config lookup, and actor-owned status lookup dependencies.
- GREEN command: `npm.cmd exec -- vitest run packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- GREEN result: exit `0`; `33` tests passed across governance orchestration and governed API routes.
- Focused four-suite command: `npm.cmd exec -- vitest run packages/contracts/test/contracts.test.ts packages/auth/test/index.test.ts packages/governance/test/governance.test.ts apps/api/test/governance.test.ts`
- Focused four-suite result: exit `0`; `80` tests passed across `4` files.
- Parent full-CI attempt passed `162` unit and `83` integration tests before Playwright global setup reported `EADDRINUSE` on `127.0.0.1:4183`; PID `11516` was the concurrent isolated m5 shell worktree's full-stack test server, not an m7 leak. It was not terminated.
- After that verified owner released the port, `npm run test:e2e`: exit `0`; `10` tests passed and no listener remained.
- `npm run test:a11y`: exit `0`; `2` tests passed.
- Final `npm run scan:secrets`: exit `0`; `0 findings`.
- Final `npm run audit:deps`: exit `0`; `0 vulnerabilities`.
- Final `npm run diff:check` and `git diff --check`: exit `0`.
