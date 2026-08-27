-- M4 Hitech unit operational summary aggregate view. Design artifact only.
-- Hitech source truth is unit_key = 'HITECH' and the restricted OP source filter HITECH CITY.

create or replace view aster_cc.v_api_operational_summary_hitech_unit_day as
with op_day as (
    select
        f.event_date,
        f.group_key as org_key,
        f.cluster_key,
        f.unit_key,
        sum(f.op_billed_count) as op_billed_count,
        max(
            case f.freshness_status
                when 'CURRENT' then 0
                when 'PARTIAL' then 10
                when 'LATE' then 20
                when 'STALE' then 30
                when 'SOURCE_BLOCKED' then 40
                else 99
            end
        ) as freshness_rank
    from aster_cc.fact_op_consult_day_scope f
    where f.unit_key = 'HITECH'
    group by
        f.event_date,
        f.group_key,
        f.cluster_key,
        f.unit_key
),
admission_day as (
    select
        f.event_date,
        f.group_key as org_key,
        f.cluster_key,
        f.unit_key,
        sum(f.admission_count) as admission_count,
        max(
            case f.freshness_status
                when 'CURRENT' then 0
                when 'PARTIAL' then 10
                when 'LATE' then 20
                when 'STALE' then 30
                when 'SOURCE_BLOCKED' then 40
                else 99
            end
        ) as freshness_rank
    from aster_cc.fact_admission_day_scope f
    where f.unit_key = 'HITECH'
    group by
        f.event_date,
        f.group_key,
        f.cluster_key,
        f.unit_key
),
op_admission_day as (
    select
        coalesce(o.event_date, a.event_date) as event_date,
        coalesce(o.org_key, a.org_key) as org_key,
        coalesce(o.cluster_key, a.cluster_key) as cluster_key,
        coalesce(o.unit_key, a.unit_key) as unit_key,
        coalesce(o.op_billed_count, 0) as op_billed_count,
        coalesce(a.admission_count, 0) as admission_count,
        case greatest(
            coalesce(o.freshness_rank, 0),
            coalesce(a.freshness_rank, 0)
        )
            when 0 then 'CURRENT'
            when 10 then 'PARTIAL'
            when 20 then 'LATE'
            when 30 then 'STALE'
            when 40 then 'SOURCE_BLOCKED'
            when 99 then 'SOURCE_BLOCKED'
            else 'SOURCE_BLOCKED'
        end::varchar(32) as freshness_status
    from op_day o
    full outer join admission_day a
        on a.event_date = o.event_date
       and a.org_key = o.org_key
       and a.cluster_key = o.cluster_key
       and a.unit_key = o.unit_key
),
pet_fact_day as (
    select
        f.event_date,
        f.group_key as org_key,
        f.cluster_key,
        f.unit_key,
        sum(coalesce(f.pet_converted_count, 0)) as pet_converted_count,
        sum(coalesce(f.pet_advised_count, 0)) as pet_advised_count,
        max(
            case f.freshness_status
                when 'CURRENT' then 0
                when 'PARTIAL' then 10
                when 'LATE' then 20
                when 'STALE' then 30
                when 'SOURCE_BLOCKED' then 40
                else 99
            end
        ) as freshness_rank
    from aster_cc.fact_pet_day_scope f
    where f.unit_key = 'HITECH'
      and f.service_code = 'PET'
    group by
        f.event_date,
        f.group_key,
        f.cluster_key,
        f.unit_key
),
pet_capability_resolution as (
    select
        p.event_date,
        p.org_key,
        p.cluster_key,
        p.unit_key,
        count(c.unit_key) as match_count,
        max(case when c.is_capable then 1 else 0 end) as max_is_capable,
        min(case when c.is_capable then 1 else 0 end) as min_is_capable
    from pet_fact_day p
    left join aster_cc.bridge_unit_service_capability c
        on c.unit_key = p.unit_key
       and c.service_code = 'PET'
       and p.event_date >= c.effective_start_date
       and (c.effective_end_date is null or p.event_date <= c.effective_end_date)
    group by
        p.event_date,
        p.org_key,
        p.cluster_key,
        p.unit_key
),
pet_day as (
    select
        p.event_date,
        p.org_key,
        p.cluster_key,
        p.unit_key,
        case
            when r.match_count = 1 and r.max_is_capable = 1 and r.min_is_capable = 1
                then p.pet_converted_count
            else null
        end as pet_converted_count,
        case
            when r.match_count = 1 and r.max_is_capable = 1 and r.min_is_capable = 1
                then p.pet_advised_count
            else null
        end as pet_advised_count,
        case
            when r.match_count = 1 and r.max_is_capable = 1 and r.min_is_capable = 1 then 'enabled'
            when r.match_count = 1 and r.max_is_capable = 0 and r.min_is_capable = 0 then 'not_eligible'
            else 'not_configured'
        end::varchar(32) as pet_capability,
        case
            when r.max_is_capable <> r.min_is_capable then 'SOURCE_BLOCKED'
            when r.match_count <> 1 then 'SOURCE_BLOCKED'
            when r.max_is_capable = 0 then 'NOT_ELIGIBLE'
            else case p.freshness_rank
                when 0 then 'CURRENT'
                when 10 then 'PARTIAL'
                when 20 then 'LATE'
                when 30 then 'STALE'
                when 40 then 'SOURCE_BLOCKED'
                when 99 then 'SOURCE_BLOCKED'
                else 'SOURCE_BLOCKED'
            end
        end::varchar(32) as freshness_status,
        case
            when r.max_is_capable <> r.min_is_capable then 'PET_CAPABILITY_CONFLICT'
            when r.match_count <> 1 then 'PET_CAPABILITY_UNRESOLVED'
            when r.max_is_capable = 0 then 'NOT_ELIGIBLE'
            else null
        end::varchar(256) as quality_reason
    from pet_fact_day p
    join pet_capability_resolution r
        on r.event_date = p.event_date
       and r.org_key = p.org_key
       and r.cluster_key = p.cluster_key
       and r.unit_key = p.unit_key
)
select
    'U1'::varchar(32) as metric_id,
    'm4-hitech-operational-summary-v1'::varchar(64) as metric_version,
    d.event_date,
    d.org_key,
    d.cluster_key,
    d.unit_key,
    d.admission_count::decimal(18, 6) as numerator,
    d.op_billed_count::decimal(18, 6) as denominator,
    d.admission_count::decimal(18, 6) / nullif(d.op_billed_count, 0) as metric_value,
    d.freshness_status,
    'not_configured'::varchar(32) as pet_capability,
    null::varchar(256) as quality_reason,
    d.event_date::varchar(32) as watermark,
    'HITECH CITY'::varchar(256) as source_filter,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from op_admission_day d
