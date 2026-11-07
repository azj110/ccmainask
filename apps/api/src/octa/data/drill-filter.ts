import { z } from "zod";
import type { DataFilter } from "./engine.js";

// Owner-approved calendar ages, always intersected with the 0–89 pipeline.
// 90+ remains the separate olderOpen kind, never a pipeline subset or Lost.
export const ageSubsetSchema = z.enum([
  "stale",
  "0-14",
  "15-30",
  "31-60",
  "61-89",
  "over30",
  "14",
]);
// Raw captured department, not a specialty alias or an entity ID. Empty is a
// real source value; omission alone means no department constraint.
export const departmentSchema = z
  .string()
  .max(200)
  .refine(
    (value) =>
      !Array.from(value).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ),
  );
// Same boundary as a raw department; "(blank)" is the pipeline table's label for no value.
export const challengeSchema = departmentSchema.refine((v) => v.length > 0);
export const procedureSchema = departmentSchema.refine((v) => v.length > 0);
// The department and doctor labels the page tables show (care.doc bi_doc, department_bi). They differ
// from the raw captured values, so a row's list narrows by the label it was counted under.
export const labelSchema = departmentSchema.refine((v) => v.length > 0);
// The Advised page's service cards; each is an advice flag column on the captured row.
export const adviceFlagSchema = z.enum(["ct", "mri", "pet", "pharm", "lab"]);
// A segment label from cohort.lostReasonGroup. The grouping is open-ended, so a value is checked
// only at this boundary and compared with that same expression: an unknown one matches no rows.
export const reasonGroupSchema = departmentSchema.refine((v) => v.length > 0);
/** List narrowing shared by the file routes, export and email attachments. */
/** Email attachments stay out of SLM-name narrowing: rows reach an SLM only by the Settings mapping. */
export const mailNarrowingFields = {
  challenge: challengeSchema.optional(),
  reasonGroup: reasonGroupSchema.optional(),
  procedure: procedureSchema.optional(),
  deptLabel: labelSchema.optional(),
  doctorLabel: labelSchema.optional(),
  service: labelSchema.optional(),
  adviceFlag: adviceFlagSchema.optional(),
};
export const narrowingFields = {
  ...mailNarrowingFields,
  slm: labelSchema.optional(),
};
export type Narrowing = {
  challenge?: string | undefined;
  reasonGroup?: string | undefined;
  procedure?: string | undefined;
  deptLabel?: string | undefined;
  doctorLabel?: string | undefined;
  slm?: string | undefined;
  service?: string | undefined;
  adviceFlag?: z.infer<typeof adviceFlagSchema> | undefined;
};
/** Patient lists that read the captured table, so SLM can narrow them. */
export const CAPTURED_LIST_KINDS: readonly string[] = [
  "pipeline",
  "olderOpen",
  "lost",
  "captured",
  "advised",
  "admitted",
];
/** A filter the rows can't honor is refused, never ignored: the file would hold the broader list. */
export const narrowingFits = (kind: string, n: Narrowing): boolean =>
  (n.challenge === undefined || ["pipeline", "olderOpen"].includes(kind)) &&
  (n.reasonGroup === undefined || kind === "lost") &&
  (n.procedure === undefined || kind === "opp") &&
  (n.slm === undefined || CAPTURED_LIST_KINDS.includes(kind)) &&
  (n.service === undefined || kind === "advised") &&
  (n.adviceFlag === undefined || kind === "advised") &&
  // A patient list or doctor-level grid can honor a table label; the OPP grid has no such row.
  ((n.deptLabel === undefined && n.doctorLabel === undefined) ||
    kind !== "opportunity");
export const narrowingOf = (n: Narrowing) => ({
  ...(n.challenge !== undefined ? { challenge: n.challenge } : {}),
  ...(n.reasonGroup !== undefined ? { reasonGroup: n.reasonGroup } : {}),
  ...(n.procedure !== undefined ? { procedure: n.procedure } : {}),
  ...(n.deptLabel !== undefined ? { deptLabel: n.deptLabel } : {}),
  ...(n.doctorLabel !== undefined ? { doctorLabel: n.doctorLabel } : {}),
  ...(n.slm !== undefined ? { slm: n.slm } : {}),
  ...(n.service !== undefined ? { service: n.service } : {}),
  ...(n.adviceFlag !== undefined ? { adviceFlag: n.adviceFlag } : {}),
});
export type DrillFilter = DataFilter & {
  /** Exact recorded challenge, open pipeline lists only. */
  challenge?: z.infer<typeof challengeSchema>;
  /** OPP list only; the source is not validated, so it reads nothing yet. */
  procedure?: z.infer<typeof procedureSchema>;
  /** The lost-reason chart's segment label, lost list only. */
  reasonGroup?: z.infer<typeof reasonGroupSchema>;
  department?: z.infer<typeof departmentSchema>;
  /** Page-table department label; narrows any list and bypasses the page cohort, as a doctor does. */
  deptLabel?: z.infer<typeof labelSchema>;
  /** Page-table doctor label, as for deptLabel. */
  doctorLabel?: z.infer<typeof labelSchema>;
  /** The SLM table's name: trimmed assigned value, or "(unassigned)". */
  slm?: z.infer<typeof labelSchema>;
  /** Advised procedure (servicename), advised list only: a Top 5 row's patients. */
  service?: z.infer<typeof labelSchema>;
  /** Advised for this service rather than admission, advised list only. */
  adviceFlag?: z.infer<typeof adviceFlagSchema>;
  ageSubset?: z.infer<typeof ageSubsetSchema>;
};
export const pipelineAgeBounds: Record<
  z.infer<typeof ageSubsetSchema>,
  readonly [number, number]
> = {
  stale: [14, 89],
  "0-14": [0, 14],
  "15-30": [15, 30],
  "31-60": [31, 60],
  "61-89": [61, 89],
  over30: [31, 89],
  // Day 14 alone: the overlap of the first age band and stale (D-19).
  "14": [14, 14],
};
