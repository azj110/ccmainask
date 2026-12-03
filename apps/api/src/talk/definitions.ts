import { CTI_PAYOR_TYPES, LEAD_LIFE_DAYS } from "../octa/data/cohort.js";
import { COMPLIANCE_CUTOVER } from "../octa/data/capture-keys.js";
import { SHEET_NON_ADMITTING } from "../octa/data/overview.js";

/**
 * What each Command Center figure means. Only ccmain's own sources: its code (cohort.ts, overview.ts,
 * capture-keys.ts) and its metric specification (docs/product_truth/metric_spec.md, whose Hitech City
 * March 2026 values are the Power BI parity check). Nothing here is the connector's own rule.
 */
export const DEFINITIONS: Record<string, string> = {
  opd: "OPD billed (U3): OP visits billed in HIS (care.opvisit) in the period.",
  compliance: `Compliance % (U4) = captured ÷ OPD billed. Before ${COMPLIANCE_CUTOVER}: prescriptions captured in OCTA (rank_in_concat 1, not captured by purnika or sachin). From ${COMPLIANCE_CUTOVER}: billed visits with a capture on the same unit, UHID, date and doctor (capture-keys.ts). Hitech City, Mar 2026: 90.23% (9,138 of 10,127).`,
  advrate:
    "Admission advice % (U5) = captured prescriptions that advise admission ÷ captured prescriptions. Hitech City, Mar 2026: 12.15% (1,110 of 9,138).",
  opip: `OP to IP % on Home (the headline, kpi_summary op_to_ip_pct and op_to_ip) = headline admitted ÷ headline billed (cohort.ts headlineCtes, VISIT_ELIGIBLE). Headline billed: OPD billed visits whose doctor's department (care.doc) is not a non-admitting department (${SHEET_NON_ADMITTING.join(", ")}). Headline admitted: admissions in those departments, not OPP or DIALYSIS; an ER admission counts only when the patient had a captured OP consult in the same specialty at the unit in the 45 days before (ER-only and unknown attribution are left out). The U1 card on the OP base reads admissions ÷ OPD billed with ER kept (engine.ts). Advised base = advised leads OCTA marks admission converted ÷ advised.`,
  admissions:
    "Admission volume (U2): HIS admissions in the period, excluding OPP and DIALYSIS (admission_from).",
  lost: "Lost (U8): advised leads closed as lost, except reasons Duplicate lead; Prescription not clear / Wrong prescription uploaded / Detail Mismatch; No Further Treatment Advised (cohort.ts lostLead). Hitech City, Mar 2026: 280 of 1,110 advised.",
  pipeline: `Pipeline: advised leads not converted and not lost, consulted in the last ${LEAD_LIFE_DAYS} days, as on today (cohort.ts). Older open leads are aged out.`,
  pet: "OP to PET % (U15): PET-CT bill rows in HIS ÷ OPD billed, or advised PET-CT billed within the service window ÷ advised.",
  ct: "OP to CT % (U16): CT bill rows in HIS ÷ OPD billed, or advised CT billed within the service window ÷ advised CT.",
  mri: "OP to MRI % (U17): MRI bill rows in HIS ÷ OPD billed, or advised MRI billed within the service window ÷ advised MRI.",
  cti: `CTI = Command Center's CTI company types (cohort.ts CTI_PAYOR_TYPES): ${CTI_PAYOR_TYPES.join(", ")}. Every other type, and an unknown one, is Non-CTI; a Corporate row whose company name is a government scheme (SCHEME_NAME_PATTERN) reads as 'Scheme' (Non-CTI).`,
};

export const DEFINITION_KEYS = Object.keys(DEFINITIONS);
