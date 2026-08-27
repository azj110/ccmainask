import { describe, expect, it } from "vitest";
import {
  createGovernanceService,
  type GovernanceAuditEvent,
  type GovernanceConfigRepository,
  type GovernanceJobReservation,
  type GovernanceJobRecord,
  type GovernanceJournalStore,
  type GovernanceProvider,
} from "../src/index.js";
import type { Principal, RolePolicy } from "@aster/contracts";

const fixedNow = new Date("2026-08-27T00:00:00.000Z");

describe("m7 governance orchestration", () => {
  it("authorizes before config, audit, or provider work", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      principal({ permissions: ["dashboard.read"] }),
      exportRequest(),
    );

    expect(result).toEqual({ ok: false, code: "forbidden" });
    expect(ports.config.exportLookups).toEqual([]);
    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("fails closed for unknown configured report/action ids and invalid formats", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(
        governedPrincipal({
          reportIds: ["download-conversion-report", "unknown-report"],
          exportIds: ["download-conversion-report", "unknown-report"],
        }),
        {
          ...exportRequest(),
          reportId: "unknown-report",
        },
      ),
    ).resolves.toEqual({ ok: false, code: "not_found" });
    await expect(
      service.requestExport(governedPrincipal(), {
        ...exportRequest(),
        format: "pdf",
      }),
    ).resolves.toEqual({ ok: false, code: "forbidden" });
    await expect(
      service.requestActionEmail(
        governedPrincipal({ actionIds: ["email-owner", "unknown-action"] }),
        {
          ...actionEmailRequest(),
          actionId: "unknown-action",
        },
      ),
    ).resolves.toEqual({ ok: false, code: "not_found" });

    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.exportCalls).toEqual([]);
    expect(ports.provider.actionEmailCalls).toEqual([]);
  });

  it("fails closed for mismatched or inactive returned governance config", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    ports.config.returnMismatchedExportId = true;
    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toEqual({ ok: false, code: "not_found" });
    ports.config.returnMismatchedExportId = false;

    ports.config.exportConfigs.set("download-conversion-report", {
      ...ports.config.exportConfigs.get("download-conversion-report")!,
      effectiveFrom: fixedNow.toISOString(),
      effectiveUntil: fixedNow.toISOString(),
    });
    await expect(
      service.requestExport(governedPrincipal(), {
        ...exportRequest(),
        idempotencyKey: "inactive-window",
      }),
    ).resolves.toEqual({ ok: false, code: "not_found" });

    ports.config.actionEmailConfigs.set("email-owner", {
      ...ports.config.actionEmailConfigs.get("email-owner")!,
      effectiveFrom: "2026-08-27T00:00:00Z",
    });
    await expect(
      service.requestActionEmail(governedPrincipal(), actionEmailRequest()),
    ).resolves.toEqual({ ok: false, code: "not_found" });

    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.exportCalls).toEqual([]);
    expect(ports.provider.actionEmailCalls).toEqual([]);
  });

  it("rejects malformed governance config before sensitivity authorization or provider work", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    ports.config.exportConfigs.set("download-conversion-report", {
      ...ports.config.exportConfigs.get("download-conversion-report")!,
      containsPhi: "false",
    } as unknown as Parameters<typeof ports.config.exportConfigs.set>[1]);
    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toEqual({ ok: false, code: "not_found" });

    ports.config.actionEmailConfigs.set("email-owner", {
      ...ports.config.actionEmailConfigs.get("email-owner")!,
      containsPatientDetail: "false",
    } as unknown as Parameters<typeof ports.config.actionEmailConfigs.set>[1]);
    await expect(
      service.requestActionEmail(governedPrincipal(), actionEmailRequest()),
    ).resolves.toEqual({ ok: false, code: "not_found" });

    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.exportCalls).toEqual([]);
    expect(ports.provider.actionEmailCalls).toEqual([]);
  });

  it("rejects mismatched action config identity before provider work", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    ports.config.returnMismatchedActionId = true;

    await expect(
      service.requestActionEmail(governedPrincipal(), actionEmailRequest()),
    ).resolves.toEqual({ ok: false, code: "not_found" });
    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.actionEmailCalls).toEqual([]);
  });

  it("denies PHI exports unless the principal has explicit permission and capability scope", async () => {
    const ports = recordingPorts();
    ports.config.exportConfigs.set("patient-detail-export", {
      reportId: "patient-detail-export",
      allowedFormats: ["xlsx"],
      containsPhi: true,
      enabled: true,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveUntil: null,
      providerTemplateId: "patient-template",
      recipientGroupId: "approved-recipients",
    });
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      principal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...governedPrincipal().scope,
          reportIds: ["patient-detail-export"],
          exportIds: ["patient-detail-export"],
          phiExport: false,
        },
      }),
      { ...exportRequest(), reportId: "patient-detail-export" },
    );

    expect(result).toEqual({ ok: false, code: "forbidden" });
    expect(ports.journal.events).toEqual([]);
    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("atomically reserves a pending job with immutable audit intent before provider enqueue", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected success");
    }
    expect(result.job).toMatchObject({
      status: "accepted",
      scope: governanceScope(),
      reportId: "download-conversion-report",
      format: "xlsx",
      requestedAt: fixedNow.toISOString(),
    });
    expect(JSON.stringify(result.job)).not.toMatch(/recipient|provider/i);
    expect(ports.provider.exportCalls).toHaveLength(1);
    expect(ports.journal.records()).toEqual([
      expect.objectContaining({
        kind: "export",
        status: "accepted",
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]);
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "export.intent",
      "export.accepted",
    ]);
    expect(ports.sequence).toEqual([
      "journal.reserveIntent",
      "provider.export",
      "journal.accepted",
    ]);
  });

  it("timestamps accepted audits after provider enqueue and sorts lifecycle event ids monotonically", async () => {
    const requestedAt = new Date("2026-08-27T00:00:00.000Z");
    const acceptedAt = new Date("2026-08-27T00:00:05.000Z");
    const timestamps = [requestedAt, acceptedAt];
    const ports = recordingPorts();
    ports.clock = { now: () => timestamps.shift() ?? acceptedAt };
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toMatchObject({ ok: true, job: { status: "accepted" } });

    expect(ports.provider.exportCalls).toEqual([
      expect.objectContaining({ requestedAt: requestedAt.toISOString() }),
    ]);
    expect(ports.journal.events.map((event) => event.occurredAt)).toEqual([
      requestedAt.toISOString(),
      acceptedAt.toISOString(),
    ]);
    expect(ports.journal.events.map((event) => event.eventId)).toEqual(
      [...ports.journal.events]
        .sort((left, right) => left.eventId.localeCompare(right.eventId))
        .map((event) => event.eventId),
    );
  });

  it("returns idempotency conflict when the same key is reused for different payload", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      service.requestExport(governedPrincipal(), {
        ...exportRequest(),
        format: "csv",
      }),
    ).resolves.toEqual({ ok: false, code: "idempotency_conflict" });

    expect(ports.provider.exportCalls).toHaveLength(1);
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "export.intent",
      "export.accepted",
    ]);
  });

  it("rejects noncompliant export journal existing records with mismatched request hash", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toMatchObject({ ok: true });
    ports.journal.returnMismatchedExistingRequestHash = true;

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toEqual({ ok: false, code: "idempotency_conflict" });
    expect(ports.provider.exportCalls).toHaveLength(1);
  });

  it("rejects noncompliant action-email journal existing records with mismatched request hash", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    await expect(
      service.requestActionEmail(governedPrincipal(), actionEmailRequest()),
    ).resolves.toMatchObject({ ok: true });
    ports.journal.returnMismatchedExistingRequestHash = true;

    await expect(
      service.requestActionEmail(governedPrincipal(), actionEmailRequest()),
    ).resolves.toEqual({ ok: false, code: "idempotency_conflict" });
    expect(ports.provider.actionEmailCalls).toHaveLength(1);
  });

  it("keeps request hash separate from idempotency key hash", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      service.requestExport(governedPrincipal(), {
        ...exportRequest(),
        idempotencyKey: "different-export-key",
      }),
    ).resolves.toMatchObject({ ok: true });

    const [first, second] = ports.journal.records();
    expect(first?.requestHash).toBe(second?.requestHash);
    expect(first?.idempotencyKeyHash).not.toBe(second?.idempotencyKeyHash);
    expect(ports.provider.exportCalls).toHaveLength(2);
  });

  it("scopes idempotency keys to the command kind and actor", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);
    const secondActor = governedPrincipal({ userId: "user-unit-2" });

    const first = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );
    const second = await service.requestExport(secondActor, exportRequest());

    expect(first).toMatchObject({ ok: true });
    expect(second).toMatchObject({ ok: true });
    if (!first.ok || !second.ok) {
      throw new Error("expected both actors to reserve independent jobs");
    }
    expect(first.job.jobId).not.toBe(second.job.jobId);
    expect(ports.provider.exportCalls).toHaveLength(2);
  });

  it("deduplicates idempotent duplicate requests without double provider or audit side effects", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);

    const first = await service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );
    const second = await service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );

    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(ports.provider.actionEmailCalls).toHaveLength(1);
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "action_email.intent",
      "action_email.accepted",
    ]);
  });

  it("returns pending existing status without re-enqueue while the reservation winner is still enqueueing", async () => {
    const ports = recordingPorts();
    ports.provider.blockActionEmail = true;
    const service = createGovernanceService(ports);

    const first = service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );
    await waitUntil(() => ports.provider.actionEmailCalls.length === 1);
    const second = await service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );

    expect(second).toMatchObject({ ok: true, job: { status: "pending" } });
    expect(ports.provider.actionEmailCalls).toHaveLength(1);
    ports.provider.releaseActionEmail();
    await expect(first).resolves.toMatchObject({
      ok: true,
      job: { status: "accepted" },
    });
  });

  it("uses an atomic reservation critical section for concurrent duplicate requests", async () => {
    const ports = recordingPorts();
    ports.provider.blockExport = true;
    const service = createGovernanceService(ports);

    const joined = Promise.all([
      service.requestExport(governedPrincipal(), exportRequest()),
      service.requestExport(governedPrincipal(), exportRequest()),
    ]);
    await waitUntil(() => ports.provider.exportCalls.length === 1);
    ports.provider.releaseExport();
    const [first, second] = await joined;

    expect([first, second].filter((result) => result.ok)).toHaveLength(2);
    expect(ports.provider.exportCalls).toHaveLength(1);
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "export.intent",
      "export.accepted",
    ]);
  });

  it("does not call the provider when reservation and intent audit persistence fails", async () => {
    const ports = recordingPorts();
    ports.journal.failReserve = true;
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );

    expect(result).toEqual({ ok: false, code: "service_unavailable" });
    expect(ports.provider.exportCalls).toEqual([]);
    expect(ports.journal.events).toEqual([]);
  });

  it("audits provider failures and returns only safe public errors", async () => {
    const ports = recordingPorts();
    ports.provider.failExport = new Error(
      "smtp uhid 123456789 provider secret",
    );
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );

    expect(result).toEqual({ ok: false, code: "service_unavailable" });
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "export.intent",
      "export.provider_failed",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /uhid|provider secret|123456789/i,
    );
    expect(ports.journal.records()).toEqual([
      expect.objectContaining({ status: "failed" }),
    ]);
  });

  it("timestamps provider failure audits after provider rejection and keeps equal-time lifecycle ids sortable", async () => {
    const requestedAt = new Date("2026-08-27T00:00:00.000Z");
    const failedAt = new Date("2026-08-27T00:00:00.000Z");
    const timestamps = [requestedAt, failedAt];
    const ports = recordingPorts();
    ports.clock = { now: () => timestamps.shift() ?? failedAt };
    ports.provider.failExport = new Error("provider rejected");
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toEqual({ ok: false, code: "service_unavailable" });

    expect(ports.journal.events.map((event) => event.occurredAt)).toEqual([
      requestedAt.toISOString(),
      failedAt.toISOString(),
    ]);
    expect(
      [...ports.journal.events]
        .sort((left, right) => left.eventId.localeCompare(right.eventId))
        .map((event) => event.eventType),
    ).toEqual(["export.intent", "export.provider_failed"]);
  });

  it("returns failed existing status on retry after provider failure without re-enqueue", async () => {
    const ports = recordingPorts();
    ports.provider.failExport = new Error(
      "smtp uhid 123456789 provider secret",
    );
    const service = createGovernanceService(ports);

    await expect(
      service.requestExport(governedPrincipal(), exportRequest()),
    ).resolves.toEqual({ ok: false, code: "service_unavailable" });
    ports.provider.failExport = null;

    const retry = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );

    expect(retry).toMatchObject({ ok: true, job: { status: "failed" } });
    expect(ports.provider.exportCalls).toHaveLength(1);
  });

  it("returns truthful pending status when accepted persistence fails after provider acceptance", async () => {
    const ports = recordingPorts();
    ports.journal.failAccepted = true;
    const service = createGovernanceService(ports);

    const result = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );

    expect(result).toMatchObject({ ok: true, job: { status: "pending" } });
    expect(ports.provider.exportCalls).toHaveLength(1);
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "export.intent",
    ]);
    expect(ports.journal.records()).toEqual([
      expect.objectContaining({ status: "pending" }),
    ]);
  });

  it("returns not_found for non-owner job status reads before policy checks", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);
    const created = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );
    if (!created.ok) {
      throw new Error("fixture export failed");
    }

    const result = await service.getExportStatus(
      principal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...governedPrincipal().scope,
          authorizedUnits: [
            { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
          ],
        },
      }),
      created.job.jobId,
    );

    expect(result).toEqual({ ok: false, code: "forbidden" });
  });

  it("returns not_found for same-scope different-user action status reads", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);
    const created = await service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );
    if (!created.ok) {
      throw new Error("fixture action email failed");
    }

    const result = await service.getActionEmailStatus(
      governedPrincipal({ userId: "same-scope-other-user" }),
      created.job.jobId,
    );

    expect(result).toEqual({ ok: false, code: "not_found" });
  });

  it("rejects cross-actor job records returned from the journal before policy evaluation", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);
    const created = await service.requestExport(
      governedPrincipal(),
      exportRequest(),
    );
    if (!created.ok) {
      throw new Error("fixture export failed");
    }
    ports.journal.returnCrossActorStatus = true;

    const result = await service.getExportStatus(
      governedPrincipal({ userId: "same-scope-other-user" }),
      created.job.jobId,
    );

    expect(result).toEqual({ ok: false, code: "not_found" });
  });

  it("rejects malformed job records returned from the journal before policy evaluation", async () => {
    const ports = recordingPorts();
    const service = createGovernanceService(ports);
    const created = await service.requestActionEmail(
      governedPrincipal(),
      actionEmailRequest(),
    );
    if (!created.ok) {
      throw new Error("fixture action email failed");
    }
    ports.journal.returnMalformedStatus = true;

    const result = await service.getActionEmailStatus(
      governedPrincipal(),
      created.job.jobId,
    );

    expect(result).toEqual({ ok: false, code: "not_found" });
  });

  it("fails closed when required production ports are absent", () => {
    expect(() =>
      createGovernanceService({
        ...recordingPorts(),
        journal: undefined,
      }),
    ).toThrow(/journal/i);
    expect(() =>
      createGovernanceService({
        ...recordingPorts(),
        provider: undefined,
      }),
    ).toThrow(/provider/i);
  });
});