where d.unit_key = 'HITECH'
union all
select
    'U2'::varchar(32) as metric_id,
    'm4-hitech-operational-summary-v1'::varchar(64) as metric_version,
    d.event_date,
    d.org_key,
    d.cluster_key,
    d.unit_key,
    d.admission_count::decimal(18, 6) as numerator,
    null::decimal(18, 6) as denominator,
    d.admission_count::decimal(18, 6) as metric_value,
    d.freshness_status,
    'not_configured'::varchar(32) as pet_capability,
    null::varchar(256) as quality_reason,
    d.event_date::varchar(32) as watermark,
    'HITECH CITY'::varchar(256) as source_filter,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from op_admission_day d
where d.unit_key = 'HITECH'
union all
select
    'U3'::varchar(32) as metric_id,
    'm4-hitech-operational-summary-v1'::varchar(64) as metric_version,
    d.event_date,
    d.org_key,
    d.cluster_key,
    d.unit_key,
    d.op_billed_count::decimal(18, 6) as numerator,
    null::decimal(18, 6) as denominator,
    d.op_billed_count::decimal(18, 6) as metric_value,
    d.freshness_status,
    'not_configured'::varchar(32) as pet_capability,
    null::varchar(256) as quality_reason,
    d.event_date::varchar(32) as watermark,
    'HITECH CITY'::varchar(256) as source_filter,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from op_admission_day d
where d.unit_key = 'HITECH'
union all
select
    'U15'::varchar(32) as metric_id,
    'm4-hitech-operational-summary-v1'::varchar(64) as metric_version,
    p.event_date,
    p.org_key,
    p.cluster_key,
    p.unit_key,
    p.pet_converted_count::decimal(18, 6) as numerator,
    p.pet_advised_count::decimal(18, 6) as denominator,
    p.pet_converted_count::decimal(18, 6) / nullif(p.pet_advised_count, 0) as metric_value,
    p.freshness_status,
    p.pet_capability,
    p.quality_reason,
    p.event_date::varchar(32) as watermark,
    'HITECH CITY'::varchar(256) as source_filter,
    'AGGREGATE_ONLY'::varchar(32) as privacy_class
from pet_day p
where p.unit_key = 'HITECH'
with no schema binding;
