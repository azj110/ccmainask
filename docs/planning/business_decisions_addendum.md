# Aster Command Center — Business Decisions Addendum

Date: 2026-08-26
Status: accepted requirement intake, with safety corrections and named follow-ups

## Evidence reconciled

- UI/interaction authority: `C:\Users\shubh\OneDrive\Desktop\OCTA-Command-Center-Dashboard__v20.html`
- SLM visual/formula export: `C:\Users\shubh\Downloads\New folder\_analysis\SLM_KPI_FORMULATIONS.csv`
- SLM semantic model: `C:\Users\shubh\Downloads\New folder\SLMMM Last.SemanticModel\definition`
- Insight/rule guide: `C:\Users\shubh\Downloads\OCTA-Insight-Rules-Explained.docx`
- Existing PBIX/PBIP and Phase 1 metric inventory listed in the main execution plan.

The SLM export contains 133 resolved visual bindings, 76 visuals, and 104 unique table/measure bindings. All 133 are resolved in TMDL. Referenced metric tables are `Compliance Measures`, `Conversion Measures`, `Activity`, and `opd_captured`.

## OQ1–OQ14 disposition

| ID   | Status                            | Accepted decision                                                                                                                                                                                                                                                                                                                        |
| ---- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ1  | CLOSED                            | OP→PET is capability-driven. Show it at Unit only when that unit is PET-enabled. Show it at Cluster/Group when at least one child unit is PET-enabled. Aggregate only eligible units so non-PET units do not dilute the denominator. Capability comes from governed admin configuration, not historical activity or frontend hardcoding. |
| OQ2  | OPEN                              | Radiation Oncology capture/source marker was not supplied.                                                                                                                                                                                                                                                                               |
| OQ3  | CLOSED                            | Remove the undefined `CONGOR` concept. Use governed specialties available in data, including Cardiology, Orthopaedics, Neurology, etc.; no invented specialty bundle.                                                                                                                                                                    |
| OQ4  | CLOSED-BUSINESS / PROFILE-PENDING | CTI means Corporate, Cash, TPA, and Insurance. Profile actual values/aliases in every contributing table, then map them through governed payor configuration. Do not assume spelling or codes match across tables.                                                                                                                       |
| OQ5  | CLOSED                            | SLM logic comes from the attached SLM PBIP/TMDL and formula export. Use the recovered formulas as parity evidence, then implement approved canonical SQL.                                                                                                                                                                                |
| OQ6  | CLOSED                            | Existing measure found: `DIVIDE(COUNT(admission[registrationno]), [OPD Billed])` filtered by `admission[admission_from] <> "EMERGENCY"`, `admission[AdmissionFrom_OPD] <> "EMERGENCY"`, and `admission[ernumber] = BLANK()`. Preserve this for parity, then test actual source values/casing/nulls.                                      |
| OQ7  | CLOSED                            | Unit Comparison label is `Conversion`; revenue is removed there.                                                                                                                                                                                                                                                                         |
| OQ8  | CLOSED WITH SAFETY CORRECTION     | Targets are pending client input. Store missing targets as `NULL`/Not configured, not numeric zero, because zero would falsely mark positive performance as above target. Provide a hospital-fillable import template.                                                                                                                   |
| OQ9  | CLOSED                            | Action recipient, owner, SLA, escalation, severity, sender identity, and templates are admin-configurable and audited.                                                                                                                                                                                                                   |
| OQ10 | CLOSED                            | Seed units from governed available data. Admin can create/edit clusters and assign/reassign units.                                                                                                                                                                                                                                       |
| OQ11 | CLOSED                            | Lost reasons are data-driven from source values. Preserve raw value; optional admin aliases/merges must remain auditable.                                                                                                                                                                                                                |
| OQ12 | CLOSED                            | OPP means Outpatient Procedure. Which services count as OPP is configurable by organizational scope. Most-specific active override wins; inherited group default otherwise.                                                                                                                                                              |
| OQ13 | CLOSED                            | Advised is sourced from `opd_captured[admission]`; recovered measure is `SUM(opd_captured[admission])`. Admitted-from-advised is `SUM(opd_captured[admission converted])` where `admission = 1`.                                                                                                                                         |
| OQ14 | CLOSED/CLARIFIED                  | Actual admissions come from Admission Report. CTI is a payor grouping/filter, not a separate pipeline source. Open pipeline is sourced from `opd_captured` where advised=1, converted=0, lost=0.                                                                                                                                         |

