# Shared OP headline cohort increment (2026-11-02)

Advances **G1/C1/U1/D2 (OP base) and X4** for Hitech; not metric completion or live Power BI reconciliation. Current and grouped history use the same `headlineCtes`. The existing maximum eight reads/unit with advised history is unchanged. Raw OP/admission volumes, advised conversion, service denominators and operational lead cohorts are intentionally not relabelled as headline cohorts.

## Recovered lineage (approved local evidence, no source records)

`D:/Arete/Care Hospitals/Exisiting/PBIP/`:

- `_analysis/KPI_FORMULATIONS.csv`: Conversion - Admission page excludes 11 **model** `doc[department_bi]` values. Count(admission registrationno)/Count(OP registrationno); page excludes ER flag, visual excludes DIALYSIS. Admission import excludes OPP.
- `Octa Care - Hitech v1.1.SemanticModel/definition/tables/doc.tmdl:127–130`: **physical `care.doc.bi_doc` becomes model `department_bi`**, while physical `department_bi` becomes model `bi_Doc`. Do not infer physical aliases from display names. `op_dep` replaces `EMERGENCY MEDICINE` with `EMERGENCY AND ACUTE CARE`. This import explicitly filters HITECH.
- `opd_captured.tmdl:648,967`: `doc_` looks up `doc.op_doc` by `octa_doc=doctor`; `dept_` looks up `doc.op_dep` by `octa_dep=department`. These are calculated columns, absent from the physical captured view. `uhid` is model int64 (line 266); SQL safely casts physical text. Import eligibility (rank 1, excluded captured-by names) is shared with engine/drill, preserving existing case-normalized runtime behavior.
- `admission.tmdl:193–233`: emergency substring, case-insensitive; matching **UHID AND doctor AND specialty**, inclusive calendar-date admission−45 through admission. Lookback does not inherit selected report dates, case mix or lead-admission status. SQL ties captured location to its admission facility; no cross-unit rescue.
- `admission.tmdl:254–259`, `opvisit.tmdl:227–230`: doctor trim and two double-space replacements; admission additionally removes control characters. No broad fuzzy name matching.
- `relationships.tmdl:54–67`: captured→doc.octa_doc; admission/OP→doc.op_doc. The recovered specialty exclusion therefore uses doctor mapping, not a guessed raw admission specialty label.

Historical `D:/Arete/AWS python_jobs/audit/redshift_catalog.json`, **schema=care** metadata confirms the physical names/types, including `bi_doc`, `op_doc`, `octa_doc`, `op_dep`, `octa_dep`; it is not proof of current feed completeness. Other schemas contain same-named tables and must not be mixed into this mapping.

## Owner decisions, 2026-11-06

- **Conflicting care.doc mappings no longer block** G1/C1/U1/D2/C2/U2/X4 on the OP base. They are counted (`facts.headlineConflicts`, a metric `note`, `meta.notes`) and the pairs are logged as `octa_doc_mapping_conflicts` with labels only. An ER admission resting on one stays out of the numerator: Hitech March 2026 is 957/8555 with 38 such rows. The Power BI check decides if this is right.
- **Page cards:** conversion cards read `headlineBilled` and `leadCaptured`, the page-filtered cohort; a selected doctor reads the unfiltered base, as C5 does. Compliance stays unfiltered.
- **Drills reconcile with the counts:** lost, pipeline and olderOpen apply the same page filter through `care.doc`; a selected doctor bypasses it.
- **Lead source:** lead reads use `care.captured_leads_summary` when it exists and holds rows, otherwise the live view. Patient lists read it too once the catalog shows the columns they need (`LIST_COLUMNS`), and stay live until then or on a read error (owner decision 2026-11-07). Redshift refuses a materialized view on a regular view, so this is a plain table rebuilt from the live view, which means it can't drift from the view's definition. Keep every column below, including `rank_in_concat`, because the statements are unchanged apart from the table name. The footer shows the refresh time, and "refresh overdue" after 3 hours:

