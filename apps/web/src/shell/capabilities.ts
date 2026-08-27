import { getDoctorById, getUnitById } from "./authority.js";
import type {
  ShellAuthority,
  ShellScopeSelection,
  ShellUnit,
} from "./types.js";

function uniqueUnits(units: ShellUnit[]): ShellUnit[] {
  const seen = new Set<string>();
  const eligible: ShellUnit[] = [];

  for (const unit of units) {
    if (!unit.petEnabled || seen.has(unit.id)) {
      continue;
    }

    seen.add(unit.id);
    eligible.push(unit);
  }

  return eligible;
}

export function getPetEligibleUnits(
  selection: ShellScopeSelection,
  authority: ShellAuthority,
): ShellUnit[] {
  if (selection.scopeLevel === "doctor") {
    return [];
  }

  if (selection.scopeLevel === "unit") {
    const unit = getUnitById(selection.unit, authority);
    return unit?.petEnabled ? [unit] : [];
  }

  if (selection.scopeLevel === "cluster") {
    const cluster = authority.clusters.find(
      (candidate) => candidate.id === selection.cluster,
    );
    return uniqueUnits(cluster?.units ?? []);
  }

  return uniqueUnits(authority.clusters.flatMap((cluster) => cluster.units));
}

export function isPetShellVisible(
  selection: ShellScopeSelection,
  authority: ShellAuthority,
): boolean {
  if (selection.scopeLevel === "doctor") {
    return false;
  }

  return getPetEligibleUnits(selection, authority).length > 0;
}

export function getDoctorUnitLabel(
  doctorId: string | null,
  authority: ShellAuthority,
): string | null {
  const doctor = getDoctorById(doctorId, authority);
  if (!doctor) {
    return null;
  }

  return getUnitById(doctor.unitId, authority)?.label ?? null;
}
