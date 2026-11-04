# Remaining full-product delivery plan

Audited 2026-11-02 against **289e5c312b1f64bba3b68a52a478f5817da3ca0e**, isolated worktree `/home/ubuntu/aster_remaining_plan_20261102`. Documentation only; no live SQL, patient rows, secrets, credentials, mail, provisioning or deployment. “Current” below means this checked-out source, not a running production instance.

## Verdict and delivery rule

**Do not start another isolated presentation fix.** The coverage register still has 42 partial, 5 implemented-unvalidated, 9 unavailable, zero missing whole IDs. These classifications remain justified by missing _subfeatures_, not by the obsolete baseline defects. Of the 9 unavailable, X1–X3 are deliberately retired; the other 6 remain required. Thus 53 active IDs need acceptance, with no claim that any is numerically validated. LINAC, Lab, USG, actions, reports, identity and configuration also remain in scope even where the 56-ID register has no dedicated row.

Programmatic checks in this audit: 56 unique IDs and exact set equality across metric specification CSV, requirement CSV, coverage CSV/Markdown and engine inventory; each ID has a substantive assignment/explicit disposition after the inventory declaration in current engine source. The per-ID table below records those actual locations and a disjoint primary workstream. Presence is **not** completion: source→aggregate→payload→consumer paths were separately inspected.

Ship vertical outcomes with several ID rows and a working consumer; update the coverage register only after calculation, scope, unavailable behavior, consumer, drill/action and acceptance evidence are joined. Do not count one implementation slice as completing every affected ID. Authorized aggregate reconciliation is a final independent gate on every active metric.

## Decisions recovered; do not ask again

- Nov 1 owner: all 11 units, full scope, v21 pixel reference, PRD v1.1 business authority, **exact Hitech PBI match**, Admin-entered targets, authorized patient detail and Excel, real email from `insights@aretehealth.tech`, composer/nudges/schedules and rules in scope; AI documents/PPT later. Preserve the 4 Nov deadline as an owner requirement, not an assurance this plan meets it.
- Nov 1 metric decisions settle CTI = Cash/TPA/Insurance (not the older Corporate-inclusive list), converted-lead revenue, COPC conversion rollup, imaging HIS bill rows, pharmacy/lab visit-pairs and deriving OPP from master. Medical/Surgical remains provisional.
- Nov 2 settles pipeline **0–89 calendar days**, 90+ separate source-open, never age-derived Lost. Age buckets, explicit >=14 stale, >30, older-open SQL/UI/rules/projection and doctor transport already exist. Do not rebuild them.
- Oct 16 signoff already fixes all patient-list columns **including remarks and next-follow-up**, procedure rows for Top 5 Opportunities, default 7-day procedure window, departed SLM historical inclusion, no Problem Doctor minimum/tie-break and approvers Purnika/Ritesh/Mahua. Older `OPEN-3` and window/tie-break questions are stale.

## Recovered source evidence versus genuine mapping gaps

Approved local documentation was inspected without reading surrounding legacy scripts or source patient rows:

1. `D:/Arete/Care Hospitals/Exisiting/PBIP/_analysis/KPI_FORMULATIONS.csv` (manifest E007) already records the **11 excluded specialties**: Anaesthesiology, Dental, Dermatology, Endocrinology, Nuclear Medicine, Oncology/Haematology, Ophthalmology, Physiotherapy, Psychiatry, Radiation Oncology, Emergency And Acute Care. The conversion page also excludes `admission[ER OP-IP Flag] = ER`. Recover this existing definition; do not ask the owner for the list.
2. `D:/Arete/Care Hospitals/Exisiting/PBIP/Octa Care - Hitech v1.1.SemanticModel/definition/tables/admission.tmdl`, calculated column `ER OP-IP Flag`: emergency is case-normalized substring matching; captured OP must match **UHID + doctor (`doc_`) + specialty (`dept_`)** in inclusive preceding 45 days. `metric_spec.csv` X4 proposed SQL's any-doctor UHID-only match is not equivalent. Verify the derived column lineage/relationships and Redshift equivalents before translating. Missing code/attribution validation, not a missing business rule.
3. Manifest E008, `D:/Arete/AWS python_jobs/audit/redshift_catalog.json`, supplies historical schema metadata: master has `service id`, `service name`, `company name`, `company type`, `payment type`; OP has `companyname/comptype`; captured has `admission_payor`, per-service payors, `estimate_payors`, `name`, `followupdate`, `estimate`, `estimatevalue`, `last_activity_date`, `servicename`, `challenge`; admission has `companyname`; doc has `department_bi`. These are candidate mappings, not proof of current availability, aliases, join grain or semantics. Existing SLM formula export E005 has 133 rows and recorded source status logic; reuse it rather than invent call formulas.
4. OPP catalogue independently parsed: **474 rows; 272 blank serviceId; 202 nonblank rows; no unit/facility field**. Local `C:/Users/shubh/Downloads/care.service_opp.csv` has the same counts (SHA-256 `3413cb3ea548e2a2b9ff6edc887df1e5faf11223d391daa32978eb3c159a6eaa`). Repository docs/config/schema and that local attachment contain no authoritative completion of the 272 missing IDs or approved per-unit master crosswalk. The master column name is recoverable; the complete membership mapping is not. Do not fuzzy-match names, treat Mongo `_id` as billing ID, or use the 202 populated rows as a complete denominator. This is a bounded negative finding in inspected approved evidence, not a claim to have searched every private file.

## Next TWO independent implementation slices

### A — One scoped scorecard path, not per-card patches (first)

Primary register: **23 IDs**, listed below. Also benefits headline/service/pipeline metrics once their sources are complete.

- Reuse `createMetricsLoader`, `buildPayload`, canonical metric objects and existing UI. Carry numerator/denominator/count/value facts into **one** group/cluster/unit pooling path; weighted rates, sum counts, eligible-unit handling, unavailable-child propagation, authorized selection and COPC conversion-only semantics. Populate actual `cmdKpis`, scope `kpiSeries`, reason distributions, department/doctor tables and 13-month/previous-period series. F1 must drive real MoM/QoQ/YoY buckets, not labels over nulls. Wire existing service facts to consumers too; unavailable inputs stay unavailable.
- Files: `apps/api/src/octa/data/{engine,payload,projection}.ts`, `apps/api/src/octa/data-routes.ts`, `apps/web/public/octa/{octa-app,octa-rules}.js`; focused existing `octa-data-engine`, `octa-data-review`, `octa-projection`, `octa-ui-contract` tests. Use one owner for these shared files. Runtime basis/unit normalization is already fixed (`runtime.js:144–162`), so do not rewrite it.
- Acceptance: three unequal units prove pooled ratio ≠ mean of percentages; a missing eligible unit stays partial/unavailable; COPC counted separately for OP volume, once for authorized conversion only; multi-cluster selections and missing targets; current/previous/custom periods and 13-month SQL grouping; actual renderer receives nonempty scoped KPI/matrix arrays; drill scope matches clicked department/doctor and preserves Back/filter state. Assert available zero separately from absent feed. Run A tests below and real browser with injected aggregates; this is not live-source reconciliation.
- Dependencies: use already mapped aggregate inputs now; OP-based headline and fully normalized specialty matrix acceptance depend on C/F. Do not block all scope wiring on those mappings or fabricate them.

### B — Persisted configuration to evaluated decisions (parallel, no A-file edits)

Primary register: **G10**, plus target/capability/window/configuration dependencies across all metric families. This is the second independent slice because settings persistence already exists but is disconnected; it is not another cosmetic fix.

- Reuse versioned platform settings/store and current rule evaluator. Deliver a tested, page-safe **configuration read/normalization contract** (effective values, versions, missing target state, approved bands, most-specific scope, service windows/capabilities, ARPD references and ownership) within `apps/api/src/octa/platform-routes.ts`, `apps/api/src/octa/platform/store.ts` and an adjacent small config adapter only if necessary. No new config framework. Extend `octa-platform.test.ts` and `octa-merged-security.test.ts`.
- Keep B disjoint from A: B owns platform/config contracts only; A owns data/UI consumers. Agree the small data shape before parallel work; merge integration then connects it in A-owned payload/rules. B cannot claim G10 done merely because config loads. Final G10 acceptance includes actual approved inputs → rules → visible top-five → scoped action, null suppression, target grey-unset, changed-version refresh, recovery once and audit.
- Acceptance: write expectedVersion, reload exact stored value/version, conflict rejected, role/unit restrictions, unset never zero, percentage units normalized once, hierarchy precedence, no illustrative fallback; test threshold change alters an injected evaluated outcome without code release. Targets/eligible units/windows genuinely reach consumers after integration. Actual target values are owner input; machinery is unblocked engineering.

