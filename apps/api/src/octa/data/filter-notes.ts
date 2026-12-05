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

export const FILTER_NOTES: Record<string, string> = {
  CTI: `CTI = payor types ${CTI_PAYOR_TYPES.map(title).join(", ")}. A government scheme billed under Corporate (${SCHEMES}) is not CTI.`,
  "Non-CTI": `Non-CTI = every other payor: ESI/CGHS cash and credit, government schemes (${SCHEMES}), also when billed under Corporate, and a blank payor type.`,
  CONGO: `CONGO = ${OVERVIEW_LINES.filter((l) => l.group === "congo")
    .map((l) => l.label)
    .join(", ")}, ${BY_DEPARTMENT}.`,
  Admitting: `Admitting = every specialty except the ten non-admitting ones (${NON_ADMITTING}), ${BY_DEPARTMENT}. A doctor with no single department counts here.`,
  "Non-admitting": `Non-admitting = ${NON_ADMITTING}, ${BY_DEPARTMENT}.`,
};
