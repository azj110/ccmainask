import { CLUSTERS, UNITS } from "../octa/units.js";
import { CTI_PAYOR_TYPES, SCHEME_NAME_PATTERN } from "../octa/data/cohort.js";
import { PAYOR_RULES } from "../octa/data/filter-notes.js";
import { DEFINITIONS, SERVICES_NOTE } from "./definitions.js";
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
    `- ${u.key}: ${u.label} (${u.cluster}), go-live date ${u.goLive}${u.conversionInto ? `; conversion unit ${u.conversionInto}` : ""}${u.master ? "" : "; no billing feed"}`,
).join("\n");

const list = (...keys: string[]) =>
  keys.map((k) => `- ${k}: ${DEFINITIONS[k]}`).join("\n");

export const TOPICS: Record<string, string> = {
  start: `CARE Hospitals: Command Center connector. OPD, OP to IP, OCTA advice and leads, billing, for CARE units only.
How to work:
1. Every rule and definition is Command Center's (ccmain code and metric spec); never invent one. Load a topic only when the question needs it: units, payor, conversion, leads, kpis, services, data, clinical (prescriptions, procedures, EMR), followup (follow-up dates, calls, SLM comments).
2. Before solving a question, recall(question): the team may already have an approved decision or a worked query.
3. Prefer the fixed tools (kpi_summary, op_to_ip, volume_trend, pipeline, doctor_impact, doctor_trend, specialty_compare, slm_performance, lead_detail) over SQL; use query_data for anything else. A 'still running' answer is collected with get_result.
4. Aggregate in SQL; ask for totals and trends before patient lists.
5. Always say unit, dates and base.
6. ${DEFINITIONS.freshness} refresh_log gives the dates the tables run to.
7. When the user states a rule, decision or finding worth keeping: remember(scope me) for them; remember(scope team) proposes it to the team, and it is shared only after an admin approves it.
8. Use the 'About you' part below to tailor answers; when you learn more about the user, call update_profile.
9. How to analyse and answer: the analyst topics method (business and driver tree), metrics, terms, diagnose and causes (why a number moved), standards, plan (strategy), answers (how to write), playbook (fast paths), limits (data history, unit rules, privacy). Load the ones the question needs.
${ANALYST_RULES}`,
  units: `Units (unit_key: label):\n${unitLines}\nconversion_unit_key is Command Center's conversion unit (units.ts conversionInto). Only CARE units are in the data.
A unit counts only from its go-live date, in every figure.
Clusters (owner, 5 Dec 2026): ${CLUSTERS.map((c) => `${c.key} = ${c.label}`).join("; ")}. Tools take a unit key, a cluster key, all, or the pair vizag (both Vizag hospitals).
${DEFINITIONS.together}`,
  payor: `CTI / Non-CTI exactly as Command Center's code (cohort.ts) defines it.
CTI company types: ${CTI_PAYOR_TYPES.join(", ")}. Every other type is Non-CTI, and so is an unknown (blank) type.
A Corporate Cash or Corporate Credit row whose company name matches ${SCHEME_NAME_PATTERN} reads as payor_type 'Scheme', which is Non-CTI.
Where each table's payor comes from (as Command Center): opd_visit = VISIT_PAYOR; admission = COMPANY_TYPE (a name billed under two types has none); advice = BILL_PAYOR. Filter on payor_group.
${PAYOR_RULES.slice(2).join("\n")}
In the tables a converted lead keeps its bill's payor (payor_group). For 'admitted from advised' by the payor at admission, class admission_payor with the CTI list; when it is blank use payor_group.
The dashboard hides its Payor filter and the Payor Wise Conversion page until management agrees the payor logic (owner, 8 Dec 2026). Give CTI / Non-CTI figures only when asked, and say they are provisional.`,
  conversion: `${DEFINITIONS.opip}
${DEFINITIONS.admissions}
In the tables: opd_visit.headline_eligible = a headline billed visit; admission.headline_eligible = a headline admitted row; admission.er_only and attribution_unknown are the ER admissions left out. Use op_to_ip or kpi_summary: op_to_ip_with_er_pct is the dashboard's main figure, op_to_ip_pct the one without ER and non-admitting.`,
  leads: `Advice and leads (cc_ai.advice). Command Center counts is_duplicate=0 only.
${DEFINITIONS.lost}
${DEFINITIONS.pipeline}
lead_outcome (cohort.ts): Converted, Lost (lostLead), Not counted (closed as lost with a reason lostLead leaves out), Open. counts_in_pipeline = Command Center's pipeline cohort (pipelineLead: every lead in the table).
Command Center's Power BI rules, already applied in every table: each unit counts from its go-live; before 1 Dec 2026 rows whose doctor has no care.doc department are left out (billing: go-live only). The Aged out outcome is always 0. Dialysis-source admissions are in no admission base; an ER admission is one with an ER number (is_er).`,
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
  services: `${SERVICES_NOTE}
${list("window", "pet", "ct", "mri", "pharm", "lab")}`,
  data: `query_data reads schema cc_ai only (unqualified names work). Tables and views:
- unit_map(unit_key, unit, cluster, conversion_unit_key, ...source spellings)
- opd_visit(unit_key, unit, cluster, conversion_unit_key, visit_date, uhid, encounter_no, opip, sex, doctor_code, doctor, doctor_name_raw, specialty, case_type, consult_type, company_name, company_type, payor_type, payor_group, is_captured, counts_as_billed, headline_eligible, department_label, doctor_label). OPD billed = SUM(counts_as_billed), never COUNT(*)
- admission(unit_key, unit, cluster, conversion_unit_key, admission_date, uhid, encounter_no, specialty, doctor, doctor_name_raw, admission_from, is_er, has_er_number, is_dialysis, is_opp, company_name, company_type, payor_type, payor_group, headline_eligible, er_only, attribution_unknown, department_label, doctor_label)
- advice(unit_key, unit, cluster, conversion_unit_key, consult_date, uhid, department, doctor, doctor_name_raw, captured_by, slm, admission_advised, advice_type, case_mix, octa_converted, octa_lost, lead_outcome, counted_lost, lost_reason, counts_as_capture, counts_in_pipeline, is_duplicate, payor_type, payor_group, admission_payor, estimate_payors, estimate, estimate_value, admission_rev, total_rev, challenge, lead_probability, lead_disposition, call_disposition, last_activity_date, source, opp, ct, usg, xray, lab, mri, petct, pharmacy, follow_up_date, *_converted, department_label, doctor_label)
- billing(unit_key, unit, cluster, conversion_unit_key, uhid, encounter_no, opip, invoice_date, admission_date, discharge_date, los, revenue_head, department, sub_department, service_name, under_package, package_name, advising_doctor, rendering_doctor, consulting_doctor, consulting_specialty, admission_billing_category, service_billing_category, company_name, company_type, payor_type, payor_group, gross_amount, discount, net_amount, state)  -- ~14 M rows: always filter by date and unit
- emr_advice(unit_key, encounter_date, uhid, doctor, department, *_advised flags, admission_advised_type, surgery_name, follow_up_date)
- emr_note (analysts only): emr_advice's columns plus sex, age_years, chief_complaints, history, past_history, examination, provisional_diagnosis, diagnosis, plan_of_care, medication_advice. Free text (echo, EF, planned procedure): filter by unit, department, dates, then ILIKE
- octa_ticket(ticket_id, uhid, octa_unit, unit_key, unit, unit_source, ticket_date, stage_name, substage_code, status, probability, specialty, doctor, admission_advice, assigned_names, creator_name, modified_ist, last_activity)
- octa_activity(ticket_id, event_type, event_ist, event_date, actor, status_to); octa_call(call_id, ticket_id, call_ist, call_date, total_duration_sec, has_recording); octa_staff_day(snapshot_date, rep_id, staff_name, role, octa_location, unit_id, lead_assignment_count, lead_assigned_count, last_login_ist, logged)
- doctor_month(unit_key, conversion_unit_key, doctor, department, month_start, consults, cti_consults, headline_billed, admissions, cti_admissions, headline_admitted, advised, advice_converted, advice_lost, advice_open)
- specialty_month(unit_key, conversion_unit_key, department, month_start, the same measures)
- slm_month(unit_key, conversion_unit_key, slm_key, slm, month_start, advised, converted, lost, aged_out, not_counted, open_leads)
- refresh_log(refreshed_at, opd_through, admission_through, advice_through); data_status(source, latest_date: opd_visit, admission, advice, billing, emr, octa)
doctor_label and department_label are Command Center's care.doc mapping ('(unmapped)' when it has none).
Analysts see real UHIDs; everyone else reads the same objects with UHIDs hashed (same patient, same code) and no billing lines (see About you). Patient name, phone, age and address are never available.
SQL tips: Redshift; avoid aliases that are reserved words (month, year, date, user, open); use DATE_TRUNC('month', d) and TO_CHAR(d, 'YYYY-MM'); filter billing by date and unit first.`,
  clinical: `Clinical tables (rebuilt daily; Nov 2025 on). Analysts only, except lead_procedure and patient_journey (everyone, hashed UHIDs).
- prescription_read: one row per OCTA Vision AI read of a captured prescription (care.vision). unit_key, consult_date, uhid, doctor, department, admission_type (Surgery/MM/DC/OPP), admission_advised, ct, mri, petct, usg, xray, lab, pharmacy (0/1), service_name (named procedure, mostly on Surgery advice, ~4% of rows), remarks (doctor's written plan, ' / ' separated, phones masked), lead_outcome, slm (when an admission lead matches), has_capture.
- prescription_service: one row per advised service: same keys + service, service_family (PTCA, CAG / angiogram, EP study, CABG / cardiac surgery, Device, Other surgery, CT, MRI, PET, USG, X-ray, Lab, Pharmacy). PTCA advised = service_family='PTCA'.
- procedure_billed: one row per encounter x procedure_family from billing procedure lines (cardiology, CTVS, vascular, neuro-intervention; stents, wires, consumables out): PTCA, POBA, CAG, Device, EP study/ablation, IVUS/OCT/FFR/IVL, Cardiac surgery, Peripheral intervention, Neuro intervention, Vascular surgery. unit_key, conversion_unit_key, uhid, encounter_no, opip, admission_date, first_invoice_date, vessels (1VD/2VD/3VD), rendering_doctor, advising_doctor, consulting_doctor, department, lines, payor_type, payor_group, under_package, procedure_net (those lines only, not the whole bill). PTCA done = COUNT(DISTINCT encounter_no) with procedure_family='PTCA' by first_invoice_date (Hitech Nov 2026 = 38).
- lead_procedure: each advised lead (is_duplicate=0): unit_key, conversion_unit_key, consult_date, uhid, department, doctor, department_label, doctor_label, slm, advice_type, lead_outcome, estimate_value, payor_group, first_procedure_family, first_procedure_vessels, first_procedure_date, days_to_procedure (billed at the conversion unit 15 days before to 90 after the consult; negative = billed before advice logged), procedures, procedure_families, had_ptca, procedure_net_total, admitted.
- patient_journey: one row per unit and uhid: first_seen, last_seen, first_visit, consults, admissions, first_admission, last_admission_date, advice_count, admission_advised, procedures, cath_procedures, ptca, last_procedure_date, procedure_net, total_billed_net, last_payor_type, last_payor_group, emr_notes.
- emr_note (see data): EMR text per encounter: complaints, history, examination, diagnosis, plan_of_care.
How to use: advice to procedure = prescription_service (advised) vs procedure_billed (done) vs lead_procedure (did that lead get it). Text (remarks, emr_note): filter unit, department and dates first, then ILIKE. Give counts, not patient lists, unless asked; never show names or phones (not stored).`,
  followup: `Follow-up and comments (analysts only; rebuilt daily). Tools: lead_detail (one patient), slm_performance with followup=true (by SLM).
- lead_followup: one row per advised lead (duplicates out): unit_key, conversion_unit_key, consult_date, uhid, department_label, doctor_label, slm, lead_outcome, lead_disposition, ticket_id, last_activity_date, last_call_disposition, last_call_at, calls_total, has_followup, next_followup_at (OCTA rescheduler only, IST; latest-created reschedule), followup_reason, reschedules, followup_completed, followup_overdue_days (open leads past the date), lead_remark, latest_comment, comments_count.
- lead_notes: unit_key, uhid, consult_date, department_label, slm, ticket_id, note_at, author, source ('lead remark': the captured row's note, no time or author; 'ticket note': OCTA ticket note with author), note_text. Phones are [phone].
Ticket match: same unit and patient, ticketed 3 days before to 7 days after the consult; the admission ticket (Surgery, MM, DC) first, then the closest date.
Unit: OCTA leaves the unit blank on most Hitech tickets; octa_ticket fills it from the patient's prescription capture that week, else the creator's location (octa_ticket.unit_source: octa, prescription, creator). A follow-up date exists only when the SLM rescheduled, so no date is not proof of no follow-up: also read calls_total and last_call_at.`,
};

for (const [k, v] of Object.entries(ANALYST_TOPICS))
  TOPICS[k] = `${ANALYST_HEADER}

${v}`;

export const TOPIC_KEYS = Object.keys(TOPICS);
