# Aster Hospitals Command Center Implementation Plan

> **For Hermes:** Execute this plan milestone-by-milestone with isolated worktrees, contract-first integration, TDD, and independent security/data review. Do not deploy, send email, or change production data without explicit approval.

**Goal:** Build a production web command center for Aster Hospitals that preserves the visual language and complete interaction behavior of `OCTA-Command-Center-Dashboard__v20.html`, while replacing embedded/synthetic data with governed, scoped, auditable Redshift-backed data.

**Architecture:** A React/TypeScript SPA is served through CloudFront. A same-origin TypeScript BFF/API runs on ECS Fargate behind an ALB and enforces identity, role/facility scope, PHI policy, exports, actions, and configuration. Redshift remains the analytical source; a new governed `aster_cc` serving schema exposes approved facts, dimensions, aggregates, and freshness state. DynamoDB stores sessions, user scopes, versioned configuration, actions, and application audit records. Amazon Cognito User Pools provides application-owned managed identities and an app-branded login; the application never stores passwords itself. SES sends approved action emails. AWS CDK defines infrastructure.

**Tech Stack:** React, TypeScript, Vite, React Router, TanStack Query, Chart.js, CSS based on the existing prototype tokens, Node.js/Express, Zod, `pg`, AWS SDK v3, DynamoDB, SES, Cognito/OIDC, Redshift, S3, CloudFront, WAF, ALB, ECS Fargate, CloudWatch, AWS CDK, Vitest, Testing Library, Supertest, Playwright, axe-core.

---

## 1. Evidence reviewed

### Frontend authority

- `C:\Users\shubh\OneDrive\Desktop\OCTA-Command-Center-Dashboard__v20.html`
- Verified size: 953,688 bytes; 6,074 newline-delimited lines.
- Contains the visual system and working interaction prototype: Unit/Cluster/Group personas, Command Center, Compliance, Conversion, Advised, Pipeline, SLM Performance, Reports, Settings, filters, drill stack, modals, charts, exports, threshold rules, action buttons, and email composition.
- It is **not production code**: one static file, no API calls, embedded patient-level rows, synthetic units, hardcoded recipients, `mailto:` actions, tab-separated files labelled as Excel, and security-sensitive settings in `localStorage`.
- The prototype also lacks a complete first-class Doctor page even though the signed metric inventory specifies one.

### Semantic/data authority

- PBIX: `D:\Arete\Care Hospitals\Exisiting\Octa Care - Hitech v1.1.pbix`
- PBIP/TMDL and visual formula audit: `D:\Arete\Care Hospitals\Exisiting\PBIP\_analysis\KPI_FORMULATIONS_.csv`
- 137 visual bindings, 59 distinct referenced measures/columns, 16 Power BI pages.
- Exact Power BI table-view exports: `D:\Arete\Care Hospitals\Exisiting\PBIP\_analysis\data_export\pbi_table_view_hitech_2026-02-01_to_2026-07-31`
- Verified baseline volumes: `master` 852,154; `opvisit` 61,417; `opd_captured` 51,141; `admission` 7,842; `ER Footfall` 287; plus `arpd`, `doc`, `doc_dep1`, `Date DIM`, `Payor_Ref`, and `unit`.
- Known model defects must not be copied into production: `Activity`, `voc_table`, and `octa_care` exported zero rows; four calculated-column errors exist; `dept_` ambiguity causes multi-value failures.

### Product authority

- `D:\Arete\Care Hospitals\CXO Dashboard\CARE_CEO_Dashboard_Phase1_Metric_Inventory (2).xlsx`
- 56 actual requirements: F1–F3, G1–G10, C1–C11, U1–U17, D1–D11, X1–X4.
- Required hierarchy: Group → Cluster → Unit → Doctor, plus special views.
- 14 open sign-off decisions, OQ1–OQ14.
- Requirement answers and the attached SLM/rule-engine evidence were reconciled in `2026-08-26_aster_business_decisions_addendum.md`; only OQ2 remains business-open, while named deployment approvals can close later.

### Existing AWS/data estate

- AWS profile: `arete-prodigy`; account `417675911859`; region `ap-south-1`.
- Existing Redshift: cluster `arete1`, database `prod`, schema `care`.
- Existing feeds use EC2/Python jobs, S3, and Redshift.
- Live AWS posture could not be reverified because the current AWS session is expired. Do not infer current encryption, public-access, backup, network, or IAM posture until browser reauthentication is explicitly approved.
- Restricted local snapshots contain hardcoded legacy credentials. Values must never enter Git, logs, tickets, documentation, or chat. Rotation belongs to the owning administrator; Shubham cannot perform it.

