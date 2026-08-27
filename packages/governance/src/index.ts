import { createHash } from "node:crypto";
import { decidePolicy } from "@aster/auth";
import {
  GovernedActionEmailJobStatusSchema,
  GovernedActionEmailRequestSchema,
  GovernedExportFormatSchema,
  GovernedExportJobStatusSchema,
  GovernedExportRequestSchema,
  GovernanceIdSchema,
  type GovernedActionEmailJobStatus,
  type GovernedActionEmailRequest,
  type GovernedExportFormat,
  type GovernedExportJobStatus,
  type GovernedExportRequest,
  type GovernedJobPublicStatus,
  type GovernedScope,
  type Principal,
  type RolePolicy,
} from "@aster/contracts";
import {
  assertSupportedFilters,
  UnsupportedOperationalSummaryFilterError,
} from "@aster/data";
import { z } from "zod";

export type GovernanceResultCode =
  | "invalid_request"
  | "forbidden"
  | "not_found"
  | "unsupported_filter"
  | "idempotency_conflict"
  | "service_unavailable";

export type GovernanceCommandResult<TJob> =
  | { ok: true; job: TJob }
  | { ok: false; code: GovernanceResultCode };

export type GovernanceClock = {
  now(): Date;
};

export type GovernedExportConfig = {
  reportId: string;
  allowedFormats: readonly GovernedExportFormat[];
  containsPhi: boolean;
  enabled: boolean;
  effectiveFrom: string;
  effectiveUntil: string | null;
  providerTemplateId: string;
  recipientGroupId: string;
};

export type GovernedActionEmailConfig = {
  actionId: string;
  containsPatientDetail: boolean;
  enabled: boolean;
  effectiveFrom: string;
  effectiveUntil: string | null;
  providerTemplateId: string;
  recipientGroupId: string;
};

export type GovernanceConfigRepository = {
  findExportConfig(request: {
    reportId: string;
    scope: GovernedScope;
    requestedAt: string;
  }): Promise<GovernedExportConfig | null>;
  findActionEmailConfig(request: {
    actionId: string;
    scope: GovernedScope;
    requestedAt: string;
  }): Promise<GovernedActionEmailConfig | null>;
};

export type GovernanceJobRecord =
  | {
      kind: "export";
      jobId: string;
      idempotencyKeyHash: string;
      requestHash: string;
      status: GovernedJobPublicStatus;
      actorUserId: string;
      scope: GovernedScope;
      reportId: string;
      format: GovernedExportFormat;
      requestedAt: string;
      containsPhi: boolean;
    }
  | {
      kind: "action_email";
      jobId: string;
      idempotencyKeyHash: string;
      requestHash: string;
      status: GovernedJobPublicStatus;
      actorUserId: string;
      scope: GovernedScope;
      actionId: string;
      requestedAt: string;
      containsPatientDetail: boolean;
    };

export type GovernanceAuditEvent = {
  eventId: string;
  eventType:
    | "export.intent"
    | "export.accepted"
    | "export.provider_failed"
    | "action_email.intent"
    | "action_email.accepted"
    | "action_email.provider_failed";
  jobId: string;
  actorUserId: string;
  scope: GovernedScope;
  occurredAt: string;
};

export type GovernanceJobReservation =
  | { status: "reserved"; job: GovernanceJobRecord }
  | { status: "existing"; job: GovernanceJobRecord }
  | { status: "conflict" };

