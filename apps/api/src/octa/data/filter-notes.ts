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
 * How each figure picks a patient's payor when CTI or Non-CTI is selected (owner, 2026-12-07), one line
 * each, as the code does it today (cohort.ts VISIT_PAYOR, BILL_PAYOR, COMPANY_TYPE, MASTER_PAYOR, payorIs;
 * engine.ts headlineSql and leadsSql; sections.ts matrixSql and overviewSql; drill.ts admissionRecon).
 * The front end shows each line of a note on its own row.
 */
export const PAYOR_RULES = [
  "How the payor is picked:",
  "• OPD billed and compliance: each OPD visit by the payor type on its own bill.",
  "• Captured, advised, admitted from advised, revenue, pipeline and lost: each lead by its OPD bill on the consult day; with no bill that day (or bills of two payor types), the payor marked on the lead, then the patient's latest bill in the past year.",
  "• HIS admissions and OP to IP: each admission by its own company's payor type, while the OPD billed under OP to IP goes by each visit's bill.",
  "• Bill and admission differ: a patient billed CTI in OPD but admitted under a government scheme is a CTI lead (advised, admitted from advised, pipeline) and a Non-CTI HIS admission. The reverse is a Non-CTI lead and a CTI HIS admission.",
  "• Unknown payor: a blank payor type, an admission company with no single payor type, or a lead with no payor anywhere counts as Non-CTI.",
  "• Not split yet: HIS admissions in the department, doctor and specialty tables show every payor. The list of HIS admissions with no converted lead goes by the patient's OPD bill that day, then their latest bill.",
];
const HOW = `\n${PAYOR_RULES.join("\n")}`;

export const FILTER_NOTES: Record<string, string> = {
  CTI: `CTI = payor types ${CTI_PAYOR_TYPES.map(title).join(", ")}. A government scheme billed under Corporate (${SCHEMES}) is not CTI.${HOW}`,
  "Non-CTI": `Non-CTI = every other payor: ESI/CGHS cash and credit, government schemes (${SCHEMES}), also when billed under Corporate, and a blank payor type.${HOW}`,
  CONGO: `CONGO = ${OVERVIEW_LINES.filter((l) => l.group === "congo")
    .map((l) => l.label)
    .join(", ")}, ${BY_DEPARTMENT}.`,
  Admitting: `Admitting = every specialty except the ten non-admitting ones (${NON_ADMITTING}), ${BY_DEPARTMENT}. A doctor with no single department counts here.`,
  "Non-admitting": `Non-admitting = ${NON_ADMITTING}, ${BY_DEPARTMENT}.`,
};