---

## 2. Product-truth order

When evidence conflicts, use this order:

1. Signed/approved rows in the Phase 1 metric inventory and closed OQ decisions.
2. Versioned metric contracts and canonical SQL accepted by Product + Analytics.
3. Reconciled PBIX numerators, denominators, filters, and fixed-period outputs.
4. HTML v20 interaction behavior and visual presentation.
5. Existing ETL/report scripts as lineage evidence only.
6. Synthetic prototype data is never authoritative.

External branding is **Aster Hospitals**. Legacy source-system names and historical facility labels remain internal mapping values; do not destructively rename source columns/tables.

---

## 3. Non-negotiable controls

- No patient name, UHID, phone, email, note, recording, prescription, or free text in the compiled frontend, source maps, fixtures, URLs, browser storage, telemetry, or routine dashboard payloads.
- Patient-detail access requires a separate permission, minimum-necessary fields, server-side scope checks, `Cache-Control: no-store`, and immutable access/export audit evidence.
- Every query is scoped server-side. Client filters never establish authorization.
- Missing role scope fails closed. Unit, cluster, and patient-detail access are independent permissions.
- No raw SQL/table name supplied by the browser. API endpoints select allowlisted query templates only.
- No metric is shown as real until its contract, source grain, filters, freshness dependencies, and PBIX reconciliation pass.
- Missing/partial/stale data is visibly marked; old data cannot be relabelled under new filters.
- No production secret in source. Runtime access uses workload IAM, temporary database credentials, Secrets Manager only where unavoidable, and KMS encryption.
- No real action email during development/automated testing. Use a disabled adapter, sink mailbox, or SES sandbox until UAT approval.
- The original HTML remains a restricted evidence source and is not copied into the repository because it contains patient-level material.

---

## 4. Target repository and file structure

Planned repository root:

`D:\Arete\Care Hospitals\CXO Dashboard\aster-command-center`

```text
aster-command-center/
├─ apps/
│  ├─ web/
│  │  ├─ src/app/                  # router, providers, session boundary
│  │  ├─ src/components/           # visual primitives extracted from v20
│  │  ├─ src/features/group/
│  │  ├─ src/features/cluster/
│  │  ├─ src/features/unit/
│  │  ├─ src/features/doctor/
│  │  ├─ src/features/special/
│  │  ├─ src/features/reports/
│  │  ├─ src/features/settings/
│  │  ├─ src/features/actions/
│  │  ├─ src/styles/tokens.css
│  │  ├─ src/styles/dashboard.css
│  │  └─ tests/
│  └─ api/
│     ├─ src/auth/                 # OIDC/BFF session and CSRF
│     ├─ src/policy/               # role + facility/cluster permissions
│     ├─ src/routes/
│     ├─ src/queries/              # allowlisted parameterized Redshift SQL
│     ├─ src/repositories/
│     ├─ src/services/             # actions, exports, freshness
│     ├─ src/observability/
│     └─ tests/
├─ packages/
│  ├─ contracts/                   # Zod request/response/filter contracts
│  └─ rules/                       # single shared rule/threshold engine
├─ data/
│  ├─ contracts/metrics/           # F1…X4 machine-readable contracts
│  ├─ migrations/                  # aster_cc schema changes
│  ├─ views/                       # staging/conformed/serving SQL
│  └─ tests/                       # SQL assertions and parity queries
├─ infra/
│  ├─ bin/
│  ├─ lib/network-stack.ts
│  ├─ lib/data-access-stack.ts
│  ├─ lib/app-stack.ts
│  └─ lib/observability-stack.ts
├─ docs/
│  ├─ product_truth/requirement_ledger.csv
│  ├─ product_truth/interaction_ledger.csv
│  ├─ product_truth/open_questions.md
│  ├─ data/source_lineage.md
│  ├─ data/metric_dictionary.md
│  ├─ security/data_classification.md
│  ├─ operations/runbook.md
│  └─ releases/
├─ tests/e2e/
├─ .github/workflows/
├─ package.json
└─ README.md
```

No micro-frontends, SSR, Redux, custom component library, Redis, Kubernetes, or full warehouse rewrite unless measured evidence later requires them.

---

## 5. Data model and source mapping