export type GovernanceJournalStore = {
  reserveJobWithIntent(
    record: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<GovernanceJobReservation>;
  findByJobIdForActor(
    kind: GovernanceJobRecord["kind"],
    jobId: string,
    actorUserId: string,
  ): Promise<GovernanceJobRecord | null>;
  persistAcceptedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void>;
  persistProviderFailedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void>;
};

export type GovernanceProvider = {
  /**
   * Provider implementations must enqueue idempotently by deterministic jobId.
   */
  enqueueExport(request: {
    jobId: string;
    actorUserId: string;
    scope: GovernedScope;
    reportId: string;
    format: GovernedExportFormat;
    period: GovernedExportRequest["period"];
    filters: GovernedExportRequest["filters"];
    requestedAt: string;
    providerTemplateId: string;
    recipientGroupId: string;
  }): Promise<void>;
  /**
   * Provider implementations must enqueue idempotently by deterministic jobId.
   */
  enqueueActionEmail(request: {
    jobId: string;
    actorUserId: string;
    scope: GovernedScope;
    actionId: string;
    period: GovernedActionEmailRequest["period"];
    filters: GovernedActionEmailRequest["filters"];
    requestedAt: string;
    providerTemplateId: string;
    recipientGroupId: string;
  }): Promise<void>;
};

export type GovernanceDependencies = {
  clock: GovernanceClock;
  rolePolicy: RolePolicy;
  config: GovernanceConfigRepository;
  journal: GovernanceJournalStore;
  provider: GovernanceProvider;
};

export type GovernanceService = {
  requestExport(
    principal: Principal,
    input: unknown,
  ): Promise<GovernanceCommandResult<GovernedExportJobStatus>>;
  requestActionEmail(
    principal: Principal,
    input: unknown,
  ): Promise<GovernanceCommandResult<GovernedActionEmailJobStatus>>;
  getExportStatus(
    principal: Principal,
    jobId: string,
  ): Promise<GovernanceCommandResult<GovernedExportJobStatus>>;
  getActionEmailStatus(
    principal: Principal,
    jobId: string,
  ): Promise<GovernanceCommandResult<GovernedActionEmailJobStatus>>;
};

const StrictInstantSchema = z.string().datetime().refine(parseStrictInstant, {
  message: "must be an exact ISO instant",
});

const GovernedExportConfigSchema = z
  .object({
    reportId: GovernanceIdSchema,
    allowedFormats: z.array(GovernedExportFormatSchema).min(1),
    containsPhi: z.boolean(),
    enabled: z.boolean(),
    effectiveFrom: StrictInstantSchema,
    effectiveUntil: StrictInstantSchema.nullable(),
    providerTemplateId: GovernanceIdSchema,
    recipientGroupId: GovernanceIdSchema,
  })
  .strict()
  .superRefine((config, ctx) => {
    addEffectiveOrderIssue(config.effectiveFrom, config.effectiveUntil, ctx);
  });

const GovernedActionEmailConfigSchema = z
  .object({
    actionId: GovernanceIdSchema,
    containsPatientDetail: z.boolean(),
    enabled: z.boolean(),
    effectiveFrom: StrictInstantSchema,
    effectiveUntil: StrictInstantSchema.nullable(),
    providerTemplateId: GovernanceIdSchema,
    recipientGroupId: GovernanceIdSchema,
  })
  .strict()
  .superRefine((config, ctx) => {
    addEffectiveOrderIssue(config.effectiveFrom, config.effectiveUntil, ctx);
  });

const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);

const ExportJobRecordSchema = GovernedExportJobStatusSchema.extend({
  kind: z.literal("export"),
  idempotencyKeyHash: HashSchema,
  requestHash: HashSchema,
  actorUserId: z.string().trim().min(1),
  containsPhi: z.boolean(),
}).strict();

const ActionEmailJobRecordSchema = GovernedActionEmailJobStatusSchema.extend({
  kind: z.literal("action_email"),
  idempotencyKeyHash: HashSchema,
  requestHash: HashSchema,
  actorUserId: z.string().trim().min(1),
  containsPatientDetail: z.boolean(),
}).strict();

