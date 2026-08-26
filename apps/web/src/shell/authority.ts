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
    id: "group-aster",
    label: "Authorized Group",
  },
  clusters: [
    {
      id: "cluster-alpha",
      label: "Cluster Alpha",
      units: [
        {
          id: "unit-01",
          label: "Unit 01",
          clusterId: "cluster-alpha",
          petEnabled: true,
          doctors: [
            {
              id: "doctor-01",
              label: "Doctor 01",
              unitId: "unit-01",
            },
          ],
        },
        {
          id: "unit-02",
          label: "Unit 02",
          clusterId: "cluster-alpha",
          petEnabled: false,
          doctors: [
            {
              id: "doctor-02",
              label: "Doctor 02",
              unitId: "unit-02",
            },
          ],
        },
      ],
    },
    {
      id: "cluster-beta",
      label: "Cluster Beta",
      units: [
        {
          id: "unit-03",
          label: "Unit 03",
          clusterId: "cluster-beta",
          petEnabled: true,
          doctors: [
            {
              id: "doctor-03",
              label: "Doctor 03",
              unitId: "unit-03",
            },
          ],
        },
      ],
    },
  ],
};

export const SHELL_CLUSTERS = SHELL_AUTHORITY.clusters;
export const SHELL_UNITS = flattenUnits(SHELL_CLUSTERS);
export const SHELL_DOCTORS = flattenDoctors(SHELL_UNITS);

export function getClusterById(clusterId: string | null): ShellCluster | null {
  if (!clusterId) {
    return null;
  }

  return SHELL_CLUSTERS.find((cluster) => cluster.id === clusterId) ?? null;
}

export function getUnitById(unitId: string | null): ShellUnit | null {
  if (!unitId) {
    return null;
  }

  return SHELL_UNITS.find((unit) => unit.id === unitId) ?? null;
}

export function getDoctorById(doctorId: string | null): ShellDoctor | null {
  if (!doctorId) {
    return null;
  }

  return SHELL_DOCTORS.find((doctor) => doctor.id === doctorId) ?? null;
}

export function getUnitsForCluster(clusterId: string | null): ShellUnit[] {
  const cluster = getClusterById(clusterId);
  return cluster ? cluster.units : SHELL_UNITS;
}

export function getDoctorsForUnit(unitId: string | null): ShellDoctor[] {
  const unit = getUnitById(unitId);
  return unit ? unit.doctors : [];
}

export function getScopeTrail(selection: ShellScopeSelection): string[] {
  const trail = [SHELL_AUTHORITY.group.label];
  const cluster =
    selection.scopeLevel !== "group" ? getClusterById(selection.cluster) : null;
  const unit =
    selection.scopeLevel === "unit" || selection.scopeLevel === "doctor"
      ? getUnitById(selection.unit)
      : null;
  const doctor =
    selection.scopeLevel === "doctor" ? getDoctorById(selection.doctor) : null;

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