These are independent **implementation lanes**, not independent release claims. B hands a stable contract to A; do not run two writers against payload/runtime/rules. The following slices remain mandatory, not deferred out of product scope.

## Remaining vertical slices in priority order

| Slice                                          | Outcome, exact main files                                                                                                                                                                                                                                                                                                                                                               | Dependencies and executable acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C — Shared source cohorts/attribution          | F2/F3 + headline G1/C1/U1/D2/X4 + C9/U10. Translate recovered PBI exclusions/doctor-specialty ER attribution once in `data/engine.ts`, shared drill predicates in `data/drill.ts`; unit mappings in `units.ts`; source-completeness evidence and governed payor mapping via B.                                                                                                          | Authoritative definitions above already supplied. Need alias/profile validation, not another CTI definition. F3 provisional confirmation. Tests: doctor/specialty mismatch, inclusive 45-day boundary, emergency casing, 11 exclusions, OP/advised, CTI across every leg, unavailable feed vs successful zero, unit/doctor permissions. Run engine/review/routes/drill tests; then authorized aggregate SQL against exact Hitech March 2026 reference.                                                                                |
| D — One governed service conversion path       | 14 IDs G2–G6/U14–U17/D5/D8–D11. `data/engine.ts:150–173,497–558`, `payload.ts:394–439`, `platform-routes.ts` capability/window schemas, `octa-app.js` advised/service rendering. Reuse existing bill-row and visit-pair path, configurable windows, eligible PET pooling, procedure advice→completion, OPP master IDs. Include required LINAC/Lab/USG cards and details outside ledger. | B config, C cohorts, complete OPP crosswalk; LINAC source marker still unresolved. Test window edges, repeated visits/bills without double-counting, partial catalogue rejected, no-source Raipur, PET-ineligible denominator excluded, doctor source attribution, both bases and genuine detail rendering. Existing engine/routes/UI tests + service cases; aggregate reconciliation distinct from SQL-string tests.                                                                                                                 |
| E — Operational lead/SLM workflow              | C6/U6/U7/D4 + pipeline assignment/estimate/challenge, all SLM cards/reports/activity, reconciliation and standard patient-list contract. `data/{engine,payload,drill}.ts`, `data-routes.ts`, `runtime.js`; reuse old/new-age cohort and audited drill path.                                                                                                                             | Metadata candidates/SLM formulas exist; validate joins, assignment/leaver master and remarks/followup lineage, ARPD uniqueness rather than MAX masking duplicates. Test sum of assignments, unassigned/leavers, never-called/call status, source-lost not age-lost, day 14/30/89/90, selected age subset equals drill, all approved columns under permission; age/older-open/drill/security suites. No more age-only polish.                                                                                                          |
| F — Doctor/specialty decisions                 | U13/D7 plus G8/C11/U12 and full D1–D11 presentation. `data/engine.ts` matrix/doctor aggregation, `data-routes.ts:205–243`, `runtime.js:344–391`, specialty/doctor governed maps.                                                                                                                                                                                                        | C/D/A; Problem Doctor score and peer pooled-vs-mean semantics unresolved, not tie/min-volume. Group specialty normalization and >=2 doctor privacy gate; no peer names/ranks. Test weighted cohorts, unmapped doctor retained, low-volume not suppressed for U13, doctor role cannot see Problem Doctors or other patients. Current doctor adapter does consume metrics, but procedureMix/comparison remain null and generic ID cards are not full PRD UX.                                                                            |
| G — Server-authoritative exports/email/reports | Reuse `platform-routes.ts`, `platform/{store,scheduler,users,smtp}.ts`, `runtime.js`; real XLSX/PDF, selected/all-page artifact from re-queried authorized rows; same resolver for attachments/reports; personalized recipient picker, stable followup requestId, 2d/4d nudges, schedules and uncertain-send reconciliation.                                                            | E detail contracts, B settings, approved provider/directory/runtime identity lifecycle. Do not scrape rendered DOM as final export or trust client rowCount. New principals currently PHI false; preserve intersection, add approved provisioning path. Test revoked pages/roles/units/doctor isolation, audit-before-release, formula injection, complete pagination, idempotent followup, uncertain transport no automatic duplicate; platform/scheduler/merged-security/UI suites. Injected sends aren't real delivery acceptance. |
| H — Live acceptance and full v21 product       | All 53 active IDs plus every v2.1 acceptance scenario, responsive/keyboard/print navigation, sorting/back/column sets, settings/users/reports, performance, identity persistence, actual mail and artifacts. `scripts/octa-mock/ACCEPTANCE.md`, integration/browser suites and new reconciliation receipt only after approved execution.                                                | Run after each coherent slice, final exact-source reconciliation all approved units; exact Hitech match where definitions match, explicitly approved separate comparison for newer OCTA semantics. No release from aggregate test count. Access/IAM/mail/scheduler approval is external, not code deployment authorization in this task.                                                                                                                                                                                              |

