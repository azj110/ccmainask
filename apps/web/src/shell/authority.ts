/// <reference types="vite/client" />
import type {
  ShellAuthority,
  ShellCluster,
  ShellDoctor,
  ShellScopeSelection,
  ShellUnit,
} from "./types.js";

function flattenUnits(clusters: ShellCluster[]): ShellUnit[] {
  return clusters.flatMap((cluster) => cluster.units);
}

export const SHELL_AUTHORITY: ShellAuthority = {
  group: {
    id: "aster-india",
    label: "Aster India",
  },
  clusters: [
    {
      id: "south",
      label: "South Cluster",
      units: [
        {
          id: "HITECH",
          label: "Hitech City",
          clusterId: "south",
          petEnabled: false,
          doctors: [],
        },
        {
          id: "KOCHI",
          label: "Kochi",
          clusterId: "south",
          petEnabled: false,
          doctors: [],
        },
      ],
    },
    {
      id: "north",
      label: "North Cluster",
      units: [
        {
          id: "DELHI",
          label: "Delhi",
          clusterId: "north",
          petEnabled: false,
          doctors: [],
        },
      ],
    },
  ],
};

export const SHELL_CLUSTERS = SHELL_AUTHORITY.clusters;
export const NONCLINICAL_SHELL_AUTHORITY: ShellAuthority = {
  group: { id: "nonclinical", label: "Nonclinical sandbox" },
  clusters: [
    {
      id: "sandbox",
      label: "Sandbox",
      units: [
        {
          id: "unit-1",
          label: "Synthetic unit 1",
          clusterId: "sandbox",
          petEnabled: false,
          doctors: [],
        },
      ],
    },
  ],
};

const profile = import.meta.env?.VITE_RUNTIME_PROFILE;
if (
  profile !== undefined &&
  profile !== "clinical" &&
  profile !== "nonclinical"
)
  throw new Error("Unsupported web runtime profile");
export const ACTIVE_SHELL_AUTHORITY =
  profile === "nonclinical" ? NONCLINICAL_SHELL_AUTHORITY : SHELL_AUTHORITY;
export const SHELL_UNITS = flattenUnits(SHELL_CLUSTERS);

export function getClusterById(
  clusterId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellCluster | null {
  if (!clusterId) {
    return null;
  }

  return authority.clusters.find((cluster) => cluster.id === clusterId) ?? null;
}

export function getUnitForSelection(
  selection: ShellScopeSelection,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellUnit | null {
  if (selection.scopeLevel !== "unit" && selection.scopeLevel !== "doctor")
    return null;
  const cluster = getClusterById(selection.cluster, authority);
  return cluster?.units.find((unit) => unit.id === selection.unit) ?? null;
}

export function getDoctorById(
  doctorId: string | null,
  unit: ShellUnit | null,
): ShellDoctor | null {
  if (!doctorId || !unit) return null;
  return unit.doctors.find((doctor) => doctor.id === doctorId) ?? null;
}

export function getUnitsForCluster(
  clusterId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellUnit[] {
  const cluster = getClusterById(clusterId, authority);
  return cluster ? cluster.units : flattenUnits(authority.clusters);
}

export function getScopeTrail(
  selection: ShellScopeSelection,
  authority: ShellAuthority = SHELL_AUTHORITY,
): string[] {
  const trail = [authority.group.label];
  const cluster =
    selection.scopeLevel !== "group"
      ? getClusterById(selection.cluster, authority)
      : null;
  const unit = getUnitForSelection(selection, authority);
  const doctor =
    selection.scopeLevel === "doctor"
      ? getDoctorById(selection.doctor, unit)
      : null;

  if (cluster) {
    trail.push(cluster.label);
  }

  if (unit) {
    trail.push(unit.label);
  }

  if (doctor) {
    trail.push(doctor.label);
  }

  return trail;
}