export function createGovernanceService(
  dependencies: Partial<GovernanceDependencies>,
): GovernanceService {
  assertDependency(dependencies.clock, "clock");
  assertDependency(dependencies.rolePolicy, "role policy");
  assertDependency(dependencies.config, "config repository");
  assertDependency(dependencies.journal, "journal store");
  assertDependency(dependencies.provider, "provider");

  const deps = dependencies as GovernanceDependencies;

  return {
    async requestExport(principal, input) {
      const parsed = GovernedExportRequestSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, code: "invalid_request" };
      }

      const request = parsed.data;
      const initialDecision = decidePolicy(
        principal,
        exportPolicyRequest(request, false),
        deps.rolePolicy,
      );
      if (!initialDecision.allowed) {
        return { ok: false, code: "forbidden" };
      }

      const filterResult = assertGovernedFilters(request);
      if (!filterResult.ok) {
        return filterResult;
      }

      const requestedAt = deps.clock.now().toISOString();
      const config = await deps.config.findExportConfig({
        reportId: request.reportId,
        scope: request.scope,
        requestedAt,
      });
      const parsedConfig = parseExportConfig(config);
      if (
        !parsedConfig ||
        parsedConfig.reportId !== request.reportId ||
        !isEffective(parsedConfig, requestedAt)
      ) {
        return { ok: false, code: "not_found" };
      }
      if (!parsedConfig.allowedFormats.includes(request.format)) {
        return { ok: false, code: "forbidden" };
      }
      if (parsedConfig.containsPhi) {
        const phiDecision = decidePolicy(
          principal,
          exportPolicyRequest(request, true),
          deps.rolePolicy,
        );
        if (!phiDecision.allowed) {
          return { ok: false, code: "forbidden" };
        }
      }

      const job = exportJobRecord(
        principal,
        request,
        requestedAt,
        parsedConfig,
      );
      const reservation = await reserveJob(deps, job, requestedAt);
      if (!reservation.ok) {
        return { ok: false, code: reservation.code };
      }
      if (reservation.status === "existing") {
        if (
          reservation.job.kind !== "export" ||
          reservation.job.actorUserId !== principal.userId ||
          reservation.job.idempotencyKeyHash !== job.idempotencyKeyHash ||
          reservation.job.requestHash !== job.requestHash
        ) {
          return { ok: false, code: "idempotency_conflict" };
        }
        return { ok: true, job: publicExportJob(reservation.job) };
      }

      try {
        await deps.provider.enqueueExport({
          jobId: job.jobId,
          actorUserId: principal.userId,
          scope: request.scope,
          reportId: request.reportId,
          format: request.format,
          period: request.period,
          filters: request.filters,
          requestedAt,
          providerTemplateId: parsedConfig.providerTemplateId,
          recipientGroupId: parsedConfig.recipientGroupId,
        });
      } catch {
        await persistProviderFailed(deps, job, deps.clock.now().toISOString());
        return { ok: false, code: "service_unavailable" };
      }

      const acceptedJob = { ...job, status: "accepted" as const };
      try {
        await deps.journal.persistAcceptedWithAudit(
          job,
          auditEvent(
            "export.accepted",
            acceptedJob,
            deps.clock.now().toISOString(),
          ),
        );
      } catch {
        return { ok: true, job: publicExportJob(job) };
      }

      return { ok: true, job: publicExportJob(acceptedJob) };
    },

    async requestActionEmail(principal, input) {
      const parsed = GovernedActionEmailRequestSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, code: "invalid_request" };
      }

      const request = parsed.data;
      const initialDecision = decidePolicy(
        principal,
        actionEmailPolicyRequest(request, false),
        deps.rolePolicy,
      );
      if (!initialDecision.allowed) {
        return { ok: false, code: "forbidden" };
      }

      const filterResult = assertGovernedFilters(request);
      if (!filterResult.ok) {
        return filterResult;
      }

      const requestedAt = deps.clock.now().toISOString();
      const config = await deps.config.findActionEmailConfig({
        actionId: request.actionId,
        scope: request.scope,
        requestedAt,
      });
      const parsedConfig = parseActionEmailConfig(config);
      if (
        !parsedConfig ||
        parsedConfig.actionId !== request.actionId ||
        !isEffective(parsedConfig, requestedAt)
      ) {
        return { ok: false, code: "not_found" };
      }
      if (parsedConfig.containsPatientDetail) {
        const detailDecision = decidePolicy(
          principal,
          actionEmailPolicyRequest(request, true),
          deps.rolePolicy,
        );
        if (!detailDecision.allowed) {
          return { ok: false, code: "forbidden" };
        }
      }

      const job = actionEmailJobRecord(
        principal,
        request,
        requestedAt,
        parsedConfig,
      );
      const reservation = await reserveJob(deps, job, requestedAt);
      if (!reservation.ok) {
        return { ok: false, code: reservation.code };
      }
      if (reservation.status === "existing") {
        if (
          reservation.job.kind !== "action_email" ||
          reservation.job.actorUserId !== principal.userId ||
          reservation.job.idempotencyKeyHash !== job.idempotencyKeyHash ||
          reservation.job.requestHash !== job.requestHash
        ) {
          return { ok: false, code: "idempotency_conflict" };
        }
        return { ok: true, job: publicActionEmailJob(reservation.job) };
      }

      try {
        await deps.provider.enqueueActionEmail({
          jobId: job.jobId,
          actorUserId: principal.userId,
          scope: request.scope,
          actionId: request.actionId,
          period: request.period,
          filters: request.filters,
          requestedAt,
          providerTemplateId: parsedConfig.providerTemplateId,
          recipientGroupId: parsedConfig.recipientGroupId,
        });
      } catch {
        await persistProviderFailed(deps, job, deps.clock.now().toISOString());
        return { ok: false, code: "service_unavailable" };
      }

      const acceptedJob = { ...job, status: "accepted" as const };
      try {
        await deps.journal.persistAcceptedWithAudit(
          job,
          auditEvent(
            "action_email.accepted",
            acceptedJob,
            deps.clock.now().toISOString(),
          ),
        );
      } catch {
        return { ok: true, job: publicActionEmailJob(job) };
      }

      return { ok: true, job: publicActionEmailJob(acceptedJob) };
    },

    async getExportStatus(principal, jobId) {
      const job = await deps.journal.findByJobIdForActor(
        "export",
        jobId,
        principal.userId,
      );
      if (!job || job.kind !== "export") {
        return { ok: false, code: "not_found" };
      }
      const parsedJob = parseExportJobRecord(job, principal);
      if (!parsedJob) {
        return { ok: false, code: "not_found" };
      }

      const decision = decidePolicy(
        principal,
        exportJobPolicyRequest(parsedJob),
        deps.rolePolicy,
      );
      if (!decision.allowed) {
        return { ok: false, code: "forbidden" };
      }

      return { ok: true, job: publicExportJob(parsedJob) };
    },

    async getActionEmailStatus(principal, jobId) {
      const job = await deps.journal.findByJobIdForActor(
        "action_email",
        jobId,
        principal.userId,
      );
      if (!job || job.kind !== "action_email") {
        return { ok: false, code: "not_found" };
      }
      const parsedJob = parseActionEmailJobRecord(job, principal);
      if (!parsedJob) {
        return { ok: false, code: "not_found" };
      }

      const decision = decidePolicy(
        principal,
        actionEmailJobPolicyRequest(parsedJob),
        deps.rolePolicy,
      );
      if (!decision.allowed) {
        return { ok: false, code: "forbidden" };
      }

      return { ok: true, job: publicActionEmailJob(parsedJob) };
    },
  };
}

