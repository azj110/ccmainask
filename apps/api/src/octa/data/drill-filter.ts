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
export const reasonGroupSchema = z.enum(["Move to Another Hospital"]);
export type DrillFilter = DataFilter & {
  /** Exact recorded challenge, open pipeline lists only. */
  challenge?: z.infer<typeof challengeSchema>;
  /** OPP list only; the source is not validated, so it reads nothing yet. */
  procedure?: z.infer<typeof procedureSchema>;
  /** Engine's standardized lost-reason label, lost list only. */
  reasonGroup?: z.infer<typeof reasonGroupSchema>;
  department?: z.infer<typeof departmentSchema>;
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
};
