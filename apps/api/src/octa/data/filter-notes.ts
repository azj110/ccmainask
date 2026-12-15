import { CTI_PAYOR_TYPES } from "./cohort.js";
import { OVERVIEW_LINES } from "./overview.js";

/**
 * What a Payor or Specialty choice counts, for the line under the filters (owner, 2026-12-05). Built
 * from the constants the queries use, so the words cannot drift from the rule: CTI from cohort.ts
 * CTI_PAYOR_TYPES, CONGO from overview.ts OVERVIEW_LINES. The schemes are the ones cohort.ts
 * SCHEME_NAME_PATTERN finds in a Corporate company name (owner decision 2026-12-01).
 */
const SCHEMES =
  "Aarogyasri, Arogya Bhadratha, Ayushman Bharat/PMJAY, CGHS, ECHS, EHS, ESIC, JHS";
// The ten of overview.ts SHEET_NON_ADMITTING (owner, 2026-12-02), spelling aliases folded.
const NON_ADMITTING =
  "Anaesthesiology, Clinical Psychology, Dental, Dermatology, Dietetics, Endocrinology/Diabetology, Interventional Radiology, Nuclear Medicine, Physiotherapy, Psychiatry";
const title = (s: string) =>
  s.replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bTpa\b/, "TPA");
const BY_DEPARTMENT = "by each doctor's department in the doctor master";

/**
 * The CTI / Non-CTI note (owner, 2026-12-07): what each side holds, then the cases people ask about, as
 * the code does them (cohort.ts BILL_PAYOR, COMPANY_TYPE, payorIs; drill.ts admissionRecon). The page
 * shows it collapsed under one line and each line on its own row when opened.
 */
const CTI_IS = `CTI = payor types ${CTI_PAYOR_TYPES.map(title).join(", ")}. A government scheme billed under Corporate (${SCHEMES}) is not CTI.`;
const NON_CTI_IS = `Non-CTI = every other payor: ESI/CGHS cash and credit, government schemes (${SCHEMES}), also when billed under Corporate, and a blank payor type.`;
export const PAYOR_RULES = [
  CTI_IS,
  NON_CTI_IS,
  "• Each count goes by its own payor: OPD billed and advised by the OPD bill's payor; admitted from advised by the admission payor recorded on the lead, or the OPD bill's payor when that is blank; HIS admissions by the admission's company.",
  "• So a patient billed CTI in OPD but admitted under a government scheme is a CTI advised lead and a Non-CTI admission (admitted from advised and HIS). Advised → admitted can pass 100% for a small group.",
  "• Unknown payor: a blank payor type, an admission company with no single payor type, or a lead with no payor anywhere counts as Non-CTI.",
  "• The list of HIS admissions with no converted lead goes by the patient's OPD bill that day, then their latest bill.",
];
const PAYOR_NOTE = PAYOR_RULES.join("\n");

export const FILTER_NOTES: Record<string, string> = {
  CTI: PAYOR_NOTE,
  "Non-CTI": PAYOR_NOTE,
  CONGO: `CONGO = ${OVERVIEW_LINES.filter((l) => l.group === "congo")
    .map((l) => l.label)
    .join(", ")}, ${BY_DEPARTMENT}.`,
  Admitting: `Admitting = every specialty except the ten non-admitting ones (${NON_ADMITTING}), ${BY_DEPARTMENT}. A doctor with no single department counts here.`,
  "Non-admitting": `Non-admitting = ${NON_ADMITTING}, ${BY_DEPARTMENT}.`,
};