Create a new restricted Redshift schema, `aster_cc`. Start with views over existing `care` sources; materialize only page queries that miss performance targets.

| Governed subject                  | Current source                          | Required treatment                                                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OP billed/consults                | `care.opvisit`                          | Deduplicate at approved encounter/consult grain; normalize unit, doctor, date, case type.                                                                                                                                                             |
| OCTA capture/advice/lost/pipeline | `care.opd_captured_ultimate`            | Enforce rank/filter rules once; resolve impossible flag combinations; preserve lead grain.                                                                                                                                                            |
| Admissions/OP→IP                  | `care.admission_report`                 | Normalize facility; exclude OPP only where contract requires. Recovered no-ER parity rule excludes `admission_from = EMERGENCY`, `AdmissionFrom_OPD = EMERGENCY`, and populated `ernumber`; validate casing/nulls/source values before canonical SQL. |
| Revenue/procedure/ancillary       | `care.master`                           | Aggregate billing lines before encounter metrics; never count raw lines as patients.                                                                                                                                                                  |
| ER                                | `care.erfootfall_new`                   | Normalize ER encounter grain and location; map ER→IP explicitly.                                                                                                                                                                                      |
| Raw CarePro service/ticket data   | `care.octa_care`                        | Quarantine from production metric path until zero-row discrepancy and grain are resolved.                                                                                                                                                             |
| Doctor/specialty                  | `care.doc`, PBIX `doc_dep1`             | Effective-dated crosswalk; fail duplicate active mappings.                                                                                                                                                                                            |
| ARPD/value                        | `care.arpd`                             | Unit + department mapping; approved currency/scaling only.                                                                                                                                                                                            |
| Date                              | `care.date_dim`                         | IST calendar, explicit inclusive/exclusive boundaries, fiscal fields if used.                                                                                                                                                                         |
| Payor/unit                        | PBIX `Payor_Ref`, `unit`, source labels | Governed effective-dated `dim_payor` and `dim_org`; preserve aliases.                                                                                                                                                                                 |

Minimum serving objects:

- `aster_cc.dim_org`, `dim_department`, `dim_doctor`, `dim_payor`, `dim_case_type`, `dim_service`, `dim_date`
- `aster_cc.fact_op_visit_v`, `fact_capture_v`, `fact_admission_v`, `fact_er_v`, `fact_billing_v`
- `aster_cc.metric_daily_mv`, `doctor_daily_mv`
- `aster_cc.pipeline_current_v`, `lost_lead_detail_v`, `reconciliation_detail_v`
- `aster_cc.dataset_refresh_status_v`

Each metric contract records: ID, name, grain, numerator, denominator, event date, scope dimensions, filter semantics, source dependencies, null/zero behavior, target fallback, rounding, drill target, PHI class, owner, version, effective date, and reconciliation query.

---

## 6. API contract

Use page-shaped endpoints to avoid one request per widget:

- `GET /api/v1/session`
- `GET /api/v1/metadata/filters`
- `GET /api/v1/pages/group`
- `GET /api/v1/pages/clusters/:clusterId`
- `GET /api/v1/pages/units/:unitId`
- `GET /api/v1/pages/doctors/:doctorId`
- `GET /api/v1/pages/special/:viewId`
- `GET /api/v1/drilldowns/:drillId` with cursor pagination and explicit allowlisted columns
- `GET /api/v1/freshness`
- `POST /api/v1/exports`; `GET /api/v1/exports/:exportId`
- `GET/PUT /api/v1/config/:section` with version/ETag optimistic concurrency
- `POST /api/v1/actions` with idempotency key; create audit record before sending
- `GET /health`, `GET /ready`, `GET /version`

Every analytical response includes `metric_version`, `scope`, `period`, `filters_applied`, source watermarks, `quality_status`, and opaque request ID. Empty, unavailable, partial, and zero are distinct states.

---

## 7. Step-by-step execution plan

### Milestone 0: Freeze evidence and decisions

**Objective:** Convert the prototype and workbooks into mechanically complete implementation contracts.

**Files:** `docs/product_truth/*`, `data/contracts/metrics/*`, `docs/data/source_lineage.md`

