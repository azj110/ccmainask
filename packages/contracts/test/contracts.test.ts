import { describe, expect, it } from "vitest";
import {
  AuthScopeSchema,
  LoginRequestSchema,
  MetricEnvelopeSchema,
  PeriodSnapshotSchema,
  PrincipalSchema,
  RolePolicySchema,
  SessionPermissionsSchema,
  SessionRecordSchema,
} from "../src/index.js";

describe("contracts", () => {
  it("represents denied authorization scope without widening", () => {
    const session = SessionPermissionsSchema.parse({
      userId: "user-1",
      roleId: "unit_head",
      scopes: { status: "denied", reason: "missing_scope" },
      permissions: [],
    });

    expect(session.scopes.status).toBe("denied");
  });

  it("validates metric envelopes with explicit unavailable quality", () => {
    const metric = MetricEnvelopeSchema.parse({
      metricId: "G1",
      metricVersion: "draft-0",
      scope: { level: "group", scopeId: "aster" },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-07-01",
        to: "2026-07-04",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1"],
        caseMix: "All",
      },
      quality: { status: "unavailable", reason: "no_live_patient_data_loaded" },
      value: null,
      numerator: null,
      denominator: null,
    });

    expect(metric.quality.status).toBe("unavailable");
    expect(metric.value).toBeNull();
  });

  it("accepts a configurable roleId", () => {
    const session = SessionPermissionsSchema.parse({
      userId: "regional-user",
      roleId: "regional_reviewer",
      scopes: {
        status: "granted",
        level: "cluster",
        scopeIds: ["cluster-east-1"],
      },
      permissions: ["patient_detail.read"],
    });

    expect(session.roleId).toBe("regional_reviewer");
  });

  it("rejects blank roleId values", () => {
    const result = SessionPermissionsSchema.safeParse({
      userId: "regional-user",
      roleId: "",
      scopes: {
        status: "granted",
        level: "unit",
        scopeIds: ["unit-east-1"],
      },
      permissions: [],
    });

    expect(result.success).toBe(false);
  });

  it("rejects blank payor identifiers", () => {
    const result = MetricEnvelopeSchema.safeParse({
      metricId: "G1",
      metricVersion: "draft-0",
      scope: { level: "group", scopeId: "aster" },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-07-01",
        to: "2026-07-04",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: {
        payorIds: [""],
        payorGroupIds: ["group-1"],
        caseMix: "All",
      },
      quality: { status: "unavailable", reason: "no_live_patient_data_loaded" },
      value: null,
      numerator: null,
      denominator: null,
    });

    expect(result.success).toBe(false);
  });

  it("validates explicit auth principal, scope, login, and session contracts", () => {
    expect(
      LoginRequestSchema.safeParse({
        username: "ops.lead",
        password: ["test", "passphrase", "only"].join(" "),
      }).success,
    ).toBe(true);

    const scope = AuthScopeSchema.parse({
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
      ],
      patientDetail: false,
      reportIds: ["m2-command"],
      exportIds: [],
      admin: false,
    });

    const principal = PrincipalSchema.parse({
      userId: "user-1",
      displayName: "Operations Lead",
      roleId: "unit_operator",
      permissions: ["dashboard.read"],
      scope,
    });

    expect(principal.scope.patientDetail).toBe(false);
    expect(
      RolePolicySchema.parse({ roleIds: ["unit_operator"] }).roleIds,
    ).toEqual(["unit_operator"]);
    expect(
      SessionRecordSchema.safeParse({
        sessionId: "session-1",
        userId: "user-1",
        tokenHash: "a".repeat(64),
        createdAt: "2026-08-27T00:00:00.000Z",
        expiresAt: "2026-08-27T08:00:00.000Z",
        idleExpiresAt: "2026-08-27T01:00:00.000Z",
        revokedAt: null,
      }).success,
    ).toBe(true);
  });

  it("rejects independent auth scope arrays in favor of authorized unit tuples", () => {
    const result = AuthScopeSchema.safeParse({
      orgIds: ["aster-india"],
      clusterIds: ["south", "north"],
      unitIds: ["kochi", "delhi"],
      patientDetail: false,
      reportIds: ["m2-command"],
      exportIds: [],
      admin: false,
    });

    expect(result.success).toBe(false);
  });
});