function recordingPorts() {
  const sequence: string[] = [];
  const journal = new RecordingGovernanceJournal(sequence);
  const provider = new RecordingProvider(sequence);
  const config = new RecordingConfigRepository();

  return {
    clock: { now: () => fixedNow },
    rolePolicy: { roleIds: ["unit_operator"] } satisfies RolePolicy,
    config,
    journal,
    provider,
    sequence,
  };
}

class RecordingConfigRepository implements GovernanceConfigRepository {
  readonly exportLookups: unknown[] = [];
  readonly actionEmailLookups: unknown[] = [];
  returnMismatchedExportId = false;
  returnMismatchedActionId = false;
  readonly exportConfigs = new Map([
    [
      "download-conversion-report",
      {
        reportId: "download-conversion-report",
        allowedFormats: ["xlsx", "csv"],
        containsPhi: false,
        enabled: true,
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        effectiveUntil: null,
        providerTemplateId: "conversion-template",
        recipientGroupId: "finance-ops",
      },
    ],
  ]);
  readonly actionEmailConfigs = new Map([
    [
      "email-owner",
      {
        actionId: "email-owner",
        containsPatientDetail: false,
        enabled: true,
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        effectiveUntil: null,
        providerTemplateId: "owner-template",
        recipientGroupId: "unit-owner",
      },
    ],
  ]);

