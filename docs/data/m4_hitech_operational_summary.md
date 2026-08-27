# M4 Hitech Operational Summary

Status: design artifact only. Live Redshift execution is unavailable in this isolated worktree; migration `006_m4_hitech_operational_summary.sql` has not been deployed here.

The m4 serving slice is `aster_cc.v_api_operational_summary_hitech_unit_day`. It is aggregate-only and emits exactly `U1`, `U2`, `U3`, and `U15` for `unit_key = 'HITECH'`. The source-filter attestation remains `HITECH CITY`.

Formula behavior:

- `U1 = sum(admission_count) / nullif(sum(op_billed_count), 0)`.
- `U2 = sum(admission_count)`.
- `U3 = sum(op_billed_count)`. Existing `D1` is not relabeled as `U3`.
- `U15 = sum(PET converted) / nullif(sum(PET advised), 0)`, gated by effective PET unit-service capability.

Unsupported mappings fail closed. Non-empty `payorIds`, non-empty `payorGroupIds`, and `caseMix` values other than `All` are rejected before data access because the current facts do not support those filters without widening.

`OperationalSummaryResponse` does not carry targets. Not-configured target semantics are preserved by omission; no placeholder target is created in the API response.
