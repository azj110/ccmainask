import { loadExport, EXPORT_MAX_ROWS } from "../data/drill.js";
import { RULES_CUTOVER } from "../data/cohort.js";
import type { DrillFilter } from "../data/drill-filter.js";
import { loadMetrics } from "../data/engine.js";
import { buildPayload, FLASH_HEADERS } from "../data/payload.js";
import { reportMatrix } from "./report-matrix.js";
import { loadSection } from "../data/sections.js";
import type { OctaProfile } from "../platform-routes.js";
import { UNITS, UNIT_BY_KEY } from "../units.js";
import { deps, istDate } from "./store.js";
import type { Cell } from "./xlsx.js";

/** PRD/spec section H datasets. Every table is re-queried server-side under authorized scope. */
export const DATASETS = {
  pipeline: { label: "Pipeline UHID list", page: "pipeline", shape: "patient" },
  olderOpen: { label: "Older open leads", page: "pipeline", shape: "patient" },
  // The Pipeline page's patient list at one focus (owner-approved mockup, 2026-12-02).
  pipelineFocus: {
    label: "Pipeline patient list",
    page: "pipeline",
    shape: "patient",
  },
  lost: { label: "Lost leads", page: "conversion", shape: "patient" },
  recon: {
    label: "Admission reconciliation",
    page: "conversion",
    shape: "patient",
  },
  billedNotCap: {
    label: "Billed, not captured",
    page: "compliance",
    shape: "patient",
  },
  billedVisits: {
    label: "OPD billed visits",
    page: "reports",
    shape: "patient",
  },
  capNotBilled: {
    label: "Captured, not billed",
    page: "compliance",
    shape: "patient",
  },
  neverCalled: { label: "Never called", page: "slm", shape: "patient" },
  calls: { label: "SLM calls", page: "slm", shape: "patient" },
  converted: { label: "SLM converted", page: "slm", shape: "patient" },
  opp: { label: "OPP patient list", page: "conversion", shape: "patient" },
  billed: { label: "OPD billed", page: "conversion", shape: "patient" },
  captured: { label: "OPD captured", page: "conversion", shape: "patient" },
  advised: { label: "Advised patients", page: "advised", shape: "patient" },
  admitted: {
    label: "Converted patients",
    page: "conversion",
    shape: "patient",
  },
  conversion: {
    label: "Conversion report",
    page: "conversion",
    shape: "doctor",
  },
  flash: { label: "Flash report", page: "reports", shape: "report" },
  mom: { label: "Month-on-month", page: "reports", shape: "report" },
  opportunity: {
    label: "Opportunity report",
    page: "conversion",
    shape: "report",
  },
} as const;
export type DatasetKey = keyof typeof DATASETS;
export const DATASET_KEYS = Object.keys(DATASETS) as [
  DatasetKey,
  ...DatasetKey[],
];
export const CUSTOM_SOURCES = ["mom", "flash", "conversion"] as const;
export const CUSTOM_REPORT = { label: "Custom report", page: "reports" };

export type Table = {
  columns: string[];
  rows: Cell[][];
  status: "available" | "partial";
  reason?: string;
};
export class DatasetFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(code);
  }
}
const unavailable = (reason?: string) =>
  new DatasetFailure("source_unavailable", 503, reason);

/** The 15 fields signed off on 2026-10-16, with the labels from build/screens drill.ts. */
export const PATIENT_FIELDS: [key: string, label: string][] = [
  ["uhid", "UHID"],
  ["name", "Patient"],
  ["date", "Date"],
  ["unit", "Unit"],
  ["department", "Department"],
  ["doctor", "Doctor"],
  ["slm", "SLM"],
  ["payor", "Payor"],
  ["leadAge", "Lead age"],
  ["estimate", "Estimate amount"],
  ["reason", "Challenge or lost reason"],
  ["status", "Status"],
  ["lastActivity", "Last activity date"],
  ["remarks", "Remarks"],
  ["nextFollowUp", "Next follow-up date"],
];
const NON_PHI_REASONS = ["Aged out", "Hospital lost"];

export type PatientRow = Record<string, unknown>;
export type PatientRead = {
  rows: PatientRow[];
  /** A mapped list's own columns, after the signed-off ones. */
  extraFields?: readonly { key: string; label: string }[];
  /** The list's own columns (drill listColumns), as its popup shows them. Absent: the agreed 15 and extras. */
  fields?: readonly { key: string; label: string }[];
  status: "available" | "partial";
  reason?: string;
};