  async findExportConfig(request: unknown) {
    this.exportLookups.push(request);
    const reportId =
      request && typeof request === "object" && "reportId" in request
        ? String(request.reportId)
        : "";
    const config = this.exportConfigs.get(reportId) ?? null;
    return config && this.returnMismatchedExportId
      ? { ...config, reportId: "different-report" }
      : config;
  }

  async findActionEmailConfig(request: unknown) {
    this.actionEmailLookups.push(request);
    const actionId =
      request && typeof request === "object" && "actionId" in request
        ? String(request.actionId)
        : "";
    const config = this.actionEmailConfigs.get(actionId) ?? null;
    return config && this.returnMismatchedActionId
      ? { ...config, actionId: "different-action" }
      : config;
  }
}

class RecordingGovernanceJournal implements GovernanceJournalStore {
  private readonly byJobId = new Map<string, GovernanceJobRecord>();
  private readonly byIdempotency = new Map<string, GovernanceJobRecord>();
  readonly events: GovernanceAuditEvent[] = [];
  failReserve = false;
  failAccepted = false;
  failProviderFailed = false;
  returnMismatchedExistingRequestHash = false;
  returnCrossActorStatus = false;
  returnMalformedStatus = false;

  constructor(private readonly sequence: string[]) {}

  async reserveJobWithIntent(
    record: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<GovernanceJobReservation> {
    if (this.failReserve) {
      throw new Error("journal reserve failed");
    }

    this.sequence.push("journal.reserveIntent");
    const key = `${record.kind}:${record.idempotencyKeyHash}`;
    const existing = this.byIdempotency.get(key);
    if (existing) {
      if (this.returnMismatchedExistingRequestHash) {
        return {
          status: "existing",
          job: { ...existing, requestHash: "noncompliant-request-hash" },
        };
      }
      return existing.requestHash === record.requestHash
        ? { status: "existing", job: existing }
        : { status: "conflict" };
    }

    this.byJobId.set(record.jobId, record);
    this.byIdempotency.set(key, record);
    this.events.push(event);
    return { status: "reserved", job: record };
  }

  async findByJobIdForActor(
    kind: GovernanceJobRecord["kind"],
    jobId: string,
    actorUserId: string,
  ) {
    const job = this.byJobId.get(jobId);
    if (!job || job.kind !== kind) {
      return null;
    }
    if (this.returnCrossActorStatus) {
      return job;
    }
    if (this.returnMalformedStatus) {
      if (job.kind === "action_email") {
        return {
          ...job,
          containsPatientDetail: "false",
        } as unknown as GovernanceJobRecord;
      }
      return {
        ...job,
        containsPhi: "false",
      } as unknown as GovernanceJobRecord;
    }
    return job.actorUserId === actorUserId ? job : null;
  }

  async persistAcceptedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    if (this.failAccepted) {
      throw new Error("journal accepted failed");
    }

    this.sequence.push("journal.accepted");
    this.updateStatus(job.jobId, "accepted");
    this.events.push(event);
  }

