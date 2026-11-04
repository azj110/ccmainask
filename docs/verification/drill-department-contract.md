# Raw department drill/export contract

Base: `e876edeb9b3f228ca1f4b04e5b1abb5c3fcc5a40`. No live source, patient data, AWS, deployment or new dependency.

## Implemented contract

- `GET /api/octa/drill/{pipeline|olderOpen|lost}` accepts optional `department` query string; `POST /api/octa/actions/export` accepts the same optional JSON string. Existing `unit` (GET), `unitKey` (POST), doctor, ageSubset, date, payor and casemix contracts remain unchanged. A department selection requires exactly one authorized unit.
- Exact **raw** `care.opd_captured_ultimate.department`, not department_bi, specialty, normalized label or ID. Case, leading/trailing whitespace are significant. SQL binds the value, forces case-sensitive collation and compares byte length because Redshift ignores trailing blanks in ordinary string equality. Explicit VARCHAR(800) covers the 200-code-unit bound without implicit short casts.
- Omission means unconstrained department. `""` matches only empty; null source values never match a string (including literal `"null"`). JSON null, arrays, objects, control characters and values over 200 UTF-16 code units are rejected. No separate null selector is implemented. Unknown valid strings produce genuine empty results, never fallback to all departments.
- Same raw label within a unit selects all matching rows; duplicates are preserved, not falsely treated as distinct department identities. Cross-unit department selection is rejected. Do not offer alias/ID selectors without a proven unique mapping.
- Shared list/export SQL intersects department with unit, doctor and pipeline age. Only pipeline accepts ageSubset. Export retains one SELECT, 10001 sentinel, permissions/revocation, masking, audit, deadlines and CSV bounds. Audit records departmentScoped, not the raw value. CSV additionally rejects unexpected source department rows.

## SLM deliberately unavailable

`slm` and `assigned` input keys remain rejected by strict HTTP schemas and the shared loader allowlist. Do not infer a current-assignment selector from the existing `c.assigned AS slm` display field.

Evidence is incomplete/contradictory: `docs/product_truth/metric_spec.csv` U6 labels assigned as current SLM and names slm_op_map/slmop, but `docs/planning/business_decisions_addendum.md` (Recovered SLM contract) explicitly requires verification of assignment/mapping table join grain and Redshift availability. `apps/api/src/octa/data/README.md` U6 and `docs/product_truth/implementation_coverage.md` retain remapping/leaver acceptance gaps. Authoritative interaction specification v2 sections SLM remapping and D-46 require open pipeline to move to incoming SLM while closed history remains with outgoing SLM. Existing raw projection/count does not prove those temporal semantics, uniqueness or unit scoping. No SLM selector until that mapping is established.

Department evidence: existing drill projection selects raw c.department; captured aggregates use raw department while SOURCE_COHORT.md documents distinct physical/model department aliases. This contract intentionally exposes no implied canonical-specialty mapping.

## Future UI integration / callers

Only `apps/api/src/octa/data-routes.ts` calls loadDrill in production; only `apps/api/src/octa/platform/export.ts` calls loadExport. Both use shared readRows. UI `apps/web/public/octa/runtime.js`: scopedDrillSelection filter allowlist near 297, drill GET query construction near 328, export payload near 527. Add department there only when supplied, using `!== undefined` (not truthiness), preserving empty strings and original spelling. UI must select an explicit authorized unit and reject unproven SLM filters rather than silently dropping them. Payload/doctor aggregate endpoints do not accept department. No frontend files modified.

## Verification boundaries

Dedicated test executes emitted SELECT in synthetic SQLite with Redshift casts/calendar arithmetic and explicit collation adapted. This is not live Redshift execution, source completeness, numeric reconciliation or remapping acceptance. Real platform profile/audit functions run against injected storage; no fabricated provider response. Tests cover raw case/whitespace, duplicates, null/empty, unknown selection, injection binding, doctor/age intersections, list/CSV parity, pre-read permissions, post-read revocation, masking, source unavailable and overflow.

Legacy `pipeline-age-subsets.test.ts` still asserts department is unsupported. Its single obsolete rejection assertion must remove `{ department: "Dept" }`; retained SLM/predicate rejection assertions remain valid. That existing test is outside this lane's edit scope and deliberately not changed.

SQL syntax checked against AWS Redshift COLLATE documentation (`r_COLLATE.html`) and character-type documentation (`r_Character_types.html`); execution remains synthetic.
