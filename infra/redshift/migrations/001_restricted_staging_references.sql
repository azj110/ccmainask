-- Layer 1 governed semantic foundation for Aster Hospitals Command Center.
-- Design artifact only. Do not run without replacing blocked identifiers through change control.
-- Evidence: SLM TMDL imports reference Redshift schema care and entities opvisit,
-- admission_report, master, octa_care, and opd_captured_ultimate.

create schema if not exists aster_cc;

create or replace view aster_cc.stg_ref_opvisit as
select
    cast(registrationno as varchar(128)) as source_visit_id,
    sha2(coalesce(cast(registrationno as varchar), ''), 256) as patient_nk_sha256,
    cast(date as date) as event_date,
    cast(unitname as varchar(256)) as unit_source_name,
    cast(doctorname as varchar(256)) as doctor_source_name,
    cast(casetypdesc as varchar(256)) as service_line_source_name,
    cast(null as varchar(256)) as department_source_name,
    cast(null as varchar(256)) as payor_source_value,
    cast('opvisit' as varchar(64)) as source_entity
from care.opvisit
where unitname = 'HITECH CITY'
with no schema binding;

create or replace view aster_cc.stg_ref_opd_captured_ultimate as
select
    cast(uhid as varchar(128)) as source_lead_id,
    sha2(coalesce(cast(uhid as varchar), ''), 256) as patient_nk_sha256,
    cast(cons_date as date) as event_date,
    cast(location as varchar(256)) as unit_source_name,
    cast(doctor as varchar(256)) as doctor_source_name,
    cast(department as varchar(256)) as department_source_name,
    cast(assigned as varchar(256)) as routed_owner_source_value,
    cast(admission as integer) as admission_advised_count,
    cast("admission converted" as integer) as admission_converted_count,
    cast("admission lost" as integer) as admission_lost_count,
    cast(petct as integer) as pet_advised_count,
    cast("petct converted" as integer) as pet_converted_count,
    cast(lead_lost_reason as varchar(1024)) as lead_lost_reason_raw,
    cast("IS Bad Lost entry" as varchar(16)) as is_bad_lost_entry_source_value,
    cast(payor_pipe as varchar(256)) as pipeline_payor_source_value,
    cast(prescription_payertype as varchar(256)) as prescription_payor_source_value,
    cast(admission_rev as decimal(18, 2)) as admission_revenue_source_value,
    cast('opd_captured_ultimate' as varchar(64)) as source_entity
from care.opd_captured_ultimate
where location = 'hitech'
  and "captured by" not in ('purnika', 'sachin')
  and rank_in_concat = 1
with no schema binding;

create or replace view aster_cc.stg_ref_admission_report as
select
    cast(registrationno as varchar(128)) as source_admission_id,
    sha2(coalesce(cast(registrationno as varchar), ''), 256) as patient_nk_sha256,
    cast(admissiondate as date) as event_date,
    cast(unit as varchar(256)) as unit_source_name,
    cast(facility as varchar(256)) as facility_source_name,
    cast(doctorname as varchar(256)) as doctor_source_name,
    cast(speciality as varchar(256)) as department_source_name,
    cast(admission_from as varchar(256)) as admission_from_source_value,
    cast(ernumber as varchar(128)) as er_number_source_value,
    cast(companyname as varchar(256)) as payor_source_value,
    cast('admission_report' as varchar(64)) as source_entity
from care.admission_report
where facility = 'CARE Hospital Hi-Tech City'
  and admission_from not in ('DIALYSIS', 'OPP')
with no schema binding;

create or replace view aster_cc.stg_ref_octa_care as
select
    cast(uhid as varchar(128)) as source_lead_id,
    sha2(coalesce(cast(uhid as varchar), ''), 256) as patient_nk_sha256,
    cast(date as date) as event_date,
    cast(location as varchar(256)) as unit_source_name,
    cast(doctor as varchar(256)) as doctor_source_name,
    cast(department as varchar(256)) as department_source_name,
    cast(admissiontype as varchar(256)) as admission_type_source_value,
    cast(petct as integer) as pet_advised_count,
    cast(lead_lost_reason as varchar(1024)) as lead_lost_reason_raw,
    cast(prescription_payertype as varchar(256)) as prescription_payor_source_value,
    cast(payor_pipe as varchar(256)) as pipeline_payor_source_value,
    cast(source as varchar(256)) as lead_source_value,
    cast('octa_care' as varchar(64)) as source_entity
from care.octa_care
where location = 'hitech'
with no schema binding;

create or replace view aster_cc.stg_ref_master as
select
    cast("invoice date" as date) as event_date,
    cast("facility name" as varchar(256)) as unit_source_name,
    cast("advising doctor" as varchar(256)) as doctor_source_name,
    cast("sub department name" as varchar(256)) as sub_department_source_name,
    cast(opip as varchar(32)) as opip_source_value,
    cast('master' as varchar(64)) as source_entity
from care.master
where "facility name" = 'CARE Hospital Hi-Tech City'
with no schema binding;

create or replace view aster_cc.stg_ref_erfootfall_new as
select
    cast(null as varchar(128)) as source_er_visit_id,
    cast(null as varchar(64)) as patient_nk_sha256,
    cast(null as date) as event_date,
    cast(null as varchar(256)) as unit_source_name,
    cast(null as varchar(64)) as source_entity,
    'BLOCKED_SOURCE_COLUMNS: redshift_catalog.json was inaccessible in this worktree'::varchar(256) as blocked_marker
from care.erfootfall_new
where 1 = 0
with no schema binding;