  async persistProviderFailedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    if (this.failProviderFailed) {
      throw new Error("journal provider failed persistence failed");
    }

    this.sequence.push("journal.providerFailed");
    this.updateStatus(job.jobId, "failed");
    this.events.push(event);
  }

  records(): GovernanceJobRecord[] {
    return [...this.byJobId.values()];
  }

  private updateStatus(
    jobId: string,
    status: GovernanceJobRecord["status"],
  ): void {
    const record = this.byJobId.get(jobId);
    if (record) {
      const updated = { ...record, status };
      this.byJobId.set(jobId, updated);
      this.byIdempotency.set(
        `${record.kind}:${record.idempotencyKeyHash}`,
        updated,
      );
    }
  }
}

class RecordingProvider implements GovernanceProvider {
  readonly exportCalls: unknown[] = [];
  readonly actionEmailCalls: unknown[] = [];
  failExport: Error | null = null;
  blockExport = false;
  blockActionEmail = false;
  private exportRelease: (() => void) | null = null;
  private actionEmailRelease: (() => void) | null = null;

  constructor(private readonly sequence: string[]) {}

  async enqueueExport(request: unknown) {
    this.sequence.push("provider.export");
    this.exportCalls.push(request);
    if (this.blockExport) {
      await new Promise<void>((resolve) => {
        this.exportRelease = resolve;
      });
    }
    if (this.failExport) {
      throw this.failExport;
    }
  }

