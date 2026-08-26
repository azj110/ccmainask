-- Conformed serving objects. Design artifact only.

create table if not exists aster_cc.dim_group (
    group_key varchar(64) not null,
    group_name varchar(256) not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (group_key)
);

create table if not exists aster_cc.dim_cluster (
    cluster_key varchar(64) not null,
    group_key varchar(64) not null,
    cluster_name varchar(256) not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (cluster_key)
);

create table if not exists aster_cc.dim_unit (
    unit_key varchar(64) not null,
    unit_source_name varchar(256) not null,
    unit_display_name varchar(256) not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (unit_key)
);

create table if not exists aster_cc.bridge_cluster_unit_membership (
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256)
);

create table if not exists aster_cc.dim_doctor (
    doctor_key varchar(64) not null,
    doctor_source_name varchar(256) not null,
    doctor_display_name varchar(256) not null,
    department_source_name varchar(256),
    service_line_source_name varchar(256),
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (doctor_key)
);

create table if not exists aster_cc.bridge_unit_service_capability (
    unit_key varchar(64) not null,
    service_code varchar(64) not null,
    service_display_name varchar(256) not null,
    is_capable boolean not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256)
);

create table if not exists aster_cc.dim_opp_classification (
    classification_key varchar(64) not null,
    source_entity varchar(64) not null,
    source_field_name varchar(128) not null,
    source_value varchar(256) not null,
    is_opp boolean not null,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (classification_key)
);

create table if not exists aster_cc.dim_cti_value_profile (
    profile_key varchar(64) not null,
    source_entity varchar(64) not null,
    source_field_name varchar(128) not null,
    source_value varchar(256) not null,
    normalized_bucket varchar(32) not null,
    is_approved boolean not null default false,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256) not null
);

create table if not exists aster_cc.dim_lost_reason_normalization (
    lost_reason_key varchar(64) not null,
    raw_lost_reason varchar(1024) not null,
    normalized_lost_reason varchar(256) not null,
    is_bad_lost_entry boolean,
    preserve_raw_reason boolean not null default true,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (lost_reason_key)
);

create table if not exists aster_cc.fact_op_consult_day_scope (
    event_date date not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    doctor_key varchar(64) not null,
    service_line_key varchar(64) not null,
    cti_bucket varchar(32) not null,
    op_billed_count bigint not null,
    op_captured_count bigint,
    source_entity varchar(64) not null,
    source_evidence_id varchar(64) not null,
    freshness_status varchar(32) not null,
    unresolved_marker varchar(256)
);

create table if not exists aster_cc.fact_admission_day_scope (
    event_date date not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    doctor_key varchar(64) not null,
    service_line_key varchar(64) not null,
    cti_bucket varchar(32) not null,
    admission_count bigint not null,
    admission_advised_count bigint,
    admission_converted_count bigint,
    admission_lost_count bigint,
    admission_from_source_value varchar(256),
    source_entity varchar(64) not null,
    source_evidence_id varchar(64) not null,
    freshness_status varchar(32) not null,
    unresolved_marker varchar(256)
);

create table if not exists aster_cc.fact_pet_day_scope (
    event_date date not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    doctor_key varchar(64) not null,
    service_line_key varchar(64) not null,
    cti_bucket varchar(32) not null,
    service_code varchar(64) not null,
    is_capability_configured boolean not null,
    is_unit_service_capable boolean,
    pet_advised_count bigint,
    pet_converted_count bigint,
    source_entity varchar(64) not null,
    source_evidence_id varchar(64) not null,
    freshness_status varchar(32) not null,
    unresolved_marker varchar(256)
);

create table if not exists aster_cc.metric_targets (
    metric_id varchar(32) not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    doctor_key varchar(64) not null,
    service_line_key varchar(64) not null,
    period_start_date date not null,
    period_end_date date not null,
    target_value decimal(18, 6),
    is_configured boolean not null default false,
    not_configured_reason varchar(256),
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (
        metric_id,
        group_key,
        cluster_key,
        unit_key,
        doctor_key,
        service_line_key,
        period_start_date,
        period_end_date
    )
);