/** Cached per request so a personalised multi-send reads the source only once. */
export async function readPatientRows(
  kind: DatasetKey,
  filter: DrillFilter,
  patientDetail: boolean,
  check: () => void = () => undefined,
): Promise<PatientRead> {
  const result = await loadExport(filter, kind, patientDetail);
  if (
    !result ||
    !Array.isArray(result.rows) ||
    !["available", "partial"].includes(result.status)
  )
    throw unavailable(result?.reason);
  if (result.rows.length > EXPORT_MAX_ROWS)
    throw new DatasetFailure("export_limit_exceeded", 413);
  const captured = new Set(
    filter.unitKeys.map((key) =>
      UNIT_BY_KEY.get(key)!.captured.trim().toLowerCase(),
    ),
  );
  const rows = result.rows.map((raw) => {
    check();
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw unavailable();
    const row = raw as PatientRow;
    if (
      typeof row.unit !== "string" ||
      !captured.has(row.unit.trim().toLowerCase()) ||
      (filter.doctor !== undefined && row.doctor !== filter.doctor) ||
      (filter.department !== undefined && row.department !== filter.department)
    )
      throw new DatasetFailure("source_scope_denied", 403);
    return row;
  });
  return {
    rows,
    ...(result.extraFields ? { extraFields: result.extraFields } : {}),
    ...(result.fields ? { fields: result.fields } : {}),
    status: result.status as PatientRead["status"],
    ...(result.reason ? { reason: result.reason } : {}),
  };
}

export const patientCell = (
  key: string,
  row: PatientRow,
  patientDetail: boolean,
) => {
  let value = row[key];
  if (value instanceof Date) {
    // pg's DATE parser uses local midnight; UTC conversion shifts IST dates.
    if (!Number.isFinite(value.getTime())) throw unavailable();
    value = [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
    ].join("-");
  }
  if (!patientDetail && (key === "uhid" || key === "name" || key === "remarks"))
    value = null;
  if (
    !patientDetail &&
    key === "reason" &&
    !NON_PHI_REASONS.includes(String(value))
  )
    value = null;
  if (value != null && typeof value !== "string" && typeof value !== "number")
    throw unavailable();
  return value as Cell;
};

/** The list's columns (the agreed 15 and its extras, or a short list's six). Rows carry only whitelisted fields; a field the source omits is blank. */
export function patientTable(read: PatientRead, patientDetail: boolean): Table {
  const fields: [string, string][] = read.fields
    ? read.fields.map(({ key, label }): [string, string] => [key, label])
    : [
        ...PATIENT_FIELDS,
        ...(read.extraFields ?? []).map(({ key, label }): [string, string] => [
          key,
          label,
        ]),
      ];
  return {
    columns: fields.map(([, label]) => label),
    rows: read.rows.map((row) =>
      fields.map(([key]) => patientCell(key, row, patientDetail)),
    ),
    status: read.status,
    ...(read.reason ? { reason: read.reason } : {}),
  };
}

const percent = (n: number, d: number) =>
  d === 0 ? null : Math.round((n / d) * 10000) / 100;
// The Conversion report's columns, as the page shows them (review 2026-12-03: the file had only nine).
// The first nine keep their names, so saved custom reports still find them.
const DOCTOR_COLUMNS = [
  "Unit",
  "Department",
  "Doctor",
  "Captured",
  "Advised",
  "Advised %",
  "Admitted",
  "Conversion %",
  "Lost",
  "OPD Billed",
  "Admitted (HIS)",
  "OP to IP % (overall, with ER)",
  "Capture %",
  "Lost %",
  "Spillover admissions",
  "Pipeline (these dates)",
  "Pipeline value (₹ lakhs, these dates)",
];

/**
 * The Conversion report file: the page's own section, one row per doctor, every column the report has.
 * As the data route reads that section: COPC's conversion comes with Banjara, its OPD volume masked
 * unless the user may see COPC.
 */