1. Hash and record the source HTML, PBIX/PBIP, manifest, KPI formula CSV, and metric inventory; do not copy PHI-bearing artifacts into Git.
2. Build `interaction_ledger.csv`: one stable ID per clickable, typable, hover/focus, filter, modal, drill, Back, export, settings, and action flow in v20.
3. Build `requirement_ledger.csv`: exactly F1–F3, G1–G10, C1–C11, U1–U17, D1–D11, X1–X4. Validate count = 56 and IDs unique.
4. Add columns for UI, API, SQL, auth scope, audit, automated test, UAT, deployed release evidence, and status.
5. Create one metric-contract file per requirement. Unresolved fields reference OQ IDs and remain `BLOCKED`, never guessed.
6. Capture sanitized screenshots at agreed desktop/mobile sizes for visual regression. Redact patient-identifying text.
7. Obtain client sign-off for the 14 questions listed in section 10.

**Exit gate:** interaction ledger complete; requirement count/ID validator passes; every metric is either approved or visibly blocked by named OQ; no PHI enters Git.

### Milestone 1: Scaffold the repository and CI

**Objective:** Establish one reproducible TypeScript workspace and quality gates.

**Files:** root manifests, `apps/*`, `packages/*`, `.github/workflows/*`

1. Create the repository under the planned path; record initial Git status.
2. Pin one supported Node LTS version and lockfile; never use floating `latest` in CI.
3. Configure TypeScript strict mode, ESLint, formatting, Vitest, Playwright, dependency audit, secret scan, and `git diff --check` gate.
4. Add fail-fast environment validation. Production cannot start in demo/file mode.
5. Add `/health`, `/ready`, and `/version` from the first API slice.
6. Add release ID to backend response and frontend asset metadata.

**Verification:** `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`; API startup must remain alive and health checks must succeed.

### Milestone 2: Build identity, session, and authorization first

**Objective:** Make all later data routes secure by construction.

**Files:** `apps/api/src/auth/*`, `apps/api/src/policy/*`, `packages/contracts/src/auth.ts`, `infra/lib/*`

1. Use application-owned Cognito local users with an app-branded login. Keep a future OIDC federation path possible through Cognito, but do not build or store passwords in the application.
2. Implement authorization-code + PKCE through a same-origin BFF. Store session state in DynamoDB; browser receives only Secure, HttpOnly, SameSite cookies.
3. Add CSRF protection for mutations; no tokens in `localStorage` or `sessionStorage`.
4. Implement canonical roles and permissions: Group CEO, Cluster Head, Unit Head, Admin, plus independent `patient_detail.read`, `phi_export`, `config.write`, and `action.send` grants.
5. Store authoritative assignments independently for group, cluster, unit, department, and doctor where applicable.
6. Centralize one fail-closed policy helper used by pages, drilldowns, metadata, exports, config, actions, and saved reports.
7. Clear/invalidate all account-owned query/filter state on identity change.

**Verification:** positive and negative direct API tests for every role/scope pair; missing scope = deny; cross-account login transition; expired/revoked session; CSRF; export bypass attempts.

### Milestone 3: Establish the governed Redshift layer

**Objective:** Replace DAX ambiguity and raw-table coupling with versioned, testable SQL.

**Files:** `data/migrations/*`, `data/views/*`, `data/tests/*`, `docs/data/*`

1. After approved AWS reauthentication, inventory Redshift network, encryption, public access, grants, WLM, backups, and current schemas read-only.
2. Create a least-privilege deployment role and a separate read-only application database identity scoped only to `aster_cc` serving objects.
3. Create dimensions and restricted source-grain views.
4. Encode Hitech baseline predicates exactly, then generalize using `dim_org` rather than string literals.
5. Build conformed facts with explicit stable grain and cardinality assertions.
6. Build approved metric SQL in requirement-ID order. Do high-priority F/G/C/U metrics first, but complete all 56 before final release.
7. Add per-source run/freshness checks and dependency-set freshness for composite metrics.
8. Add WLM/query timeout/result-limit controls for application queries.

**Verification:** uniqueness, referential integrity, duplicate mapping, impossible-state, date-boundary, null/zero, late-arrival, unknown-member, and row-count drift checks; all queries read-only during parity validation.

### Milestone 4: Deliver one secure Hitech vertical slice

**Objective:** Prove the architecture end to end without reducing final scope.

**Files:** group/unit page route, one Redshift query set, one React page, focused tests

