-- Least-privilege grants. Design artifact only; role names are placeholders pending IAM approval.

grant usage on schema aster_cc to role aster_cc_read_aggregate;
grant select on
    aster_cc.v_api_op_footfall_hitech_day,
    aster_cc.v_api_pet_visibility_hitech_day,
    aster_cc.v_api_operational_summary_hitech_unit_day
to role aster_cc_read_aggregate;

grant usage on schema aster_cc to role aster_cc_read_patient_detail;
grant select on aster_cc.v_restricted_patient_event_trace to role aster_cc_read_patient_detail;

grant usage on schema aster_cc to role aster_cc_config_admin;
grant select on
    aster_cc.dim_group,
    aster_cc.dim_cluster,
    aster_cc.dim_unit,
    aster_cc.dim_doctor,
    aster_cc.bridge_cluster_unit_membership,
    aster_cc.bridge_unit_service_capability,
    aster_cc.dim_opp_classification,
    aster_cc.dim_cti_value_profile,
    aster_cc.dim_lost_reason_normalization,
    aster_cc.metric_targets,
    aster_cc.metric_view_contract_registry,
    aster_cc.role_action_routing_config,
    aster_cc.semantic_release_registry,
    aster_cc.semantic_event_audit,
    aster_cc.unresolved_decision_registry,
    aster_cc.dq_assertion_registry
to role aster_cc_config_admin;

-- BLOCKED_GRANT_BINDING: map Redshift roles to approved identity provider groups before deployment.