## Truly unresolved inputs (batch once; do not block unrelated implementation)

1. **Data owner:** authoritative OPP billing membership for missing catalogue IDs and unit overrides; confirm historical schema aliases against current approved source, specialty normalization/doctor mappings, feed completion indicators (including legitimate zero days), LINAC/Radiation Oncology capture marker, missing SLM join/remarks lineage. Supply metadata/aggregate inspection through approved access, not patient dumps or legacy credentials. This combines missing mapping and source validation, not fresh business-scope questions.
2. **Purnika/business:** confirm provisional MM vs Surgery/DC lead-only classification; explicit U13 score (“high volume/poor conversion” is insufficient) and D7 pooled denominator vs mean of doctors if not in another approved source. Seven-day completion window, no ties/minimum and patient fields are already resolved. Actual targets and capability/window overrides can be entered in Admin; no illustrative defaults.
3. **Operational owner:** approved mail provider/secure access and verified sender/Reply-To, authorized recipient/SLM-head directory and controlled delivery recipients; approved PHI identity provisioning and private test-credential delivery; retention and delivery-reconciliation responsibility. Sender address, five personas, rights intent and product approvers are known. Reuse existing approved access if available; this audit neither provisions nor asserts it absent.
4. **Release/data access:** authorized aggregate-only in-owner-environment execution and exact reference evidence; approved table/IAM/scheduler integration and final UAT. Source metadata candidates are not current live numerical evidence. Do not request these as prerequisites to writing the source/config/consumer code.

## Current-source corrections to old coverage prose

`runtime.js:144–162` fixes adv→advised and unit-label→key; `:344–391` now consumes doctor units/metrics. Pipeline aggregates/rules/older-open already implemented. `platform-routes.ts:73–160` and `data-routes.ts:64–178` implement real profile/page enforcement and durable audit; data README's stub/console-only statement is stale. Old rules-hash blocker was superseded by current pinned static tests. Conversely `payload.ts:377–460` still has empty KPIs/series/config, `engine.ts:280–286` blocks payor, `:347–352` blocks OP headline, `:555–565` blocks OPP/X4. `platform/store.ts:169–170` fails mail closed; scheduler renderer fails closed; export remains DOM CSV/print; composer omits required followup requestId. Passing transport/safety fixes did not complete these datasets.

## Runnable gates and evidence boundary

From a worktree with the existing installed dependencies (do not install merely to claim audit success):

```bash
node node_modules/vitest/vitest.mjs run apps/api/test/octa-data-engine.test.ts apps/api/test/octa-data-review.test.ts apps/api/test/octa-data-routes.test.ts apps/api/test/octa-projection.test.ts apps/api/test/octa-ui-contract.test.ts
node node_modules/vitest/vitest.mjs run apps/api/test/octa-platform.test.ts apps/api/test/octa-platform-scheduler.test.ts apps/api/test/octa-merged-security.test.ts apps/api/test/octa-ui-static.test.ts
node node_modules/vitest/vitest.mjs run apps/api/test/octa-data-drill.test.ts apps/api/test/octa-data-pipeline-age.test.ts apps/api/test/octa-data-pipeline-buckets.test.ts apps/api/test/octa-data-older-open.test.ts apps/api/test/octa-ui-older-open.test.ts
node scripts/octa-mock/core-safety-check.cjs
```