async function doctorTable(
  filter: DrillFilter,
  profile: OctaProfile,
): Promise<Table> {
  const copc = UNITS.find((u) => u.conversionInto === "banjara")!.key;
  const unitKeys =
    !filter.split &&
    filter.unitKeys.includes("banjara") &&
    !filter.unitKeys.includes(copc)
      ? [...filter.unitKeys, copc]
      : filter.unitKeys;
  const section = await loadSection(
    "conversion",
    { ...filter, unitKeys },
    {
      maskOpdVolume:
        unitKeys.includes(copc) && !profile.unitKeys.includes(copc),
    },
  ).catch(() => {
    throw unavailable("Conversion source unavailable");
  });
  const conversion = (
    section.patch.db as { conversion?: Record<string, unknown> } | undefined
  )?.conversion;
  const deptDoctors = conversion?.deptDoctors as
    | Record<string, unknown[][]>
    | undefined;
  if (!deptDoctors)
    throw unavailable(
      "Department and doctor conversion is unavailable for this selection",
    );
  // The dates' pipeline by department and doctor: [dept, doctor, group, open, ₹ L, unpriced, ...].
  const period = (
    conversion?.periodPipeline as { rows?: unknown[][] } | null | undefined
  )?.rows;
  const open = new Map<string, { n: number; v: number | null }>();
  for (const r of period ?? []) {
    const key = `${r[0]}|${r[1]}`;
    const was = open.get(key) ?? { n: 0, v: null };
    const v = typeof r[4] === "number" ? r[4] : null;
    open.set(key, {
      n: was.n + (Number(r[3]) || 0),
      v: v === null ? was.v : (was.v ?? 0) + v,
    });
  }
  const label =
    filter.unitKeys.length === 1
      ? (UNITS.find((u) => u.key === filter.unitKeys[0])?.label ?? "")
      : `${filter.unitKeys.length} hospitals`;
  const cell = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const rows: Cell[][] = [];
  for (const [department, doctors] of Object.entries(deptDoctors)) {
    if (
      (filter.deptLabel !== undefined && department !== filter.deptLabel) ||
      (filter.deptLabels !== undefined &&
        !filter.deptLabels.includes(department))
    )
      continue;
    for (const d of doctors) {
      const doctor = String(d[0] ?? "");
      if (
        (filter.doctorLabel !== undefined && doctor !== filter.doctorLabel) ||
        (filter.doctorLabels !== undefined &&
          !filter.doctorLabels.includes(doctor))
      )
        continue;
      const pipe = period ? open.get(`${department}|${doctor}`) : null;
      rows.push([
        label,
        department,
        doctor,
        cell(d[4]),
        cell(d[6]),
        cell(d[7]),
        cell(d[8]),
        cell(d[9]),
        cell(d[10]),
        cell(d[1]),
        cell(d[2]),
        cell(d[3]),
        cell(d[5]),
        cell(d[11]),
        cell(d[12]),
        period ? (pipe?.n ?? 0) : null,
        period ? (pipe?.v ?? null) : null,
      ]);
    }
  }
  return { columns: DOCTOR_COLUMNS, rows, status: "available" };
}

/**
 * Flash and MoM files (owner decision 2026-12-02): the Reports page's own rows and figures, so every
 * doctor with OPD billed in the dates is in the file, with billed, pipeline and OP to IP filled. As the
 * data route reads that section: COPC's conversion comes with Banjara, its OPD volume masked unless
 * the user may see COPC.
 */
async function reportsSectionGrid(
  dataset: "flash" | "mom",
  filter: DrillFilter,
  profile: OctaProfile,
): Promise<{ headers: unknown; rows: unknown }> {
  const copc = UNITS.find((u) => u.conversionInto === "banjara")!.key;
  const unitKeys =
    !filter.split &&
    filter.unitKeys.includes("banjara") &&
    !filter.unitKeys.includes(copc)
      ? [...filter.unitKeys, copc]
      : filter.unitKeys;
  const section = await loadSection(
    "reports",
    { ...filter, unitKeys },
    {
      maskOpdVolume:
        unitKeys.includes(copc) && !profile.unitKeys.includes(copc),
    },
  );
  const reports = section.patch.reports as Record<string, unknown> | undefined;
  return dataset === "mom"
    ? { headers: reports?.momHeaders, rows: reports?.momData }
    : { headers: FLASH_HEADERS, rows: reports?.flash };
}

/** OPP, and a doctor's own Flash or MoM (the engine's doctor scope), from the page payload. */
async function payloadGrid(
  dataset: "flash" | "mom" | "opportunity",
  filter: DrillFilter,
  profile: OctaProfile,
): Promise<{ headers: unknown; rows: unknown }> {
  const payload = buildPayload(
    await loadMetrics(filter, true),
    filter,
    profile,
    "MoM",
    istDate(deps.now()),
  ) as unknown as {
    reports?: Record<string, unknown>;
    opp?: Record<string, unknown>;
  };
  return dataset === "mom"
    ? {
        headers: payload.reports?.momHeaders,
        rows: payload.reports?.momData,
      }
    : dataset === "flash"
      ? {
          headers: payload.reports?.flashHeaders,
          rows: payload.reports?.flash,
        }
      : { headers: payload.opp?.leakHeaders, rows: payload.opp?.leak };
}

