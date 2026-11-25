/**
 * Home › Overview's performance tables (owner request 2026-11-23, from the CARE weekly sheets).
 * The specialty lines each unit-wise table shows, and the care.doc labels (bi_doc, lower case) each
 * line counts. A label belongs to one line only. Vascular surgery, haemato-oncology and radiation
 * oncology are departments of their own in the sheets' source and are on no line.
 */
export type OverviewGroup = "congo" | "other";
export type OverviewLine = {
  key: string;
  label: string;
  group: OverviewGroup;
  /** unit: the line is a block with a row per hospital. specialty: the hospital is the block. */
  by: "unit" | "specialty";
  labels: readonly string[];
};
const line = (
  key: string,
  label: string,
  labels: readonly string[],
  group: OverviewGroup = "congo",
  by: OverviewLine["by"] = "unit",
): OverviewLine => ({ key, label, group, by, labels });
export const OVERVIEW_LINES: readonly OverviewLine[] = [
  line("cardiology", "Cardiology", ["cardiology"]),
  line("ctvs", "Cardiothoracic & Vascular Surgery", [
    "cardiothoracic and vascular surgery",
  ]),
  line("ortho", "Orthopaedics", ["orthopaedics"]),
  line("neurology", "Neurology", ["neurology"]),
  line("neurosurgery", "Neurosurgery", ["neurosurgery", "neuro surgery"]),
  line("gastro", "Gastroenterology", ["gastroenterology"]),
  line("medonc", "Medical Oncology", ["medical oncology"]),
  line("surgonc", "Surgical Oncology", ["surgical oncology"]),
  line(
    "obg",
    "Obstetrics & Gynaecology",
    ["obstetrics and gynaecology"],
    "other",
  ),
  line(
    "minimal-access",
    "Minimal Access, Bariatric & GI Surgery",
    ["minimal access bariatric & gi surgery", "bariatric surgery"],
    "other",
    "specialty",
  ),
  line(
    "hpb",
    "HPB Surgery & Liver Transplant",
    ["hpb surgery & liver transplant", "hpb surgery and liver transplant"],
    "other",
    "specialty",
  ),
  line(
    "general-gastro",
    "General Surgery / Surgical Gastroenterology",
    [
      "general surgery/surgical gastroenterology",
      "general surgery/ surgical gastroentrology",
      "gen. surgery/sur. gastroenterology",
    ],
    "other",
    "specialty",
  ),
  line("general", "General Surgery", ["general surgery"], "other", "specialty"),
  line(
    "surg-gastro",
    "Surgical Gastroenterology",
    ["surgical gastroentrology", "surgical gastroenterology"],
    "other",
    "specialty",
  ),
];
const LINE_OF = new Map(
  OVERVIEW_LINES.flatMap((l) => l.labels.map((x) => [x, l.key] as const)),
);
/** The line a department label counts on, or null when the tables do not show it. */
export const overviewLineOf = (department: string): string | null =>
  LINE_OF.get(department.trim().toLowerCase()) ?? null;

/**
 * The specialties the CARE sheet leaves out of OPD billed in "OP to IP without ER" (owner decision
 * 2026-11-23, for Overview only): care.doc bi_doc labels, lower case. Not K21's list, which every
 * other without-ER figure in the app keeps.
 */
export const SHEET_NON_ADMITTING = [
  "anaesthesiology",
  "clinical psychology",
  "dental",
  "dermatology",
  "dietetics",
  "dietician",
  "dietitian",
  "endocrinology",
  "interventional radiology",
  "nuclear medicine",
  "physiotherapy",
  "psychiatry",
] as const;

const day = (d: Date) => d.toISOString().slice(0, 10);
/** The full calendar month before the month the page's dates end in. */
export function overviewPriorMonth(to: string): { from: string; to: string } {
  const y = Number(to.slice(0, 4)),
    m = Number(to.slice(5, 7)) - 1;
  return {
    from: day(new Date(Date.UTC(y, m - 1, 1))),
    to: day(new Date(Date.UTC(y, m, 0))),
  };
}