These are existing regression commands, not proof of the new acceptance cases listed above; add those failing cases first. This audit executed inventory/mapping checks only, not these suites. Parent separately reported 196 OCTA tests green at the pinned revision; that is engineering evidence, not this audit's rerun or Hitech parity. Final browser must exercise actual renderer and scoped HTTP response; numerical checks must execute approved SQL, not injected fixtures or SQLite predicate extracts.

## Per-ID current-source reconciliation

`E` below is `apps/api/src/octa/data/engine.ts` in the pinned revision. Classification is the retained coverage status, not a new complete verdict. Primary slice ownership is disjoint; dependencies are in the slice table. Every active row additionally requires H (live aggregate and consumer acceptance).

| ID  | Coverage                | Primary slice | Actual assignment/disposition lines |
| --- | ----------------------- | ------------- | ----------------------------------- |
| F1  | partial                 | A             | E:277,590                           |
| F2  | unavailable             | C             | E:278,590                           |
| F3  | partial                 | C             | E:279,590                           |
| G1  | partial                 | C             | E:347,607,655                       |
| G2  | unavailable             | D             | E:555                               |
| G3  | partial                 | D             | E:498,520                           |
| G4  | partial                 | D             | E:499,521                           |
| G5  | partial                 | D             | E:500,522                           |
| G6  | partial                 | D             | E:501,523                           |
| G7  | partial                 | A             | E:239,666                           |
| G8  | partial                 | A             | E:476,486,492                       |
| G9  | partial                 | A             | E:416,423                           |
| G10 | partial                 | B             | E:241                               |
| C1  | partial                 | C             | E:347                               |
| C2  | partial                 | A             | E:337,568                           |
| C3  | partial                 | A             | E:336,568,590                       |
| C4  | partial                 | A             | E:338,568                           |
| C5  | partial                 | A             | E:340,576                           |
| C6  | partial                 | E             | E:378                               |
| C7  | partial                 | A             | E:355                               |
| C8  | partial                 | A             | E:356                               |
| C9  | partial                 | C             | E:358                               |
| C10 | partial                 | A             | E:240,656                           |
| C11 | partial                 | A             | E:476,486,492                       |
| U1  | partial                 | C             | E:347                               |
| U2  | partial                 | A             | E:337,568                           |
| U3  | implemented-unvalidated | A             | E:336,568,590                       |
| U4  | implemented-unvalidated | A             | E:338,568                           |
| U5  | partial                 | A             | E:340,576                           |
| U6  | partial                 | E             | E:398                               |
| U7  | partial                 | E             | E:378                               |
| U8  | implemented-unvalidated | A             | E:355                               |
| U9  | implemented-unvalidated | A             | E:356                               |
| U10 | partial                 | C             | E:358                               |
| U11 | implemented-unvalidated | A             | E:416,423                           |
| U12 | partial                 | A             | E:453,486,492                       |
| U13 | unavailable             | F             | E:242                               |
| U14 | partial                 | D             | E:502,523                           |
| U15 | partial                 | D             | E:503,520                           |
| U16 | partial                 | D             | E:504,521                           |
| U17 | partial                 | D             | E:505,522                           |
| D1  | partial                 | A             | E:336,568,590                       |
| D2  | partial                 | C             | E:347                               |
| D3  | partial                 | A             | E:354                               |
| D4  | partial                 | E             | E:378                               |
| D5  | unavailable             | D             | E:243                               |
| D6  | partial                 | A             | E:355                               |
| D7  | unavailable             | F             | E:244                               |
| D8  | partial                 | D             | E:506,523                           |
| D9  | partial                 | D             | E:507,520                           |
| D10 | partial                 | D             | E:508,521                           |
| D11 | partial                 | D             | E:509,522                           |
| X1  | unavailable             | retired       | E:560                               |
| X2  | unavailable             | retired       | E:560                               |
| X3  | unavailable             | retired       | E:560                               |
| X4  | unavailable             | C             | E:563                               |

Computed primary allocation: A=23, B=1, C=9, D=14, E=4, F=2, retired=3. These are ownership counts, not metrics completed.
