import { z } from "zod";

const IsoOperationalDateSchema = z
  .string()
  .date()
  .refine((date) => !date.startsWith("0000-"), {
    message: "year 0000 is not a valid operational date",
  });

const hasValidOperationalDateRange = (from: string, to: string) =>
  IsoOperationalDateSchema.safeParse(from).success &&
  IsoOperationalDateSchema.safeParse(to).success;

export const QualityStateSchema = z.discriminatedUnion("status", [
  z
    .object({ status: z.literal("current"), watermark: z.string().optional() })
    .strict(),
  z
    .object({
      status: z.literal("stale"),
      watermark: z.string(),
      reason: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("partial"), reason: z.string() }).strict(),
  z.object({ status: z.literal("unavailable"), reason: z.string() }).strict(),
]);

export const ScopeLevelSchema = z.enum(["group", "cluster", "unit", "doctor"]);

export const AuthorizedScopeSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("granted"),
      level: ScopeLevelSchema,
      scopeIds: z.array(z.string()).min(1),
    })
    .strict(),
  z
    .object({
      status: z.literal("denied"),
      reason: z.enum(["missing_scope", "forbidden", "expired_session"]),
    })
    .strict(),
]);

export const PeriodSnapshotSchema = z
  .object({
    preset: z.enum(["MTD", "QTD", "YTD", "CUSTOM"]),
    from: IsoOperationalDateSchema,
    to: IsoOperationalDateSchema,
    timezone: z.literal("Asia/Kolkata"),
  })
  .strict()
  .superRefine((period, ctx) => {
    if (
      hasValidOperationalDateRange(period.from, period.to) &&
      period.from > period.to
    ) {
      ctx.addIssue({
        code: "custom",
        message: "from must be less than or equal to to",
        path: ["to"],
      });
    }
  });

export const FilterSnapshotSchema = z
  .object({
    payorIds: z.array(z.string().trim().min(1)),
    payorGroupIds: z.array(z.string().trim().min(1)),
    caseMix: z.enum(["All", "Medical", "Surgical"]),
  })
  .strict();
export const FilterSelectionSchema = FilterSnapshotSchema;

export const MetricEnvelopeSchema = z
  .object({
    metricId: z
      .string()
      .regex(
        /^(F[1-3]|G([1-9]|10)|C([1-9]|10|11)|U([1-9]|1[0-7])|D([1-9]|10|11)|X[1-4])$/,
      ),
    metricVersion: z.string().min(1),
    scope: z
      .object({
        level: ScopeLevelSchema,
        scopeId: z.string().min(1),
      })
      .strict(),
    period: PeriodSnapshotSchema,
    filtersApplied: FilterSnapshotSchema,
    quality: QualityStateSchema,
    value: z.number().nullable(),
    numerator: z.number().nullable(),
    denominator: z.number().nullable(),
  })
  .strict();

export const OperationalSummaryMetricIdSchema = z.enum([
  "U1",
  "U2",
  "U3",
  "U15",
]);

export const OperationalSummaryCapabilitySchema = z.enum([
  "enabled",
  "not_eligible",
  "not_configured",
]);

export const OperationalSummaryQuerySchema = z
  .object({
    orgId: z.string().trim().min(1),
    clusterId: z.string().trim().min(1),
    period: z.enum(["MTD", "QTD", "YTD", "CUSTOM"]),
    from: IsoOperationalDateSchema,
    to: IsoOperationalDateSchema,
    // Transport adapters must collect repeated query keys into arrays before schema parsing.
    payorIds: z.array(z.string().trim().min(1)),
    payorGroupIds: z.array(z.string().trim().min(1)),
    caseMix: z.enum(["All", "Medical", "Surgical"]),
  })
  .strict()
  .superRefine((query, ctx) => {
    if (
      hasValidOperationalDateRange(query.from, query.to) &&
      query.from > query.to
    ) {
      ctx.addIssue({
        code: "custom",
        message: "from must be less than or equal to to",
        path: ["to"],
      });
    }
  });

