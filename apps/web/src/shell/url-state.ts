import { SHELL_AUTHORITY, SHELL_CLUSTERS, SHELL_UNITS } from "./authority.js";
import { createDefaultDateState, defaultPeriodForDatePreset } from "./date.js";
import { stagePath } from "./stage-path.js";
import type {
  CaseMixKey,
  ChallengeKey,
  DatePresetKey,
  DepartmentKey,
  LeadAgeKey,
  PeriodKey,
  PayorKey,
  RoutePayorKey,
  ShellAuthority,
  ShellCluster,
  ShellDoctor,
  ShellHistoryState,
  ShellScopeSelection,
  ShellUnit,
  ShellUrlState,
  ShellView,
  ScopeLevel,
} from "./types.js";

const VIEWS = new Set<ShellView>([
  "overview",
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
  "settings",
  "doctor",
]);
const SCOPE_LEVELS = new Set<ScopeLevel>([
  "group",
  "cluster",
  "unit",
  "doctor",
]);
const PERIODS = new Set<PeriodKey>(["MTD", "QTD", "YTD", "CUSTOM"]);
const DATE_PRESETS = new Set<DatePresetKey>([
  "custom-range",
  "today",
  "yesterday",
  "last-7-days",
  "last-30-days",
  "this-month",
  "last-month",
  "this-quarter",
  "this-year",
]);
const PAYORS = new Set<PayorKey>(["all", "cti", "non-cti"]);
const CASE_MIXES = new Set<CaseMixKey>(["all", "medical", "surgical"]);
const DEPARTMENTS = new Set<DepartmentKey>(["all"]);
const ROUTE_PAYORS = new Set<RoutePayorKey>([
  "all",
  "cash-self-pay",
  "ehs",
  "cghs",
  "aarogyasri",
  "tpa-star-health",
]);
const LEAD_AGES = new Set<LeadAgeKey>([
  "all",
  "0-1-day",
  "2-7-days",
  "8-14-days",
  "14-days-1-month",
  "more-than-1-month",
]);
const CHALLENGES = new Set<ChallengeKey>([
  "all",
  "no-decision-yet",
  "not-marked",
  "surgery-date-set",
  "awaiting-test-results",
  "awaiting-tpa-approvals",
  "under-mm",
]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_CLUSTER_ID = SHELL_CLUSTERS[0]?.id ?? null;
const DEFAULT_UNIT_ID = SHELL_UNITS[0]?.id ?? null;

type ParseShellOptions = {
  defaultState?: ShellUrlState;
};

export function createDefaultShellState(now: Date = new Date()): ShellUrlState {
  return {
    view: "overview",
    scopeLevel: "unit",
    cluster: DEFAULT_CLUSTER_ID,
    unit: DEFAULT_UNIT_ID,
    doctor: null,
    comparison: "mom",
    payor: "all",
    payorIds: [],
    payorGroupIds: [],
    caseMix: "all",
    basis: "advised",
    department: "all",
    filterDoctor: null,
    filterPayor: "all",
    filterLeadAge: "all",
    filterChallenge: "all",
    ...createDefaultDateState(now),
  };
}

export const DEFAULT_SHELL_STATE: ShellUrlState = createDefaultShellState();

export const DEFAULT_HISTORY_STATE: ShellHistoryState = {
  backView: null,
  backState: null,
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

function parseViewParam(value: string | null): ShellView {
  if (value === "command") {
    return "overview";
  }

  return isAllowed(value, VIEWS) ? value : DEFAULT_SHELL_STATE.view;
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

function getClusters(authority: ShellAuthority): ShellCluster[] {
  return authority.clusters;
}

function getUnits(authority: ShellAuthority): ShellUnit[] {
  return getClusters(authority).flatMap((cluster) => cluster.units);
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
  clusterId?: string | null,
): ShellUnit | null {
  if (!unitId) return null;
  const cluster = clusterId ? findCluster(authority, clusterId) : null;
  return (
    (cluster ? cluster.units : getUnits(authority)).find(
      (unit) => unit.id === unitId,
    ) ?? null
  );
}

function findDoctor(
  doctorId: string | null,
  unit: ShellUnit | null,
): ShellDoctor | null {
  if (!doctorId || !unit) return null;
  return unit.doctors.find((doctor) => doctor.id === doctorId) ?? null;
}

function createDefaultScope(
  authority: ShellAuthority,
  defaultState: ShellUrlState,
): ShellScopeSelection {
  return {
    scopeLevel: "unit",
    cluster: authority.clusters[0]?.id ?? defaultState.cluster,
    unit: authority.clusters[0]?.units[0]?.id ?? defaultState.unit,
    doctor: null,
  };
}

function normalizeScopeSelection(
  selection: ShellScopeSelection,
  authority: ShellAuthority,
  defaultState: ShellUrlState,
): ShellScopeSelection {
  const fallback = createDefaultScope(authority, defaultState);
  const nextScope = { ...fallback, ...selection };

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
    return fallback;
  }

  if (nextScope.scopeLevel === "cluster") {
    return {
      scopeLevel: "cluster",
      cluster: cluster.id,
      unit: null,
      doctor: null,
    };
  }

  const unit = findUnit(authority, nextScope.unit, cluster.id);

  if (!unit || unit.clusterId !== cluster.id) {
    return fallback;
  }

  if (nextScope.scopeLevel === "doctor") {
    const doctor = findDoctor(nextScope.doctor, unit);

    if (!doctor || doctor.unitId !== unit.id) {
      return fallback;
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
  defaultState: ShellUrlState,
): Pick<ShellUrlState, "from" | "to"> {
  if (from > to) {
    return {
      from: defaultState.from,
      to: defaultState.to,
    };
  }

  return { from, to };
}

function hasRoutePayorFilter(view: ShellView): boolean {
  return view === "conversion" || view === "pipeline" || view === "slm";
}

function hasLeadAgeFilter(view: ShellView): boolean {
  return view === "pipeline";
}

function hasChallengeFilter(view: ShellView): boolean {
  return view === "pipeline";
}

function normalizeViewFilters(
  state: ShellUrlState,
  defaultState: ShellUrlState,
): ShellUrlState {
  return {
    ...state,
    period:
      state.datePreset === "custom-range"
        ? "CUSTOM"
        : defaultPeriodForDatePreset(state.datePreset),
    department: defaultState.department,
    filterDoctor: defaultState.filterDoctor,
    filterPayor: hasRoutePayorFilter(state.view)
      ? state.filterPayor
      : defaultState.filterPayor,
    filterLeadAge: hasLeadAgeFilter(state.view)
      ? state.filterLeadAge
      : defaultState.filterLeadAge,
    filterChallenge: hasChallengeFilter(state.view)
      ? state.filterChallenge
      : defaultState.filterChallenge,
  };
}

export function transitionScopeLevel(
  selection: ShellScopeSelection,
  nextScopeLevel: ScopeLevel,
  authority: ShellAuthority,
): ShellScopeSelection {
  const defaultScope = createDefaultScope(authority, DEFAULT_SHELL_STATE);
  const nextSelection = { ...selection, scopeLevel: nextScopeLevel };
  const currentUnit = findUnit(
    authority,
    nextSelection.unit,
    nextSelection.cluster,
  );
  const currentCluster =
    findCluster(authority, nextSelection.cluster) ??
    (currentUnit ? findCluster(authority, currentUnit.clusterId) : null) ??
    findCluster(authority, defaultScope.cluster);

  if (nextScopeLevel === "group") {
    return {
      scopeLevel: "group",
      cluster: null,
      unit: null,
      doctor: null,
    };
  }

  if (!currentCluster) {
    return defaultScope;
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
        findUnit(authority, defaultScope.unit, defaultScope.cluster));

  if (!currentUnitInCluster) {
    return defaultScope;
  }

  if (nextScopeLevel === "unit") {
    return {
      scopeLevel: "unit",
      cluster: currentCluster.id,
      unit: currentUnitInCluster.id,
      doctor: null,
    };
  }

  const currentDoctor = findDoctor(nextSelection.doctor, currentUnitInCluster);
  const currentDoctorInUnit =
    currentDoctor && currentDoctor.unitId === currentUnitInCluster.id
      ? currentDoctor
      : (currentUnitInCluster.doctors[0] ?? null);

  if (!currentDoctorInUnit) {
    return defaultScope;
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
  options: ParseShellOptions = {},
): ShellUrlState {
  const defaultState = options.defaultState ?? DEFAULT_SHELL_STATE;
  const normalizedScope = normalizeScopeSelection(
    {
      scopeLevel: isAllowed(searchParams.get("scopeLevel"), SCOPE_LEVELS)
        ? (searchParams.get("scopeLevel") as ScopeLevel)
        : defaultState.scopeLevel,
      cluster: searchParams.get("cluster"),
      unit: searchParams.get("unit"),
      doctor: searchParams.get("doctor"),
    },
    authority,
    defaultState,
  );

  return normalizeViewFilters(
    {
      view: parseViewParam(searchParams.get("view")),
      ...normalizedScope,
      period: isAllowed(searchParams.get("period"), PERIODS)
        ? (searchParams.get("period") as PeriodKey)
        : defaultState.period,
      comparison: defaultState.comparison,
      datePreset: isAllowed(searchParams.get("datePreset"), DATE_PRESETS)
        ? (searchParams.get("datePreset") as DatePresetKey)
        : defaultState.datePreset,
      ...normalizeDateRange(
        isDate(searchParams.get("from"))
          ? searchParams.get("from")!
          : defaultState.from,
        isDate(searchParams.get("to"))
          ? searchParams.get("to")!
          : defaultState.to,
        defaultState,
      ),
      payor: isAllowed(searchParams.get("payor"), PAYORS)
        ? (searchParams.get("payor") as PayorKey)
        : defaultState.payor,
      payorIds: parseRepeatedValues(searchParams.getAll("payorIds")),
      payorGroupIds: parseRepeatedValues(searchParams.getAll("payorGroupIds")),
      caseMix: isAllowed(searchParams.get("caseMix"), CASE_MIXES)
        ? (searchParams.get("caseMix") as CaseMixKey)
        : defaultState.caseMix,
      basis: defaultState.basis,
      department: isAllowed(searchParams.get("department"), DEPARTMENTS)
        ? (searchParams.get("department") as DepartmentKey)
        : defaultState.department,
      filterDoctor: searchParams.get("filterDoctor"),
      filterPayor: isAllowed(searchParams.get("filterPayor"), ROUTE_PAYORS)
        ? (searchParams.get("filterPayor") as RoutePayorKey)
        : defaultState.filterPayor,
      filterLeadAge: isAllowed(searchParams.get("filterLeadAge"), LEAD_AGES)
        ? (searchParams.get("filterLeadAge") as LeadAgeKey)
        : defaultState.filterLeadAge,
      filterChallenge: isAllowed(
        searchParams.get("filterChallenge"),
        CHALLENGES,
      )
        ? (searchParams.get("filterChallenge") as ChallengeKey)
        : defaultState.filterChallenge,
    },
    defaultState,
  );
}

export function normalizeShellState(
  state: ShellUrlState,
  authority: ShellAuthority,
  options: ParseShellOptions = {},
): ShellUrlState {
  return parseShellUrlState(toSearchParams(state, options), authority, options);
}

export function toSearchParams(
  state: ShellUrlState,
  options: ParseShellOptions = {},
): URLSearchParams {
  const params = new URLSearchParams();
  const defaultState = options.defaultState ?? DEFAULT_SHELL_STATE;
  const normalizedState = normalizeViewFilters(state, defaultState);

  if (normalizedState.view !== defaultState.view) {
    params.set("view", normalizedState.view);
  }

  if (normalizedState.scopeLevel !== defaultState.scopeLevel) {
    params.set("scopeLevel", normalizedState.scopeLevel);
  }

  if (normalizedState.scopeLevel === "cluster" && normalizedState.cluster) {
    params.set("cluster", normalizedState.cluster);
  }

  if (
    normalizedState.scopeLevel === "unit" &&
    normalizedState.cluster &&
    normalizedState.unit
  ) {
    params.set("cluster", normalizedState.cluster);
    params.set("unit", normalizedState.unit);
  }

  if (normalizedState.scopeLevel === "doctor") {
    if (normalizedState.cluster) {
      params.set("cluster", normalizedState.cluster);
    }

    if (normalizedState.unit) {
      params.set("unit", normalizedState.unit);
    }

    if (normalizedState.doctor) {
      params.set("doctor", normalizedState.doctor);
    }
  }

  if (normalizedState.period !== defaultState.period) {
    params.set("period", normalizedState.period);
  }

  if (normalizedState.datePreset !== defaultState.datePreset) {
    params.set("datePreset", normalizedState.datePreset);
  }

  if (normalizedState.from !== defaultState.from) {
    params.set("from", normalizedState.from);
  }

  if (normalizedState.to !== defaultState.to) {
    params.set("to", normalizedState.to);
  }

  if (normalizedState.payor !== defaultState.payor) {
    params.set("payor", normalizedState.payor);
  }

  for (const payorId of normalizedState.payorIds) {
    params.append("payorIds", payorId);
  }

  for (const payorGroupId of normalizedState.payorGroupIds) {
    params.append("payorGroupIds", payorGroupId);
  }

  if (normalizedState.caseMix !== defaultState.caseMix) {
    params.set("caseMix", normalizedState.caseMix);
  }

  if (normalizedState.filterPayor !== defaultState.filterPayor) {
    params.set("filterPayor", normalizedState.filterPayor);
  }

  if (normalizedState.filterLeadAge !== defaultState.filterLeadAge) {
    params.set("filterLeadAge", normalizedState.filterLeadAge);
  }

  if (normalizedState.filterChallenge !== defaultState.filterChallenge) {
    params.set("filterChallenge", normalizedState.filterChallenge);
  }

  return params;
}

export function toUrl(
  state: ShellUrlState,
  options: ParseShellOptions = {},
): string {
  const search = toSearchParams(state, options).toString();
  return stagePath(search ? `/?${search}` : "/");
}

export function readHistoryState(value: unknown): ShellHistoryState {
  if (!value || typeof value !== "object" || !("backView" in value)) {
    return DEFAULT_HISTORY_STATE;
  }
  if (
    value.backView === null &&
    ("backState" in value ? value.backState : null) === null
  ) {
    return DEFAULT_HISTORY_STATE;
  }
  if (
    typeof value.backView !== "string" ||
    !VIEWS.has(value.backView as ShellView) ||
    !("backState" in value) ||
    !value.backState ||
    typeof value.backState !== "object" ||
    Array.isArray(value.backState)
  ) {
    return DEFAULT_HISTORY_STATE;
  }

  const backState = value.backState as Record<string, unknown>;
  const keys = Object.keys(DEFAULT_SHELL_STATE) as (keyof ShellUrlState)[];
  if (
    !keys.every((key) =>
      Array.isArray(DEFAULT_SHELL_STATE[key])
        ? Array.isArray(backState[key]) &&
          backState[key].every((item: unknown) => typeof item === "string")
        : typeof backState[key] === "string" ||
          (backState[key] === null &&
            ["cluster", "unit", "doctor", "filterDoctor"].includes(key)),
    ) ||
    backState.view !== value.backView
  ) {
    return DEFAULT_HISTORY_STATE;
  }

  const normalized = normalizeShellState(
    backState as ShellUrlState,
    SHELL_AUTHORITY,
  );
  if (
    !keys.every(
      (key) =>
        JSON.stringify(backState[key]) === JSON.stringify(normalized[key]),
    )
  ) {
    return DEFAULT_HISTORY_STATE;
  }
  return { backView: value.backView as ShellView, backState: normalized };
}

export function createDoctorDrillState(
  state: ShellUrlState,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellUrlState {
  const normalizedState = normalizeShellState(state, authority);
  const doctorScope = transitionScopeLevel(
    normalizedState,
    "doctor",
    authority,
  );
  const nextScope =
    doctorScope.scopeLevel === "doctor"
      ? doctorScope
      : {
          scopeLevel: normalizedState.scopeLevel,
          cluster: normalizedState.cluster,
          unit: normalizedState.unit,
          doctor: null,
        };

  return normalizeShellState(
    {
      ...normalizedState,
      view: "doctor",
      ...nextScope,
    },
    authority,
  );
}
