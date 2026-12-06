/**
 * Finds patient identifiers in anything a tool returns, logs or stores. Used by the security
 * checklist and the evaluator. Synthetic UHIDs look like `SYN000123`; phone-shaped digit runs are
 * caught too, so a lane that adds a real-looking field fails loudly.
 */
export const PATIENT_ID = /\bSYN\d{6}\b/g;
export const PHONE_LIKE = /(?<![\w-])\+?\d[\d -]{8,}\d(?![\w-])/g;
/** Keys that must never appear in a staff-facing result. */
export const FORBIDDEN_KEYS = [
  "uhid",
  "patient_name",
  "patientName",
  "phone",
  "mobile",
  "address",
  "age",
  "dob",
];

/** Every patient identifier found in `value` (JSON-serialised), as strings. */
export function findPatientIdentifiers(
  value: unknown,
  options: { allowUhid?: boolean } = {},
): string[] {
  const text = JSON.stringify(value) ?? "";
  const hits: string[] = [];
  if (!options.allowUhid) hits.push(...(text.match(PATIENT_ID) ?? []));
  // Dates (2026-11-12) and ISO times are digit runs too: drop them before the phone scan.
  const scrubbed = text.replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, "<date>");
  hits.push(...(scrubbed.match(PHONE_LIKE) ?? []));
  for (const key of FORBIDDEN_KEYS) {
    if (options.allowUhid && key === "uhid") continue;
    if (text.includes(`"${key}":`)) hits.push(`key:${key}`);
  }
  return hits;
}
