-- Governed aggregate metric views and restricted patient trace.
-- Ordinary API views do not expose UHID, registration number, name, phone, or row-level notes.

create or replace view aster_cc.v_api_op_footfall_hitech_day as
select
    'D1'::varchar(32) as metric_id,
    f.event_date,
    f.group_key,
    f.cluster_key,
    f.unit_key,
    f.doctor_key,
    f.service_line_key,
    f.cti_bucket,
    sum(f.op_billed_count) as numerator,
    null::bigint as denominator,
    sum(f.op_billed_count) as metric_value,
    min(f.freshness_status) as freshness_status,
    'E007 OPD billed count measure'::varchar(256) as evidence_formula,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from aster_cc.fact_op_consult_day_scope f
where f.unit_key = 'HITECH'
group by
    f.event_date,
    f.group_key,
    f.cluster_key,
    f.unit_key,
    f.doctor_key,
    f.service_line_key,
    f.cti_bucket
with no schema binding;

create or replace view aster_cc.v_api_pet_visibility_hitech_day as
select
    case
        when f.doctor_key <> 'ALL' then 'D9'
        when f.unit_key <> 'ALL' then 'U15'
        else 'G3'
    end::varchar(32) as metric_id,
    f.event_date,
    f.group_key,
    f.cluster_key,
    f.unit_key,
    f.doctor_key,
    f.service_line_key,
    f.cti_bucket,
    sum(case when f.is_unit_service_capable then coalesce(f.pet_converted_count, 0) else 0 end) as numerator,
    sum(case when f.is_unit_service_capable then coalesce(f.pet_advised_count, 0) else 0 end) as denominator,
    sum(case when f.is_unit_service_capable then coalesce(f.pet_converted_count, 0) else 0 end)::decimal(18, 6)
        / nullif(sum(case when f.is_unit_service_capable then coalesce(f.pet_advised_count, 0) else 0 end), 0)
        as metric_value,
    case
        when bool_or(f.is_capability_configured) = false then 'TARGET_NOT_CONFIGURED'
        when bool_or(coalesce(f.is_unit_service_capable, false)) = false then 'NOT_ELIGIBLE'
        else min(f.freshness_status)
    end::varchar(32) as freshness_status,
    'PET visibility requires active unit-service capability; targets remain nullable when not configured'::varchar(256)
        as evidence_formula,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from aster_cc.fact_pet_day_scope f
where f.unit_key = 'HITECH'
  and f.service_code = 'PET'
group by
    f.event_date,
    f.group_key,
    f.cluster_key,
    f.unit_key,
    f.doctor_key,
    f.service_line_key,
    f.cti_bucket
with no schema binding;

create or replace view aster_cc.v_restricted_patient_event_trace as
select
    patient_nk_sha256,
    event_date,
    unit_source_name,
    doctor_source_name,
    department_source_name,
    source_entity,
    'PATIENT_DETAIL_RESTRICTED'::varchar(32) as privacy_class
from aster_cc.stg_ref_opd_captured_ultimate
union all
select
    patient_nk_sha256,
    event_date,
    unit_source_name,
    doctor_source_name,
    department_source_name,
    source_entity,
    'PATIENT_DETAIL_RESTRICTED'::varchar(32) as privacy_class
from aster_cc.stg_ref_admission_report
with no schema binding;
