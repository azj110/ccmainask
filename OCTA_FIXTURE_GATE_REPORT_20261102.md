# Synthetic fixture fix and release-gate inventory — 2026-11-02

Baseline: `d0265b49739f2d055d571d972bc5e4dbdfe39321`.
Isolated VM worktree: `/home/ubuntu/aster_fixture_gate_20261102`.
Raw receipts: `/home/ubuntu/aster_fixture_gate_evidence_20261102` (outside publishable tree).
Node: pinned `/home/ubuntu/opt/node-v24.22.0-linux-x64/bin`; existing shared dependencies, no installation.

## Fixture fix and executed gates

- Unchanged `npm run scan:secrets`: before exit 1, four `credential-assignment-like` findings in `apps/api/test/octa-platform.test.ts` at original lines 129, 755, 765, 774; after exit 0, zero findings. Synthetic in-memory fixture literals, not evidence of leaked production credentials. Values omitted.
- Reused existing `strongPassword()` for test-only seeding and user creation. Kept the generated value for real password-hash verification and duplicate-user rejection. No scanner rules, allowlists, exclusions, or production validation changed.
- Added valid-user requests with generated 11- and 1025-character passwords: both return 400 without creating auth records. Isolates the existing 12–1024 length boundary from unrelated invalid-profile validation.
- `npm test -- apps/api/test/octa-platform.test.ts scripts/security/secret-scan.test.ts --pool=forks --maxWorkers=1`: exit 0, 25 platform + 7 scanner tests pass, no skips. In-memory DB/captured mail only; no live source, credentials, email, AWS, or deployment.
- `npm run typecheck`: initial 768 MiB process-local Node heap aborted (exit 134); retry with 2048 MiB passed (exit 0). Environment capacity failure, not a TypeScript diagnostic. Shared heavy-gate lock held; no persistent limit changes.
- `npm run lint -- --format json --output-file /home/ubuntu/aster_fixture_gate_evidence_20261102/lint.json`: exit 1, **1255 errors, zero warnings across seven files**. Independently confirms original total.
- `npm run format:check`: exit 1, **31 files**. Independently confirms original total. No broad autoformat or lint exclusion applied.

- Final `npm run typecheck -- --force`: exit 0 with 2048 MiB heap. Focused ESLint and Prettier checks on the fixture/report pass; final whole-worktree scanner including this report passes.

## Lint blockers: file, rule, first location

Counts sum to the full gate. `no-undef` needs per-symbol triage: browser/CommonJS ambient globals are an ESLint environment/configuration mismatch, but cross-file app globals still need dependency verification. Do not waive every undefined symbol.

- `apps/web/public/octa/chart.js` — 603 errors: `@typescript-eslint/no-unused-expressions` 539 (first 8:1); `no-undef` 32 (first 8:69); `@typescript-eslint/no-unused-vars` 27 (first 14:15278); `no-empty` 1 (first 14:15280); `no-fallthrough` 2 (first 14:17268); `no-self-assign` 1 (first 14:44460); `@typescript-eslint/no-this-alias` 1 (first 14:186807).
- `apps/web/public/octa/octa-app.js` — 429 errors: `no-undef` 296 (first 2:9); `@typescript-eslint/no-unused-vars` 129 (first 64:10); `no-sparse-arrays` 1 (first 915:72); `no-constant-condition` 1 (first 1394:7); `no-useless-catch` 1 (first 1963:3); `no-func-assign` 1 (first 3067:1).
- `apps/web/public/octa/octa-rules.js` — 27 errors: `@typescript-eslint/no-unused-vars` 6 (first 51:7); `no-sparse-arrays` 1 (first 358:66); `no-undef` 18 (first 611:33); `@typescript-eslint/no-require-imports` 2 (first 618:15).
- `apps/web/public/octa/runtime.js` — 66 errors: `no-undef` 63 (first 12:16); `@typescript-eslint/no-unused-vars` 2 (first 409:11); `no-useless-escape` 1 (first 494:14).
- `scripts/octa-mock/browser-check.cjs` — 32 errors: `@typescript-eslint/no-require-imports` 6 (first 1:18); `no-undef` 26 (first 1:18).
- `scripts/octa-mock/core-safety-check.cjs` — 11 errors: `@typescript-eslint/no-require-imports` 4 (first 1:10); `no-undef` 6 (first 1:10); `no-useless-escape` 1 (first 9:70).
- `scripts/octa-mock/quoted-name-check.cjs` — 87 errors: `@typescript-eslint/no-require-imports` 5 (first 2:18); `no-undef` 82 (first 2:18).

### Ownership and next actions

- **Vendor: 603 errors**, `apps/web/public/octa/chart.js`: header identifies bundled Chart.js v4.4.1 / MIT. Preserve attribution/integrity; vendor-asset owner must review pinned distribution/build delivery boundaries. Do not hand-edit minified vendor internals or broadly exclude public assets to force green.
- **Owned: 652 errors** across the other six files. UI owner: review dead variables, sparse arrays, constant condition, useless catch, reassigned functions in `octa-app.js`; unused variables/sparse array/CommonJS bridge in `octa-rules.js`; unused variables/unnecessary escape in `runtime.js`. Harness owner: review CommonJS import policy and escaped expressions in the three `.cjs` files. Preserve behavior/security checks.
- **Environment/configuration component (overlapping, not extra errors):** `eslint.config.js` declares browser globals only for TS/TSX source/test patterns and Node globals for `.mjs`, not these browser `.js` and `.cjs` files. Review exact-path runtime globals/source types without disabling substantive rules. Full `lint.json` retains every location/message for symbol-level triage.
- **Execution environment:** 768 MiB typecheck heap was insufficient; bounded 2048 MiB rerun passed. Separate from lint's runtime-globals mismatch.

