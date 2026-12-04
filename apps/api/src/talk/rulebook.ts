import { UNITS } from "../octa/units.js";
import {
  CTI_PAYOR_TYPES,
  PIPELINE_CUTOVER,
  SCHEME_NAME_PATTERN,
} from "../octa/data/cohort.js";
import { DEFINITIONS } from "./definitions.js";
import {
  ANALYST_HEADER,
  ANALYST_RULES,
  ANALYST_TOPICS,
} from "./analyst-context.js";

/**
 * The connector's standing context: only Command Center's own rules and KPI definitions (owner decision
 * 3 Dec 2026), generated from ccmain's code so it never drifts from the dashboard. Split into topics so
 * Claude loads only what a question needs (get_context), which keeps each person's usage low.
 */
const unitLines = UNITS.map(
  (u) =>
    `- ${u.key}: ${u.label} (${u.cluster})${u.conversionInto ? `; conversion unit ${u.conversionInto}` : ""}${u.master ? "" : "; no billing feed"}`,
).join("\n");

const list = (...keys: string[]) =>
  keys.map((k) => `- ${k}: ${DEFINITIONS[k]}`).join("\n");

export const TOPICS: Record<string, string> = {
  start: `CARE Hospitals: Command Center connector. OPD, OP to IP, OCTA advice and leads, billing, for CARE units only.
How to work:
1. Every rule and definition is Command Center's (ccmain code and metric spec); never invent one. Load a topic only when the question needs it: units, payor, conversion, leads, kpis, services, data.
2. Before solving a question, recall(question): the team may already have an approved decision or a worked query.
3. Prefer the fixed tools (kpi_summary, op_to_ip, volume_trend, pipeline, doctor_impact, doctor_trend, specialty_compare, slm_performance) over SQL; use query_data for anything else. A 'still running' answer is collected with get_result.
4. Aggregate in SQL; ask for totals and trends before patient lists.
5. Always say unit, dates and base.
6. Data is D-1: tables are rebuilt each morning; refresh_log gives the dates they run to.
7. When the user states a rule, decision or finding worth keeping: remember(scope me) for them; remember(scope team) proposes it to the team, and it is shared only after an admin approves it.
8. Use the 'About you' part below to tailor answers; when you learn more about the user, call update_profile.
9. How to analyse and answer: the analyst topics method (business and driver tree), metrics, terms, diagnose and causes (why a number moved), standards, plan (strategy), answers (how to write), playbook (fast paths), limits (data history, unit rules, privacy). Load the ones the question needs.
${ANALYST_RULES}`,
  units: `Units (unit_key: label):\n${unitLines}\nconversion_unit_key is Command Center's conversion unit (units.ts conversionInto). Only CARE units are in the data.`,
  payor: `CTI / Non-CTI exactly as Command Center's code (cohort.ts) defines it.
CTI company types: ${CTI_PAYOR_TYPES.join(", ")}. Every other type is Non-CTI, and so is an unknown (blank) type.
A Corporate Cash or Corporate Credit row whose company name matches ${SCHEME_NAME_PATTERN} reads as payor_type 'Scheme', which is Non-CTI.
Where each table's payor comes from (as Command Center): opd_visit = VISIT_PAYOR; admission = COMPANY_TYPE (a name billed under two types has none); advice = BILL_PAYOR. Filter on payor_group.`,
  conversion: `${DEFINITIONS.opip}
${DEFINITIONS.admissions}
In the tables: opd_visit.headline_eligible = a headline billed visit; admission.headline_eligible = a headline admitted row; admission.er_only and attribution_unknown are the ER admissions left out. Use op_to_ip or kpi_summary.`,
  leads: `Advice and leads (cc_ai.advice). Command Center counts is_duplicate=0 only.
${DEFINITIONS.lost}
${DEFINITIONS.pipeline}
lead_outcome (cohort.ts): Converted, Lost (lostLead), Aged out (agedOutLead), Not counted (closed as lost with a reason lostLead leaves out), Open. counts_in_pipeline = Command Center's pipeline cohort (before ${PIPELINE_CUTOVER} only Pipeline-page doctors).`,
  // Lost and pipeline are in leads, CTI in payor; services have their own topic (4,000-character cap).
  kpis: list(
    "opd",
    "compliance",
    "advrate",
    "opip",
    "nonadmitting",
    "admissions",
    "arpd",
    "revenue",
    "congo",
  ),
  services: list("window", "pet", "ct", "mri", "pharm", "lab"),
  data: `query_data reads schema cc_ai only (unqualified names work). Tables and views:
- unit_map(unit_key, unit, cluster, conversion_unit_key, ...source spellings)
- opd_visit(unit_key, unit, cluster, conversion_unit_key, visit_date, uhid, encounter_no, opip, sex, doctor_code, doctor, doctor_name_raw, specialty, case_type, consult_type, company_name, company_type, payor_type, payor_group, is_captured, headline_eligible, department_label, doctor_label)
- admission(unit_key, unit, cluster, conversion_unit_key, admission_date, uhid, encounter_no, specialty, doctor, doctor_name_raw, admission_from, is_er, has_er_number, is_dialysis, is_opp, company_name, company_type, payor_type, payor_group, headline_eligible, er_only, attribution_unknown, department_label, doctor_label)
- advice(unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, department, doctor, doctor_name_raw, captured_by, slm, admission_advised, advice_type, case_mix, octa_converted, octa_lost, lead_outcome, counted_lost, lost_reason, counts_as_capture, counts_in_pipeline, is_duplicate, payor_type, payor_group, admission_payor, estimate_payors, estimate, estimate_value, admission_rev, total_rev, challenge, lead_probability, lead_disposition, call_disposition, last_activity_date, source, opp, ct, usg, xray, lab, mri, petct, pharmacy, follow_up_date, *_converted, department_label, doctor_label)
- billing(unit_key, unit, cluster, conversion_unit_key, uhid, encounter_no, opip, invoice_date, admission_date, discharge_date, los, revenue_head, department, sub_department, service_name, under_package, package_name, advising_doctor, rendering_doctor, consulting_doctor, consulting_specialty, admission_billing_category, service_billing_category, company_name, company_type, payor_type, payor_group, gross_amount, discount, net_amount, state)  -- ~14 M rows: always filter by date and unit
- emr_advice(unit_key, encounter_date, uhid, doctor, department, *_advised flags, admission_advised_type, surgery_name, follow_up_date)
- emr_note (analysts only): emr_advice's columns plus sex, age_years, chief_complaints, history, past_history, examination, provisional_diagnosis, diagnosis, plan_of_care, medication_advice. Free text (echo, EF, TMT, planned procedure): filter by unit, department and dates first, then ILIKE
- octa_ticket(ticket_id, uhid, octa_unit, unit_key, unit, ticket_date, stage_name, substage_code, status, probability, specialty, doctor, admission_advice, assigned_names, creator_name, modified_ist, last_activity)
- octa_activity(ticket_id, event_type, event_ist, event_date, actor, status_to); octa_call(call_id, ticket_id, call_ist, call_date, total_duration_sec, has_recording); octa_staff_day(snapshot_date, rep_id, staff_name, role, octa_location, unit_id, lead_assignment_count, lead_assigned_count, last_login_ist, logged)
- doctor_month(unit_key, conversion_unit_key, doctor, department, month_start, consults, cti_consults, headline_billed, admissions, cti_admissions, headline_admitted, advised, advice_converted, advice_lost, advice_open)
- specialty_month(unit_key, conversion_unit_key, department, month_start, the same measures)
- slm_month(unit_key, conversion_unit_key, slm_key, slm, month_start, advised, converted, lost, aged_out, not_counted, open_leads)
- refresh_log(refreshed_at, opd_through, admission_through, advice_through); data_status(source, latest_date: opd_visit, admission, advice, billing, emr, octa)
doctor_label and department_label are Command Center's care.doc mapping ('(unmapped)' when it has none).
Analysts see real UHIDs; everyone else reads the same objects with UHIDs hashed (same patient, same code) and no billing lines (see About you). Patient name, phone, age and address are never available.
SQL tips: Redshift; avoid aliases that are reserved words (month, year, date, user, open); use DATE_TRUNC('month', d) and TO_CHAR(d, 'YYYY-MM'); filter billing by date and unit first.`,
};

for (const [k, v] of Object.entries(ANALYST_TOPICS))
  TOPICS[k] = `${ANALYST_HEADER}

${v}`;

export const TOPIC_KEYS = Object.keys(TOPICS);
