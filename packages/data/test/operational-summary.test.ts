import { describe, expect, it } from "vitest";
import {
  RedshiftOperationalSummaryRepository,
  UnsupportedOperationalSummaryFilterError,
  type SqlExecutor,
} from "@aster/data";
import type { OperationalSummaryQuery } from "@aster/contracts";

describe("RedshiftOperationalSummaryRepository", () => {
  it("returns a contract-validated aggregate response for Hitech unit metrics", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      row("U15", 4, 8, 0.5),
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor, {
      now: () => new Date("2026-08-27T05:00:00.000Z"),
    });

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    expect(response.scope).toEqual({
      orgId: "aster-india",
      clusterId: "south",
      unitId: "HITECH",
    });
    expect(response.capabilities.pet).toBe("enabled");
    expect(response.sourceStatus).toBe("live");
    expect(response.metrics.map((metric) => metric.metricId)).toEqual([
      "U1",
      "U2",
      "U3",
      "U15",
    ]);
    expect(
      response.metrics.find((metric) => metric.metricId === "U1"),
    ).toMatchObject({
      value: 0.2,
      numerator: 20,
      denominator: 100,
    });
  });

  it("keeps SQL text and parameters separate from user-controlled values", async () => {
    const executor = new RecordingExecutor([
      row("U1", 0, 0, null),
      row("U2", 0, null, 0),
      row("U3", 0, null, 0),
      row("U15", 0, 0, null),
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);
    const query = operationalQuery({
      orgId: "org-with-quote-'",
      clusterId: "cluster-with-date-2026-08-01",
      from: "2026-08-01",
      to: "2026-08-31",
    });

    await repository.getOperationalSummary({ unitId: "HITECH", query });

    const call = executor.calls[0];
    expect(call?.text).toContain(
      "aster_cc.v_api_operational_summary_hitech_unit_day",
    );
    expect(call?.text).toContain("$1");
    expect(call?.text).not.toContain(query.orgId);
    expect(call?.text).not.toContain(query.clusterId);
    expect(call?.text).not.toContain(query.from);
    expect(call?.text).not.toMatch(
      /\b(uhid|registrationno|patient|phone|note)\b/iu,
    );
    expect(call?.parameters).toEqual([
      query.orgId,
      query.clusterId,
      "HITECH",
      query.from,
      query.to,
    ]);
  });

  it("uses explicit freshness severity and never recovers unknown statuses as current", async () => {
    const executor = new RecordingExecutor([
      row("U1", 0, 0, null),
      row("U2", 0, null, 0),
      row("U3", 0, null, 0),
      row("U15", 0, 0, null),
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const sql = executor.calls[0]?.text.toLowerCase() ?? "";
    expect(sql).toContain("freshness_rank");
    expect(sql).toContain("max(freshness_rank)");
    expect(sql).toContain("else 99");
    expect(sql).toContain("when 99 then 'source_blocked'");
    expect(sql).not.toContain("else 'current'");
  });

  it("preserves unavailable U15 values emitted for ambiguous PET capability governance", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      {
        ...row("U15", 0, 0, null),
        numerator: null,
        denominator: null,
        freshness_status: "SOURCE_BLOCKED",
        pet_capability: "not_configured",
        quality_reason: "PET_CAPABILITY_AMBIGUOUS",
      },
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const metric = response.metrics.find((entry) => entry.metricId === "U15");
    expect(metric).toMatchObject({
      value: null,
      numerator: null,
      denominator: null,
      quality: {
        status: "unavailable",
        reason: "PET_CAPABILITY_AMBIGUOUS",
      },
    });
  });

  it("fails closed for a U15 period rollup with mixed enabled and blocked days", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      {
        ...row("U15", 4, 8, 0.5),
        freshness_status: "SOURCE_BLOCKED",
        pet_capability: "enabled",
        quality_reason: "SOURCE_BLOCKED",
      },
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const metric = response.metrics.find((entry) => entry.metricId === "U15");
    expect(response.capabilities.pet).toBe("not_configured");
    expect(metric).toMatchObject({
      value: null,
      numerator: null,
      denominator: null,
      quality: {
        status: "unavailable",
        reason: "SOURCE_BLOCKED",
      },
    });
  });

  it("fails closed for a U15 period rollup with mixed enabled and not eligible days", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      {
        ...row("U15", 4, 8, 0.5),
        freshness_status: "NOT_ELIGIBLE",
        pet_capability: "enabled",
        quality_reason: "PET_CAPABILITY_MIXED",
      },
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const metric = response.metrics.find((entry) => entry.metricId === "U15");
    expect(response.capabilities.pet).toBe("not_configured");
    expect(metric).toMatchObject({
      value: null,
      numerator: null,
      denominator: null,
      quality: {
        status: "unavailable",
        reason: "PET_CAPABILITY_MIXED",
      },
    });
  });

  it("keeps U15 period rollups enabled only when all contributing days are enabled", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      row("U15", 6, 12, 0.5),
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const metric = response.metrics.find((entry) => entry.metricId === "U15");
    expect(response.capabilities.pet).toBe("enabled");
    expect(metric).toMatchObject({
      value: 0.5,
      numerator: 6,
      denominator: 12,
      quality: {
        status: "current",
        watermark: "2026-08-27",
      },
    });
  });

  it("keeps all not eligible U15 period rollups null and not eligible", async () => {
    const executor = new RecordingExecutor([
      row("U1", 20, 100, 0.2),
      row("U2", 20, null, 20),
      row("U3", 100, null, 100),
      {
        ...row("U15", null, null, null),
        freshness_status: "NOT_ELIGIBLE",
        pet_capability: "not_eligible",
        quality_reason: "PET_NOT_ELIGIBLE",
        watermark: null,
      },
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    const response = await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const metric = response.metrics.find((entry) => entry.metricId === "U15");
    expect(response.capabilities.pet).toBe("not_eligible");
    expect(metric).toMatchObject({
      value: null,
      numerator: null,
      denominator: null,
      quality: {
        status: "unavailable",
        reason: "PET_NOT_ELIGIBLE",
      },
    });
  });

  it("rolls up U15 with all-day capability evidence instead of partial sums", async () => {
    const executor = new RecordingExecutor([
      row("U1", 0, 0, null),
      row("U2", 0, null, 0),
      row("U3", 0, null, 0),
      row("U15", 0, 0, null),
    ]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    await repository.getOperationalSummary({
      unitId: "HITECH",
      query: operationalQuery(),
    });

    const sql = executor.calls[0]?.text.toLowerCase() ?? "";
    expect(sql).toContain("u15_rollup_state");
    expect(sql).toContain("bool_and");
    expect(sql).toContain("when u15_rollup_state <> 'enabled' then null");
    expect(sql).not.toContain(
      "when bool_or(pet_capability = 'enabled') then 'enabled'",
    );
    expect(sql).not.toContain("sum(coalesce(denominator, 0))");
  });

  it("fails closed for unsupported payor or case-mix filters", async () => {
    const executor = new RecordingExecutor([]);
    const repository = new RedshiftOperationalSummaryRepository(executor);

    await expect(
      repository.getOperationalSummary({
        unitId: "HITECH",
        query: operationalQuery({ payorIds: ["payor-a"] }),
      }),
    ).rejects.toBeInstanceOf(UnsupportedOperationalSummaryFilterError);
    await expect(
      repository.getOperationalSummary({
        unitId: "HITECH",
        query: operationalQuery({ payorGroupIds: ["group-a"] }),
      }),
    ).rejects.toBeInstanceOf(UnsupportedOperationalSummaryFilterError);
    await expect(
      repository.getOperationalSummary({
        unitId: "HITECH",
        query: operationalQuery({ caseMix: "Medical" }),
      }),
    ).rejects.toBeInstanceOf(UnsupportedOperationalSummaryFilterError);
    expect(executor.calls).toEqual([]);
  });

  it("rejects incomplete or invalid metric rows before leaving the boundary", async () => {
    const repository = new RedshiftOperationalSummaryRepository(
      new RecordingExecutor([row("U1", 1, 2, 0.5)]),
    );

    await expect(
      repository.getOperationalSummary({
        unitId: "HITECH",
        query: operationalQuery(),
      }),
    ).rejects.toThrow(/operational summary response/i);
  });
});

class RecordingExecutor implements SqlExecutor {
  readonly calls: Array<{ text: string; parameters: readonly unknown[] }> = [];

  constructor(private readonly rows: readonly unknown[]) {}

  async query<T>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<readonly T[]> {
    this.calls.push({ text, parameters });
    return this.rows as readonly T[];
  }
}

function operationalQuery(
  overrides: Partial<OperationalSummaryQuery> = {},
): OperationalSummaryQuery {
  return {
    orgId: "aster-india",
    clusterId: "south",
    period: "MTD",
    from: "2026-08-01",
    to: "2026-08-27",
    payorIds: [],
    payorGroupIds: [],
    caseMix: "All",
    ...overrides,
  };
}

function row(
  metricId: "U1" | "U2" | "U3" | "U15",
  numerator: number | null,
  denominator: number | null,
  metricValue: number | null,
) {
  return {
    metric_id: metricId,
    metric_version: "m4-hitech-operational-summary-v1",
    numerator,
    denominator,
    metric_value: metricValue,
    freshness_status: "CURRENT",
    pet_capability: "enabled",
    quality_reason: null,
    watermark: "2026-08-27",
  };
}