/**
 * Which rows a Flash or MoM file holds (owner decision 2026-12-03: reported periods do not change).
 * A file whose dates end before RULES_CUTOVER keeps the rows it was reported with, the engine's lead
 * grain (mapped doctors with captured leads, as before the 2 Dec change); a file reaching the cut-over
 * holds the Reports page's rows. Decided per file by its last day, not split by day: a row's rates,
 * LMTD comparison, month columns and as-on-today pipeline come from one read of the whole window, so
 * two halves could not be added back into one row.
 */
export const reportsPageRows = (filter: { to: string }) =>
  filter.to >= RULES_CUTOVER;

/** Payload report grids are data-lane owned. Until they are populated these exports fail closed. */
async function reportTable(
  dataset: "flash" | "mom" | "opportunity",
  filter: DrillFilter,
  profile: OctaProfile,
): Promise<Table> {
  const gap = () =>
    unavailable(
      `${DATASETS[dataset].label} is not yet available from a validated source`,
    );
  let grid: { headers: unknown; rows: unknown };
  try {
    grid =
      dataset !== "opportunity" &&
      filter.doctor === undefined &&
      reportsPageRows(filter)
        ? await reportsSectionGrid(dataset, filter, profile)
        : await payloadGrid(dataset, filter, profile);
  } catch {
    throw gap();
  }
  const { headers } = grid;
  const rows =
    Array.isArray(grid.rows) && dataset !== "opportunity"
      ? (grid.rows as unknown[][]).filter(
          (row) =>
            !Array.isArray(row) ||
            ((filter.deptLabel === undefined || row[0] === filter.deptLabel) &&
              (filter.doctorLabel === undefined ||
                row[1] === filter.doctorLabel) &&
              (filter.deptLabels === undefined ||
                filter.deptLabels.includes(String(row[0]))) &&
              (filter.doctorLabels === undefined ||
                filter.doctorLabels.includes(String(row[1])))),
        )
      : grid.rows;
  if (
    !Array.isArray(headers) ||
    !headers.length ||
    !Array.isArray(rows) ||
    !rows.length ||
    headers.some((h) => typeof h !== "string") ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.some(
          (c) => c !== null && typeof c !== "string" && typeof c !== "number",
        ),
    )
  )
    throw gap();
  return {
    columns: headers as string[],
    // Flash and MoM read as the page draws them: departments once, with totals (report-matrix.ts).
    rows:
      dataset === "opportunity"
        ? (rows as Cell[][])
        : (reportMatrix(headers as string[], rows as Cell[][]) as Cell[][]),
    status: "available",
  };
}

export function selectColumns(table: Table, columns?: string[]): Table {
  if (!columns?.length) return table;
  const indexes = columns.map((name) => table.columns.indexOf(name));
  if (indexes.some((i) => i < 0))
    throw new DatasetFailure("invalid_columns", 400);
  return {
    ...table,
    columns,
    rows: table.rows.map((row) => indexes.map((i) => row[i])),
  };
}

export type DatasetRequest = {
  dataset: DatasetKey;
  filter: DrillFilter;
  patientDetail: boolean;
  profile: OctaProfile;
  columns?: string[];
  check?: () => void;
};

export async function loadDatasetTable(r: DatasetRequest): Promise<Table> {
  const shape = DATASETS[r.dataset].shape;
  const table =
    shape === "patient"
      ? patientTable(
          await readPatientRows(r.dataset, r.filter, r.patientDetail, r.check),
          r.patientDetail,
        )
      : shape === "doctor"
        ? await doctorTable(r.filter, r.profile)
        : await reportTable(
            r.dataset as "flash" | "mom" | "opportunity",
            r.filter,
            r.profile,
          );
  if (table.rows.length > EXPORT_MAX_ROWS)
    throw new DatasetFailure("export_limit_exceeded", 413);
  return selectColumns(table, r.columns);
}