## Format blockers: complete inventory

Owned files need narrowly reviewed formatting-only changes and relevant checks. Vendor Chart.js needs the delivery/integrity decision above, not silent mass rewriting. Product-truth/decision docs need document owners; UI assets and hash receipts need integrity/hash reconciliation after approved byte changes.

- `apps/api/src/nonclinical-app.ts` — owned.
- `apps/api/src/octa/data/README.md` — owned.
- `apps/api/src/octa/units.ts` — owned.
- `apps/api/src/redshift.ts` — owned.
- `apps/api/test/nonclinical-alb-entry.test.ts` — owned.
- `apps/api/test/octa-projection.test.ts` — owned.
- `apps/web/public/assets/v21.html` — owned.
- `apps/web/public/octa/body.html` — owned.
- `apps/web/public/octa/chart.js` — vendor bundle.
- `apps/web/public/octa/octa-app.js` — owned.
- `apps/web/public/octa/octa-rules.js` — owned.
- `apps/web/public/octa/octa.css` — owned.
- `apps/web/public/octa/runtime.js` — owned.
- `apps/web/src/features/v20-surfaces/demo-data.ts` — owned.
- `apps/web/src/features/v20-surfaces/routes/ConversionSurface.tsx` — owned.
- `apps/web/src/features/v20-surfaces/routes/SlmSurface.tsx` — owned.
- `docs/decisions/2026-10-16-purnika-signoff.md` — owned.
- `docs/decisions/2026-11-01-metric-decisions.md` — owned.
- `docs/decisions/2026-11-01-owner-decisions.md` — owned.
- `docs/journeys/2026-10-29-uat-golive.md` — owned.
- `docs/product_truth/Command-Center-Final-Business-Interaction-Specification-v2.md` — owned.
- `docs/product_truth/implementation_coverage.md` — owned.
- `docs/product_truth/metric_spec.md` — owned.
- `docs/product_truth/OCTA-Command-Center-Interaction-Spec-v1.md` — owned.
- `docs/product_truth/v21_data_contract.md` — owned.
- `OCTA_UI_HASH_VERIFICATION_20261102.md` — owned.
- `scripts/octa-mock/ACCEPTANCE.md` — owned.
- `scripts/octa-mock/browser-check.cjs` — owned.
- `scripts/octa-mock/core-safety-check.cjs` — owned.
- `scripts/octa-mock/fixture.json` — owned.
- `scripts/octa-mock/quoted-name-check.cjs` — owned.

## Evidence integrity

- `format-fixture.log` SHA-256 `0950f40ff86dd08f951a7ae0ac1c6bda633804a81240f3502a53c77111ec9206`.
- `format.exit` SHA-256 `6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b`.
- `format.log` SHA-256 `8acf468f35519e2bafa23f68b2ce3c2a7ebde977c68749e476c4dd33dcd40249`.
- `lint.exit` SHA-256 `6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b`.
- `lint.json` SHA-256 `b5c0b13ba709916983e98cc8a992739fc55b04e7a0d98cc6432502601a02223a`.
- `lint.log` SHA-256 `d1313365d354d6423b04248177367783d0b02dac9d5e5587d53f037cd7ea8a63`.
- `scanner-after.log` SHA-256 `ce6af61f71624d40a7391b66dd65e8c75fe7b68bbbba4fc5f8bc231e8eb173d9`.
- `scanner-before.log` SHA-256 `da91284bb357616a735b20c6d0f0810e4f774483acf7ddab65df9be9a88f8f01`.
- `tests.exit` SHA-256 `5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b46729d73a27fb57e9`.
- `tests.log` SHA-256 `7a9bc6c35ba06d932db52e547b6e9ece6859f6c876f368eccef8ddb6d283f508`.
- `typecheck-2048.exit` SHA-256 `5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b46729d73a27fb57e9`.
- `typecheck-2048.log` SHA-256 `5541ba37b88dc412e53515a969f1863c575ba27abad9f2fe915a8395098251ed`.
- `typecheck.exit` SHA-256 `5d389f5e2e34c6b0bad96581c22cee0be36dcf627cd73af4d4cccacd9ef40cc3`.
- `typecheck.log` SHA-256 `b418b6e69ad7c014f432a0bbe74dae5ed89b74a724e455674108ba32c1010602`.

Status: fixture blocker removed; full lint/format remain release blockers. Code-only, no push/deployment. Inventory covers isolated baseline plus fixture fix, not concurrent UI-worker changes.

Receipt `typecheck-force.log` SHA-256 `fa594002d265a27265f6e4b5edf1331386d446524698562ee1647247605424c5`.

Receipt `final-scanner.log` SHA-256 `ce6af61f71624d40a7391b66dd65e8c75fe7b68bbbba4fc5f8bc231e8eb173d9`.

Receipt `focused-lint.log` SHA-256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

Receipt `scoped-format.log` SHA-256 `17aa973d3f004560237d9a95171210b0671deff23d61628eecf7322ff5938f20`.
