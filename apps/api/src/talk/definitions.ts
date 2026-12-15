import {
  AGE_OUT_LEADS,
  CTI_PAYOR_TYPES,
  LEAD_LIFE_DAYS,
} from "../octa/data/cohort.js";
import { COMPLIANCE_CUTOVER } from "../octa/data/capture-keys.js";
import { SHEET_NON_ADMITTING } from "../octa/data/overview.js";

/**
 * What each Command Center figure means. Only ccmain's own sources: its code (cohort.ts, overview.ts,
 * capture-keys.ts, engine.ts, insights.ts, octa-app.js) and its metric specification
 * (docs/product_truth/metric_spec.md). Checked against ccmain v62 (a57d1da), 15 Dec 2026. Nothing here
 * is the connector's own rule.
 */
/** ccmain's ageing switch (cohort.ts AGE_OUT_LEADS), in words: off since the owner's 5 Dec 2026 decision. */
const AGEING = AGE_OUT_LEADS
  ? `A lead advised from ${COMPLIANCE_CUTOVER} and still open at ${LEAD_LIFE_DAYS} days or more is Lost, reason 'Aged out'.`
  : "No lead ages out or is marked lost by Command Center, whatever its age: won and lost come from OCTA only.";
/** The services' figures are not published on the dashboard yet (octa-app.js SERVICES_RELEASED). */
export const SERVICES_NOTE =
  "The dashboard does not publish service figures yet: PET-CT, CT, MRI, USG, LINAC, OPP, Pharmacy and Lab read 'Available in the next release' (owner, 5 Dec 2026). Say so with any service figure, and call it provisional.";