const AS_ON_TODAY: readonly string[] = ["pipeline", "olderOpen"];
/** A Pipeline focus in the page's words: "Under work › CTI › Surgical, 15-30 days". */
const focusLabel = (text: string) => {
  const [track, depth, band] = text.split(".");
  return [
    [
      track === "never" ? "Never worked" : "Under work",
      ...["CTI", "Surgical", "CONGO", "Rs 1.5 L+"].slice(0, Number(depth)),
    ].join(" > "),
    band === "all"
      ? "all ages"
      : band === "0"
        ? "under 1 day"
        : band === "30+"
          ? "over 30 days"
          : `${band} days`,
  ].join(", ");
};

/** The workbook's internal header lines: title, unit, period, every applied filter, data status. */
export function exportMeta(input: {
  title: string;
  dataset: string;
  filter: DrillFilter;
  status: Table["status"];
  reason?: string | undefined;
}): string[] {
  const { filter: f } = input;
  const today = istDate(deps.now());
  const filters = [
    `Payor=${f.payor}`,
    `Case mix=${f.casemix}`,
    `Base=${f.base}`,
    ...(f.specialty && f.specialty !== "All"
      ? [`Specialty=${f.specialty}`]
      : []),
    ...(f.doctor !== undefined ? [`Doctor=${f.doctor}`] : []),
    ...(f.department !== undefined ? [`Department=${f.department}`] : []),
    ...(f.ageSubset !== undefined ? [`Age=${f.ageSubset}`] : []),
    ...(f.challenge !== undefined ? [`Challenge=${f.challenge}`] : []),
    ...(f.reasonGroup !== undefined ? [`Lost reason=${f.reasonGroup}`] : []),
    ...(f.procedure !== undefined ? [`Procedure=${f.procedure}`] : []),
    ...(f.deptLabel !== undefined ? [`Department=${f.deptLabel}`] : []),
    ...(f.doctorLabel !== undefined ? [`Doctor=${f.doctorLabel}`] : []),
    ...(f.deptLabels !== undefined
      ? [`Departments=${f.deptLabels.join(", ")}`]
      : []),
    ...(f.doctorLabels !== undefined
      ? [`Doctors=${f.doctorLabels.join(", ")}`]
      : []),
    ...(f.focus !== undefined ? [`Focus=${focusLabel(f.focus)}`] : []),
    ...(f.slm !== undefined ? [`SLM=${f.slm}`] : []),
    ...(f.service !== undefined ? [`Service=${f.service}`] : []),
    ...(f.adviceFlag !== undefined ? [`Advised for=${f.adviceFlag}`] : []),
    ...(f.payorName !== undefined ? [`Payor name=${f.payorName}`] : []),
    ...(f.admissionType !== undefined
      ? [`Admission type=${f.admissionType}`]
      : []),
    ...(f.estimateGiven !== undefined
      ? [`Estimate given=${f.estimateGiven}`]
      : []),
    ...(f.leadAge !== undefined ? [`Lead age=${f.leadAge}`] : []),
    ...(f.listDepartment !== undefined
      ? [`Department=${f.listDepartment}`]
      : []),
    ...(f.listDepartments !== undefined
      ? [`Departments=${f.listDepartments.join(", ")}`]
      : []),
    ...(f.listDoctors !== undefined
      ? [`Doctors=${f.listDoctors.join(", ")}`]
      : []),
    ...(f.listStatus !== undefined ? [`Status=${f.listStatus}`] : []),
    ...(f.listSource !== undefined ? [`Source=${f.listSource}`] : []),
    // A count only: the rows themselves are the selection.
    ...(f.uhids !== undefined ? [`Selected patients=${f.uhids.length}`] : []),
    ...(f.exceptUhids !== undefined
      ? [`Unticked patients=${f.exceptUhids.length}`]
      : []),
  ];
  return [
    `Command Center: ${input.title}`,
    `Unit: ${f.unitKeys.map((key) => UNIT_BY_KEY.get(key)!.label).join(", ")}`,
    AS_ON_TODAY.includes(input.dataset)
      ? `Period: As on ${today} (open position; the date filter does not apply)`
      : input.dataset === "pipelineFocus"
        ? `Period: Advised ${f.from} to ${f.to}, still open on ${today}`
        : `Period: ${f.from} to ${f.to}`,
    `Filters: ${filters.join("; ")}`,
    `Generated: ${today} IST`,
    ...(input.status === "partial"
      ? [`Data status: Partial. ${input.reason ?? ""}`.trim()]
      : []),
  ];
}
