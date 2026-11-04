import { describe, expect, it } from "vitest";
import {
  AuthScopeSchema,
  FilterSelectionSchema,
  GovernedActionEmailJobStatusSchema,
  GovernedActionEmailRequestSchema,
  GovernedExportJobStatusSchema,
  GovernedExportRequestSchema,
  LoginRequestSchema,
  MetricEnvelopeSchema,
  OperationalSummaryQuerySchema,
  OperationalSummaryResponseSchema,
  PeriodSnapshotSchema,
  PrincipalSchema,
  RolePolicySchema,
  ServiceWindowValueSchema,
  PetCapabilityValueSchema,
  OppServiceListValueSchema,
  ConversionSavedViewInputSchema,
  ConversionSavedViewSchema,
  ConversionSavedViewShareUpdateSchema,
  ConversionSavedViewShareStateSchema,
  ConversionRecipientSavedViewListQuerySchema,
  ConversionRecipientSavedViewPageSchema,
  PetCapabilityAuditPageSchema,
  ServiceWindowAuditPageSchema,
  SessionPermissionsSchema,
  SessionRecordSchema,
} from "../src/index.js";

describe("contracts", () => {
  it("validates scoped recipient shared-view pages without ACL fields", () => {
    const scope = {
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    };
    const view = {
      id: "0c50c86f-541b-4081-b8cc-b8bd79ee7b55",
      scope,
      ownerUserId: "owner-1",
      name: "Admission",
      config: {
        tab: "admission",
        hiddenColumns: [],
        sort: { key: "department", direction: "asc" },
        datePreset: "today",
        from: "2026-10-14",
        to: "2026-10-14",
        filterPayor: "all",
      },
      version: 1,
      updatedAt: "2026-10-14T00:00:00.000Z",
    };
    const page = { scope, views: [view], nextCursor: "AA" };
    expect(
      ConversionRecipientSavedViewPageSchema.safeParse({
        scope,
        views: Array.from({ length: 20 }, () => view),
        nextCursor: "AAA",
      }).success,
    ).toBe(true);
    expect(ConversionRecipientSavedViewPageSchema.parse(page)).toEqual(page);
    expect(
      ConversionRecipientSavedViewPageSchema.safeParse({
        ...page,
        views: [],
        nextCursor: null,
      }).success,
    ).toBe(true);
    for (const invalid of [
      { ...page, views: Array.from({ length: 21 }, () => view) },
      { ...page, views: [{ ...view, sharedWithUserIds: ["recipient-1"] }] },
      {
        ...page,
        views: [{ ...view, scope: { ...scope, clusterId: "north" } }],
      },
      { ...page, scope: { ...scope, unitId: "OTHER" } },
      { ...page, nextCursor: "AB" },
      { ...page, nextCursor: "AAB" },
      { ...page, nextCursor: "A" },
      { ...page, nextCursor: "AA=" },
      { ...page, nextCursor: "a+b/" },
      { ...page, nextCursor: "A".repeat(513) },
      { ...page, recipientUserId: "recipient-1" },
    ])
      expect(
        ConversionRecipientSavedViewPageSchema.safeParse(invalid).success,
      ).toBe(false);
    expect(
      ConversionRecipientSavedViewListQuerySchema.parse({
        scope,
        cursor: "AA",
      }),
    ).toEqual({ scope, cursor: "AA" });
    expect(
      ConversionRecipientSavedViewListQuerySchema.safeParse({ scope }).success,
    ).toBe(true);
    for (const invalid of [
      { scope: { ...scope, unitId: "" } },
      { scope, cursor: "AB" },
      { scope, recipientUserId: "spoof" },
    ])
      expect(
        ConversionRecipientSavedViewListQuerySchema.safeParse(invalid).success,
      ).toBe(false);
  });

  it("accepts only bounded Admission Conversion preferences and exact dates", () => {
    const input = {
      name: "My admission view",
      config: {
        tab: "admission",
        hiddenColumns: ["opd-billed", "lost-pct"],
        sort: { key: "department", direction: "asc" },
        datePreset: "custom-range",
        from: "2026-10-01",
        to: "2026-10-14",
        filterPayor: "cash-self-pay",
      },
    };
    expect(ConversionSavedViewInputSchema.parse(input)).toEqual(input);
    for (const invalid of [
      { ...input, name: " ".repeat(41) },
      { ...input, ownerUserId: "spoof" },
      { ...input, config: { ...input.config, hiddenColumns: ["department"] } },
      {
        ...input,
        config: { ...input.config, hiddenColumns: ["lost-pct", "lost-pct"] },
      },
      {
        ...input,
        config: { ...input.config, sort: { key: "unknown", direction: "asc" } },
      },
      { ...input, config: { ...input.config, to: "2026-02-30" } },
      { ...input, config: { ...input.config, from: "2026-10-15" } },
      { ...input, config: { ...input.config, filterPayor: "other" } },
      { ...input, config: { ...input.config, patientId: "private" } },
    ])
      expect(ConversionSavedViewInputSchema.safeParse(invalid).success).toBe(
        false,
      );
    const saved = {
      ...input,
      id: "0c50c86f-541b-4081-b8cc-b8bd79ee7b55",
      scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      ownerUserId: "user-1",
      version: 1,
      updatedAt: "2026-10-14T00:00:00.000Z",
    };
    expect(ConversionSavedViewSchema.parse(saved)).toEqual(saved);
    expect(
      ConversionSavedViewSchema.safeParse({
        ...saved,
        ownerUserId: "operator@example.com",
      }).success,
    ).toBe(true);
    expect(
      ConversionSavedViewSchema.safeParse({ ...saved, version: 0 }).success,
    ).toBe(false);
  });

  it("validates strict Conversion share mutation and state without exposing ACL in public views", () => {
    const update = {
      expectedVersion: 1,
      sharedWithUserIds: ["user-1", "operator@example.com"],
    };
    expect(ConversionSavedViewShareUpdateSchema.parse(update)).toEqual(update);
    expect(
      ConversionSavedViewShareUpdateSchema.safeParse({
        expectedVersion: Number.MAX_SAFE_INTEGER - 1,
        sharedWithUserIds: [],
      }).success,
    ).toBe(true);
    expect(
      ConversionSavedViewShareUpdateSchema.safeParse({
        ...update,
        sharedWithUserIds: Array.from({ length: 20 }, (_, i) => `user-${i}`),
      }).success,
    ).toBe(true);
    for (const invalid of [
      { ...update, expectedVersion: 0 },
      { ...update, expectedVersion: -1 },
      { ...update, expectedVersion: 1.5 },
      { ...update, expectedVersion: Number.MAX_SAFE_INTEGER },
      { ...update, expectedVersion: "1" },
      { ...update, sharedWithUserIds: ["user-1", "user-1"] },
      { ...update, sharedWithUserIds: [" user-1"] },
      { ...update, sharedWithUserIds: ["user-1 "] },
      { ...update, sharedWithUserIds: [""] },
      { ...update, sharedWithUserIds: ["x".repeat(129)] },
      {
        ...update,
        sharedWithUserIds: Array.from({ length: 21 }, (_, i) => `user-${i}`),
      },
      { ...update, ownerUserId: "spoof" },
    ])
      expect(
        ConversionSavedViewShareUpdateSchema.safeParse(invalid).success,
      ).toBe(false);
    const state = {
      id: "0c50c86f-541b-4081-b8cc-b8bd79ee7b55",
      scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      ownerUserId: "operator@example.com",
      version: 1,
      updatedAt: "2026-10-14T00:00:00.000Z",
      sharedWithUserIds: ["user-1"],
    };
    expect(ConversionSavedViewShareStateSchema.parse(state)).toEqual(state);
    for (const invalid of [
      { ...state, name: "extra" },
      { ...state, version: 0 },
      { ...state, sharedWithUserIds: ["user-1", "user-1"] },
      { ...state, sharedWithUserIds: ["user-1 "] },
      {
        ...state,
        sharedWithUserIds: Array.from({ length: 21 }, (_, i) => `user-${i}`),
      },
      { ...state, updatedAt: "2026-10-14T00:00:00Z" },
    ])
      expect(
        ConversionSavedViewShareStateSchema.safeParse(invalid).success,
      ).toBe(false);
    const saved = {
      name: "My view",
      config: {
        tab: "admission",
        hiddenColumns: [],
        sort: { key: "department", direction: "asc" },
        datePreset: "today",
        from: "2026-10-14",
        to: "2026-10-14",
        filterPayor: "all",
      },
      id: state.id,
      scope: state.scope,
      ownerUserId: state.ownerUserId,
      version: state.version,
      updatedAt: state.updatedAt,
    };
    expect(ConversionSavedViewSchema.parse(saved)).toEqual(saved);
    expect(
      ConversionSavedViewSchema.safeParse({
        ...saved,
        sharedWithUserIds: ["user-1"],
      }).success,
    ).toBe(false);
  });

  it("accepts only bounded unique opaque exact-unit OPP service IDs", () => {
    const approved = {
      source: "configured",
      serviceIds: ["service.alpha", "service:beta"],
      version: 1,
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    expect(
      OppServiceListValueSchema.parse({ source: "unset", version: 0 }),
    ).toEqual({ source: "unset", version: 0 });
    expect(
      OppServiceListValueSchema.parse({ ...approved, serviceIds: [] })
        .serviceIds,
    ).toEqual([]);
    expect(OppServiceListValueSchema.parse(approved)).toEqual(approved);
    for (const value of [
      { source: "unset", version: 0, serviceIds: [] },
      { ...approved, version: 0 },
      { ...approved, serviceIds: ["duplicate", "duplicate"] },
      { ...approved, serviceIds: ["service#foreign"] },
      { ...approved, serviceIds: ["service.alpha "] },
      {
        ...approved,
        serviceIds: Array.from(
          { length: 101 },
          (_, index) => `opaque-${index}`,
        ),
      },
      { ...approved, approvedByUserId: "" },
      { ...approved, approvedAt: "not-an-instant" },
    ])
      expect(OppServiceListValueSchema.safeParse(value).success).toBe(false);
  });

  it("distinguishes unset PET from an approved per-unit PET capability", () => {
    expect(
      PetCapabilityValueSchema.parse({ source: "unset", version: 0 }),
    ).toEqual({
      source: "unset",
      version: 0,
    });
    expect(
      PetCapabilityValueSchema.safeParse({
        source: "configured",
        enabled: false,
        version: 1,
        approvedByUserId: "config.admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      }).success,
    ).toBe(true);
    for (const invalid of [
      { source: "unset", version: 0, enabled: false },
      {
        source: "configured",
        enabled: true,
        version: 0,
        approvedByUserId: "admin",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
      { source: "configured", enabled: true, version: 1 },
    ])
      expect(PetCapabilityValueSchema.safeParse(invalid).success).toBe(false);
  });

  it("validates default and approved per-unit service window values", () => {
    expect(
      ServiceWindowValueSchema.safeParse({
        days: 7,
        version: 0,
        source: "default",
      }).success,
    ).toBe(true);
    expect(
      ServiceWindowValueSchema.safeParse({
        days: 14,
        version: 2,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      ServiceWindowValueSchema.safeParse({
        days: 0,
        version: 0,
        source: "default",
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowValueSchema.safeParse({
        days: 14,
        version: 2,
        source: "configured",
      }).success,
    ).toBe(false);
  });
  it("validates PET audit lineage, identity, order and cursor", () => {
    const row = {
      previousVersion: 1,
      version: 2,
      enabled: false,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    const page = (
      entries: unknown[],
      nextBeforeVersion: number | null = null,
    ) =>
      PetCapabilityAuditPageSchema.safeParse({ entries, nextBeforeVersion })
        .success;
    expect(page([], null)).toBe(true);
    expect(page([row], 2)).toBe(true);
    for (const invalid of [
      { ...row, enabled: "false" },
      { ...row, previousVersion: 0 },
      { ...row, approvedByUserId: "other" },
      { ...row, approvedAt: "bad" },
      { ...row, restoredFromVersion: 1 },
    ])
      expect(page([invalid])).toBe(false);
    expect(page([row], 1)).toBe(false);
    expect(page([row, { ...row, version: 3, previousVersion: 2 }])).toBe(false);
    expect(
      page([
        { ...row, version: 3, previousVersion: 2 },
        { ...row, version: 1, previousVersion: 0 },
      ]),
    ).toBe(false);
    expect(
      page(
        Array.from({ length: 21 }, (_, i) => ({
          ...row,
          version: 22 - i,
          previousVersion: 21 - i,
        })),
      ),
    ).toBe(false);
  });

  it("validates bounded service-window audit pages and version lineage", () => {
    const entry = {
      previousVersion: 1,
      version: 2,
      days: 14,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    };
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [entry],
        nextBeforeVersion: null,
      }).success,
    ).toBe(true);
    const restored = {
      ...entry,
      previousVersion: 3,
      version: 4,
      restoredFromVersion: 1,
    };
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [restored],
        nextBeforeVersion: null,
      }).success,
    ).toBe(true);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [{ ...restored, restoredFromVersion: 3 }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [{ ...restored, restoredFromVersion: 0 }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [{ ...entry, approvedByUserId: "other-admin" }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [{ ...entry, days: 0 }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [{ ...entry, previousVersion: 0 }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [],
        nextBeforeVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [entry],
        nextBeforeVersion: 1,
      }).success,
    ).toBe(false);
    expect(
      ServiceWindowAuditPageSchema.safeParse({
        entries: [entry, { ...entry, previousVersion: 2, version: 3 }],
        nextBeforeVersion: null,
      }).success,
    ).toBe(false);
  });
  const operationalSummaryQuery = () => ({
    orgId: "aster-india",
    clusterId: "south",
    period: "MTD",
    from: "2026-08-01",
    to: "2026-08-10",
    payorIds: ["payor-1", "payor-2"],
    payorGroupIds: ["group-1"],
    caseMix: "All",
  });

  const operationalSummaryMetrics = (scopeId: string) => [
    {
      metricId: "U1",
      metricVersion: "v1",
      scope: { level: "unit", scopeId },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1"],
        caseMix: "All",
      },
      quality: { status: "current" },
      value: 1,
      numerator: 1,
      denominator: 2,
    },
    {
      metricId: "U2",
      metricVersion: "v1",
      scope: { level: "unit", scopeId },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1"],
        caseMix: "All",
      },
      quality: { status: "current" },
      value: 2,
      numerator: 2,
      denominator: 2,
    },
    {
      metricId: "U3",
      metricVersion: "v1",
      scope: { level: "unit", scopeId },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: FilterSelectionSchema.parse({
        payorIds: [],
        payorGroupIds: ["group-1"],
        caseMix: "Medical",
      }),
      quality: { status: "current" },
      value: 3,
      numerator: 3,
      denominator: 3,
    },
    {
      metricId: "U15",
      metricVersion: "v1",
      scope: { level: "unit", scopeId },
      period: PeriodSnapshotSchema.parse({
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      }),
      filtersApplied: {
        payorIds: ["payor-2"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "Surgical",
      },
      quality: { status: "current" },
      value: 4,
      numerator: 4,
      denominator: 4,
    },
  ];

  const operationalSummaryResponse = () => ({
    scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
    period: {
      preset: "MTD",
      from: "2026-08-01",
      to: "2026-08-10",
      timezone: "Asia/Kolkata",
    },
    filtersApplied: {
      payorIds: ["payor-1"],
      payorGroupIds: ["group-1", "group-2"],
      caseMix: "All",
    },
    capabilities: { pet: "enabled" },
    metrics: operationalSummaryMetrics("unit-1"),
    generatedAt: "2026-08-27T10:00:00.000Z",
    sourceStatus: "live",
  });

  it("validates an operational summary response contract", () => {
    const response = OperationalSummaryResponseSchema.parse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: operationalSummaryMetrics("unit-1"),
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
    });

    expect(response.metrics).toHaveLength(4);
    expect(response.scope.unitId).toBe("unit-1");
  });

  it("rejects duplicate operational summary metric ids", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: [
        ...operationalSummaryMetrics("unit-1").slice(0, 3),
        {
          ...operationalSummaryMetrics("unit-1")[0],
          metricId: "U1",
        },
      ],
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
    });

    expect(result.success).toBe(false);
  });

  it("rejects missing operational summary metric ids", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: operationalSummaryMetrics("unit-1").slice(0, 3),
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
    });

    expect(result.success).toBe(false);
  });

  it("rejects operational summary metric ids outside approved set", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: [
        ...operationalSummaryMetrics("unit-1").slice(0, 3),
        {
          ...operationalSummaryMetrics("unit-1")[0],
          metricId: "G1",
        },
      ],
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
    });

    expect(result.success).toBe(false);
  });

  it("rejects operational summary metrics that are not scoped to the response unit", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: [
        ...operationalSummaryMetrics("unit-1").slice(0, 2),
        {
          ...operationalSummaryMetrics("unit-2")[2],
          scope: { level: "unit", scopeId: "unit-3" },
        },
        operationalSummaryMetrics("unit-1")[3],
      ],
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
    });

    expect(result.success).toBe(false);
  });

  it("rejects patient-level extra fields in operational summary responses", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      scope: { orgId: "aster-india", clusterId: "south", unitId: "unit-1" },
      period: {
        preset: "MTD",
        from: "2026-08-01",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: ["payor-1"],
        payorGroupIds: ["group-1", "group-2"],
        caseMix: "All",
      },
      capabilities: { pet: "enabled" },
      metrics: operationalSummaryMetrics("unit-1"),
      generatedAt: "2026-08-27T10:00:00.000Z",
      sourceStatus: "live",
      patientId: "pt-1",
    });

    expect(result.success).toBe(false);
  });

  it.each([
    [
      "response scope",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.scope = { ...response.scope, extra: "nope" };
      },
    ],
    [
      "response period",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.period = { ...response.period, extra: "nope" };
      },
    ],
    [
      "root filters",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.filtersApplied = {
          ...response.filtersApplied,
          extra: "nope",
        };
      },
    ],
    [
      "capabilities",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.capabilities = { ...response.capabilities, extra: "nope" };
      },
    ],
    [
      "metric envelope",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.metrics[0] = {
          ...response.metrics[0],
          extra: "nope",
        };
      },
    ],
    [
      "metric scope",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.metrics[0] = {
          ...response.metrics[0],
          scope: { ...response.metrics[0].scope, extra: "nope" },
        };
      },
    ],
    [
      "metric period",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.metrics[0] = {
          ...response.metrics[0],
          period: { ...response.metrics[0].period, extra: "nope" },
        };
      },
    ],
    [
      "metric filters",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.metrics[0] = {
          ...response.metrics[0],
          filtersApplied: {
            ...response.metrics[0].filtersApplied,
            extra: "nope",
          },
        };
      },
    ],
    [
      "metric quality",
      (response: ReturnType<typeof operationalSummaryResponse>) => {
        response.metrics[0] = {
          ...response.metrics[0],
          quality: { ...response.metrics[0].quality, extra: "nope" },
        };
      },
    ],
  ])(
    "rejects nested extra fields under operational summary %s",
    (_, mutate) => {
      const response = operationalSummaryResponse();
      mutate(response);

      const result = OperationalSummaryResponseSchema.safeParse(response);

      expect(result.success).toBe(false);
    },
  );

  it("rejects impossible operational summary response periods", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      ...operationalSummaryResponse(),
      period: {
        preset: "MTD",
        from: "2026-02-30",
        to: "2026-03-01",
        timezone: "Asia/Kolkata",
      },
    });

    expect(result.success).toBe(false);
  });

  it("rejects inverted operational summary response periods", () => {
    const result = OperationalSummaryResponseSchema.safeParse({
      ...operationalSummaryResponse(),
      period: {
        preset: "MTD",
        from: "2026-08-20",
        to: "2026-08-10",
        timezone: "Asia/Kolkata",
      },
    });

    expect(result.success).toBe(false);
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        code: "custom",
        path: ["period", "to"],
      }),
    );
  });

  it("validates operational summary query constraints", () => {
    const query = OperationalSummaryQuerySchema.parse(
      operationalSummaryQuery(),
    );
    expect(query.caseMix).toBe("All");
    expect(query.period).toBe("MTD");
  });

  it("rejects operational summary query with impossible date", () => {
    const result = OperationalSummaryQuerySchema.safeParse({
      ...operationalSummaryQuery(),
      from: "2026-02-30",
      to: "2026-02-30",
    });
    expect(result.success).toBe(false);
  });

  it("rejects operational summary query with inverted date range", () => {
    const result = OperationalSummaryQuerySchema.safeParse({
      ...operationalSummaryQuery(),
      from: "2026-08-20",
      to: "2026-08-10",
    });
    expect(result.success).toBe(false);
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ code: "custom", path: ["to"] }),
    );
  });

  it("rejects operational summary query year 0000 dates", () => {
    const result = OperationalSummaryQuerySchema.safeParse({
      ...operationalSummaryQuery(),
      from: "0000-01-01",
      to: "2026-08-10",
    });

    expect(result.success).toBe(false);
  });

  it("does not add operational summary query inversion issues when from is invalid", () => {
    const result = OperationalSummaryQuerySchema.safeParse({
      ...operationalSummaryQuery(),
      from: "not-a-date",
      to: "2026-08-10",
    });

    expect(result.success).toBe(false);
    expect(result.error.issues).toHaveLength(1);
    expect(result.error.issues[0]).toMatchObject({
      code: "invalid_format",
      path: ["from"],
    });
  });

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
      phiExport: false,
      reportIds: ["m2-command"],
      exportIds: [],
      actionIds: [],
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
      phiExport: false,
      reportIds: ["m2-command"],
      exportIds: [],
      actionIds: [],
      admin: false,
    });

    expect(result.success).toBe(false);
  });

  it("validates closed governed export and action-email request contracts", () => {
    const exportRequest = GovernedExportRequestSchema.parse({
      scope: governanceScope(),
      reportId: "download-conversion-report",
      format: "xlsx",
      period: governancePeriod(),
      filters: {
        payorIds: [],
        payorGroupIds: [],
        caseMix: "All",
      },
      idempotencyKey: "export-key-1",
    });
    const actionRequest = GovernedActionEmailRequestSchema.parse({
      scope: governanceScope(),
      actionId: "email-owner",
      period: governancePeriod(),
      filters: {
        payorIds: [],
        payorGroupIds: [],
        caseMix: "All",
      },
      idempotencyKey: "action-key-1",
    });

    expect(exportRequest.scope.unitId).toBe("HITECH");
    expect(actionRequest.actionId).toBe("email-owner");
  });

  it("rejects client-supplied governance actor, requested time, recipients, body, filenames, and SQL", () => {
    for (const extra of [
      { actorUserId: "forged-user" },
      { requestedAt: "2026-08-27T00:00:00.000Z" },
      { recipientEmail: "person@example.com" },
      { body: "please send all rows" },
      { filename: "patients.xlsx" },
      { path: "/tmp/patients.xlsx" },
      { sql: "select * from patient" },
    ]) {
      expect(
        GovernedExportRequestSchema.safeParse({
          scope: governanceScope(),
          reportId: "download-conversion-report",
          format: "csv",
          period: governancePeriod(),
          filters: { payorIds: [], payorGroupIds: [], caseMix: "All" },
          idempotencyKey: "export-key-1",
          ...extra,
        }).success,
      ).toBe(false);
      expect(
        GovernedActionEmailRequestSchema.safeParse({
          scope: governanceScope(),
          actionId: "email-owner",
          period: governancePeriod(),
          filters: { payorIds: [], payorGroupIds: [], caseMix: "All" },
          idempotencyKey: "action-key-1",
          ...extra,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects invalid governed export formats and non-canonical filters", () => {
    expect(
      GovernedExportRequestSchema.safeParse({
        scope: governanceScope(),
        reportId: "download-conversion-report",
        format: "json",
        period: governancePeriod(),
        filters: { payorIds: [], payorGroupIds: [], caseMix: "All" },
        idempotencyKey: "export-key-1",
      }).success,
    ).toBe(false);
    expect(
      GovernedExportRequestSchema.safeParse({
        scope: governanceScope(),
        reportId: "download-conversion-report",
        format: "pdf",
        period: governancePeriod(),
        filters: {
          payorIds: [],
          payorGroupIds: [],
          caseMix: "All",
          basis: "op",
        },
        idempotencyKey: "export-key-1",
      }).success,
    ).toBe(false);
  });

  it("validates public governed job status without provider or recipient internals", () => {
    expect(
      GovernedExportJobStatusSchema.parse({
        jobId: "export-job-1",
        status: "pending",
        scope: governanceScope(),
        reportId: "download-conversion-report",
        format: "xlsx",
        requestedAt: "2026-08-27T00:00:00.000Z",
      }).status,
    ).toBe("pending");
    expect(
      GovernedActionEmailJobStatusSchema.safeParse({
        jobId: "action-job-1",
        status: "accepted",
        scope: governanceScope(),
        actionId: "email-owner",
        requestedAt: "2026-08-27T00:00:00.000Z",
        recipientEmail: "person@example.com",
        providerError: "smtp patient secret",
      }).success,
    ).toBe(false);
  });

  function governanceScope() {
    return {
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    };
  }

  function governancePeriod() {
    return {
      preset: "MTD",
      from: "2026-08-01",
      to: "2026-08-27",
      timezone: "Asia/Kolkata",
    };
  }
});
