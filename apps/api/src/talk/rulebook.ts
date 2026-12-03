import { UNITS } from "../octa/units.js";
import {
  CTI_PAYOR_TYPES,
  LEAD_LIFE_DAYS,
  SCHEME_NAME_PATTERN,
} from "../octa/data/cohort.js";
import { DEFINITIONS } from "./definitions.js";

/**
 * The connector's standing context: Command Center's own rules and KPI definitions (owner decision
 * 3 Dec 2026), built from ccmain's code so it never drifts from the dashboard. Split into topics so
 * Claude loads only what a question needs (get_context), which keeps each person's usage low.
 */
const unitLines = UNITS.map(
  (u) =>
    `- ${u.key}: ${u.label} (${u.cluster})${u.conversionInto ? `; counted inside ${u.conversionInto} for conversion` : ""}${u.master ? "" : "; no billing feed"}`,
).join("\n");

export const TOPICS: Record<string, string> = {
  start: `CARE Hospitals: Command Center connector. OPD to admission (OP to IP), OCTA advice and lead work, billing, for 11 units.
How to work:
1. Rules and definitions are Command Center's. Load a topic only when the question needs it: units, payor, conversion, leads, kpis, data.
2. Before solving a question, recall(question): the team may already have a decision or a worked query.
3. Prefer the fixed tools (kpi_summary, op_to_ip, volume_trend, pipeline, doctor_impact) over writing SQL; use query_data for anything else. A 'still running' answer is collected with get_result.
7. A unit's first OPD-feed month is partial (Banjara, COPC, Malakpet, Musheerabad: feed starts late May 2026); compare from June. Last year's months are not in the data.
4. Aggregate in SQL; ask for totals and trends before patient lists.
5. When the user states a rule, decision or finding worth keeping, remember it (scope team for everyone, me for personal).
6. Always say unit, dates and base. Say when a 90-day window is not yet complete.
8. Data is D-1: the main tables are rebuilt each morning; refresh_log says the dates they run to. For root cause, use specialty_compare, doctor_impact and doctor_trend (doctor joined / left, OP, IP, advice, conversion), and slm_performance for the pipeline team.
9. Use the 'About you' part below to tailor answers; when you learn more about the user, call update_profile.`,
  units: `Units (unit_key: label):\n${unitLines}\nCOPC is counted inside Banjara Hills for conversion (conversion_unit_key = banjara) and separately for OPD volume. Hyderabad cluster: hitech, nampally, banjara, copc, malakpet, musheerabad.`,
  payor: `CTI company types: ${CTI_PAYOR_TYPES.join(", ")}. Every other type is Non-CTI; unknown counts as Non-CTI.
Scheme rule (owner decision 1 Dec 2026): a Corporate Cash or Corporate Credit row whose company name matches ${SCHEME_NAME_PATTERN} (Aarogyasri, PMJAY, Ayushman, CGHS, ECHS, ESIC, EHS, JHS) is payor_type 'Scheme', Non-CTI. Singareni stays CTI.
Conversion uses the payor at the OPD visit (opd_visit.payor_group). Admissions take the company's billing type (admission.payor_group). Patients often switch payor between OPD and admission, so per-payor OP to IP is approximate.`,
  conversion: `${DEFINITIONS.opip}
Admissions: OPP and DIALYSIS (admission_from) are left out; is_er = admitted from Emergency.
Analysis 2 (OP to IP for a consult month): unique CTI consult patients of the month ÷ patients admitted at the same unit 0–window days after the consult (any payor), where an ER admission counts only if the patient had a non-Emergency consult at the unit 0–45 days before. Base 'patients' (unique) or 'consults' (consult rows). A month is complete only when its last day + window has passed the latest admission date; earlier reads are low.
Analysis 1: CTI admissions in the same specialty as the CTI consult, ÷ CTI consults in admitting specialties.
Use op_to_ip for both.`,
  leads: `Advice and leads (cc_ai.advice). Command Center counts is_duplicate=0 only.
${DEFINITIONS.lost}
${DEFINITIONS.pipeline}
lead_outcome: Converted (OCTA converted flag), Lost (marked lost with a counted reason), Aged out (open after ${LEAD_LIFE_DAYS} days), Closed, not counted as lost (duplicate / wrong prescription / no further treatment), Open (pipeline).
OCTA's converted flag also counts advice to patients already admitted; a check against HIS admissions can read lower.
${DEFINITIONS.casemix}`,
  kpis:
    "Compliance (owner decision 3 Dec 2026): before 1 Dec 2026 captures ÷ billed (advice.counts_as_capture, can pass 100%); from 1 Dec billed visits with a capture on the same unit, UHID, date and doctor (opd_visit.is_captured); split by day. Pipeline before 1 Dec counts only Pipeline-page doctors (advice.counts_in_pipeline). CTI / Non-CTI applies on every page.\n" +
    Object.entries(DEFINITIONS)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join("\n"),
  data: `query_data reads schema cc_ai only (unqualified names work). Views:
- unit_map(unit_key, unit, cluster, conversion_unit_key, ...source spellings)
- opd_visit(unit_key, unit, cluster, conversion_unit_key, visit_date, uhid, encounter_no, opip, sex, doctor_code, doctor, specialty, case_type, consult_type, company_name, company_type, payor_type, payor_group)
- admission(unit_key, unit, cluster, conversion_unit_key, admission_date, uhid, encounter_no, specialty, doctor, admission_from, is_er, has_er_number, is_dialysis, is_opp, company_name, company_type, payor_type, payor_group)
- advice(unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, department, doctor, captured_by, slm, admission_advised, advice_type, case_mix, octa_converted, octa_lost, lead_outcome, counted_lost, lost_reason, admission_payor, estimate_payors, estimate, estimate_value, admission_rev, total_rev, challenge, lead_probability, lead_disposition, call_disposition, last_activity_date, source, is_duplicate, opp, ct, usg, xray, lab, mri, petct, pharmacy, follow_up_date, *_converted)
- billing(unit_key, unit, cluster, conversion_unit_key, uhid, encounter_no, opip, invoice_date, admission_date, discharge_date, los, revenue_head, department, sub_department, service_name, under_package, package_name, advising_doctor, rendering_doctor, consulting_doctor, consulting_specialty, admission_billing_category, service_billing_category, company_name, company_type, payor_type, payor_group, gross_amount, discount, net_amount, state)  -- ~14 M rows: always filter by date and unit
- emr_advice(unit_key, encounter_date, uhid, doctor, department, *_advised flags, admission_advised_type, surgery_name, follow_up_date)
- octa_ticket(ticket_id, uhid, octa_unit, unit_key, unit, ticket_date, stage_name, substage_code, status, probability, specialty, doctor, admission_advice, assigned_names, creator_name, modified_ist, last_activity)  -- Hitech tickets have no unit; use advice for unit counts
- octa_activity(ticket_id, event_type, event_ist, event_date, actor, status_to); octa_call(call_id, ticket_id, call_ist, call_date, total_duration_sec, has_recording); octa_staff_day(snapshot_date, rep_id, staff_name, role, octa_location, unit_id, lead_assignment_count, lead_assigned_count, last_login_ist, logged)
- cohort(unit, consult_month, analysis, payor, window_days, consults, patients, converted): Analysis 1/2 by conversion unit and consult month (payor CTI or All; 30 and 90 days)
- doctor_month(unit_key, conversion_unit_key, doctor_key, month_start, doctor, specialty, consults, cti_consults, cti_patients, cti_converted_90, admissions, cti_admissions, advised, advice_converted, advice_lost, advice_open)
- doctor(unit_key, doctor_key, doctor, specialty, first_consult_month, last_consult_month, first_admission_month, last_admission_month)
- specialty_month(unit_key, conversion_unit_key, specialty, month_start, consults, cti_consults, cti_patients, cti_converted_90, admissions, cti_admissions, advised, advice_converted, advice_lost, advice_open)
- slm_month(unit_key, conversion_unit_key, slm_key, slm, month_start, patients, advised, converted, lost, aged_out, closed_not_counted, open_leads, patients_worked, worked_within_24h, open_never_worked, calls, median_hours_to_first_action, median_days_to_admit)
- refresh_log(refreshed_at, opd_through, admission_through, advice_through); data_status(source, latest_date)
opd_visit, admission (also er_with_consult) and advice are daily tables with doctor_key (one doctor across HIS and OCTA spellings).
Analysts see real UHIDs; everyone else reads the same objects with UHIDs hashed (same patient, same code) and no billing lines (see About you). Patient name, phone, age and address are never available.
SQL tips: Redshift; avoid aliases that are reserved words (month, year, date, user, open); use DATE_TRUNC('month', d) and TO_CHAR(d, 'YYYY-MM'); filter billing by date and unit first.`,
};

export const TOPIC_KEYS = Object.keys(TOPICS);