function parseExportConfig(value: unknown): GovernedExportConfig | null {
  const parsed = GovernedExportConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseActionEmailConfig(
  value: unknown,
): GovernedActionEmailConfig | null {
  const parsed = GovernedActionEmailConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseExportJobRecord(
  value: unknown,
  principal: Principal,
): Extract<GovernanceJobRecord, { kind: "export" }> | null {
  const parsed = ExportJobRecordSchema.safeParse(value);
  if (!parsed.success || parsed.data.actorUserId !== principal.userId) {
    return null;
  }
  return parsed.data;
}

function parseActionEmailJobRecord(
  value: unknown,
  principal: Principal,
): Extract<GovernanceJobRecord, { kind: "action_email" }> | null {
  const parsed = ActionEmailJobRecordSchema.safeParse(value);
  if (!parsed.success || parsed.data.actorUserId !== principal.userId) {
    return null;
  }
  return parsed.data;
}

function addEffectiveOrderIssue(
  effectiveFrom: string,
  effectiveUntil: string | null,
  ctx: z.RefinementCtx,
): void {
  if (effectiveUntil === null) {
    return;
  }
  const from = parseStrictInstant(effectiveFrom);
  const until = parseStrictInstant(effectiveUntil);
  if (!from || !until || from.getTime() < until.getTime()) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    message: "effectiveUntil must be after effectiveFrom",
    path: ["effectiveUntil"],
  });
}

function assertDependency(value: unknown, name: string): asserts value {
  if (!value) {
    throw new Error(`${name} is required`);
  }
}

