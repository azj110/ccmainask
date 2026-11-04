# OCTA UI integration acceptance inventory

Status: **integration increment, NOT release-ready**. No deployment or real emails were executed. This inventory retains the full request; partial items are not accepted as done.

## Implemented with executable evidence

- Original v21 CSS, Chart.js and OCTARules extracted byte-for-byte (hash assertions); original page chrome retained except simulated role picker and hardcoded unit label removed.
- Session → `/api/octa/me` → scoped v21.1 payload → render boot. Real login/logout endpoints; no role impersonation UI.
- Main operational datasets rebound to payload. Seeded operational generators removed. Rules evaluate server-provided `ruleInput`, not `fromDashboardDB` sample input.
- Filters refetch payload with unit/from/to/payor/casemix/period; stale responses guarded and old views cleared while loading.
- Navigation gates derive from `/me` allowed pages; session 401 clears views and reopens login. Loading/error states are explicit.
- Settings GET/PUT with expectedVersion, governed-mutation CSRF and readback verification. Conversion templates remain account-scoped; no localStorage persistence.
- Generic paginated patient drill with preserved date/scope filters and safe DOM text cells.
- Doctor endpoint is called without a client-selected doctor identity; renderer displays response cards/rows and unavailable state.
- In-dashboard composer, one message per To recipient, CC/BCC, explicit Send; no mailto/guessed staff email helpers. Follow-up action wired separately.
- Current rendered table CSV export waits for successful export audit, includes scope/date/filter headers, neutralizes spreadsheet formulas. PDF path opens a print dialog only; PDF output is not certified.
- Saved/shared report list, create with optional daily/weekly schedule, readback verification and authorized Apply path wired to `/reports`.
- Static REST gate permits only exact six OCTA asset filenames; admission remains unchanged.

## Verification receipts

- `npx vitest run apps/api/test/octa-ui-static.test.ts apps/api/test/nonclinical-rest.test.ts` (use installed binary, no install): hash integrity, actual asset reads, GET/HEAD, MIME, admission, traversal/query/method guards.
- `node scripts/octa-mock/core-safety-check.cjs`: syntax, hostile text/handler argument escaping in repaired shared sinks, preserved markup, removed persona null guards, stale-generation guards.
- `OCTA_EVIDENCE_DIR=<scratch> CHROME_PATH=<installed Google Chrome> node scripts/octa-mock/browser-check.cjs`: local HTTP with explicit fixture/API interceptions. Covers boot, refetch, versioned settings+CSRF, two drill pages, composer, doctor and session expiry; captures screenshots. **Not live backend authentication, persistence, data correctness or email UAT.**
- Browser execution uses installed regular Google Chrome. Fixture is test-only, outside public assets and absent from deployed fallbacks.

## Blocking acceptance gaps (retain scope)

1. **Residual legacy template safety:** apostrophes and double quotes are now accepted without rewriting identities. Remaining name-bearing handler arguments use the shared `octaArg` encoder; attribute values use `octaText`, bare numeric handler arguments are coerced to numbers, and dynamic rule actions are allowlisted. Browser checks cover quoted unit/cluster/department/doctor/owner/template names and hostile handler/attribute strings. **The gate was relaxed for quotes only, not removed:** markup, backslash, backtick and entity-bearing payload strings/keys remain fail-closed (existing report-header/view-window exceptions retained). Raw text concatenation remains in legacy opportunity, stale/lost, diagnostics, league/advised and other renderers; do not allow markup/entities globally until these are migrated and hostile-input tested. Inline handlers remain; this is not a CSP migration or whole-renderer XSS certification. Saved conversion-column indexes still require bounded integer/schema validation before CSS generation; this safety increment does not certify settings semantics.
2. **Exact data-lane agreement:** UI worktree has stub data endpoints. Verify deployed payload, drill pagination/column schemas, doctor response and identifier (unit key vs label) semantics against completed data lane. Generic doctor layout is not yet pixel-equivalent to original synthetic doctor page.
3. **Navigation completeness:** verify all leadership/cluster/group drill links, unit scope changes, per-user page narrowing, admin doctor selection, service capability restrictions and role-specific tabRow behavior with the merged APIs. Navigation hiding is not server authorization proof.
4. **Targets/colors:** KPI targetApproved=false cards/matrix budgets are neutralized, but every legacy badge/heatmap/opportunity/diagnostic surface needs end-to-end approval-state verification. Cosmetic trend delta color is distinct from approved-target judgment.
5. **Patient details:** generic modal reads are paginated, but all page-inline patient tables and every specialized drill selection/filter must be mapped to the backend schema. Recon/lost local builders remain empty until server hydration. No placeholder patient lists may be accepted as complete.
6. **Email composer depth:** recipient directory picker, selected-row attachment/selection definition, personalized per-recipient body preview, templates, SLM-head escalation recipients and uncertain-send reconciliation are not complete. Current messages are plain text; no real send was exercised. Do not claim that two-/four-day escalations were verified from UI.
7. **Exports:** CSV exports current rendered tables, not necessarily all filtered server pages. XLSX fidelity, PDF print CSS/file inspection, PHI minimization, full-selection export and exact row counts across multiple tables need completion. Never label this all-row Excel export.
8. **Settings:** threshold editor currently persists existing engine field names through `targets`; semantic alignment to backend approved-target schema is unverified. User add/edit, target approval/history and remaining admin catalog editors need completion. Existing placeholder UI must not be presented as functional.
9. **Reports:** basic saved/shared/schedule create/list/apply exists; report column-set capture/application, edit/delete, recipient lookup, ownership UX and scheduler/render integration are incomplete. No scheduled delivery verified.
10. **Visual fidelity:** screenshots demonstrate preserved desktop shell/card grid and a new native composer, not pixel equality. Original screenshot diff, doctor-page fidelity, every page, 320px/mobile reflow, modal bottom reachability, PDF and keyboard/a11y checks remain.
11. **No synthetic fallback:** current integration still requires a systematic audit of leftover literal operational prose, guessed defaults and unavailable arithmetic across all legacy renderers. Removed known July/Hitech narrative remnants; lack of a hit is not whole-product proof.
12. **Release gates:** independent full security/semantic review, merged-backend smoke/UAT, production packaging, final all-role browser matrix and owner acceptance are required before release. No auth/backend/data/AWS changes belong to this lane.

