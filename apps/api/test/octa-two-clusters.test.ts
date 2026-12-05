import { expect, it } from "vitest";
import {
  CLUSTERS,
  UNITS,
  canonicalCluster,
} from "../src/octa/units.js";
import { normalizeConfiguration } from "../src/octa/platform/configuration.js";

// Owner, 2026-12-05: two clusters, Hyderabad and every unit outside it.
it("has two clusters: Hyderabad's five units and Outside Hyderabad's", () => {
  expect(CLUSTERS.map((c) => c.label)).toEqual([
    "Hyderabad",
    "Outside Hyderabad",
  ]);
  const of = (key: string) =>
    UNITS.filter((u) => u.cluster === key)
      .map((u) => u.key)
      .sort();
  expect(of("hyderabad")).toEqual([
    "banjara",
    "copc",
    "hitech",
    "malakpet",
    "musheerabad",
    "nampally",
  ]);
  expect(of("outside-hyderabad")).toEqual([
    "bhubaneswar",
    "indore",
    "raipur",
    "vizag-healthcity",
    "vizag-ramnagar",
  ]);
});

it("reads a cluster saved before the change as Outside Hyderabad", () => {
  for (const old of ["andhra-pradesh", "odisha", "central"])
    expect(canonicalCluster(old)).toBe("outside-hyderabad");
  expect(canonicalCluster("hyderabad")).toBe("hyderabad");
  expect(canonicalCluster(undefined)).toBeUndefined();
});

it("still applies a target saved at a unit's old cluster, after the new cluster's own", () => {
  const targets = (value: unknown) => ({
    targets: {
      pk: "OCTA#SETTING#targets",
      sk: "CURRENT",
      value,
      version: 1,
    } as never,
  });
  const read = (records: ReturnType<typeof targets>, unitKey: string) =>
    normalizeConfiguration(records, {
      page: "settings",
      unitKey,
      clusterKey: "outside-hyderabad",
    }).targets.COMPLIANCE_TARGET;
  const old = targets({ COMPLIANCE_TARGET: { group: 0.8, central: 0.9 } });
  expect(read(old, "raipur")).toMatchObject({ value: 0.9, scope: "central" });
  // Bhubaneswar was Odisha's: Central's value is not its.
  expect(read(old, "bhubaneswar")).toMatchObject({
    value: 0.8,
    scope: "group",
  });
  const both = targets({
    COMPLIANCE_TARGET: { central: 0.9, "outside-hyderabad": 0.85 },
  });
  expect(read(both, "raipur")).toMatchObject({
    value: 0.85,
    scope: "outside-hyderabad",
  });
});