```sql
CREATE OR REPLACE PROCEDURE care.refresh_captured_leads_summary() AS $$
BEGIN
  DROP TABLE IF EXISTS care.captured_leads_summary_next;
  CREATE TABLE care.captured_leads_summary_next DISTKEY (uhid) SORTKEY (cons_date) AS
  SELECT location, rank_in_concat, cons_date, uhid, name, doctor, department, admissiontype, admission,
         "admission converted", "admission lost", lead_lost_reason, admission_rev, assigned,
         admission_payor, estimate_payors, "captured by", petct, ctscan, mri, pharmacy, lab,
         challenge, estimate, servicename, last_activity_date, note, followupdate,
         GETDATE() AS refreshed_at
  FROM care.opd_captured_ultimate WHERE rank_in_concat = 1;
  DROP TABLE IF EXISTS care.captured_leads_summary;
  ALTER TABLE care.captured_leads_summary_next RENAME TO captured_leads_summary;
END;
$$ LANGUAGE plpgsql;

CALL care.refresh_captured_leads_summary();
```

Patient data in the table: `uhid` was already there. `name` and `note` (free-text remarks) are new, so the table now holds patient-identifying columns it did not before. On 2026-11-07, 2 of the 3 database users could read this table and the same 2 could read the live view, so nobody new gains access. Lists stay session-scoped and audited; their rows never reach the figure cache (its `storable` check and the list path both keep them out). 412,603 rows on 2026-11-07, one row per captured lead; `name` averages 7 bytes, `note` 3 (max 584), so the new columns add little.

The procedure above is the text of `tools/captured-leads-summary.sql`, kept here because that file sits outside this repository.

**Lists' own table (2026-11-11):** the owner chose not to change `care.captured_leads_summary`. Patient lists instead read `care.octa_list_leads` first, a separate hourly copy of every live-view column built by `care.refresh_octa_list_leads()` in [docs/sql/octa-list-leads.sql](../../../../../docs/sql/octa-list-leads.sql). Until it exists and holds rows, or when it can't be read, lists read exactly as described above. Cards never read it.

A list's tiles and rows share one statement text and the card's table, so a list reconciles with its card when both read the same refresh. The figure cache serves the last warmed stamp, so for a few minutes after each hourly refresh a card can be one refresh behind its list; each says its own refresh time.

Service windows: a list is window-based only on a service funnel's last stage (`adviceFlag` with `converted`). It reads the same bills and saved window as the service statement, through `serviceCoverage`. Advice-only lists have no window to honor.

## Conservative availability / remaining blockers

- **Superseded 2026-11-07, see "All-unit enablement" below:** the owner reports all 11 units have Power BI and wants them at once, on Hitech's rule set. COPC authorization and existing conversion rollup are unchanged.
- Conflicting/null LOOKUPVALUE outputs are unknown, never arbitrary MAX, but count rather than block (owner decision above). Unmapped contributing OP/admission doctors, uncertain ER attribution or malformed nonblank numeric captured UHIDs suppress the headline. A proven matching OP row wins over an additional unknown candidate.
- Empty OP/admission/lookback populations cannot prove a valid zero-feed day: headline is unavailable. Positive feed-presence counters plus complete attribution allow a genuine zero eligible numerator. This is **presence evidence, not a feed-completion watermark**. Partially loaded days cannot be detected without approved completion metadata; that remains a release blocker.
- F2 is implemented; see Payor below. F3 and C9/U10 remain unchanged/provisional. Medical/Surgical cannot silently filter an OP/HIS denominator.
- Existing lost/pipeline/olderOpen drills share the imported-lead eligibility predicate. No new headline/admission detail route was invented: matching OP headline drill transport is still absent and needs authorized server contract work. Existing unverified drills remain unavailable.
- Required before acceptance: current source-profile validation, feed completion metadata, authorized Redshift aggregate execution (including query planner/performance), exact Hitech March 2026 PBI reconciliation, per-unit expansion and complete drill/consumer acceptance.

## Executable evidence

`octa-data-cohort.test.ts` executes emitted SQL over synthetic SQLite rows (casts/date syntax adapted), covering 45/46 days, same-day timestamps, future visits, doctor/specialty mismatch, emergency casing, cross-unit exclusion, unknown/nonunique mappings, physical/model column lineage, emergency department rename, numeric UHID and all 11 exclusions. Aggregate injection separates absent source from a valid zero, preserves raw volumes and advised base.

