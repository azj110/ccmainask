import { z } from "zod";

export const QualityStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("current"), watermark: z.string().optional() }),
  z.object({
    status: z.literal("stale"),
    watermark: z.string(),
    reason: z.string(),
  }),
  z.object({ status: z.literal("partial"), reason: z.string() }),
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
]);

export const ScopeLevelSchema = z.enum(["group", "cluster", "unit", "doctor"]);

export const AuthorizedScopeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("granted"),
    level: ScopeLevelSchema,
    scopeIds: z.array(z.string()).min(1),
  }),
  z.object({
    status: z.literal("denied"),
    reason: z.enum(["missing_scope", "forbidden", "expired_session"]),
  }),
]);

export const PeriodSnapshotSchema = z.object({
  preset: z.enum(["MTD", "QTD", "YTD", "CUSTOM"]),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.literal("Asia/Kolkata"),
});

export const FilterSnapshotSchema = z.object({
  payorIds: z.array(z.string().trim().min(1)),
  payorGroupIds: z.array(z.string().trim().min(1)),
  caseMix: z.enum(["All", "Medical", "Surgical"]),
});

export const MetricEnvelopeSchema = z.object({
  metricId: z
    .string()
    .regex(
      /^(F[1-3]|G([1-9]|10)|C([1-9]|10|11)|U([1-9]|1[0-7])|D([1-9]|10|11)|X[1-4])$/,
    ),
  metricVersion: z.string().min(1),
  scope: z.object({
    level: ScopeLevelSchema,
    scopeId: z.string().min(1),
  }),
  period: PeriodSnapshotSchema,
  filtersApplied: FilterSnapshotSchema,
  quality: QualityStateSchema,
  value: z.number().nullable(),
  numerator: z.number().nullable(),
  denominator: z.number().nullable(),
});

export const SessionPermissionsSchema = z.object({
  userId: z.string().min(1),
  roleId: z.string().trim().min(1),
  scopes: AuthorizedScopeSchema,
  permissions: z.array(
    z.enum([
      "patient_detail.read",
      "phi_export",
      "config.write",
      "action.send",
    ]),
  ),
});

export type QualityState = z.infer<typeof QualityStateSchema>;
export type AuthorizedScope = z.infer<typeof AuthorizedScopeSchema>;
export type PeriodSnapshot = z.infer<typeof PeriodSnapshotSchema>;
export type FilterSnapshot = z.infer<typeof FilterSnapshotSchema>;
export type MetricEnvelope = z.infer<typeof MetricEnvelopeSchema>;
export type SessionPermissions = z.infer<typeof SessionPermissionsSchema>;