## Recovered SLM contract

- Total advised: `SUM(opd_captured[admission])`.
- Admitted from advised: converted sum/count with `admission = 1`.
- Advised→IP conversion: admitted-from-advised ÷ advised.
- Open pipeline: advised=1, converted=0, lost=0.
- Lost: advised=1, converted=0, lost=1, excluding bad-lost entries under the recovered rule.
- Never attempted: advised=1, converted=0, not lost, blank `Lead Status2`, counted at recovered unique-per-day grain.
- Attempted not done: same open-advised population with `Lead Status2 IN {DNP,DND}`.
- Follow-up completed: same open-advised population with `Lead Status2 = "Call Completed"`.
- Organic/inorganic splits use recovered converted-lead logic and must be reconciled against PBIX before release.
- Current month and prior-month series are derived with MTD/previous-month calendar behavior from `Date DIM`.
- SLM source model also contains call-center, assignment, reschedule, SLM↔OP mapping, and final-UHID tables. Their join grain and current Redshift availability must be verified before canonical SQL is approved.

## Rule-engine contract

The attached rules guide matches the HTML prototype’s deterministic engine:

- 18 checks; 9 can enter the priority queue.
- Threshold bands are configurable.
- Trend compares latest against the previous-three average; under 3% change is flat.
- Missing feed and denominator below 20 suppress judgement.
- Warning plus worsening promotes to red.
- Priority score combines severity, log-compressed money at risk, and direction; configurable top-N defaults to five.
- Six cross-family pattern rules explain likely cause, including the `Why Advised→IP fell` intelligence.
- Five multi-unit rules evaluate unit-level outcomes at Cluster/Group scope.
- Recovery notes fire once when a metric returns to healthy.
- New thresholds/config do not require a release; new metrics, wording, or pattern logic do.

Production implementation must use governed data and a versioned rule definition. Prototype sample values are not product truth.

## Deployment decisions accepted

1. Application-owned login. Use managed Cognito local users and app-branded login; do not build password storage ourselves.
2. Roles, permissions, and organizational assignments are admin-configurable; policy remains server-enforced and fail-closed.
3. All source patient fields may be retained for authorized operational need, but not universally exposed. Detail visibility/export remains permission- and scope-controlled, audited, and no-store. Client/InfoSec must approve retention duration before production.
4. Action modal sends from the platform. Use an approved sender domain, `User Name via Aster Command Center` display, approved Reply-To, user name/role in signature, red-flag subject/severity, and immutable send audit. Do not deceptively impersonate a manual personal email.
5. Preserve the HTML v20 design language.
6. Include every governed unit with available data; show freshness/availability rather than fabricate missing values.
7. UAT is performed by the organization’s other teams; named approvers are required before release.
8. Work private repository is source of truth. A personal GitHub mirror is blocked until written employer/client authorization; absence of runtime hosting does not remove IP/PHI risk.
9. AWS browser reauthentication is approved when live read-only inventory begins; verify account `417675911859` before action.

## Remaining answers needed

### Needed for metric completion

1. How is Radiation Oncology identified in source data: exact department/specialty/service names or codes?

### Can wait until deployment/UAT

2. Approved sender domain/address and Reply-To policy.
3. Named UAT approvers for Product/Metric, Data, Privacy/InfoSec, and Release.
4. Patient-data retention period and masking/export rules by role.
5. Work GitHub account/organization and written authorization if a personal mirror is still required.

These do not block repository setup, interaction/requirement ledgers, app shell, managed login foundation, configuration contracts, or the Hitech vertical slice outside the affected metric/send/deployment paths.
