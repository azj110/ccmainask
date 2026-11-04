import { describe, expect, it } from "vitest";
import { SHELL_AUTHORITY } from "./authority.js";
import { getPetEligibleUnits, isPetShellVisible } from "./capabilities.js";
import type { ShellAuthority } from "./types.js";

const enabledAuthority: ShellAuthority = {
  ...SHELL_AUTHORITY,
  clusters: SHELL_AUTHORITY.clusters.map((cluster) => ({
    ...cluster,
    units: cluster.units.map((unit) => ({
      ...unit,
      petEnabled: unit.id === "HITECH" || unit.id === "DELHI",
    })),
  })),
};

describe("PET capability helpers", () => {
  it("does not claim PET eligibility from an unconfigured shell catalog", () => {
    expect(
      getPetEligibleUnits(
        { scopeLevel: "group", cluster: null, unit: "HITECH", doctor: null },
        SHELL_AUTHORITY,
      ),
    ).toEqual([]);
    expect(
      isPetShellVisible(
        { scopeLevel: "unit", cluster: "south", unit: "HITECH", doctor: null },
        SHELL_AUTHORITY,
      ),
    ).toBe(false);
  });
  it("returns only PET-eligible units for aggregate scopes", () => {
    const groupUnits = getPetEligibleUnits(
      {
        scopeLevel: "group",
        cluster: null,
        unit: "HITECH",
        doctor: null,
      },
      enabledAuthority,
    );
    const clusterUnits = getPetEligibleUnits(
      {
        scopeLevel: "cluster",
        cluster: "south",
        unit: "HITECH",
        doctor: null,
      },
      enabledAuthority,
    );

    expect(groupUnits.map((unit) => unit.id)).toEqual(["HITECH", "DELHI"]);
    expect(clusterUnits.map((unit) => unit.id)).toEqual(["HITECH"]);
  });

  it("does not borrow PET eligibility across clusters sharing a unit ID", () => {
    const duplicate: ShellAuthority = {
      ...enabledAuthority,
      clusters: enabledAuthority.clusters.map((cluster) =>
        cluster.id === "north"
          ? {
              ...cluster,
              units: [
                ...cluster.units,
                {
                  ...enabledAuthority.clusters[0]!.units[0]!,
                  clusterId: "north",
                  petEnabled: false,
                },
              ],
            }
          : cluster,
      ),
    };
    expect(
      isPetShellVisible(
        { scopeLevel: "unit", cluster: "north", unit: "HITECH", doctor: null },
        duplicate,
      ),
    ).toBe(false);
  });

  it("shows PET only for eligible scope selections", () => {
    expect(
      isPetShellVisible(
        {
          scopeLevel: "unit",
          cluster: "south",
          unit: "HITECH",
          doctor: null,
        },
        enabledAuthority,
      ),
    ).toBe(true);

    expect(
      isPetShellVisible(
        {
          scopeLevel: "unit",
          cluster: "south",
          unit: "KOCHI",
          doctor: null,
        },
        enabledAuthority,
      ),
    ).toBe(false);
  });
});
