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

function flattenDoctors(units: ShellUnit[]): ShellDoctor[] {
  return units.flatMap((unit) => unit.doctors);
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
          petEnabled: true,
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
          petEnabled: true,
          doctors: [],
        },
      ],
    },
  ],
};

export const SHELL_CLUSTERS = SHELL_AUTHORITY.clusters;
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

export function getUnitById(
  unitId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellUnit | null {
  if (!unitId) {
    return null;
  }

  return (
    flattenUnits(authority.clusters).find((unit) => unit.id === unitId) ?? null
  );
}

export function getDoctorById(
  doctorId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellDoctor | null {
  if (!doctorId) {
    return null;
  }

  return (
    flattenDoctors(flattenUnits(authority.clusters)).find(
      (doctor) => doctor.id === doctorId,
    ) ?? null
  );
}

export function getUnitsForCluster(
  clusterId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellUnit[] {
  const cluster = getClusterById(clusterId, authority);
  return cluster ? cluster.units : flattenUnits(authority.clusters);
}

export function getDoctorsForUnit(
  unitId: string | null,
  authority: ShellAuthority = SHELL_AUTHORITY,
): ShellDoctor[] {
  const unit = getUnitById(unitId, authority);
  return unit ? unit.doctors : [];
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
  const unit =
    selection.scopeLevel === "unit" || selection.scopeLevel === "doctor"
      ? getUnitById(selection.unit, authority)
      : null;
  const doctor =
    selection.scopeLevel === "doctor"
      ? getDoctorById(selection.doctor, authority)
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