## Quoted-name safety increment — current verification

- Regression first reproduced the exact failure: `D'Souza "A&B" – 李` caused `Unsafe legacy template value at payload.scope.homeUnit`. The same fixture now boots without normalizing strings or dictionary keys.
- `CHROME_PATH=<installed regular Google Chrome> node scripts/octa-mock/quoted-name-check.cjs`: **passed**, zero page errors. Local fixture HTTP only; non-loopback browser requests blocked. Visits command, compliance, conversion, pipeline, SLM, advised, reports, settings, cluster and group views. Fires actual department/cluster/unit/matrix/stale/scope/advised-service/lost-UHID/opportunity handlers and checks exact callback identity. Covers quote-based JS/attribute payloads, numeric-expression injection, hostile settings values, safe owner markup/text and table rendering, unchanged template option values, and residual fail-closed payload refetch. Callbacks are intercepted where needed; this proves sink behavior, not live navigation/data correctness.
- Existing `core-safety-check.cjs`: **passed**. Existing fixture-backed `browser-check.cjs`: **passed**, zero page errors; boot/refetch/settings/drill/composer/doctor/saved-report/session-expiry checks preserved.
- Focused static suite: **9/9 passed** (`apps/api/test/octa-ui-static.test.ts`, `apps/api/test/nonclinical-rest.test.ts`). Original CSS/Chart.js/rules hash assertions remain green; none of those assets changed.
- Affected web build: **passed** (`npm --workspace apps/web run build`), with two dependency PURE-annotation warnings from installed Zod/Rollup. `git diff --check`: passed.
- Independent read-only adversarial review found no remaining quote-triggered executable HTML/JS sink in this snapshot, conditional on keeping the residual gate. Review-requested lost-UHID, opportunity/advised-department and hostile-settings checks were added and passed.
- No full product rebuild, full-suite/lint rerun, live backend UAT, deployment, AWS operation or real email. Prior full-suite/lint failures below are historical evidence, not retested or resolved. Gaps 2–12 above remain open; no pixel-equality, comprehensive XSS-safety or release-readiness claim.

## Prior integration increment verification (not rerun wholesale here)

- Focused static suite: 9/9 passed; core safety script passed.
- Full build (forced TypeScript, Vite, API): passed.
- Full test suite: 704 passed, 2 failed; failures are existing interaction-ledger tests requiring the absent Windows v20 attachment path on Linux. No source fixture fabricated to bypass them.
- Repository lint: failed (1,168 findings after extracting legacy/vendor JS into lint scope, plus runtime/CommonJS environment configuration findings). Not suppressed; lint remains a release gate.
- Installed Windows Google Chrome: fixture-backed boot/refetch/settings/drill/composer/doctor/saved-report/401 checks passed with zero page errors. Screenshots were captured and visually inspected; no pixel-equality claim.

## Boundaries

Allowed implementation scope: public/oct a assets (actual directory `apps/web/public/octa`), original v21 HTML, static REST allowlist, new OCTA UI tests and `scripts/octa-mock`. No backend lane logic, deployment, IAM, AWS changes or real-email actions. No Claude/Anthropic model used.

