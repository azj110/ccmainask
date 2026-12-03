/**
 * What each Command Center figure means, as the dashboard computes it today (docs/product_truth
 * metric_spec.md and owner decisions). Served on request only, so Claude's context stays small.
 * Hitech City, March 2026 values are the Power BI parity check.
 */
export const DEFINITIONS: Record<string, string> = {
  compliance:
    "Compliance % (U4, prescription capture rate) = OPD visits whose prescription was captured in OCTA ÷ OPD billed visits in HIS. Hitech City, Mar 2026: 90.23% (9,138 of 10,127).",
  advrate:
    "Admission advice % (U5) = captured prescriptions that advise admission (Surgery, Medical management, Day care) ÷ captured prescriptions. Hitech City, Mar 2026: 12.15% (1,110 of 9,138).",
  opip: "OP to IP % (U1). OP base = admissions ÷ OPD billed (Hitech City, Mar 2026: 13.90%, 1,408 of 10,127). Advised base = advised leads OCTA marks converted ÷ advised (74.77%, 830 of 1,110). Power BI rules: OPP and Dialysis excluded; ER admissions count only within 45 days of the consult. OCTA's converted flag also counts advice given to patients already admitted, so the advised-base rate can read higher than a check against HIS admissions.",
  opp: "OP to OPP % (G2): OPP conversions after advice ÷ base. The OPP source has no rows after 29 Jan 2026, so this shows Not available.",
  linac:
    "OP to LINAC %: a radiotherapy bill after a Radiation Oncology prescription ÷ base. Only units with LINAC; launched without (owner decision 6 Nov).",
  pet: "OP to PET % (U15): PET-CT bill rows in HIS ÷ OPD billed (OP base), or advised PET-CT billed within 7 days ÷ advised. Only units with PET-CT.",
  ct: "OP to CT % (U16): CT bill rows in HIS ÷ OPD billed (OP base), or advised CT billed within 7 days ÷ advised CT.",
  mri: "OP to MRI % (U17): MRI bill rows in HIS ÷ OPD billed (OP base), or advised MRI billed within 7 days ÷ advised MRI.",
  pharm:
    "OP to Pharmacy % (U14): OP visits with a pharmacy bill within the service window ÷ OP visits. Units without a billing feed (Raipur) show Not available.",
  lab: "OP to Lab %: OP visits with a lab bill within the service window ÷ OP visits. Group figures leave out units with no billing feed and say so.",
  admissions:
    "Admission volume (U2): HIS admissions in the period, excluding OPP; Dialysis excluded on the card.",
  opd: "OPD billed (U3): OP visits billed in HIS in the period.",
  lost: "Lost (U8): advised leads closed as lost. 60/90-day expirations count as lost, in a separate aged-out bucket. Hitech City, Mar 2026: 280 of 1,110 advised (25.2%).",
  pipeline:
    "Pipeline: advised leads still open at source, aged 0–89 days, as on today. 90+ days shown separately as older open. Pipeline value needs the unit's average revenue per discharge; without it, Not available.",
  cti: "CTI = the CARE payor sheet's 11 company types: Cash Patient, International Cash and Credit, Corporate Cash and Credit, TPA Cash and Credit, Insurance, Staff, Sangham, Pranaam. A Corporate row whose company name is a government scheme (Aarogyasri, EHS, CGHS, ESIC, PMJAY...) is Non-CTI (owner decision 1 Dec 2026). Unknown payor counts as Non-CTI.",
  copc: "COPC is counted inside Banjara Hills for conversion (owner decision), and separately for OPD volume. Banjara users see COPC only inside Banjara conversion.",
  base: "Base: 'op' measures against OPD billed visits; 'advised' measures against advised leads.",
  casemix:
    "Case mix: Surgical = Surgery + Day care; Medical = Medical management. OPP excluded.",
  period:
    "Comparison: MoM compares with the same dates a month earlier; QoQ a quarter earlier; YoY a year earlier.",
};

export const DEFINITION_KEYS = Object.keys(DEFINITIONS);
