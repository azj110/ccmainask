-- Governance, routing, audit, and assertion contracts. Design artifact only.

create table if not exists aster_cc.metric_view_contract_registry (
    metric_id varchar(32) not null,
    metric_name varchar(256) not null,
    view_name varchar(256) not null,
    contract_status varchar(32) not null,
    grain varchar(128) not null,
    numerator_contract varchar(1024) not null,
    denominator_contract varchar(1024),
    group_scope_required boolean not null,
    cluster_scope_required boolean not null,
    unit_scope_required boolean not null,
    doctor_scope_required boolean not null,
    target_nullable_when_not_configured boolean not null,
    patient_detail_allowed boolean not null default false,
    source_evidence_ids varchar(512) not null,
    unresolved_marker varchar(256),
    primary key (metric_id, view_name)
);

create table if not exists aster_cc.role_action_routing_config (
    action_code varchar(64) not null,
    role_code varchar(64) not null,
    group_key varchar(64) not null,
    cluster_key varchar(64) not null,
    unit_key varchar(64) not null,
    doctor_key varchar(64) not null,
    route_to_identifier varchar(256),
    is_enabled boolean not null default false,
    effective_start_date date not null,
    effective_end_date date,
    source_evidence_id varchar(64) not null,
    unresolved_marker varchar(256),
    primary key (
        action_code,
        role_code,
        group_key,
        cluster_key,
        unit_key,
        doctor_key,
        effective_start_date
    )
);

create table if not exists aster_cc.semantic_release_registry (
    release_id varchar(64) not null,
    artifact_name varchar(256) not null,
    artifact_sha256 varchar(64),
    approved_by varchar(256),
    approved_at_utc timestamp,
    deployed_at_utc timestamp,
    deployment_status varchar(32) not null,
    no_database_write_attested boolean not null default true,
    source_evidence_ids varchar(512) not null,
    unresolved_marker varchar(256),
    primary key (release_id, artifact_name)
);

create table if not exists aster_cc.semantic_event_audit (
    audit_event_id varchar(128) not null,
    event_at_utc timestamp not null,
    actor_role_code varchar(64) not null,
    action_code varchar(64) not null,
    metric_id varchar(32),
    group_key varchar(64),
    cluster_key varchar(64),
    unit_key varchar(64),
    doctor_key varchar(64),
    action_status varchar(32) not null,
    detail_redacted varchar(1024),
    primary key (audit_event_id)
);

create table if not exists aster_cc.unresolved_decision_registry (
    decision_id varchar(64) not null,
    affected_metric_ids varchar(512) not null,
    blocked_scope varchar(256) not null,
    blocked_reason varchar(1024) not null,
    evidence_ids varchar(512) not null,
    required_owner varchar(256) not null,
    resolution_status varchar(32) not null,
    primary key (decision_id)
);

create table if not exists aster_cc.dq_assertion_registry (
    assertion_id varchar(128) not null,
    assertion_group varchar(64) not null,
    object_name varchar(256) not null,
    assertion_sql varchar(65535) not null,
    severity varchar(32) not null,
    applies_to_metric_ids varchar(512) not null,
    source_evidence_ids varchar(512) not null,
    unresolved_marker varchar(256),
    primary key (assertion_id)
);
