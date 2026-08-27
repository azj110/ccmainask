import { describe, expect, it } from "vitest";
import { SHELL_AUTHORITY } from "./authority.js";
import { getPetEligibleUnits, isPetShellVisible } from "./capabilities.js";

describe("PET capability helpers", () => {
  it("returns only PET-eligible units for aggregate scopes", () => {
    const groupUnits = getPetEligibleUnits(
      {
        scopeLevel: "group",
        cluster: null,
        unit: "HITECH",
        doctor: null,
      },
      SHELL_AUTHORITY,
    );
    const clusterUnits = getPetEligibleUnits(
      {
        scopeLevel: "cluster",
        cluster: "south",
        unit: "HITECH",
        doctor: null,
      },
      SHELL_AUTHORITY,
    );

    expect(groupUnits.map((unit) => unit.id)).toEqual(["HITECH", "DELHI"]);
    expect(clusterUnits.map((unit) => unit.id)).toEqual(["HITECH"]);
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
        SHELL_AUTHORITY,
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
        SHELL_AUTHORITY,
      ),
    ).toBe(false);
  });
});