async function reserveJob(
  deps: GovernanceDependencies,
  job: GovernanceJobRecord,
  requestedAt: string,
): Promise<
  | { ok: true; status: "reserved" }
  | { ok: true; status: "existing"; job: GovernanceJobRecord }
  | { ok: false; code: "idempotency_conflict" | "service_unavailable" }
> {
  try {
    const reservation = await deps.journal.reserveJobWithIntent(
      job,
      auditEvent(intentEventType(job), job, requestedAt),
    );
    if (reservation.status === "conflict") {
      return { ok: false, code: "idempotency_conflict" };
    }
    if (reservation.status === "existing") {
      if (!matchesIdempotentJob(reservation.job, job)) {
        return { ok: false, code: "idempotency_conflict" };
      }
      return { ok: true, status: "existing", job: reservation.job };
    }
    return { ok: true, status: "reserved" };
  } catch {
    return { ok: false, code: "service_unavailable" };
  }
}

function matchesIdempotentJob(
  existing: GovernanceJobRecord,
  expected: GovernanceJobRecord,
): boolean {
  return (
    existing.kind === expected.kind &&
    existing.actorUserId === expected.actorUserId &&
    existing.idempotencyKeyHash === expected.idempotencyKeyHash &&
    existing.requestHash === expected.requestHash
  );
}

async function persistProviderFailed(
  deps: GovernanceDependencies,
  job: GovernanceJobRecord,
  requestedAt: string,
): Promise<void> {
  try {
    await deps.journal.persistProviderFailedWithAudit(
      job,
      auditEvent(
        providerFailedEventType(job),
        { ...job, status: "failed" },
        requestedAt,
      ),
    );
  } catch {
    return;
  }
}

function exportPolicyRequest(
  request: GovernedExportRequest,
  phiExport: boolean,
) {
  return {
    action: "export.run" as const,
    orgId: request.scope.orgId,
    clusterId: request.scope.clusterId,
    unitId: request.scope.unitId,
    patientDetail: false,
    phiExport,
    reportId: request.reportId,
    exportId: request.reportId,
    actionId: null,
    admin: false,
  };
}

function actionEmailPolicyRequest(
  request: GovernedActionEmailRequest,
  patientDetail: boolean,
) {
  return {
    action: "action.send" as const,
    orgId: request.scope.orgId,
    clusterId: request.scope.clusterId,
    unitId: request.scope.unitId,
    patientDetail,
    phiExport: false,
    reportId: null,
    exportId: null,
    actionId: request.actionId,
    admin: false,
  };
}

function exportJobPolicyRequest(
  job: Extract<GovernanceJobRecord, { kind: "export" }>,
) {
  return {
    action: "export.run" as const,
    orgId: job.scope.orgId,
    clusterId: job.scope.clusterId,
    unitId: job.scope.unitId,
    patientDetail: false,
    phiExport: job.containsPhi,
    reportId: job.reportId,
    exportId: job.reportId,
    actionId: null,
    admin: false,
  };
}

function actionEmailJobPolicyRequest(
  job: Extract<GovernanceJobRecord, { kind: "action_email" }>,
) {
  return {
    action: "action.send" as const,
    orgId: job.scope.orgId,
    clusterId: job.scope.clusterId,
    unitId: job.scope.unitId,
    patientDetail: job.containsPatientDetail,
    phiExport: false,
    reportId: null,
    exportId: null,
    actionId: job.actionId,
    admin: false,
  };
}

function assertGovernedFilters(
  request: GovernedExportRequest | GovernedActionEmailRequest,
): GovernanceCommandResult<never> | { ok: true } {
  try {
    assertSupportedFilters({
      orgId: request.scope.orgId,
      clusterId: request.scope.clusterId,
      period: request.period.preset,
      from: request.period.from,
      to: request.period.to,
      payorIds: request.filters.payorIds,
      payorGroupIds: request.filters.payorGroupIds,
      caseMix: request.filters.caseMix,
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof UnsupportedOperationalSummaryFilterError) {
      return { ok: false, code: "unsupported_filter" };
    }
    throw error;
  }
}

function isEffective(
  config: {
    enabled: boolean;
    effectiveFrom: string;
    effectiveUntil: string | null;
  },
  requestedAt: string,
): boolean {
  const requested = parseStrictInstant(requestedAt);
  const from = parseStrictInstant(config.effectiveFrom);
  const until =
    config.effectiveUntil === null
      ? null
      : parseStrictInstant(config.effectiveUntil);
  if (!requested || !from || until === false) {
    return false;
  }
  return (
    config.enabled &&
    from.getTime() <= requested.getTime() &&
    (until === null || requested.getTime() < until.getTime())
  );
}

function parseStrictInstant(value: string): Date | false {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) {
    return false;
  }
  return date;
}