const OperationalSummaryMetricEnvelopeSchema = MetricEnvelopeSchema.extend({
  metricId: OperationalSummaryMetricIdSchema,
}).strict();

export const OperationalSummaryResponseSchema = z
  .object({
    scope: z
      .object({
        orgId: z.string().trim().min(1),
        clusterId: z.string().trim().min(1),
        unitId: z.string().trim().min(1),
      })
      .strict(),
    period: PeriodSnapshotSchema,
    filtersApplied: FilterSelectionSchema,
    capabilities: z
      .object({
        pet: OperationalSummaryCapabilitySchema,
      })
      .strict(),
    metrics: z.array(OperationalSummaryMetricEnvelopeSchema).length(4),
    generatedAt: z.string().datetime(),
    sourceStatus: z.enum(["live", "unavailable"]),
  })
  .strict()
  .superRefine((response, ctx) => {
    const expectedIds = ["U1", "U2", "U3", "U15"];
    const seen = new Set<string>();

    for (const metric of response.metrics) {
      if (metric.scope.level !== "unit") {
        ctx.addIssue({
          code: "custom",
          message: "All operational summary metrics must use unit scope",
          path: ["metrics"],
        });
        break;
      }

      if (metric.scope.scopeId !== response.scope.unitId) {
        ctx.addIssue({
          code: "custom",
          message:
            "Operational summary metrics must match response scope unitId",
          path: ["metrics"],
        });
        break;
      }

      seen.add(metric.metricId);
    }

    if (
      seen.size !== expectedIds.length ||
      expectedIds.some((metricId) => !seen.has(metricId))
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Operational summary metrics must include exactly one each of U1, U2, U3, and U15",
        path: ["metrics"],
      });
    }
  });

export const SessionPermissionsSchema = z.object({
  userId: z.string().min(1),
  roleId: z.string().trim().min(1),
  scopes: AuthorizedScopeSchema,
  permissions: z.array(
    z.enum([
      "dashboard.read",
      "patient_detail.read",
      "report.read",
      "export.run",
      "phi_export.run",
      "config.write",
      "action.send",
      "admin.write",
    ]),
  ),
});

export const AuthPermissionSchema = z.enum([
  "dashboard.read",
  "patient_detail.read",
  "report.read",
  "export.run",
  "phi_export.run",
  "action.send",
  "admin.write",
]);

const IdListSchema = z.array(z.string().trim().min(1));

export const AuthorizedUnitScopeSchema = z
  .object({
    orgId: z.string().trim().min(1),
    clusterId: z.string().trim().min(1),
    unitId: z.string().trim().min(1),
  })
  .strict();

export const AuthScopeSchema = z
  .object({
    authorizedUnits: z.array(AuthorizedUnitScopeSchema).min(1),
    patientDetail: z.boolean(),
    phiExport: z.boolean().optional(),
    reportIds: IdListSchema,
    exportIds: IdListSchema,
    actionIds: IdListSchema.optional(),
    admin: z.boolean(),
  })
  .strict();

export const PrincipalSchema = z.object({
  userId: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  roleId: z.string().trim().min(1),
  permissions: z.array(AuthPermissionSchema),
  scope: AuthScopeSchema,
});

export const RolePolicySchema = z.object({
  roleIds: IdListSchema,
});

export const LoginRequestSchema = z.object({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
});