`octa-data-period-sql.test.ts` executes full emitted current/grouped SQL, compares all 16 history windows with independent single-window runs, and retains the eight-versus-68-call assertion. Existing authorization/routes/drill tests remain regression gates. SQLite and injected-source evidence do **not** establish Redshift execution or live PBI parity. No source records, credentials, mail, AWS changes, deployment or push used.

## All-unit enablement (2026-11-07)

Same rule set as Hitech: 11 exclusions, 45-day ER lookback, doctor mapping lineage. **No number here is verified: the Power BI check is outstanding, and only Hitech has PBIP evidence in this repo.**

The gate was never unmapped doctors. It was the label-variant check: `medical oncology` matched the variant pattern in every unit but Musheerabad, which has no such doctor, and Hitech, which is exempt. Doctor mapping is near complete: 80 of 88,407 September OP rows and 14 of 12,193 admission rows have no `care.doc` key.

Evidence, ClickUp, read as data:

- `Specialty Mapping.xlsx` on [Department Master Table Mapping](https://app.clickup.com/t/86bc0v3zp): 307 rows, unit and department to mapping name, all 11 units, no patient data. Ritesh Mittal attached it with "this is done".
- `specialty_mapping_ritesh_final (1).xlsx` on [Common Department Mapping Sheet](https://app.clickup.com/t/86bc6v11v): the five Hyderabad units only, same byte size as the file attached before Ritesh's review. It is the one titled approved. Neither sheet contradicts what is used here, but which one is authoritative is unconfirmed.

Decisions from them:

- **Retained, `RETAINED_LABELS`:** Medical Oncology and Haemato Oncology. Neither sheet maps them to an excluded name, the five-unit sheet keeps Medical Oncology as its own line, and PBI's list leaves both in at Hitech. That sheet also says Medical Oncology conversion reflects daycare chemo, so this inflates comparison: an owner question, and it would change Hitech too.
- **Excluded alias, `EXCLUDED_LABEL_ALIASES`:** `diabetology`, per the sheet's BBSR2 DIABETOLOGY to Endocrinology. Bhubaneswar only. 246 September OP rows.
- **Retained since 2026-11-09:** `haematology`. One Bhubaneswar doctor with one lead, on neither sheet. Left as a variant it blocked every Bhubaneswar conversion figure and, through the all-units pooling rule, the all-units Advised % and Advised to IP % cards. Kept in beside Haemato Oncology; an owner decision to treat it as the excluded Oncology/Haematology is a one-line change in `RETAINED_LABELS`.

Structure differences that do not block, and are noted on the metric (`headlineCaveats`):

- **Captured feed start:** the feeds begin at different dates, so a window within 45 days of the start has a partial ER lookback, which undercounts. This covers all of September for Indore, Raipur, both Vizag units and Bhubaneswar.
- **Nampally:** 514 of 518 September ER admissions are booked under Emergency And Acute Care, which is excluded. The ER branch therefore adds almost nothing, unlike Hitech: 9 of 518 matched in September, 0 of 280 in March. The five-unit sheet separately warns Nampally's extract filters differently.
- **Malakpet:** `octa_dep` has older labels, such as `gynaecology`, while captured rows carry `obstetrics and gynaecology`, so 787 of 3,803 September leads have no department mapping. They fail the ER match like any blank. At most 8 September admissions are affected. Not guessed: `care.doc` needs its owner.

A window with no OP, admission and captured rows now says so (`FEED_ABSENT_BLOCKER`) rather than a mapping reason or a zero. In March 2026 only Hitech and Nampally have rows. First OP dates: Banjara and COPC 2026-05-21; Malakpet and Musheerabad 05-28; Vizag Health City 08-07; Indore 08-17; Vizag Ramnagar 08-18; Raipur 08-21; Bhubaneswar 08-29. Raw volume and revenue (C3, U3, D1, C8, U9) still read 0 in such a window, unchanged.

This supersedes the unit statuses in the 2026-11-02 table below. Its evidence statements remain true.

## Bounded eleven-unit reinspection (2026-11-02)

**No additional headline or CTI profiles enabled.** The authorized PBIP root contains
one semantic model, `Octa Care - Hitech v1.1.SemanticModel`, not eleven unit models.
All four relevant import predicates explicitly select Hitech. Physical columns in a
shared table and the verified unit identifier registry do not prove another unit's
Power Query transformations. No Nampally definitions were borrowed. Runtime now
checks the exact evidenced OP/captured/admission/doc tuple, not only the key.

This table concerns **G1/C1/U1/D2 OP base and X4**, not availability of raw volume,
advised-base conversion or existing pipeline/lost metrics. CTI is implemented for every
unit (see Payor below). Existing authorization/COPC rules are unchanged.

| Unit key         | Headline profile                                        | Exact evidence / remaining blocker                                                                             |
| ---------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| hitech           | Enabled, conditional on source counters and attribution | `opvisit.tmdl:230`, `opd_captured.tmdl:1105`, `admission.tmdl:259`, `doc.tmdl:130`; exact source tuple checked |
| banjara          | Unavailable                                             | No unit-specific PBIP imports/transformations in inspected root; authorized COPC rollup alone is not a profile |
| copc             | Unavailable                                             | No unit-specific PBIP imports/transformations; separate OP volume and conversion-into-Banjara retained         |
| nampally         | Unavailable                                             | No Nampally semantic model in inspected root; ER feed presence does not prove headline/payor mappings          |
| malakpet         | Unavailable                                             | No unit-specific PBIP imports/transformations                                                                  |
| musheerabad      | Unavailable                                             | No unit-specific PBIP imports/transformations                                                                  |
| vizag-ramnagar   | Unavailable                                             | No unit-specific PBIP imports/transformations; shared `doc=Vizag` is not proof of identical definitions        |
| vizag-healthcity | Unavailable                                             | No unit-specific PBIP imports/transformations; shared `doc=Vizag` is not proof of identical definitions        |
| bhubaneswar      | Unavailable                                             | No unit-specific PBIP imports/transformations                                                                  |
| raipur           | Unavailable                                             | No unit-specific PBIP imports/transformations; master feed separately absent by Nov 1 decision                 |
| indore           | Unavailable                                             | No unit-specific PBIP imports/transformations                                                                  |

### Payor evidence recovered, not guessed

**Superseded by owner decision (2026-11-06):** CTI = Corporate, Cash, TPA, Insurance; everything
else is Non-CTI, including International Cash and ESI/CGHS Cash. A lead with no payor counts as
Non-CTI and is shown as an unknown-payor count (`facts.unknownPayorLeads`, `meta.notes`).

Physical values mapped: `CASH PATIENT`, `Corporate Cash`, `Corporate Credit`, `TPA Credit`,
`INSURANCE` are CTI. Legs: visits `opvisit.comptype`; bills `master."company type"`; leads
`admission_payor`, then the visit's `comptype` on the same UHID and date; admissions
`companyname` through master's name-to-type pairs (2143 of 2145 Hitech and Nampally March 2026
admissions match). `estimate_payors` is not used: blank on 602 of 636 Hitech open leads. A patient
with two payors on one day counts in both groups for pharmacy/lab visit pairs (9109 vs 9044).
Lost, pipeline and olderOpen drills apply the leads leg through the same SQL as the metrics, so a
list reconciles with its card. The table below is the evidence as recovered earlier.

| Leg             | Physical metadata + PBIP lineage                                                                                                               | Why not yet a CTI filter                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| OP              | `care.opvisit.companyname`, `comptype`, character varying; `opvisit.tmdl:165–177` imports directly                                             | No recovered category/value crosswalk or CTI calculation                                    |
| HIS admissions  | `care.admission_report.companyname`, character varying; `admission.tmdl:239–243` imports directly                                              | Company name is not category; no company→Cash/TPA/Insurance mapping or validated join grain |
| Converted leads | `care.opd_captured_ultimate.admission_payor`, character varying; `opd_captured.tmdl:591–595` imports directly                                  | Category/value semantics and unconverted-lead population not established                    |
| Open pipeline   | Physical `estimate_payors` becomes model `Pipeline_payors` at `opd_captured.tmdl:1111`; null becomes `Not Marked` at 1112                      | Not interchangeable with admission payor; no recovered category mapping                     |
| Imaging         | Physical `mripayor`, `ctpayor`, `petpayor`, `usgpayor`, character varying, direct model columns                                                | Separate service fields, not an all-lead payor definition                                   |
| Billing         | Physical `care.master."company name"`, `"company type"`, `"payment type"`, character varying; direct imports (`master.tmdl:346–358` for types) | No evidence chooses company type versus payment type or establishes the category crosswalk  |

`Payor_Ref.tmdl:16–18` is a **one-column payor list**, uppercased, not a
Cash/TPA/Insurance classification table. `relationships.tmdl:83–84` links it to
ER Footfall, not OP/admission/captured/master. `ER Footfall.tmdl:236–245` joins the
list, selects matched names, deduplicates admissiondate/registrationno and appends
`ER Footfall NonCash`; `expressions.tmdl:141–148` selects unmatched names for that
query. This ER-specific matched/unmatched list must not be silently promoted to
F2 across all legs. `doc.tmdl:52–88` also contains **Random Payor using RANDBETWEEN**;
it is not source evidence and must never drive a clinical cohort.

The metadata snapshot is dated **2026-07-30**, not live schema acceptance. Reads
were confined to authorized PBIP definitions/formula metadata and care-schema
catalog columns; no patient exports, legacy job scripts, credentials or live SQL.
Missing evidence: exact per-unit PBIP queries/transforms (or approved equivalent),
physical category dictionaries and cross-leg join/grain/null rules, plus current
source-completion and aggregate reconciliation. No additional metric IDs complete.

### Reproducible source fingerprints

SHA-256 of inspected owner-local bytes; paths below are relative to the Hitech
semantic model `definition/`, except the explicitly named catalog. Only hashes and
column/definition findings are recorded here, not source records or embedded lists.

| Source                                                 | SHA-256                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `tables/doc.tmdl`                                      | `a08aa5715c050ea942be74df48f9fbb3754b91da17690c40b7720ebe8e7872fa` |
| `tables/opvisit.tmdl`                                  | `906a384edfba51683bfd864f5276e8708660987e01533a60d691adf770e43110` |
| `tables/admission.tmdl`                                | `9bcb5ecf00aa824e3d0d085fc837cbd7bb06bb6411e28833574e3bdafed3dbea` |
| `tables/opd_captured.tmdl`                             | `dab27b9d0303e291dc92246e12ee18dca567163a8e05badea99da8cb02601055` |
| `tables/master.tmdl`                                   | `695803068d64c14f420e240f3fef64b55f397a7ca755685201655c7a1a802ff3` |
| `tables/Payor_Ref.tmdl`                                | `742d38dbc0dee36e5b09a3a536d4518aaaaaddbe702f59c0a97005e80fcdebde` |
| `tables/ER Footfall.tmdl`                              | `66d0be0096edde12ae6ce01b1fabac5895355c1c64390818cdb8485d8ae771a3` |
| `relationships.tmdl`                                   | `f8dcd551c0825b7f8e961a963abcc2d286c68365e79c743715aa80a46259bde8` |
| `expressions.tmdl`                                     | `7f220eb23cc042a04f98336fb8cb14f8715531016160c69b84f996f5dd951284` |
| `D:/Arete/AWS python_jobs/audit/redshift_catalog.json` | `209ef1d1622da53a08a1a0bfd9d29fc5358151786080c917c93d79cf21487061` |

Regression acceptance: existing executable Hitech SQL boundary fixture remains
mandatory; added exact-tuple rejection and all-eleven-unit availability checks.
The drill's payor filter is tested against the cards across all eleven units for lost/pipeline/olderOpen.
Grouped reads take five statements for all units and windows. These are synthetic/offline proofs, not new-unit or numerical acceptance.

Verification on this isolated candidate: **44 tests / 6 files passed**, including
executed Hitech SQLite boundaries and grouped-period equivalence/query-bound tests;
API TypeScript `--noEmit`, scoped ESLint and `git diff --check` passed. No live-source
or hosted verification was attempted.
