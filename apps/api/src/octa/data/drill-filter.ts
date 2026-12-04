import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import type { DataFilter } from "./engine.js";

// Owner-approved calendar ages, always intersected with the 0–89 pipeline.
// 90+ is never a pipeline subset: those leads are Lost, reason Aged out (D-53); the olderOpen
// kind still lists them as today's snapshot.
export const ageSubsetSchema = z.enum([
  "stale",
  "0-7",
  "8-14",
  "8-30",
  "14-30",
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
/** The most labels one many-valued filter takes. */
export const LABEL_LIST_MAX = 100;
const labelArray = z.array(labelSchema).min(1).max(LABEL_LIST_MAX);
/** A many-valued filter's labels, deduplicated: 1 to 100 table labels. */
export const isLabelList = (value: unknown): value is string[] =>
  labelArray.safeParse(value).success;
/**
 * Several labels in one query parameter: a JSON list of 1 to 100 labels, as `["A","B"]`. Only a single
 * string is accepted, so a repeated parameter is refused rather than read as a list.
 */
export const labelListJsonSchema = z
  .string()
  .max(8000)
  .transform((text, ctx) => {
    try {
      return [...new Set(labelArray.parse(JSON.parse(text)))];
    } catch {
      ctx.addIssue({ code: "custom", message: "invalid label list" });
      return z.NEVER;
    }
  });
/** The same in a JSON body (export, email): the JSON text a query carries, or the array itself. */
export const labelListSchema = z.union([
  labelListJsonSchema,
  labelArray.transform((list) => [...new Set(list)]),
]);
// The Advised page's service cards; each is an advice flag column on the captured row.
export const adviceFlagSchema = z.enum([
  "ct",
  "mri",
  "pet",
  "pharm",
  "lab",
  "usg",
  "linac",
  "opp",
]);
// A segment label from cohort.lostReasonGroup. The grouping is open-ended, so a value is checked
// only at this boundary and compared with that same expression: an unknown one matches no rows.
export const reasonGroupSchema = departmentSchema.refine((v) => v.length > 0);
// v21's Lead Age bands on a list without the pipeline's own age subsets.
// Owner-approved bands: 0-7, 8-14, 15-30, 31-60, 61-89 (90+ is Lost). 8-30 and over30 stay
// accepted for saved filters made before the change.
export const leadAgeSchema = z.enum([
  "0-7",
  "8-30",
  "8-14",
  "15-30",
  "31-60",
  "61-89",
  "over30",
  // OPP's second leakage tile: still not converted a week after advice.
  "over7",
]);
export const leadAgeBounds: Record<
  z.infer<typeof leadAgeSchema>,
  readonly [number, number]
> = {
  "0-7": [0, 7],
  "8-30": [8, 30],
  "8-14": [8, 14],
  "15-30": [15, 30],
  "31-60": [31, 60],
  "61-89": [61, 36500],
  over30: [31, 1000000],
  over7: [8, 1000000],
};
export const admissionTypeSchema = z.enum([
  "Medical",
  "Surgical",
  "Unclassified",
]);
export const estimateGivenSchema = z.enum(["Yes", "No"]);
/** The Compliance split bar: EMR is a captured row with no "captured by", as the bar counts it. */
export const capturedSourceSchema = z.enum(["OCTA", "EMR"]);
/**
 * A service funnel's last stage: advised for the service and billed for it within the saved window
 * (OPP: marked converted by the unit). "0" is the rest of the advised, the stage's leakage.
 */
export const convertedSchema = z.enum(["1", "0"]);
/** The page tables and service funnels count every doctor, not only the Conversion page's cohort. */
export const pageCohortSchema = z.literal("all");
/** The filters inside a patient-list popup, beyond those the file routes already had. */
export const listFilterFields = {
  /** The payor name the row shows. CTI and Non-CTI stay the payor filter's own rule. */
  payorName: labelSchema.optional(),
  admissionType: admissionTypeSchema.optional(),
  estimateGiven: estimateGivenSchema.optional(),
  leadAge: leadAgeSchema.optional(),
  /** Raw captured department on any list and any number of units. */
  listDepartment: labelSchema.optional(),
  /** Several raw captured departments, or captured doctors (the popup's Doctor multi-select). */
  listDepartments: labelListSchema.optional(),
  listDoctors: labelListSchema.optional(),
  /** A mapped list's own status or conversion type, and its admission source. */
  listStatus: labelSchema.optional(),
  listSource: labelSchema.optional(),
  /** KPI sheet K25: the lead's own source, "Not marked" for a blank one, as the Lead Source chart. */
  leadSource: labelSchema.optional(),
  capturedSource: capturedSourceSchema.optional(),
  converted: convertedSchema.optional(),
  pageCohort: pageCohortSchema.optional(),
};
export type ListFilters = {
  payorName?: string | undefined;
  admissionType?: z.infer<typeof admissionTypeSchema> | undefined;
  estimateGiven?: z.infer<typeof estimateGivenSchema> | undefined;
  leadAge?: z.infer<typeof leadAgeSchema> | undefined;
  listDepartment?: string | undefined;
  listDepartments?: string[] | undefined;
  listDoctors?: string[] | undefined;
  listStatus?: string | undefined;
  listSource?: string | undefined;
  leadSource?: string | undefined;
  capturedSource?: z.infer<typeof capturedSourceSchema> | undefined;
  converted?: z.infer<typeof convertedSchema> | undefined;
  pageCohort?: z.infer<typeof pageCohortSchema> | undefined;
};
export const uhidSchema = z.string().min(1).max(64);
export const uhidsSchema = z.array(uhidSchema).min(1).max(10000);
/** What a list can sort on. The server sorts, because a page holds only part of the list. */
export const LIST_SORT_KEYS = [
  "date",
  "uhid",
  "name",
  "unit",
  "department",
  "doctor",
  "slm",
  "payor",
  "leadAge",
  "estimate",
  "reason",
  "status",
  "lastActivity",
  "remarks",
  "nextFollowUp",
] as const;
/** Never sortable on a masked read: the order would reveal what is hidden. */
export const MASKED_SORT_KEYS: readonly string[] = [
  "uhid",
  "name",
  "remarks",
  "reason",
];
export const listSortSchema = z.enum(LIST_SORT_KEYS);
export const listSortDirSchema = z.enum(["asc", "desc"]);
/** The query the list route adds to the drill route; everything else passes through to it. */
export const listQueryFields = {
  ...listFilterFields,
  sortBy: listSortSchema.optional(),
  sortDir: listSortDirSchema.optional(),
  view: z.literal("summary").optional(),
};
/** Carries those, one request at a time, past the drill route's own query check. They only narrow. */
export const listRequest = new AsyncLocalStorage<{
  narrowing: ListFilters;
  sortBy?: z.infer<typeof listSortSchema>;
  sortDir?: z.infer<typeof listSortDirSchema>;
  view?: "summary";
}>();
/** List narrowing shared by the file routes, export and email attachments. */
/** Email attachments stay out of SLM-name narrowing: rows reach an SLM only by the Settings mapping. */
export const mailNarrowingFields = {
  challenge: challengeSchema.optional(),
  reasonGroup: reasonGroupSchema.optional(),
  procedure: procedureSchema.optional(),
  deptLabel: labelSchema.optional(),
  doctorLabel: labelSchema.optional(),
  /** Many-valued deptLabel and doctorLabel: the row's table label is one of these. */
  deptLabels: labelListSchema.optional(),
  doctorLabels: labelListSchema.optional(),
  service: labelSchema.optional(),
  adviceFlag: adviceFlagSchema.optional(),
  ...listFilterFields,
};
export const narrowingFields = {
  ...mailNarrowingFields,
  slm: labelSchema.optional(),
};
export type Narrowing = ListFilters & {
  challenge?: string | undefined;
  reasonGroup?: string | undefined;
  procedure?: string | undefined;
  deptLabel?: string | undefined;
  doctorLabel?: string | undefined;
  deptLabels?: string[] | undefined;
  doctorLabels?: string[] | undefined;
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
/** Lists with a source to filter, or one wired to arrive with its mapping. */
export const LIST_FILTER_KINDS: readonly string[] = [
  ...CAPTURED_LIST_KINDS,
  "recon",
  "billedNotCap",
  "billedVisits",
  "capNotBilled",
  "neverCalled",
  "calls",
  "converted",
  "opp",
];
/** A filter the rows can't honor is refused, never ignored: the file would hold the broader list. */
export const narrowingFits = (kind: string, n: Narrowing): boolean =>
  (n.challenge === undefined ||
    ["pipeline", "olderOpen", "pipelineFocus"].includes(kind)) &&
  (n.reasonGroup === undefined || kind === "lost") &&
  ((n.payorName === undefined &&
    n.admissionType === undefined &&
    n.estimateGiven === undefined &&
    n.listDepartment === undefined &&
    n.listDepartments === undefined &&
    n.listDoctors === undefined) ||
    LIST_FILTER_KINDS.includes(kind)) &&
  // The pipeline has its own age subsets, and an older-open lead is always 90 days or more.
  (n.leadAge === undefined ||
    (LIST_FILTER_KINDS.includes(kind) &&
      !["pipeline", "olderOpen"].includes(kind))) &&
  ((n.listStatus === undefined && n.listSource === undefined) ||
    ["recon", "calls", "converted", "opp"].includes(kind)) &&
  (n.capturedSource === undefined || kind === "captured") &&
  (n.leadSource === undefined || CAPTURED_LIST_KINDS.includes(kind)) &&
  // Billed-within-the-window only means something for one service.
  (n.converted === undefined || (kind === "advised" && !!n.adviceFlag)) &&
  (n.pageCohort === undefined || ["captured", "advised"].includes(kind)) &&
  (n.procedure === undefined || kind === "opp") &&
  (n.slm === undefined ||
    CAPTURED_LIST_KINDS.includes(kind) ||
    kind === "pipelineFocus") &&
  (n.service === undefined || kind === "advised") &&
  (n.adviceFlag === undefined || kind === "advised") &&
  // A patient list or doctor-level grid can honor a table label; the OPP grid has no such row.
  ((n.deptLabel === undefined &&
    n.doctorLabel === undefined &&
    n.deptLabels === undefined &&
    n.doctorLabels === undefined) ||
    kind !== "opportunity");
export const narrowingOf = (n: Narrowing) => ({
  ...(n.challenge !== undefined ? { challenge: n.challenge } : {}),
  ...(n.reasonGroup !== undefined ? { reasonGroup: n.reasonGroup } : {}),
  ...(n.procedure !== undefined ? { procedure: n.procedure } : {}),
  ...(n.deptLabel !== undefined ? { deptLabel: n.deptLabel } : {}),
  ...(n.doctorLabel !== undefined ? { doctorLabel: n.doctorLabel } : {}),
  ...(n.deptLabels !== undefined ? { deptLabels: n.deptLabels } : {}),
  ...(n.doctorLabels !== undefined ? { doctorLabels: n.doctorLabels } : {}),
  ...(n.slm !== undefined ? { slm: n.slm } : {}),
  ...(n.service !== undefined ? { service: n.service } : {}),
  ...(n.adviceFlag !== undefined ? { adviceFlag: n.adviceFlag } : {}),
  ...(n.payorName !== undefined ? { payorName: n.payorName } : {}),
  ...(n.admissionType !== undefined ? { admissionType: n.admissionType } : {}),
  ...(n.estimateGiven !== undefined ? { estimateGiven: n.estimateGiven } : {}),
  ...(n.leadAge !== undefined ? { leadAge: n.leadAge } : {}),
  ...(n.listDepartment !== undefined
    ? { listDepartment: n.listDepartment }
    : {}),
  ...(n.listDepartments !== undefined
    ? { listDepartments: n.listDepartments }
    : {}),
  ...(n.listDoctors !== undefined ? { listDoctors: n.listDoctors } : {}),
  ...(n.listStatus !== undefined ? { listStatus: n.listStatus } : {}),
  ...(n.listSource !== undefined ? { listSource: n.listSource } : {}),
  ...(n.leadSource !== undefined ? { leadSource: n.leadSource } : {}),
  ...(n.capturedSource !== undefined
    ? { capturedSource: n.capturedSource }
    : {}),
  ...(n.converted !== undefined ? { converted: n.converted } : {}),
  ...(n.pageCohort !== undefined ? { pageCohort: n.pageCohort } : {}),
});
export type DrillFilter = DataFilter &
  ListFilters & {
    /** Ticked rows on a file, and rows unticked after Select All. They only narrow. */
    uhids?: string[];
    exceptUhids?: string[];
    sortBy?: z.infer<typeof listSortSchema>;
    sortDir?: z.infer<typeof listSortDirSchema>;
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
    /** Several page-table labels: the row's label is one of them. */
    deptLabels?: string[];
    doctorLabels?: string[];
    /** The SLM table's name: trimmed assigned value, or "(unassigned)". */
    slm?: z.infer<typeof labelSchema>;
    /** Advised procedure (servicename), advised list only: a Top 5 row's patients. */
    service?: z.infer<typeof labelSchema>;
    /** Advised for this service rather than admission, advised list only. */
    adviceFlag?: z.infer<typeof adviceFlagSchema>;
    ageSubset?: z.infer<typeof ageSubsetSchema>;
    /** The Pipeline page's focus list only (pipelineFocusSchema). */
    focus?: string;
  };
/**
 * The Pipeline page's focus (owner-approved mockup, 2026-12-02): "<track>.<depth>.<band>". Track is
 * never (no call ever attempted) or under (at least one). Depth narrows cumulatively: 1 CTI, 2 and
 * surgical, 3 and CONGO, 4 and a lead value of ₹1.5 L or more (Under work only). Band is the days in
 * the pipeline (PIPELINE_FOCUS_BANDS), or all.
 */
export const PIPELINE_FOCUS_BANDS = [
  "0",
  "1-7",
  "8-14",
  "15-30",
  "30+",
] as const;
export const pipelineFocusSchema = z
  .string()
  .regex(/^(never\.[0-3]|under\.[0-4])\.(all|0|1-7|8-14|15-30|30\+)$/);
export type PipelineFocus = {
  track: "never" | "under";
  depth: number;
  band: "all" | (typeof PIPELINE_FOCUS_BANDS)[number];
};
export const parsePipelineFocus = (text: string): PipelineFocus => {
  const [track, depth, band] = pipelineFocusSchema.parse(text).split(".");
  return {
    track: track as PipelineFocus["track"],
    depth: Number(depth),
    band: band as PipelineFocus["band"],
  };
};
export const pipelineAgeBounds: Record<
  z.infer<typeof ageSubsetSchema>,
  readonly [number, number]
> = {
  stale: [14, 36500],
  "0-7": [0, 7],
  "8-14": [8, 14],
  "8-30": [8, 30],
  "14-30": [14, 30],
  "0-14": [0, 14],
  "15-30": [15, 30],
  "31-60": [31, 60],
  "61-89": [61, 36500],
  over30: [31, 36500],
  // Day 14 alone: the overlap of the first age band and stale (D-19).
  "14": [14, 14],
};