## Merged UI contract correction (2026-11-02)

This bounded correction supersedes the original settings/doctor/drill transport claims above. It is code-only, not release acceptance.

- Non-admin render hydration reads only owner-private `octaConvViews`; admin settings stay server-admin-only. Other display configuration comes from the scoped payload, not invented defaults.
- Unit labels resolve against `/me` authorized keys; All units omits `unit`. Multi-unit selection survives basis changes. UI `adv` maps to `base=advised`, `op` stays `op`; toggling refetches.
- Doctor accounts remain server-identity-bound. Other permitted users explicitly select a doctor name. Renderer consumes `status` and `units[].metrics`; missing values/reasons remain unavailable.
- Drill uses `page`, `pageSize=100`, `hasMore`; source-unavailable responses display the reason, not a successful empty list. No cursor/total invented.
- Unapproved targets bypass legacy default-rule evaluation, target decorations and focus/diagnostic claims. Missing matrix/league values are unranked, null ratios stay unavailable, and all-source-unavailable views stop rendering numeric claims. Missing SLM/advised/report datasets display unavailable rather than legacy defaults. Partial pages explicitly list unavailable datasets; this is not whole-product semantic certification.
- Narrowed page profiles were denied at this increment. **Superseded by the projection/UI-age increment below**: the backend now projects authorized page leaves and the actual narrowed pipeline renderer is covered.

`apps/api/test/octa-ui-contract.test.ts` runs the actual merged `createNonclinicalApp`, real login/session restoration, platform resolver/audit and data builders, with test-only memory storage and synthetic source runners. It executes the real runtime and renderer in a minimal Node VM DOM. It covers five roles, narrow-page denial, basis/refetch, labels/keys/all units, doctor metrics, unavailable drills, pagination and target/null regressions. DOM layout/Chart rendering are deliberately not simulated as acceptance evidence. No live AWS, Redshift, mail or deployment.

Verification: 20 UI-contract tests; focused static/data/platform/merged-security checks; full TypeScript/web/API build; core-safety and JavaScript syntax checks. Original CSS/body/Chart/rules hashes remain protected by the static suite. No browser run or new visual/a11y certification in this increment. Existing browser fixture now uses the actual doctor and pagination envelope but remains fixture-only. All unclosed acceptance gaps above remain.

Secret scan: whole-worktree gate still reports four pre-existing synthetic credential assignments in `apps/api/test/octa-platform.test.ts`; that file is unchanged. The new authentication harness generates an ephemeral test password and introduces no scanner finding. This is not a clean repository-wide secret-scan claim.

## Projection / legacy age consumers (2026-11-02)

- PRD D-19/D-52: four display bands (`0–14`, `15–30`, `31–60`, `61–90` days); day 14 is stale. Rule metrics consume `ruleInput.staleN` and `over1moN`; the dashboard adapter copies `db.pipeline.stale.count` and `over1mo`. Neither infers stale from labels. Missing/non-finite counts and undefined ratios stay unavailable, observed zero stays zero, and a missing unit cannot silently become zero in group stale totals.
- Traced the legacy age-label consumers: rule computation/adapter and CLI scenario; pipeline chart/filter/detail; lost filter; never-called filter; stale drill filter; mock rule input. The UI shares the four-band classifier, includes day 14 in stale predicates, preserves explicit null detail totals, and removes unsupported age/odds color claims. The synthetic fixture explicitly includes ten day-14 stale leads in its first bucket; this is not live-source evidence.
- Restricted pipeline-only HTTP output now boots the actual runtime/renderer with its authorized volume. Both merged-security and UI-contract checks assert withheld canonical metrics, rule inputs, other-domain aggregates, diagnostics, reports and detail rows; forbidden navigation remains blocked. Empty page grants still deny before source access.
- Verification: 86/86 focused UI/rule/projection/backend-age tests passed; full forced TypeScript + web/API build, scoped test ESLint, core-safety script and diff whitespace checks passed. The new rule and UI regressions were observed failing before their fixes. No browser/layout/a11y certification.
- Full suite still has three failures: two missing Windows v20 attachment tests, plus the obsolete rules-byte hash in `octa-ui-static.test.ts`. That static test is outside this lane's allowed test files and was deliberately not edited. The rules source intentionally changes for this fix; parent review must update its pinned hash/title while preserving Chart.js/CSS/body hashes. New rules SHA-256: `9dc14b59ff1e3998c7fe43595ae6b1984d441397874fa69c71d91586a31439ab`.
- Remaining boundary: runtime currently routes legacy modal entrypoints to the generic server drill. These tests prove the legacy age consumers and projected payload rendering, not age-filter transport/patient-detail completeness. No engine/drill/payload/projection edits, live source, AWS, deployment, mail or push.
