import { getDoctorById, getUnitForSelection } from "./authority.js";
import type {
  ShellAuthority,
  ShellScopeSelection,
  ShellUnit,
} from "./types.js";

function uniqueUnits(units: ShellUnit[]): ShellUnit[] {
  const seen = new Set<string>();
  const eligible: ShellUnit[] = [];

  for (const unit of units) {
    const key = JSON.stringify([unit.clusterId, unit.id]);
    if (!unit.petEnabled || seen.has(key)) {
      continue;
    }

    seen.add(key);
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
    const cluster = authority.clusters.find(
      (candidate) => candidate.id === selection.cluster,
    );
    const unit = cluster?.units.find(
      (candidate) => candidate.id === selection.unit,
    );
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
  selection: ShellScopeSelection,
  authority: ShellAuthority,
): string | null {
  const unit = getUnitForSelection(selection, authority);
  return getDoctorById(selection.doctor, unit) ? (unit?.label ?? null) : null;
}
