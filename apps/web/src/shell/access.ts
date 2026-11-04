import type { Principal } from "@aster/contracts";
import { DEFAULT_SHELL_STATE, normalizeShellState } from "./url-state.js";
import type { ShellAuthority, ShellUrlState, ShellView } from "./types.js";

const BASE_ACCESSIBLE_VIEWS: ShellView[] = [
  "overview",
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "doctor",
];

export const REPORTS_SURFACE_REPORT_IDS = [
  "download-conversion-report",
] as const;
export const REPORTS_SURFACE_EXPORT_IDS = [
  "download-conversion-report",
] as const;

function canReadDashboard(principal: Principal): boolean {
  return principal.permissions.includes("dashboard.read");
}

function canAccessReports(principal: Principal): boolean {
  const reportIds = new Set(principal.scope.reportIds);
  const exportIds = new Set(principal.scope.exportIds);

  return (
    canReadDashboard(principal) &&
    principal.permissions.includes("report.read") &&
    principal.permissions.includes("export.run") &&
    REPORTS_SURFACE_REPORT_IDS.every((reportId) => reportIds.has(reportId)) &&
    REPORTS_SURFACE_EXPORT_IDS.every((exportId) => exportIds.has(exportId))
  );
}

function canAccessSettings(principal: Principal): boolean {
  return (
    canReadDashboard(principal) &&
    principal.scope.admin &&
    principal.permissions.includes("admin.write")
  );
}

function createPrincipalDefaultState(authority: ShellAuthority): ShellUrlState {
  const cluster = authority.clusters[0]?.id ?? null;
  const unit = authority.clusters[0]?.units[0]?.id ?? null;

  return {
    ...DEFAULT_SHELL_STATE,
    scopeLevel: cluster && unit ? "unit" : "group",
    cluster,
    unit,
    doctor: null,
  };
}

export function createAuthorizedShellAuthority(
  authority: ShellAuthority,
  principal: Principal,
): ShellAuthority {
  if (
    authority.group.id === "nonclinical" &&
    (principal.scope.authorizedUnits.length !== 1 ||
      principal.scope.authorizedUnits[0]?.orgId !== "nonclinical" ||
      principal.scope.authorizedUnits[0]?.clusterId !== "sandbox" ||
      principal.scope.authorizedUnits[0]?.unitId !== "unit-1")
  )
    return { ...authority, clusters: [] };
  const allowedTuples = new Set(
    principal.scope.authorizedUnits.map(
      (scope) => `${scope.orgId}::${scope.clusterId}::${scope.unitId}`,
    ),
  );

  return {
    group: authority.group,
    clusters: authority.clusters
      .map((cluster) => ({
        ...cluster,
        units: cluster.units
          .filter((unit) =>
            allowedTuples.has(
              `${authority.group.id}::${cluster.id}::${unit.id}`,
            ),
          )
          .map((unit) => ({
            ...unit,
            doctors: [],
          })),
      }))
      .filter((cluster) => cluster.units.length > 0),
  };
}

export function getAccessibleViews(
  principal: Principal,
  authority?: ShellAuthority,
): ShellView[] {
  if (
    authority?.group.id === "nonclinical" &&
    createAuthorizedShellAuthority(authority, principal).clusters.length === 0
  )
    return [];
  return [
    ...BASE_ACCESSIBLE_VIEWS,
    ...(canAccessReports(principal) ? (["reports"] as const) : []),
    ...(canAccessSettings(principal) ? (["settings"] as const) : []),
  ];
}

export function isViewAccessible(
  view: ShellView,
  principal: Principal,
  authority?: ShellAuthority,
): boolean {
  return getAccessibleViews(principal, authority).includes(view);
}

export function normalizeShellStateForPrincipal(
  state: ShellUrlState,
  authority: ShellAuthority,
  principal: Principal,
): ShellUrlState {
  const scopedAuthority = createAuthorizedShellAuthority(authority, principal);
  const defaultState = createPrincipalDefaultState(scopedAuthority);
  const scopedState =
    scopedAuthority.clusters.length === 0
      ? {
          ...state,
          scopeLevel: "group" as const,
          cluster: null,
          unit: null,
          doctor: null,
        }
      : state;
  const normalized = normalizeShellState(scopedState, scopedAuthority, {
    defaultState,
  });

  if (isViewAccessible(normalized.view, principal, authority)) {
    return normalized;
  }

  return normalizeShellState(
    {
      ...normalized,
      view: defaultState.view,
    },
    scopedAuthority,
    {
      defaultState,
    },
  );
}