1. Implement F1–F3 filters and one approved Hitech unit page with real Redshift aggregates.
2. Return freshness, metric version, numerator, denominator, value, and permitted drill metadata.
3. Implement loading, empty, partial, stale, forbidden, and retryable-error states.
4. Match the v20 visual tokens and card/chart/table behavior.
5. Add a scoped drilldown with server pagination; no patient identity unless the test user has explicit permission.
6. Reconcile the exact Feb–Jul snapshot against PBIX under identical filters.

**Exit gate:** full browser → BFF → policy → Redshift → UI path works; unauthorized direct API calls fail; values reconcile; visual screenshot approved.

### Milestone 5: Migrate the complete frontend shell and navigation

**Objective:** Preserve UI/UX and every interaction while making routes refreshable and testable.

**Files:** `apps/web/src/app/*`, shared components, styles, interaction tests

1. Extract CSS variables, typography, spacing, shadows, RAG bands, table styles, chart options, and responsive rules from v20.
2. Implement semantic masthead, persona switch, top navigation, global filters, date presets/custom range, page title/window label, drill breadcrumb, browser Back, in-app Back, and deep-link restoration.
3. Use URL state as the canonical filter/navigation snapshot; use TanStack Query only for server state. Do not add Redux/Zustand.
4. Implement accessible buttons, tabs, dialogs, sortable tables, tooltips, chart summaries, focus management, visible focus, reduced motion, and non-color status labels.
5. Reconcile filter options after data/period changes; Clear Filters resets period, dates, scope, cached range data, and dependent selections atomically.
6. Keep wide matrices inside labelled horizontal scroll containers; prevent page-level overflow.

**Verification:** interaction-ledger Playwright suite, axe checks, keyboard-only flows, responsive widths 320/375/768/1024/1366, no chart/event-listener leaks, no console errors.

### Milestone 6: Implement all functional views

**Objective:** Complete the signed product scope, not just the prototype tabs.

Order:

1. Group page: G1–G10.
2. Cluster page: C1–C11.
3. Unit page: U1–U17.
4. Doctor page: D1–D11; this is a new first-class route required by the inventory.
5. Special pages: X1–X4.
6. Preserve prototype operational views where not superseded: Compliance, Conversion, Advised, Pipeline, SLM Performance.

For each requirement: write failing metric/API/component test; implement minimal SQL/API/UI slice; reconcile filters/drills; update ledger evidence; run focused green tests; commit only that coherent slice.

**Exit gate:** all 56 rows have UI/API/SQL/security/test evidence or an explicitly approved `PARKED-SAFE` status. No `PARTIAL`, `UNTESTED`, or `LIVE-UNVERIFIED` item is called complete.

### Milestone 7: Reports, exports, actions, and settings

**Objective:** Replace prototype-only behavior with durable, authorized workflows.

1. Generate real `.xlsx` files server-side. Sanitize worksheet names, cap at 31 characters, and resolve case-insensitive collisions.
2. Use asynchronous export jobs for large result sets; short-lived signed downloads; scope at generation and download; audit both.
3. Implement verified PDF/print output for approved reports; inspect generated PDF, not only `window.print()` invocation.
4. Replace `mailto:` and generated email addresses with authorized directory recipient IDs, server-side templates, preview, idempotency key, action record, and SES send status.
5. Store thresholds, owners, status bands, saved report views, and exception rules server-side with schema validation, version/ETag, optimistic concurrency, effective dating, and audit history.
6. Keep only non-sensitive cosmetic preferences in browser storage.
7. Make the shared rule engine the single implementation used by backend and any unsaved frontend preview; verify with golden fixtures from v20.

**Verification:** crafted API validation, conflict/race, double-submit, unauthorized recipient/scope, SES failure, export expiry, audit read-back, restart durability, and no-PHI browser storage scan.

### Milestone 8: AWS infrastructure and deployment pipeline

**Objective:** Produce reproducible, isolated, observable AWS environments.

1. Define separate non-production and production CDK stacks.
2. Frontend: private S3 bucket, CloudFront OAC, ACM, Route 53, WAF, CSP/security headers, blocked public access.
3. API: CloudFront `/api` origin → WAF/ALB → private ECS Fargate tasks; autoscale from 1 only after measured demand; SG allows Redshift only from API tasks.
4. Data/config: Redshift app role, DynamoDB tables with PITR/TTL where appropriate, SES, KMS, Secrets Manager, SQS/DLQ for exports/actions if asynchronous.
5. Observability: sanitized structured logs, request IDs, metrics, alarms, dashboards, dataset freshness, WAF, ALB/ECS, Redshift, export/action failures, synthetic non-PHI probes.
6. CI/CD: build/test/scan → immutable container and asset hashes → non-prod deploy → smoke/parity/UAT → manual production approval → production deploy → release-ID verification.
7. Implement blue/green or controlled rolling deployment and documented rollback without destructive down-migration.

