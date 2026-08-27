export type FeatureViewMode = "pit" | "trend";

export type ConversionTabKey =
  | "service"
  | "admission"
  | "opp"
  | "linac"
  | "pet-ct"
  | "ct-scan"
  | "mri";

export type AdvisedServiceKey =
  | "opip"
  | "opp"
  | "pet"
  | "ct"
  | "mri"
  | "pharm"
  | "lab";

export type ConversionColumnKey =
  | "department"
  | "opd-billed"
  | "admitted-his"
  | "op-to-ip-conv"
  | "revenue-lacs"
  | "opd-captured"
  | "compliance"
  | "advised-from-captured"
  | "advised-pct"
  | "admitted-from-advised"
  | "converted"
  | "lost-leads"
  | "lost-pct"
  | "pipeline"
  | "pipeline-pct"
  | "pipeline-value-lacs"
  | "spillover-adm";

export type ConversionSortState = {
  key: ConversionColumnKey;
  direction: "asc" | "desc";
};

export type AdvisedSurfaceState = {
  activeService: AdvisedServiceKey;
  isDepartmentOpen: boolean;
};

export type FeatureModalDefinition = {
  key: string;
  title: string;
  subtitle: string;
  bodyTitle: string;
  description: string;
  actionLabel?: string;
};

export const CONVERSION_TAB_KEYS: ConversionTabKey[] = [
  "service",
  "admission",
  "opp",
  "linac",
  "pet-ct",
  "ct-scan",
  "mri",
];

export const ADVISED_SERVICE_KEYS: AdvisedServiceKey[] = [
  "opip",
  "opp",
  "pet",
  "ct",
  "mri",
  "pharm",
  "lab",
];

export const CONVERSION_COLUMNS: Array<{
  key: ConversionColumnKey;
  label: string;
}> = [
  { key: "department", label: "Department" },
  { key: "opd-billed", label: "OPD Billed" },
  { key: "admitted-his", label: "Admitted (HIS)" },
  { key: "op-to-ip-conv", label: "OP To IP Conv %" },
  { key: "revenue-lacs", label: "Revenue (Rs Lacs)" },
  { key: "opd-captured", label: "OPD Captured" },
  { key: "compliance", label: "Compliance %" },
  { key: "advised-from-captured", label: "Advised from Captured" },
  { key: "advised-pct", label: "Advised %" },
  { key: "admitted-from-advised", label: "Admitted from Advised" },
  { key: "converted", label: "Converted %" },
  { key: "lost-leads", label: "Lost Leads" },
  { key: "lost-pct", label: "Lost %" },
  { key: "pipeline", label: "Pipeline" },
  { key: "pipeline-pct", label: "Pipeline %" },
  { key: "pipeline-value-lacs", label: "Pipeline Value (Rs Lacs)" },
  { key: "spillover-adm", label: "Spillover Adm." },
];

export const CONVERSION_COLUMN_KEYS = CONVERSION_COLUMNS.map(
  (column) => column.key,
);

export const CONVERSION_TABS: Array<{
  key: ConversionTabKey;
  label: string;
}> = [
  { key: "service", label: "Service" },
  { key: "admission", label: "Conversion - Admission" },
  { key: "opp", label: "Conversion - OPP" },
  { key: "linac", label: "Conversion - LINAC" },
  { key: "pet-ct", label: "Conversion - PET-CT" },
  { key: "ct-scan", label: "Conversion - CT-Scan" },
  { key: "mri", label: "Conversion - MRI" },
];

export const ADVISED_SERVICES: Array<{
  key: AdvisedServiceKey;
  label: string;
  description: string;
}> = [
  {
    key: "opip",
    label: "OP to IP",
    description: "Admission advised",
  },
  {
    key: "opp",
    label: "OP to Procedures",
    description: "Procedure / surgery advised",
  },
  {
    key: "pet",
    label: "OP to PET-CT",
    description: "PET-CT advised",
  },
  {
    key: "ct",
    label: "OP to CT",
    description: "CT advised",
  },
  {
    key: "mri",
    label: "OP to MRI",
    description: "MRI advised",
  },
  {
    key: "pharm",
    label: "OP to Pharmacy",
    description: "In-house pharmacy advised",
  },
  {
    key: "lab",
    label: "OP to Lab",
    description: "Lab investigations advised",
  },
];

export function createInitialConversionColumnsState(): Set<ConversionColumnKey> {
  return new Set<ConversionColumnKey>();
}

export function getVisibleConversionColumns(
  hiddenColumns: ReadonlySet<ConversionColumnKey>,
): ConversionColumnKey[] {
  return CONVERSION_COLUMNS.filter(
    (column) => !hiddenColumns.has(column.key),
  ).map((column) => column.key);
}

export function toggleFeatureViewMode(
  current: FeatureViewMode,
): FeatureViewMode {
  return current === "pit" ? "trend" : "pit";
}

export function toggleConversionColumn(
  hiddenColumns: ReadonlySet<ConversionColumnKey>,
  columnKey: ConversionColumnKey,
): Set<ConversionColumnKey> {
  if (columnKey === "department") {
    return new Set(hiddenColumns);
  }

  const next = new Set(hiddenColumns);
  if (next.has(columnKey)) {
    next.delete(columnKey);
  } else {
    next.add(columnKey);
  }
  return next;
}

export function createInitialConversionSortState(): ConversionSortState {
  return {
    key: "opd-billed",
    direction: "desc",
  };
}

export function toggleSortDirection(
  current: ConversionSortState,
  key: ConversionColumnKey,
): ConversionSortState {
  if (current.key !== key) {
    return {
      key,
      direction: "desc",
    };
  }

  return {
    key,
    direction: current.direction === "asc" ? "desc" : "asc",
  };
}

export function toggleNamedDrill(
  expanded: ReadonlySet<string>,
  drillKey: string,
): Set<string> {
  const next = new Set(expanded);
  if (next.has(drillKey)) {
    next.delete(drillKey);
  } else {
    next.add(drillKey);
  }
  return next;
}

export function selectAdvisedService(
  current: AdvisedSurfaceState,
  nextService: AdvisedServiceKey,
): AdvisedSurfaceState {
  return {
    ...current,
    activeService: nextService,
    isDepartmentOpen: false,
  };
}
