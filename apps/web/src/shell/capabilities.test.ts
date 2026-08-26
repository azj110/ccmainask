import { describe, expect, it } from "vitest";
import { SHELL_AUTHORITY } from "./authority.js";
import { getPetEligibleUnits, isPetShellVisible } from "./capabilities.js";

describe("PET capability helpers", () => {
  it("returns only PET-eligible units for aggregate scopes", () => {
    const groupUnits = getPetEligibleUnits(
      {
        scopeLevel: "group",
        cluster: null,
        unit: "unit-01",
        doctor: null,
      },
      SHELL_AUTHORITY,
    );
    const clusterUnits = getPetEligibleUnits(
      {
        scopeLevel: "cluster",
        cluster: "cluster-alpha",
        unit: "unit-01",
        doctor: null,
      },
      SHELL_AUTHORITY,
    );

    expect(groupUnits.map((unit) => unit.id)).toEqual(["unit-01", "unit-03"]);
    expect(clusterUnits.map((unit) => unit.id)).toEqual(["unit-01"]);
  });

  it("shows PET only for eligible scope selections", () => {
    expect(
      isPetShellVisible(
        {
          scopeLevel: "unit",
          cluster: "cluster-alpha",
          unit: "unit-01",
          doctor: null,
        },
        SHELL_AUTHORITY,
      ),
    ).toBe(true);

    expect(
      isPetShellVisible(
        {
          scopeLevel: "unit",
          cluster: "cluster-alpha",
          unit: "unit-02",
          doctor: null,
        },
        SHELL_AUTHORITY,
      ),
    ).toBe(false);
  });
});