export const DEFINITIONS: Record<string, string> = {
  opd: `OPD billed (U3): OP visits billed in HIS (care.opvisit) in the period, each unit from its go-live. From ${COMPLIANCE_CUTOVER}: doctors care.doc lists with a department, plus doctors it doesn't list at all ('(unmapped)'); a doctor listed without a department is out. Before ${COMPLIANCE_CUTOVER}, as Power BI reported: only doctors care.doc lists with a department.`,
  compliance: `Compliance % (U4) = captured ÷ OPD billed. Before ${COMPLIANCE_CUTOVER}: captures ÷ billed (rank_in_concat 1, test users purnika and sachin out; can pass 100%). From ${COMPLIANCE_CUTOVER}: billed visits with a capture on the same location, UHID, date and doctor ÷ billed (the department is not compared) (capture-keys.ts). A range crossing ${COMPLIANCE_CUTOVER} is split by day. Banjara includes COPC. Benchmark 95%. Hitech City, Mar 2026: 90.23% (9,138 of 10,127).`,
  advrate:
    "Admission advice % (U5) = captured prescriptions advising admission (Surgery, Medical management, Day care) ÷ captured prescriptions on the Advised base; ÷ OPD billed on the OP base. Benchmark 9%; on Insights a specialty is compared with the organisation's own average for it. Hitech City, Mar 2026: 12.15% (1,110 of 9,138).",
  opip: `OP to IP % has three variants on the OP base; always say which. With ER (K20, the U1 card and the dashboard's main figure; op_to_ip_with_er_pct in kpi_summary and op_to_ip): HIS admissions except DIALYSIS ÷ OPD billed; every ER admission counts. Without ER and non-admitting (K21; op_to_ip_pct): both sides without the non-admitting specialties, OPP and DIALYSIS out; an ER admission (one with an ER number) stays in only if the same unit has a captured prescription advising admission for the same UHID in the same department, consulted in the 45 days up to the admission (the doctor need not match); otherwise it is ER-only and out. Without non-admitting specialties: K21 with ER kept. A unit counts from the first day it has both OPD bills and admissions. No built-in benchmark: use the Settings target OPIP_TARGET if approved. Advised base: advised leads OCTA marks converted ÷ advised; benchmark 80%; reads high because it includes advice to patients already admitted.`,
  nonadmitting: `Non-admitting specialties (overview.ts SHEET_NON_ADMITTING, one list used everywhere): ${SHEET_NON_ADMITTING.join(", ")}.`,
  admissions:
    "Admission volume (U2): HIS admissions in the period, excluding OPP and DIALYSIS (admission_from), up to yesterday (D-1).",
  lost: `Lost (U8): leads OCTA marked lost. ${AGEING} The lost-reason segment called 'Aged out' holds only OCTA's own 'Expiration of 60 days' and 'Expiration of 90 days'. Bad entries are neither Lost nor counted: Duplicate lead; Prescription not clear / Wrong prescription uploaded / Detail Mismatch; No Further Treatment Advised. 'Chose another hospital…' reasons are grouped as 'Move to Another Hospital'. Won + Lost + Pipeline = Advised. In the connector tables the dashboard's Lost = lost (aged_out stays 0). Hitech City, Mar 2026: 280 of 1,110 advised.`,
  pipeline: `Pipeline: advised leads not converted and not lost, open today at any age; on a period, the leads advised in those dates still open today. ${AGEING} Before ${COMPLIANCE_CUTOVER} a lead counts only when care.doc lists its doctor with a department; from then every open advised lead counts. Value = open leads × the department's ARPD; leads with no ARPD are left out of the value and counted as unpriced.`,
  arpd: "ARPD: the department's revenue per admission the Command Center uses to price leads (care.arpd per unit and department, or the value saved in Settings). Used for pipeline value and Insights ₹.",
  revenue:
    "Revenue on the dashboard is the revenue of converted leads (OCTA's admission revenue), not discharge billing, up to yesterday (D-1). A converted lead with no revenue recorded is unknown, never ₹0.",
  congo:
    "CONGO = Cardiology, Cardiothoracic & Vascular Surgery, Orthopaedics, Neurology, Neurosurgery, Gastroenterology, Medical Oncology, Surgical Oncology. Renal / Nephrology is not in CONGO.",
  pet: "OP to PET % (U15): PET-CT bill rows in HIS ÷ OPD billed, or advised PET-CT billed within the service window ÷ advised. Only units ticked for PET in Settings.",
  ct: "OP to CT % (U16): CT bill rows in HIS ÷ OPD billed, or advised CT billed within the service window ÷ advised CT.",
  mri: "OP to MRI % (U17): MRI bill rows in HIS ÷ OPD billed, or advised MRI billed within the service window ÷ advised MRI.",
  window:
    "Service window: an advised service converts when the patient has a bill for it within the window after the advice; 7 days by default, Settings can change it.",
  pharm:
    "OP to Pharmacy % (U14): OP visits with a pharmacy bill within the service window ÷ OP visits. Raipur's billing exists from 1 Oct 2026; before that Not available.",
  lab: "OP to Lab %: OP visits with a lab bill within the service window ÷ OP visits. Raipur's billing exists from 1 Oct 2026; before that Not available.",
  cti: `CTI = Command Center's CTI company types (cohort.ts CTI_PAYOR_TYPES): ${CTI_PAYOR_TYPES.join(", ")} (International Cash and International Credit are separate types). Every other type, ESI/CGHS and a blank type included, is Non-CTI. A Corporate row whose company name is a government scheme (Aarogyasri / Arogya Bhadratha, PMJAY, Ayushman, CGHS, ECHS, ESIC, EHS, JHS) reads as 'Scheme', Non-CTI. CTI + Non-CTI = All.`,
  together:
    "Banjara Hills and COPC are one unit on the dashboard, and so are Vizag Health City and Vizag Ramnagar ('Vizag'), each with a sub-filter Both / one member (owner, 3 Dec 2026). Show the pair as one unless asked for a member. For the pair, add the members' counts, then divide; never average their percentages. op_to_ip already holds COPC inside Banjara: don't add it again.",
  freshness:
    "The dashboard updates at 06:30, 08:30, 12:30, 14:30, 16:30 and 19:30 IST; admissions and revenue are always up to yesterday (D-1). The connector's tables are rebuilt once each morning (about 09:45 IST), so today's OPD and captures are part of a day: leave today out of any rate or comparison.",
};

export const DEFINITION_KEYS = Object.keys(DEFINITIONS);
