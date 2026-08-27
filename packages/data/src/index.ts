import {
  OperationalSummaryMetricIdSchema,
  OperationalSummaryResponseSchema,
  type OperationalSummaryCapability,
  type OperationalSummaryMetricId,
  type OperationalSummaryQuery,
  type OperationalSummaryResponse,
  type QualityState,
} from "@aster/contracts";
import { z } from "zod";

export type SqlParameter = string | number | boolean | null;

export type SqlExecutor = {
  query<T>(
    text: string,
    parameters: readonly SqlParameter[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<readonly T[]>;
};

export type OperationalSummaryRequest = {
  unitId: string;
  query: OperationalSummaryQuery;
};

export type OperationalSummaryRepository = {
  getOperationalSummary(
    request: OperationalSummaryRequest,
  ): Promise<OperationalSummaryResponse>;
};

export type Clock = {
  now(): Date;
};

export class UnsupportedOperationalSummaryFilterError extends Error {
  constructor(message = "unsupported operational summary filter") {
    super(message);
    this.name = "UnsupportedOperationalSummaryFilterError";
  }
}

export class UnsupportedOperationalSummaryScopeError extends Error {
  constructor(message = "unsupported operational summary scope") {
    super(message);
    this.name = "UnsupportedOperationalSummaryScopeError";
  }
}

export class RedshiftOperationalSummaryRepository
  implements OperationalSummaryRepository
{
  constructor(
    private readonly executor: SqlExecutor,
    private readonly clock: Clock = systemClock,
  ) {}

  async getOperationalSummary({
    unitId,
    query,
  }: OperationalSummaryRequest): Promise<OperationalSummaryResponse> {
    assertSupportedScope(unitId);
    assertSupportedFilters(query);

    const rows = await this.executor.query<OperationalSummaryRow>(
      operationalSummarySql,
      [query.orgId, query.clusterId, unitId, query.from, query.to],
    );
    const parsedRows = z.array(OperationalSummaryRowSchema).parse(rows);
    const response = buildResponse({
      unitId,
      query,
      rows: parsedRows,
      generatedAt: this.clock.now().toISOString(),
    });
    const parsed = OperationalSummaryResponseSchema.safeParse(response);
    if (!parsed.success) {
      throw new Error("operational summary response failed validation");
    }

    return parsed.data;
  }
}

const operationalSummarySql = `
with metric_rows as (
    select
        metric_id,
        metric_version,
        numerator,
        denominator,
        metric_value,
        freshness_status,
        case freshness_status
            when 'CURRENT' then 0
            when 'PARTIAL' then 10
            when 'LATE' then 20
            when 'STALE' then 30
            when 'SOURCE_BLOCKED' then 40
            when 'NOT_ELIGIBLE' then 50
            when 'TARGET_NOT_CONFIGURED' then 60
            else 99
        end as freshness_rank,
        pet_capability,
        quality_reason,
        watermark
    from aster_cc.v_api_operational_summary_hitech_unit_day
    where org_key = $1
      and cluster_key = $2
      and unit_key = $3
      and event_date between $4::date and $5::date
      and metric_id in ('U1', 'U2', 'U3', 'U15')
),
aggregate_rows as (
    select
        metric_id,
        metric_version,
        sum(numerator)::decimal(18, 6) as raw_numerator,
        sum(denominator)::decimal(18, 6) as raw_denominator,
        max(freshness_rank) as freshness_rank,
        case
            when metric_id = 'U15'
                and bool_and(
                    coalesce(pet_capability, 'not_configured') = 'enabled'
                    and freshness_rank < 40
                    and numerator is not null
                    and denominator is not null
                )
                then 'enabled'
            when metric_id = 'U15'
                and bool_and(
                    coalesce(pet_capability, 'not_configured') = 'not_eligible'
                )
                then 'not_eligible'
            when metric_id = 'U15' then 'not_configured'
            else 'enabled'
        end as u15_rollup_state,
        case
            when bool_or(coalesce(pet_capability, 'not_configured') = 'enabled')
                then 'enabled'
            when bool_or(coalesce(pet_capability, 'not_configured') = 'not_eligible')
                then 'not_eligible'
            else 'not_configured'
        end as metric_pet_capability,
        min(quality_reason) as quality_reason,
        max(watermark) as watermark
    from metric_rows
    group by metric_id, metric_version
)
select
    metric_id,
    metric_version,
    case
        when u15_rollup_state <> 'enabled' then null
        else raw_numerator
    end as numerator,
    case
        when u15_rollup_state <> 'enabled' then null
        else raw_denominator
    end as denominator,
    case
        when u15_rollup_state <> 'enabled' then null
        when metric_id in ('U1', 'U15')
            then raw_numerator / nullif(raw_denominator, 0)
        else raw_numerator
    end as metric_value,
    case
        when metric_id = 'U15'
            and u15_rollup_state = 'not_configured'
            and freshness_rank < 40
            then 'SOURCE_BLOCKED'
        else case freshness_rank
            when 0 then 'CURRENT'
            when 10 then 'PARTIAL'
            when 20 then 'LATE'
            when 30 then 'STALE'
            when 40 then 'SOURCE_BLOCKED'
            when 50 then 'NOT_ELIGIBLE'
            when 60 then 'TARGET_NOT_CONFIGURED'
            when 99 then 'SOURCE_BLOCKED'
            else 'SOURCE_BLOCKED'
        end
    end as freshness_status,
    case
        when metric_id = 'U15' then u15_rollup_state
        else metric_pet_capability
    end as pet_capability,
    quality_reason,
    watermark
from aggregate_rows
order by
    case metric_id
        when 'U1' then 1
        when 'U2' then 2
        when 'U3' then 3
        when 'U15' then 4
        else 99
    end
`;

const metricOrder: OperationalSummaryMetricId[] = ["U1", "U2", "U3", "U15"];

const NullableNumberSchema = z.preprocess((value) => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return Number(value);
  }
  return value;
}, z.number().finite().nullable());

