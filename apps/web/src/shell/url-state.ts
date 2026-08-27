import { SHELL_AUTHORITY, SHELL_CLUSTERS, SHELL_UNITS } from "./authority.js";
import type {
  BasisKey,
  CaseMixKey,
  DepartmentKey,
  PeriodKey,
  PayorKey,
  ShellCluster,
  ShellDoctor,
  ScopeLevel,
  ServiceLineKey,
  ShellAuthority,
  ShellHistoryState,
  ShellScopeSelection,
  ShellUnit,
  ShellUrlState,
  ShellView,
} from "./types.js";

const VIEWS = new Set<ShellView>([
  "overview",
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "doctor",
]);
const SCOPE_LEVELS = new Set<ScopeLevel>([
  "group",
  "cluster",
  "unit",
  "doctor",
]);
const PERIODS = new Set<PeriodKey>(["MTD", "QTD", "YTD", "CUSTOM"]);
const PAYORS = new Set<PayorKey>(["all", "cti", "non-cti"]);
const CASE_MIXES = new Set<CaseMixKey>(["all", "medical", "surgical"]);
const BASES = new Set<BasisKey>(["advised", "op"]);
const DEPARTMENTS = new Set<DepartmentKey>([
  "all",
  "medicine",
  "surgery",
  "cardiology",
]);
const SERVICE_LINES = new Set<ServiceLineKey>(["all", "slm-alpha", "slm-beta"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_CLUSTER_ID = SHELL_CLUSTERS[0]?.id ?? null;
const DEFAULT_UNIT_ID = SHELL_UNITS[0]?.id ?? null;

export const DEFAULT_SHELL_STATE: ShellUrlState = {
  view: "overview",
  scopeLevel: "unit",
  cluster: DEFAULT_CLUSTER_ID,
  unit: DEFAULT_UNIT_ID,
  doctor: null,
  period: "MTD",
  from: "2026-07-01",
  to: "2026-07-04",
  payor: "all",
  payorIds: [],
  payorGroupIds: [],
  caseMix: "all",
  basis: "advised",
  department: "all",
  serviceLine: "all",
};

export const DEFAULT_HISTORY_STATE: ShellHistoryState = {
  backView: null,
};

function isAllowed<T extends string>(
  value: string | null,
  allowlist: Set<T>,
): value is T {
  return value !== null && allowlist.has(value as T);
}

function isDate(value: string | null): value is string {
  if (value === null || !DATE_RE.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const utcDate = new Date(Date.UTC(year, month - 1, day));

  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

function parseRepeatedValues(values: string[]): string[] {
  const normalized: string[] = [];

  for (const value of values) {
    const trimmed = value.trim();

    if (!trimmed) {
      continue;
    }

    normalized.push(trimmed);
  }

  return normalized;
}

function getDefaultClusterId(authority: ShellAuthority): string | null {
  return authority.clusters[0]?.id ?? DEFAULT_CLUSTER_ID;
}

function getDefaultUnitId(authority: ShellAuthority): string | null {
  return authority.clusters[0]?.units[0]?.id ?? DEFAULT_UNIT_ID;
}

function getClusters(authority: ShellAuthority): ShellCluster[] {
  return authority.clusters;
}

function getUnits(authority: ShellAuthority): ShellUnit[] {
  return getClusters(authority).flatMap((cluster) => cluster.units);
}

function getDoctors(authority: ShellAuthority): ShellDoctor[] {
  return getUnits(authority).flatMap((unit) => unit.doctors);
}

function findCluster(
  authority: ShellAuthority,
  clusterId: string | null,
): ShellCluster | null {
  if (!clusterId) {
    return null;
  }

  return (
    getClusters(authority).find((cluster) => cluster.id === clusterId) ?? null
  );
}

function findUnit(
  authority: ShellAuthority,
  unitId: string | null,
): ShellUnit | null {
  if (!unitId) {
    return null;
  }

  return getUnits(authority).find((unit) => unit.id === unitId) ?? null;
}

function findDoctor(
  authority: ShellAuthority,
  doctorId: string | null,
): ShellDoctor | null {
  if (!doctorId) {
    return null;
  }

  return getDoctors(authority).find((doctor) => doctor.id === doctorId) ?? null;
}

function defaultScope(authority: ShellAuthority): ShellScopeSelection {
  return {
    scopeLevel: DEFAULT_SHELL_STATE.scopeLevel,
    cluster: getDefaultClusterId(authority),
    unit: getDefaultUnitId(authority),
    doctor: DEFAULT_SHELL_STATE.doctor,
  };
}

function normalizeScopeSelection(
  selection: ShellScopeSelection,
  authority: ShellAuthority,
): ShellScopeSelection {
  const nextScope = { ...defaultScope(authority), ...selection };

  if (nextScope.scopeLevel === "group") {
    return {
      scopeLevel: "group",
      cluster: null,
      unit: null,
      doctor: null,
    };
  }

  const cluster = findCluster(authority, nextScope.cluster);

  if (!cluster) {
    return defaultScope(authority);
  }

  if (nextScope.scopeLevel === "cluster") {
    return {
      scopeLevel: "cluster",
      cluster: cluster.id,
      unit: null,
      doctor: null,
    };
  }

  const unit = findUnit(authority, nextScope.unit);

  if (!unit || unit.clusterId !== cluster.id) {
    return defaultScope(authority);
  }

  if (nextScope.scopeLevel === "doctor") {
    const doctor = findDoctor(authority, nextScope.doctor);

    if (!doctor || doctor.unitId !== unit.id) {
      return defaultScope(authority);
    }

    return {
      scopeLevel: "doctor",
      cluster: cluster.id,
      unit: unit.id,
      doctor: doctor.id,
    };
  }

  return {
    scopeLevel: "unit",
    cluster: cluster.id,
    unit: unit.id,
    doctor: null,
  };
}

function normalizeDateRange(
  from: string,
  to: string,
): Pick<ShellUrlState, "from" | "to"> {
  if (from > to) {
    return {
      from: DEFAULT_SHELL_STATE.from,
      to: DEFAULT_SHELL_STATE.to,
    };
  }

  return { from, to };
}

export function transitionScopeLevel(
  selection: ShellScopeSelection,
  nextScopeLevel: ScopeLevel,
  authority: ShellAuthority,
): ShellScopeSelection {
  const nextSelection = { ...selection, scopeLevel: nextScopeLevel };
  const currentDoctor = findDoctor(authority, nextSelection.doctor);
  const currentUnit = findUnit(authority, nextSelection.unit);
  const currentCluster =
    findCluster(authority, nextSelection.cluster) ??
    (currentUnit ? findCluster(authority, currentUnit.clusterId) : null) ??
    findCluster(authority, getDefaultClusterId(authority));

  if (nextScopeLevel === "group") {
    return {
      scopeLevel: "group",
      cluster: null,
      unit: null,
      doctor: null,
    };
  }

  if (!currentCluster) {
    return defaultScope(authority);
  }

  if (nextScopeLevel === "cluster") {
    return {
      scopeLevel: "cluster",
      cluster: currentCluster.id,
      unit: null,
      doctor: null,
    };
  }

  const currentUnitInCluster =
    currentUnit && currentUnit.clusterId === currentCluster.id
      ? currentUnit
      : (currentCluster.units[0] ??
        findUnit(authority, getDefaultUnitId(authority)));

  if (!currentUnitInCluster) {
    return defaultScope(authority);
  }

  if (nextScopeLevel === "unit") {
    return {
      scopeLevel: "unit",
      cluster: currentCluster.id,
      unit: currentUnitInCluster.id,
      doctor: null,
    };
  }

  const currentDoctorInUnit =
    currentDoctor && currentDoctor.unitId === currentUnitInCluster.id
      ? currentDoctor
      : (currentUnitInCluster.doctors[0] ?? null);

  if (!currentDoctorInUnit) {
    return defaultScope(authority);
  }

  return {
    scopeLevel: "doctor",
    cluster: currentCluster.id,
    unit: currentUnitInCluster.id,
    doctor: currentDoctorInUnit.id,
  };
}

export function parseShellUrlState(
  searchParams: URLSearchParams,
  authority: ShellAuthority,
): ShellUrlState {
  const base = { ...DEFAULT_SHELL_STATE };
  const normalizedScope = normalizeScopeSelection(
    {
      scopeLevel: isAllowed(searchParams.get("scopeLevel"), SCOPE_LEVELS)
        ? (searchParams.get("scopeLevel") as ScopeLevel)
        : DEFAULT_SHELL_STATE.scopeLevel,
      cluster: searchParams.get("cluster"),
      unit: searchParams.get("unit"),
      doctor: searchParams.get("doctor"),
    },
    authority,
  );

  return {
    view: isAllowed(searchParams.get("view"), VIEWS)
      ? (searchParams.get("view") as ShellView)
      : base.view,
    ...normalizedScope,
    period: isAllowed(searchParams.get("period"), PERIODS)
      ? (searchParams.get("period") as PeriodKey)
      : base.period,
    ...normalizeDateRange(
      isDate(searchParams.get("from")) ? searchParams.get("from")! : base.from,
      isDate(searchParams.get("to")) ? searchParams.get("to")! : base.to,
    ),
    payor: isAllowed(searchParams.get("payor"), PAYORS)
      ? (searchParams.get("payor") as PayorKey)
      : base.payor,
    payorIds: parseRepeatedValues(searchParams.getAll("payorIds")),
    payorGroupIds: parseRepeatedValues(searchParams.getAll("payorGroupIds")),
    caseMix: isAllowed(searchParams.get("caseMix"), CASE_MIXES)
      ? (searchParams.get("caseMix") as CaseMixKey)
      : base.caseMix,
    basis: isAllowed(searchParams.get("basis"), BASES)
      ? (searchParams.get("basis") as BasisKey)
      : base.basis,
    department: isAllowed(searchParams.get("department"), DEPARTMENTS)
      ? (searchParams.get("department") as DepartmentKey)
      : base.department,
    serviceLine: isAllowed(searchParams.get("serviceLine"), SERVICE_LINES)
      ? (searchParams.get("serviceLine") as ServiceLineKey)
      : base.serviceLine,
  };
}

export function normalizeShellState(
  state: ShellUrlState,
  authority: ShellAuthority,
): ShellUrlState {
  return parseShellUrlState(toSearchParams(state), authority);
}

export function toSearchParams(state: ShellUrlState): URLSearchParams {
  const params = new URLSearchParams();

  if (state.view !== DEFAULT_SHELL_STATE.view) {
    params.set("view", state.view);
  }

  if (state.scopeLevel !== DEFAULT_SHELL_STATE.scopeLevel) {
    params.set("scopeLevel", state.scopeLevel);
  }

  if (state.scopeLevel === "cluster") {
    if (state.cluster) {
      params.set("cluster", state.cluster);
    }
  }

  if (state.scopeLevel === "unit") {
    if (state.cluster && state.unit) {
      params.set("cluster", state.cluster);
      params.set("unit", state.unit);
    }
  }

  if (state.scopeLevel === "doctor") {
    if (state.cluster) {
      params.set("cluster", state.cluster);
    }

    if (state.unit) {
      params.set("unit", state.unit);
    }

    if (state.doctor) {
      params.set("doctor", state.doctor);
    }
  }

  if (state.period !== DEFAULT_SHELL_STATE.period) {
    params.set("period", state.period);
  }

  if (state.from !== DEFAULT_SHELL_STATE.from) {
    params.set("from", state.from);
  }

  if (state.to !== DEFAULT_SHELL_STATE.to) {
    params.set("to", state.to);
  }

  if (state.payor !== DEFAULT_SHELL_STATE.payor) {
    params.set("payor", state.payor);
  }

  for (const payorId of state.payorIds) {
    params.append("payorIds", payorId);
  }

  for (const payorGroupId of state.payorGroupIds) {
    params.append("payorGroupIds", payorGroupId);
  }

  if (state.caseMix !== DEFAULT_SHELL_STATE.caseMix) {
    params.set("caseMix", state.caseMix);
  }

  if (state.basis !== DEFAULT_SHELL_STATE.basis) {
    params.set("basis", state.basis);
  }

  if (state.department !== DEFAULT_SHELL_STATE.department) {
    params.set("department", state.department);
  }

  if (state.serviceLine !== DEFAULT_SHELL_STATE.serviceLine) {
    params.set("serviceLine", state.serviceLine);
  }

  return params;
}

export function toUrl(state: ShellUrlState): string {
  const search = toSearchParams(state).toString();
  return search ? `/?${search}` : "/";
}

export function readHistoryState(value: unknown): ShellHistoryState {
  if (
    value &&
    typeof value === "object" &&
    "backView" in value &&
    (value.backView === null ||
      (typeof value.backView === "string" &&
        VIEWS.has(value.backView as ShellView)))
  ) {
    return {
      backView: value.backView as ShellView | null,
    };
  }

  return DEFAULT_HISTORY_STATE;
}

export function createDoctorDrillState(state: ShellUrlState): ShellUrlState {
  return normalizeShellState(
    {
      ...state,
      view: "doctor",
      ...transitionScopeLevel(state, "doctor", SHELL_AUTHORITY),
    },
    SHELL_AUTHORITY,
  );
}