export const SessionRecordSchema = z.object({
  sessionId: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  idleExpiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

export const GovernanceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const GovernanceJobIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const IdempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const GovernedScopeSchema = AuthorizedUnitScopeSchema;

export const GovernedExportFormatSchema = z.enum(["xlsx", "csv", "pdf"]);

export const GovernedExportRequestSchema = z
  .object({
    scope: GovernedScopeSchema,
    reportId: GovernanceIdSchema,
    format: GovernedExportFormatSchema,
    period: PeriodSnapshotSchema,
    filters: FilterSelectionSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const GovernedActionEmailRequestSchema = z
  .object({
    scope: GovernedScopeSchema,
    actionId: GovernanceIdSchema,
    period: PeriodSnapshotSchema,
    filters: FilterSelectionSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const GovernedJobPublicStatusSchema = z.enum([
  "pending",
  "accepted",
  "running",
  "succeeded",
  "failed",
]);

export const GovernedExportJobStatusSchema = z
  .object({
    jobId: GovernanceJobIdSchema,
    status: GovernedJobPublicStatusSchema,
    scope: GovernedScopeSchema,
    reportId: GovernanceIdSchema,
    format: GovernedExportFormatSchema,
    requestedAt: z.string().datetime(),
  })
  .strict();

export const GovernedActionEmailJobStatusSchema = z
  .object({
    jobId: GovernanceJobIdSchema,
    status: GovernedJobPublicStatusSchema,
    scope: GovernedScopeSchema,
    actionId: GovernanceIdSchema,
    requestedAt: z.string().datetime(),
  })
  .strict();

export const AuthCookieConfigSchema = z.object({
  name: z.string().trim().min(1),
  httpOnly: z.literal(true),
  secure: z.boolean(),
  sameSite: z.enum(["lax", "strict"]),
  maxAgeSeconds: z
    .number()
    .int()
    .positive()
    .max(60 * 60 * 24),
  path: z.literal("/"),
});

export const LoginRateLimitPolicySchema = z.object({
  maxFailures: z.number().int().positive(),
  windowSeconds: z.number().int().positive(),
  lockoutSeconds: z.number().int().positive(),
  persistence: z.literal("repository_required_for_production"),
});

export type QualityState = z.infer<typeof QualityStateSchema>;
export type AuthorizedScope = z.infer<typeof AuthorizedScopeSchema>;
export type PeriodSnapshot = z.infer<typeof PeriodSnapshotSchema>;
export type FilterSnapshot = z.infer<typeof FilterSnapshotSchema>;
export type FilterSelection = z.infer<typeof FilterSelectionSchema>;
export type MetricEnvelope = z.infer<typeof MetricEnvelopeSchema>;
export type OperationalSummaryMetricId = z.infer<
  typeof OperationalSummaryMetricIdSchema
>;
export type OperationalSummaryCapability = z.infer<
  typeof OperationalSummaryCapabilitySchema
>;
export type OperationalSummaryQuery = z.infer<
  typeof OperationalSummaryQuerySchema
>;
export type OperationalSummaryResponse = z.infer<
  typeof OperationalSummaryResponseSchema
>;
export type SessionPermissions = z.infer<typeof SessionPermissionsSchema>;
export type AuthPermission = z.infer<typeof AuthPermissionSchema>;
export type AuthorizedUnitScope = z.infer<typeof AuthorizedUnitScopeSchema>;
export type AuthScope = z.infer<typeof AuthScopeSchema>;
export type Principal = z.infer<typeof PrincipalSchema>;
export type RolePolicy = z.infer<typeof RolePolicySchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type SessionRecord = z.infer<typeof SessionRecordSchema>;
export type AuthCookieConfig = z.infer<typeof AuthCookieConfigSchema>;
export type LoginRateLimitPolicy = z.infer<typeof LoginRateLimitPolicySchema>;
export type GovernedScope = z.infer<typeof GovernedScopeSchema>;
export type GovernedExportFormat = z.infer<typeof GovernedExportFormatSchema>;
export type GovernedExportRequest = z.infer<typeof GovernedExportRequestSchema>;
export type GovernedActionEmailRequest = z.infer<
  typeof GovernedActionEmailRequestSchema
>;
export type GovernedJobPublicStatus = z.infer<
  typeof GovernedJobPublicStatusSchema
>;
export type GovernedExportJobStatus = z.infer<
  typeof GovernedExportJobStatusSchema
>;
export type GovernedActionEmailJobStatus = z.infer<
  typeof GovernedActionEmailJobStatusSchema
>;