const OperationalSummaryRowSchema = z
  .object({
    metric_id: OperationalSummaryMetricIdSchema,
    metric_version: z.string().min(1),
    numerator: NullableNumberSchema,
    denominator: NullableNumberSchema,
    metric_value: NullableNumberSchema,
    freshness_status: z.enum([
      "CURRENT",
      "PARTIAL",
      "LATE",
      "STALE",
      "SOURCE_BLOCKED",
      "TARGET_NOT_CONFIGURED",
      "NOT_ELIGIBLE",
    ]),
    pet_capability: z.enum(["enabled", "not_eligible", "not_configured"]),
    quality_reason: z.string().min(1).nullable(),
    watermark: z.string().min(1).nullable(),
  })
  .strict();

type OperationalSummaryRow = z.infer<typeof OperationalSummaryRowSchema>;

function assertSupportedScope(unitId: string): void {
  if (unitId !== "HITECH") {
    throw new UnsupportedOperationalSummaryScopeError();
  }
}

export function assertSupportedFilters(query: OperationalSummaryQuery): void {
  if (
    query.payorIds.length > 0 ||
    query.payorGroupIds.length > 0 ||
    query.caseMix !== "All"
  ) {
    throw new UnsupportedOperationalSummaryFilterError();
  }
}

function buildResponse({
  unitId,
  query,
  rows,
  generatedAt,
}: {
  unitId: string;
  query: OperationalSummaryQuery;
  rows: readonly OperationalSummaryRow[];
  generatedAt: string;
}): OperationalSummaryResponse {
  const normalizedRows = rows.map(normalizeOperationalSummaryRow);
  const byMetricId = new Map(normalizedRows.map((row) => [row.metric_id, row]));
  const metrics = metricOrder.map((metricId) => {
    const row = byMetricId.get(metricId);
    if (!row) {
      throw new Error("operational summary response failed validation");
    }

    return {
      metricId,
      metricVersion: row.metric_version,
      scope: {
        level: "unit" as const,
        scopeId: unitId,
      },
      period: periodSnapshot(query),
      filtersApplied: filtersApplied(query),
      quality: qualityState(row),
      value: row.metric_value,
      numerator: row.numerator,
      denominator: row.denominator,
    };
  });

  return {
    scope: {
      orgId: query.orgId,
      clusterId: query.clusterId,
      unitId,
    },
    period: periodSnapshot(query),
    filtersApplied: filtersApplied(query),
    capabilities: {
      pet: petCapability(normalizedRows),
    },
    metrics,
    generatedAt,
    sourceStatus: normalizedRows.some(
      (row) => row.freshness_status === "SOURCE_BLOCKED",
    )
      ? "unavailable"
      : "live",
  };
}

function periodSnapshot(query: OperationalSummaryQuery) {
  return {
    preset: query.period,
    from: query.from,
    to: query.to,
    timezone: "Asia/Kolkata" as const,
  };
}

function filtersApplied(query: OperationalSummaryQuery) {
  return {
    payorIds: query.payorIds,
    payorGroupIds: query.payorGroupIds,
    caseMix: query.caseMix,
  };
}

function qualityState(row: OperationalSummaryRow): QualityState {
  if (row.freshness_status === "CURRENT") {
    return row.watermark
      ? { status: "current", watermark: row.watermark }
      : { status: "current" };
  }

  if (row.freshness_status === "PARTIAL") {
    return {
      status: "partial",
      reason: row.quality_reason ?? row.freshness_status,
    };
  }

  if (row.freshness_status === "LATE" || row.freshness_status === "STALE") {
    return {
      status: "stale",
      watermark: row.watermark ?? "unavailable",
      reason: row.quality_reason ?? row.freshness_status,
    };
  }

  return {
    status: "unavailable",
    reason: row.quality_reason ?? row.freshness_status,
  };
}

function normalizeOperationalSummaryRow(
  row: OperationalSummaryRow,
): OperationalSummaryRow {
  if (row.metric_id !== "U15") {
    return row;
  }

  if (row.pet_capability === "enabled" && canTrustEnabledU15PeriodRollup(row)) {
    return row;
  }

  if (row.pet_capability === "not_eligible") {
    return {
      ...row,
      numerator: null,
      denominator: null,
      metric_value: null,
    };
  }

  return {
    ...row,
    numerator: null,
    denominator: null,
    metric_value: null,
    freshness_status: unavailableFreshnessStatus(row),
    pet_capability: "not_configured",
  };
}

function canTrustEnabledU15PeriodRollup(row: OperationalSummaryRow): boolean {
  return (
    (row.freshness_status === "CURRENT" ||
      row.freshness_status === "PARTIAL" ||
      row.freshness_status === "LATE" ||
      row.freshness_status === "STALE") &&
    row.numerator !== null &&
    row.denominator !== null
  );
}

function unavailableFreshnessStatus(
  row: OperationalSummaryRow,
): OperationalSummaryRow["freshness_status"] {
  if (
    row.freshness_status === "SOURCE_BLOCKED" ||
    row.freshness_status === "TARGET_NOT_CONFIGURED" ||
    row.freshness_status === "NOT_ELIGIBLE"
  ) {
    return row.freshness_status;
  }

  return "SOURCE_BLOCKED";
}

function petCapability(
  rows: readonly OperationalSummaryRow[],
): OperationalSummaryCapability {
  return (
    rows.find((row) => row.metric_id === "U15")?.pet_capability ??
    "not_configured"
  );
}

const systemClock: Clock = {
  now() {
    return new Date();
  },
};
