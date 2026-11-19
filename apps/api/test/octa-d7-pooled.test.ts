import { describe, expect, it } from "vitest";
import {
  createMetricsLoader,
  pooledDoctorPeerConversion,
} from "../src/octa/data/engine.js";

const scope = {
  doctorId: "self",
  specialtyId: "global-specialty",
  service: "ip",
  authorizedUnitKeys: ["hitech", "raipur"],
};
const member = (
  doctorId: string,
  converted: number | null,
  advised: number | null,
  unitKey = "hitech",
) => ({
  doctorId,
  converted,
  advised,
  unitKey,
  specialtyId: scope.specialtyId,
  service: scope.service,
  eligible: true,
});
const cohort = [
  member("self", 99, 100),
  member("peer-a", 1, 2),
  member("peer-b", 9, 90, "raipur"),
];

describe("D7 explicit pooled peer cohort", () => {
  it("pools unequal peer volumes, excludes self, and returns only the anonymous rate", () => {
    expect(pooledDoctorPeerConversion(scope, cohort)).toEqual({
      value: 10.87,
      status: "available",
    });
    expect(
      pooledDoctorPeerConversion(scope, [
        ...cohort,
        member("self", 100, 100, "raipur"),
      ]),
    ).toEqual({ value: 10.87, status: "available" });
  });
  it("distinguishes successful zero conversion, zero denominator and missing source", () => {
    expect(
      pooledDoctorPeerConversion(scope, [cohort[0], member("peer", 0, 1)]),
    ).toEqual({ value: 0, status: "available" });
    expect(
      pooledDoctorPeerConversion(scope, [cohort[0], member("peer", 0, 0)]),
    ).toMatchObject({ value: null, status: "no-data" });
    for (const row of [
      member("peer", null, 2),
      member("peer", 0, null),
      member("peer", 3, 2),
      member("peer", -1, 2),
      member("peer", 1.5, 2),
    ])
      expect(pooledDoctorPeerConversion(scope, [cohort[0], row])).toMatchObject(
        { value: null, status: "unavailable" },
      );
    expect(pooledDoctorPeerConversion(scope, null)).toMatchObject({
      value: null,
      status: "unavailable",
    });
  });
  it("uses only eligible doctors of the exact specialty and service", () => {
    const unrelated = [
      { ...member("ineligible", null, null), eligible: false },
      { ...member("other-specialty", null, null), specialtyId: "other" },
      { ...member("other-service", null, null), service: "pet" },
    ];
    expect(
      pooledDoctorPeerConversion(scope, [...cohort, ...unrelated]),
    ).toEqual({ value: 10.87, status: "available" });
  });
  it("suppresses fewer than two unique specialty doctors, not merely two unit rows", () => {
    expect(
      pooledDoctorPeerConversion(scope, [
        cohort[0],
        member("self", 3, 4, "raipur"),
      ]),
    ).toMatchObject({ value: null, status: "suppressed" });
    expect(
      pooledDoctorPeerConversion(scope, [
        cohort[0],
        { ...cohort[1], eligible: false },
      ]),
    ).toMatchObject({ value: null, status: "suppressed" });
    expect(pooledDoctorPeerConversion(scope, [cohort[0], cohort[1]])).toEqual({
      value: 50,
      status: "available",
    });
  });
  it("fails closed for unauthorized cross-unit cohorts, duplicate or unbound identities", () => {
    expect(
      pooledDoctorPeerConversion(
        { ...scope, authorizedUnitKeys: ["hitech"] },
        cohort,
      ),
    ).toMatchObject({ value: null, status: "unavailable" });
    for (const invalid of [
      [cohort[1]],
      [...cohort, cohort[1]],
      [...cohort, member("", 1, 2)],
    ])
      expect(pooledDoctorPeerConversion(scope, invalid)).toMatchObject({
        value: null,
        status: "unavailable",
      });
  });
  it("keeps runtime D7 and U13 unavailable without inventing a cohort or rank", async () => {
    const calls: unknown[][] = [];
    const result = await createMetricsLoader(async (_, params) => {
      calls.push(params);
      return [];
    })(
      {
        from: "2026-03-01",
        to: "2026-03-31",
        unitKeys: ["hitech"],
        doctor: "self",
        payor: "All",
        casemix: "All",
        base: "advised",
      },
      true,
    );
    expect(result.units[0].metrics.D7.value).toBeNull();
    expect(result.units[0].metrics.U13).toMatchObject({
      value: null,
      reason: "Problem-doctor ranking formula is not approved",
    });
    // Four statements, and OPP/LINAC/USG's own read, carry the doctor.
    expect(calls.filter((params) => params.includes("self")).length).toBe(5);
    expect(calls.length).toBeLessThanOrEqual(9);
  });
});