**Live prerequisite:** owning administrator rotates exposed legacy credentials and migrates relevant jobs to IAM/Secrets Manager. Do not claim production-safe while old credentials remain valid.

### Milestone 9: Parity, security, performance, and UAT

**Objective:** Prove the exact release candidate under production-like conditions.

1. Run a seven-day shadow comparison: all 56 metrics, every source refresh, fixed and rolling periods, all applicable unit/payor/case-mix filters.
2. Compare exact numerator/denominator; displayed rates may differ only by approved rounding (default ≤0.1 percentage point); currency/volume totals require exact approved-unit parity.
3. Run full authorization matrix, PHI field inventory, direct-URL/API/export negative tests, secret/history scan, dependency scan, and penetration test.
4. Load test representative group/cluster/unit/doctor pages and drill volumes.
5. Run accessibility, responsive, visual, browser, stale/error, partial-load, session-expiry, and concurrent-update suites.
6. UAT separately with Group CEO, Cluster Head, Unit Head, Analytics, Privacy/InfoSec, Data Operations, and application support.
7. Record automated QA, client UAT, deployment readiness, and release identity as four distinct claims.

### Milestone 10: Production rollout and handover

1. Freeze immutable candidate; rerun all gates after the last source/CSS/config change.
2. Deploy the exact candidate approved in non-production.
3. Verify `/health`, `/ready`, `/version`, authentication, one scoped aggregate page, one denied cross-scope request, freshness, action sink/approved SES route, and rollback readiness.
4. Start with named pilot users and monitored units; expand only after defined observation gates pass.
5. Deliver release-aligned user guide, UAT/delivery report, data dictionary, admin guide, operations runbook, incident/rollback runbook, and access-onboarding instructions through a secure channel.
6. Obtain written acceptance; new scope after acceptance follows Change Request governance.

---

## 8. Required automated gates

