-- Data quality assertion catalog. These are reviewable SQL contracts, not executed here.

-- ASSERTION: DQ_UNIQUE_DIM_UNIT_EFFECTIVE_RANGE
select unit_key, effective_start_date, count(*) as duplicate_count
from aster_cc.dim_unit
group by unit_key, effective_start_date
having count(*) > 1;

-- ASSERTION: DQ_UNIQUE_DOCTOR_EFFECTIVE_RANGE
select doctor_key, effective_start_date, count(*) as duplicate_count
from aster_cc.dim_doctor
group by doctor_key, effective_start_date
having count(*) > 1;

-- ASSERTION: DQ_CLUSTER_UNIT_REFERENTIAL_INTEGRITY
select m.cluster_key, m.unit_key
from aster_cc.bridge_cluster_unit_membership m
left join aster_cc.dim_cluster c on c.cluster_key = m.cluster_key
left join aster_cc.dim_unit u on u.unit_key = m.unit_key
where c.cluster_key is null or u.unit_key is null;

-- ASSERTION: DQ_FACT_OP_SCOPE_REFERENTIAL_INTEGRITY
select f.event_date, f.group_key, f.cluster_key, f.unit_key, f.doctor_key
from aster_cc.fact_op_consult_day_scope f
left join aster_cc.dim_group g on g.group_key = f.group_key
left join aster_cc.dim_cluster c on c.cluster_key = f.cluster_key
left join aster_cc.dim_unit u on u.unit_key = f.unit_key
left join aster_cc.dim_doctor d on d.doctor_key = f.doctor_key
where g.group_key is null or c.cluster_key is null or u.unit_key is null or d.doctor_key is null;

-- ASSERTION: DQ_EFFECTIVE_DATES_UNIT_SERVICE_CAPABILITY
select unit_key, service_code, effective_start_date, effective_end_date
from aster_cc.bridge_unit_service_capability
where effective_end_date is not null
  and effective_end_date < effective_start_date;

-- ASSERTION: DQ_EFFECTIVE_DATES_TARGETS
select metric_id, period_start_date, period_end_date
from aster_cc.metric_targets
where period_end_date < period_start_date;

-- ASSERTION: DQ_NULLABLE_TARGET_SEMANTICS
select metric_id, group_key, cluster_key, unit_key, doctor_key, service_line_key
from aster_cc.metric_targets
where is_configured = false
  and target_value is not null;

-- ASSERTION: DQ_NONNEGATIVE_OP_COUNTS
select event_date, unit_key, doctor_key, op_billed_count, op_captured_count
from aster_cc.fact_op_consult_day_scope
where op_billed_count < 0
   or coalesce(op_captured_count, 0) < 0;

-- ASSERTION: DQ_NONNEGATIVE_ADMISSION_COUNTS
select event_date, unit_key, doctor_key, admission_count
from aster_cc.fact_admission_day_scope
where admission_count < 0;

-- ASSERTION: DQ_NONNEGATIVE_PET_COUNTS
select event_date, unit_key, doctor_key, pet_advised_count, pet_converted_count
from aster_cc.fact_pet_day_scope
where coalesce(pet_advised_count, 0) < 0
   or coalesce(pet_converted_count, 0) < 0;

-- ASSERTION: DQ_PET_CONVERTED_WITHIN_ADVISED
select event_date, unit_key, doctor_key, pet_converted_count, pet_advised_count
from aster_cc.fact_pet_day_scope
where coalesce(pet_converted_count, 0) > coalesce(pet_advised_count, 0);

-- ASSERTION: DQ_PET_CAPABILITY_ELIGIBILITY
select event_date, unit_key, doctor_key, service_code
from aster_cc.fact_pet_day_scope
where service_code = 'PET'
  and is_capability_configured = true
  and is_unit_service_capable = false
  and (coalesce(pet_advised_count, 0) <> 0 or coalesce(pet_converted_count, 0) <> 0);

-- ASSERTION: DQ_FRESHNESS_STATUS_ENUM
select source_entity, freshness_status
from (
    select source_entity, freshness_status from aster_cc.fact_op_consult_day_scope
    union all
    select source_entity, freshness_status from aster_cc.fact_admission_day_scope
    union all
    select source_entity, freshness_status from aster_cc.fact_pet_day_scope
) statuses
where freshness_status not in ('CURRENT', 'LATE', 'STALE', 'SOURCE_BLOCKED', 'TARGET_NOT_CONFIGURED', 'NOT_ELIGIBLE');

-- ASSERTION: DQ_LOST_REASON_RAW_PRESERVED
select lost_reason_key, raw_lost_reason
from aster_cc.dim_lost_reason_normalization
where preserve_raw_reason = false
   or raw_lost_reason is null
   or trim(raw_lost_reason) = '';

-- ASSERTION: DQ_SOURCE_TO_SERVING_OP_RECONCILIATION_TOLERANCE
select s.event_date, abs(s.source_count - f.serving_count) as variance_count
from (
    select event_date, count(*) as source_count
    from aster_cc.stg_ref_opvisit
    group by event_date
) s
join (
    select event_date, sum(op_billed_count) as serving_count
    from aster_cc.fact_op_consult_day_scope
    group by event_date
) f on f.event_date = s.event_date
where abs(s.source_count - f.serving_count) > 0;
