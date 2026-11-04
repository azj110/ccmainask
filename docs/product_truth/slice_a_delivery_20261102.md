# Slice A scoped-scorecard increment — 2026-11-02

Base: `6e43460c01f1180fc6ef36457e38f02227ea7eec`. Isolated branch `lane/slice-a-weighted-20261102`, worktree `/home/ubuntu/aster_lane_slice_a_20261102`. Code through `30a3664a12a85bb83a89f98c8299ff4d6f0e9b41`. **Working vertical increment, not completion of Slice A or numerical acceptance.** No coverage-register classifications changed.

## Delivered

- Existing engine rate outputs retain numerator/denominator, including confirmed zero denominators. A shared payload pool sums counts and percentage numerators/denominators; an unavailable eligible child makes the pooled value unavailable. Distinct-SLM workload is deliberately not pooled. COPC OP volume stays separate; conversion is excluded as a child only when its parent is selected, and missing authorized Banjara/COPC evidence cannot become a partial-but-available denominator.
- Actual unit/cluster/group `cmdKpis`, `matrix`, `kpiSeries`, count/revenue summaries and lost-reason distributions now consume server aggregates, not client means. Selected-range current values and shifted MoM/QoQ/YoY prior values are separate from the 13 calendar-month sparklines. Date shifts clamp days and preserve month-end; final monthly bucket is capped at the selected end date. Historical pipeline snapshots remain unavailable, not today's snapshot repeated across history.
- Admission department tables and expandable advised doctor rows use existing aggregate counts. The doctor table pools admitted counts instead of rounded displayed percentages, retains unavailable benchmarks/zero-denominator state, and escapes names. Group-wide specialty normalization is not asserted.
- Page projection copies explicit numeric/card/status/series fields and bounded positional row schemas. Denied pages receive neither historical data nor canonical metric blobs. An absent aggregate response no longer becomes a confirmed-empty reason/matrix dataset.
- No platform/config or runtime.js edits. Targets remain null/unapproved. Browser service-history tabs do not fall back to admission values for unsupported services.

## Evidence

- `node node_modules/vitest/vitest.mjs run apps/api/test/octa`: **210 tests passed, 19 files**. New tests: `octa-scorecard-flow`, `octa-data-periods`, `octa-ui-scoped-scorecards`; existing route/projection/age fixtures were adapted to the explicit profile scope and populated renderer paths.
- `npm run build`: passed root `tsc -b --force`, web Vite build and API TypeScript build. Only installed dependency annotation warnings; no installation.
- Changed API/source/test ESLint, core-safety checker and `git diff --check`: passed. Classic renderer ESLint is not clean: **132 existing findings versus 133 at the base; zero added rule/message findings**. No rules were disabled.
- Injected SQL-runner → payload/projection → actual renderer tests prove three unequal units produce pooled 40%, not the unit-rate mean; custom current 40% differs from monthly/prior 20%; zero, missing child, unauthorized units, COPC and missing targets are covered. Existing HTTP/projection tests exercise the audited data route with injected sources.
- Installed regular Google Chrome, headless with a fresh scratch profile: loaded the actual body/CSS/rules/renderer with an engine-generated synthetic payload. Verified group 40%, 20-point prior-window difference, matrix 40%, All units and QOQ controls, unavailable MRI/pharmacy and unconfigured targets. This was a local synthetic HTML artifact, **not a live SQL or full browser-over-HTTP reconciliation**. Interactive browser CDP handshake was unavailable; no existing browser profile was modified.
- Screenshot: `C:/Users/shubh/AppData/Local/hermes/cache/scratch/slice-a-chrome.png`, SHA-256 `bc7a2e2ae470fa6fbf65353908f531f2c9efc38ca35f51463423c2d936798015`. Synthetic generation artifacts are retained separately at `/home/ubuntu/aster_slice_a_evidence_20261102`.

## Exact ID accounting and remaining work

Shared consumer paths advanced for these **19 of the 23 A-owned IDs**: **F1, G9, C2, C3, C4, C5, C7, C8, U2, U3, U4, U5, U8, U9, U11, U12, D1, D3, D6**. Existing service rates additionally gain scope cards/matrices/history, without resolving service-source definitions.

**G7, G8, C10, C11 are not claimed advanced to their full required scoped consumer**: complete league/comparison and governed group specialty/doctor matrices remain. All 23 still require joined acceptance and authorized numeric reconciliation; no ID is marked completed here.

Remaining engineering/acceptance gaps:

1. History reuses approved window queries sequentially, at most **17 windows × 4 queries = 68 queries/unit**, explicitly marked in engine code. This is **not the requested grouped 13-month SQL query** and needs batching/grouped SQL plus source-runtime performance validation before production acceptance.
2. Department expansion is aggregate presentation, not a newly implemented department/doctor-scoped patient drill. Full transport selector, Back/filter and patient-detail acceptance remain.
3. Complete eligible-unit/capability configuration (notably PET), Lab/LINAC/USG consumer completion and other incomplete source definitions remain their scoped follow-up work. Missing capabilities are not inferred from positive billing rows.
4. Slice B integration remains explicit: existing consumer fields are `config.targetApproved`, `config.statusBands.{on,watch}` (percentage-point attainment bands), `config.matrixBudgets[key].{targetApproved,op,adv}` (fractional ratios), and each scoped/unit card's `{targetApproved,target}` (percentage points). Unit capability labels feed `scope.units[].services`. B must supply approved/versioned, unit/metric-scoped values and eligibility before these defaults can be replaced; no unavailable export was imported and no illustrative target was added.
5. All live-source execution, exact Hitech PBI reconciliation, full all-unit capability/definition validation and production performance remain unperformed. No credentials, patient source rows, AWS, mail, deployment or push were used.