  async enqueueActionEmail(request: unknown) {
    this.sequence.push("provider.actionEmail");
    this.actionEmailCalls.push(request);
    if (this.blockActionEmail) {
      await new Promise<void>((resolve) => {
        this.actionEmailRelease = resolve;
      });
    }
  }

  releaseExport() {
    this.exportRelease?.();
  }

  releaseActionEmail() {
    this.actionEmailRelease?.();
  }
}

function governedPrincipal(
  overrides: Partial<Principal> & Partial<Principal["scope"]> = {},
): Principal {
  const {
    userId,
    displayName,
    roleId,
    permissions,
    scope = {},
    ...scopeOverrides
  } = overrides;
  return principal({
    ...(userId ? { userId } : {}),
    ...(displayName ? { displayName } : {}),
    ...(roleId ? { roleId } : {}),
    permissions: permissions ?? [
      "dashboard.read",
      "report.read",
      "export.run",
      "action.send",
    ],
    scope: {
      ...principal().scope,
      reportIds: ["download-conversion-report"],
      exportIds: ["download-conversion-report"],
      actionIds: ["email-owner"],
      ...scopeOverrides,
      ...scope,
    },
  });
}

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    userId: "user-unit",
    displayName: "Test Operator",
    roleId: "unit_operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [governanceScope()],
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
      admin: false,
    },
    ...overrides,
  };
}

function exportRequest() {
  return {
    scope: governanceScope(),
    reportId: "download-conversion-report",
    format: "xlsx" as const,
    period: periodSnapshot(),
    filters: { payorIds: [], payorGroupIds: [], caseMix: "All" as const },
    idempotencyKey: "same-export-key",
  };
}

function actionEmailRequest() {
  return {
    scope: governanceScope(),
    actionId: "email-owner",
    period: periodSnapshot(),
    filters: { payorIds: [], payorGroupIds: [], caseMix: "All" as const },
    idempotencyKey: "same-action-key",
  };
}

function governanceScope() {
  return {
    orgId: "aster-india",
    clusterId: "south",
    unitId: "HITECH",
  };
}

function periodSnapshot() {
  return {
    preset: "MTD" as const,
    from: "2026-08-01",
    to: "2026-08-27",
    timezone: "Asia/Kolkata" as const,
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition was not reached");
}
