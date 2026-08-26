# Layer 1 Governed Redshift Semantic Foundation

Status: design artifact only. No database connection was opened, no AWS write was made, and none of the SQL in `infra/redshift` has been deployed.

## Evidence Boundaries

The foundation cites approved evidence IDs in `docs/data/semantic_lineage_matrix.json`, with paths and hashes resolved through `docs/product_truth/source_evidence_manifest.csv`. Source exports, PBIX, DOCX, XLSX, credentials, and patient rows are not copied into Git.

The Redshift catalog file at `D:/Arete/AWS python_jobs/audit/redshift_catalog.json` was not readable from this isolated worktree. Catalog-derived column completeness and exact source columns are therefore blocked where not available from readable formula evidence.

## Serving Model

The serving schema is `aster_cc`. Migration order is:

1. `001_restricted_staging_references.sql`
2. `002_conformed_dimensions_facts.sql`
3. `003_governed_metric_api_views.sql`
4. `004_audit_config_objects.sql`
5. `005_least_privilege_grants.sql`

Restricted staging views reference only supported source entities: `opd_captured_ultimate`, `opvisit`, `admission_report`, `octa_care`, `master`, and `erfootfall_new`. Staging keeps hashed patient linkage for reconciliation, while ordinary API views are aggregate-only.

Conformed scope follows Group -> Cluster -> Unit -> Doctor, with service line and CTI bucket carried on fact rows. Unit-service capabilities are effective-dated so PET visibility can be hidden, marked not eligible, or reported only where configured. CTI uses the approved domain labels Corporate, Cash, TPA, and Insurance, but source value mappings remain profiled and approval-gated in `dim_cti_value_profile`.

Targets are nullable. A target row with `is_configured = false` must keep `target_value` null and explain the not-configured reason.

Lost reasons are normalized through `dim_lost_reason_normalization`; the raw reason is preserved and bad-entry handling is governed data, not hardcoded in API views.

Role/action routing is represented as `role_action_routing_config` with scope keys and effective dates. No user or identity-provider binding is invented.

## Minimal Tracer Contracts

The only governed metric view contracts drafted for this layer are:

- OP footfall: `D1` via `aster_cc.v_api_op_footfall_hitech_day`, grounded in `COUNT(opvisit[registrationno])`.
- PET visibility and eligibility behavior: `G3`, `U15`, and `D9` via `aster_cc.v_api_pet_visibility_hitech_day`, gated by effective-dated PET capability.

`X4` is blocked because serving it requires executable predicates for both `admission_from <> EMERGENCY` and `admission_from_opd <> EMERGENCY` plus blank ER number, and the exact `admission_from_opd` source identifier is not proven by the readable evidence. `G1` is blocked until the full OP-to-IP include/exclude policy is approved; no alias view or grant is served.

All other metric IDs remain traceable TBD or BLOCKED in the lineage matrix. Radiation Oncology remains blocked; no department, specialty, service, or code mapping was guessed.

## Data Quality Assertions

`infra/redshift/assertions/layer1_data_quality_assertions.sql` includes deterministic assertion queries for uniqueness, referential integrity, capability eligibility, nonnegative numerators/denominators, numerator-within-denominator only where mathematically required, freshness status, source-to-serving reconciliation tolerances, effective dates, nullable target semantics, and lost-reason raw preservation.