Run on the exact integrated candidate:

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run test:data
npm run test:integration
npm run test:e2e
npm run test:a11y
npm run build
npm audit --omit=dev
npm run cdk:synth
npm run cdk:diff
```

Additional required evidence:

- Metric-contract validator: exactly 56 expected IDs, no duplicates/foreign IDs, all mandatory fields populated or linked to an open OQ.
- Interaction validator: every v20 interaction has `PRESERVED`, `REPLACED-SECURELY`, or signed `REMOVED` disposition.
- Secret scan across tracked, untracked, generated artifacts, and Git history; report locations/counts only.
- Production startup stays alive and serves readiness; import/build success is insufficient.
- Fresh login, returning session, expired/revoked session, and role transition.
- Browser storage/network capture contains no PHI or tokens.
- Direct unauthorized page, drill, config, action, export, and download calls fail.
- Stale/partial/error data never renders as current success.
- Every export uses the same filters and authorization snapshot as the visible report.
- Exact deployed release ID matches the candidate that passed QA.

Any source, CSS, SQL, infrastructure, or configuration edit invalidates prior affected test/review evidence.

---

## 9. Performance and reliability targets

Validate with measured production-like data; revise only by explicit sign-off.

- p75 first usable shell ≤2.5 s on the agreed Aster browser/network profile.
- Warm p95 summary page API ≤2.0 s; warm p95 drill API ≤3.0 s.
- Filter-to-settled-view p75 ≤1.5 s for aggregate pages.
- Patient/drill tables use server pagination; no unbounded browser payloads.
- Large exports are asynchronous, show progress, expire safely, and do not block API workers.
- API has pool acquire, statement, request, and idle timeouts; graceful shutdown drains requests/pool.
- Source-specific freshness SLA and last-success timestamp visible on every page.
- Partial source completion cannot publish a composite metric as current.
- Backup/PITR configured for mutable stores; restore and rollback rehearsed before go-live.

---

## 10. Business sign-off status

Detailed accepted decisions and source evidence are recorded in `2026-08-26_aster_business_decisions_addendum.md`.

- Closed: OQ1 and OQ3–OQ14.
- Open: OQ2, the exact Radiation Oncology source field/value mapping.
- Technical profiling remains for CTI aliases/codes across contributing tables; its business definition is Corporate, Cash, TPA, and Insurance.
- Missing client targets are represented as `NULL`/Not configured rather than numeric zero, preventing false above-target statuses. A fillable import template is required.
- OP→PET visibility is capability-driven: Unit when enabled; Cluster/Group when any child unit is enabled; aggregation uses eligible units only.
- OPP service classification, clusters, roles/scopes, action recipients, SLA, escalation, thresholds, and service capability are governed admin configuration.
- SLM and `Why Advised→IP fell` behavior is anchored to the attached semantic/formula export and deterministic rule-engine guide, then verified against the HTML interaction contract.

Later deployment approvals: sender domain/Reply-To, named UAT owners, patient retention/masking/export policy, work GitHub destination, and written authorization for any personal-repository mirror.

Engineering may proceed on contracts, shell, managed auth, configuration, and approved metrics while these close. Affected values remain visibly unavailable—not synthetic.

---

## 11. No-go conditions

Production is **NO-GO** if any applies:

- Any legacy exposed credential remains valid without administrator risk acceptance and containment.
- Live AWS encryption, public-access, network, IAM, backup, and logging posture is unverified.
- Redshift/raw S3 is browser-accessible or the app can query raw `care` tables directly.
- Patient data remains embedded in frontend/build artifacts or stored in browser storage/URLs/logs.
- Scope is UI-only, missing scope widens access, or direct API/export bypass works.
- Any approved metric lacks numerator/denominator/filter/freshness contract or has unexplained PBIX variance.
- Old/partial data can appear current or under changed filters.
- Any P0 persona/tab/filter/drill/Back/export/settings/action journey fails.
- Doctor view or another approved requirement is omitted because v20 lacked it.
- Action emails can send to guessed/hardcoded addresses or without audit/idempotency.
- Critical/high dependency or secret-scan findings remain unresolved.
- Restore, rollback, release identity, or operations ownership is unproved.
- Automated QA is reported as client UAT, or client acceptance is assumed rather than recorded.

---

## 12. Main risks and mitigations

| Risk                                                     | Mitigation                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| PBIX DAX, HTML values, and business definitions disagree | Product-truth order + per-ID ledger + fixed-period parity + sign-off.                         |
| `master` billing lines multiply encounters/revenue       | Aggregate to approved grain before joins; cardinality tests.                                  |
| Doctor/department mappings are ambiguous                 | Effective-dated crosswalk; reject duplicate active mappings; Unknown bucket.                  |
| Multi-source refreshes produce inconsistent funnels      | Dependency-set freshness and partial-load quarantine.                                         |
| Synthetic units are mistaken for live                    | Only `dim_org` approved units appear; synthetic fixtures clearly isolated.                    |
| Frontend/API duplicate rule logic                        | One shared rules package; backend persisted output authoritative; golden fixtures.            |
| Filter drift between card/chart/drill/export             | One typed filter snapshot reused in query key, API, drill, action, and export.                |
| PHI leaks through detail/export/email                    | Minimum necessary fields, distinct permission, no-store, server export, audit, recipient IDs. |
| Dashboard workload harms ETL/Redshift                    | Curated aggregates, query limits/timeouts, WLM separation, measured materialization.          |
| Existing AWS session/state assumptions are wrong         | Read-only inventory after approved browser reauth before infrastructure decisions.            |
| Big-bang rewrite loses behavior                          | Hitech vertical slice, interaction ledger, route-by-route visual/E2E migration.               |

---

## 13. Execution model

Because this is healthcare/PHI and production-sensitive:

- Contract/data/security foundation executor: `codex exec -m gpt-5.5 -c model_reasoning_effort='medium'`.
- Broad frontend/API implementation: `codex exec -m gpt-5.4 -c model_reasoning_effort='high'`.
- Small isolated tests/cleanup: `codex exec -m gpt-5.3-codex-spark`.
- Independent security/data reviewer uses a different model/run and inspects the exact diff. `gpt-5.6-sol` is reserved for final arbitration when reviewers disagree.
- Use disjoint Git worktrees for parallel frontend, data, infrastructure, and QA tasks. Shared contracts, lockfile, migrations, and release configuration have one serialized owner.
- Merge order: contracts → security/policy → data serving → API → frontend → workflows → infrastructure → integrated verification.

The shortest safe implementation is a modular monolith plus governed SQL. Do not add microservices, Redis, event sourcing, Kubernetes, or a second frontend/state/chart stack unless measured evidence proves the need.