function exportJobRecord(
  principal: Principal,
  request: GovernedExportRequest,
  requestedAt: string,
  config: GovernedExportConfig,
): Extract<GovernanceJobRecord, { kind: "export" }> {
  const idempotencyKeyHash = idempotencyHash(
    "export",
    principal.userId,
    request.idempotencyKey,
  );
  return {
    kind: "export",
    jobId: `export:${idempotencyKeyHash.slice(0, 32)}`,
    idempotencyKeyHash,
    requestHash: requestHash(request),
    status: "pending",
    actorUserId: principal.userId,
    scope: request.scope,
    reportId: request.reportId,
    format: request.format,
    requestedAt,
    containsPhi: config.containsPhi,
  };
}

function actionEmailJobRecord(
  principal: Principal,
  request: GovernedActionEmailRequest,
  requestedAt: string,
  config: GovernedActionEmailConfig,
): Extract<GovernanceJobRecord, { kind: "action_email" }> {
  const idempotencyKeyHash = idempotencyHash(
    "action_email",
    principal.userId,
    request.idempotencyKey,
  );
  return {
    kind: "action_email",
    jobId: `action-email:${idempotencyKeyHash.slice(0, 32)}`,
    idempotencyKeyHash,
    requestHash: requestHash(request),
    status: "pending",
    actorUserId: principal.userId,
    scope: request.scope,
    actionId: request.actionId,
    requestedAt,
    containsPatientDetail: config.containsPatientDetail,
  };
}

function publicExportJob(
  job: Extract<GovernanceJobRecord, { kind: "export" }>,
): GovernedExportJobStatus {
  return GovernedExportJobStatusSchema.parse({
    jobId: job.jobId,
    status: job.status,
    scope: job.scope,
    reportId: job.reportId,
    format: job.format,
    requestedAt: job.requestedAt,
  });
}

function publicActionEmailJob(
  job: Extract<GovernanceJobRecord, { kind: "action_email" }>,
): GovernedActionEmailJobStatus {
  return GovernedActionEmailJobStatusSchema.parse({
    jobId: job.jobId,
    status: job.status,
    scope: job.scope,
    actionId: job.actionId,
    requestedAt: job.requestedAt,
  });
}

function auditEvent(
  eventType: GovernanceAuditEvent["eventType"],
  job: GovernanceJobRecord,
  occurredAt: string,
): GovernanceAuditEvent {
  return {
    eventId: `${job.jobId}:${lifecycleSequence(eventType)}:${eventType}`,
    eventType,
    jobId: job.jobId,
    actorUserId: job.actorUserId,
    scope: job.scope,
    occurredAt,
  };
}

function intentEventType(job: GovernanceJobRecord) {
  return job.kind === "export" ? "export.intent" : "action_email.intent";
}

function providerFailedEventType(job: GovernanceJobRecord) {
  return job.kind === "export"
    ? "export.provider_failed"
    : "action_email.provider_failed";
}

function lifecycleSequence(
  eventType: GovernanceAuditEvent["eventType"],
): string {
  return eventType.endsWith(".intent") ? "0" : "1";
}

function idempotencyHash(
  kind: GovernanceJobRecord["kind"],
  actorUserId: string,
  idempotencyKey: string,
): string {
  return sha256({ kind, actorUserId, idempotencyKey });
}

function requestHash(
  request: GovernedExportRequest | GovernedActionEmailRequest,
): string {
  const content = { ...request } as Record<string, unknown>;
  delete content.idempotencyKey;
  return sha256(content);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}
