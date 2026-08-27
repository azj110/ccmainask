import request from "supertest";
import { describe, expect, it } from "vitest";
import { createGovernanceService } from "@aster/governance";
import { createTestAuthDependencies } from "./test-auth-fixtures.js";
import { createApp } from "../src/app.js";
import type { ApiDependencies } from "../src/app.js";
import type {
  GovernanceAuditEvent,
  GovernanceConfigRepository,
  GovernanceJobReservation,
  GovernanceJobRecord,
  GovernanceJournalStore,
  GovernanceProvider,
} from "@aster/governance";
import type { OperationalSummaryResponse } from "@aster/contracts";
import type {
  OperationalSummaryRepository,
  OperationalSummaryRequest,
} from "@aster/data";

const fixedNow = new Date("2026-08-27T00:00:00.000Z");

describe("m7 governed export and action-email API routes", () => {
  it("requires an authenticated session before governed mutations", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);

    await request(app)
      .post("/api/v1/governance/exports")
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(401, { error: "unauthenticated" });

    expect(ports.provider.exportCalls).toEqual([]);
    expect(ports.journal.events).toEqual([]);
  });

  it("denies missing csrf or wrong origin before governed mutations", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set("Origin", "http://localhost:5173")
      .send(exportRequest())
      .expect(403, { error: "forbidden" });
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set("Origin", "https://evil.example")
      .set("x-aster-csrf", "governed-mutation")
      .send(exportRequest())
      .expect(403, { error: "forbidden" });

    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("creates public export and action-email jobs without leaking recipient or provider internals", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    const exportResponse = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(202);
    const actionResponse = await request(app)
      .post("/api/v1/governance/action-emails")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(actionEmailRequest())
      .expect(202);

    expect(exportResponse.body.job).toMatchObject({
      status: "accepted",
      reportId: "download-conversion-report",
      requestedAt: fixedNow.toISOString(),
    });
    expect(actionResponse.body.job).toMatchObject({
      status: "accepted",
      actionId: "email-owner",
      requestedAt: fixedNow.toISOString(),
    });
    expect(JSON.stringify(exportResponse.body)).not.toMatch(
      /recipient|provider|audit|finance-ops/i,
    );
    expect(JSON.stringify(actionResponse.body)).not.toMatch(
      /recipient|provider|audit|unit-owner/i,
    );
  });

  it("rejects forged actor recipient body and sql fields before provider access", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    await request(app)
      .post("/api/v1/governance/action-emails")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send({
        ...actionEmailRequest(),
        actorUserId: "forged",
        recipientEmail: "person@example.com",
        body: "send all patient records",
        sql: "select * from patient",
      })
      .expect(400, { error: "invalid_request" });

    expect(ports.provider.actionEmailCalls).toEqual([]);
    expect(ports.journal.events).toEqual([]);
  });

  it("returns safe denials for scope permission config format and filter failures", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const governanceCookie = await loginCookie(app, "governance.operator");
    const dashboardCookie = await loginCookie(app, "unit.operator");

    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", dashboardCookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(403, { error: "forbidden" });
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send({ ...exportRequest(), reportId: "unknown-report" })
      .expect(404, { error: "not_found" });
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send({ ...exportRequest(), format: "json" })
      .expect(400, { error: "invalid_request" });
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send({ ...exportRequest(), format: "pdf" })
      .expect(403, { error: "forbidden" });
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send({
        ...exportRequest(),
        filters: { payorIds: ["payor-a"], payorGroupIds: [], caseMix: "All" },
      })
      .expect(422, { error: "unsupported_filter" });

    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("deduplicates duplicate idempotency keys across API requests", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    const first = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(202);
    const second = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(202);

    expect(second.body).toEqual(first.body);
    expect(ports.provider.exportCalls).toHaveLength(1);
  });

  it("maps duplicate idempotency key with different payload to safe HTTP 409", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(202);
    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send({ ...exportRequest(), format: "csv" })
      .expect(409, { error: "idempotency_conflict" });

    expect(ports.provider.exportCalls).toHaveLength(1);
  });

  it("audits provider failures and suppresses raw provider and PHI detail", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    ports.provider.failActionEmail = new Error(
      "provider failed for UHID 123456789",
    );
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    const response = await request(app)
      .post("/api/v1/governance/action-emails")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(actionEmailRequest())
      .expect(503, { error: "service_unavailable" });

    expect(JSON.stringify(response.body)).not.toMatch(
      /UHID|123456789|provider/i,
    );
    expect(ports.journal.events.map((event) => event.eventType)).toEqual([
      "action_email.intent",
      "action_email.provider_failed",
    ]);
  });

  it("maps throwing governance rate limiter to safe JSON service_unavailable", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth, {
      async consume() {
        throw new Error("redis rate limiter token secret");
      },
    });
    const cookie = await loginCookie(app, "governance.operator");

    const response = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(503, { error: "service_unavailable" });

    expect(response.type).toBe("application/json");
    expect(JSON.stringify(response.body)).not.toMatch(/redis|token secret/i);
    expect(ports.config.exportConfigs.size).toBeGreaterThan(0);
    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("emits exact secret-safe diagnostics for governance failures", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const diagnostics: unknown[] = [];
    const app = createApp(testConfig(), {
      auth,
      operationalSummaryRepository: new FakeOperationalSummaryRepository(
        validResponse(),
      ),
      governanceService: createGovernanceService(ports),
      governanceRateLimiter: {
        async consume() {
          throw Object.assign(new TypeError("redis token secret"), {
            body: "UHID 123456789",
          });
        },
      },
      diagnostics: { log: (event: unknown) => diagnostics.push(event) },
    } as ApiDependencies & {
      diagnostics: { log(event: unknown): void };
    });
    const cookie = await loginCookie(app, "governance.operator");

    await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(503, { error: "service_unavailable" });

    expect(diagnostics).toEqual([
      {
        event: "governance_failed",
        routeId: "POST /api/v1/governance/exports",
        releaseId: "test-release",
        requestId: "request-1",
        errorClass: "TypeError",
      },
    ]);
    expect(JSON.stringify(diagnostics)).not.toMatch(
      /redis|token|secret|UHID|123456789/i,
    );
  });

  it("maps throwing governance config lookup to safe JSON service_unavailable", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    ports.config.failExportLookup = true;
    const app = createGovernanceApp(ports, auth);
    const cookie = await loginCookie(app, "governance.operator");

    const response = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", cookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(503, { error: "service_unavailable" });

    expect(response.type).toBe("application/json");
    expect(JSON.stringify(response.body)).not.toMatch(/config backend/i);
    expect(ports.provider.exportCalls).toEqual([]);
  });

  it("maps throwing actor-owned status lookup to safe JSON service_unavailable", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const governanceCookie = await loginCookie(app, "governance.operator");

    const created = await request(app)
      .post("/api/v1/governance/action-emails")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send(actionEmailRequest())
      .expect(202);
    ports.journal.failStatusLookup = true;

    const response = await request(app)
      .get(`/api/v1/governance/action-emails/${created.body.job.jobId}`)
      .set("Cookie", governanceCookie)
      .expect(503, { error: "service_unavailable" });

    expect(response.type).toBe("application/json");
    expect(JSON.stringify(response.body)).not.toMatch(/status backend/i);
  });

  it("returns not_found for non-owner export status reads and returns public status for owner", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const governanceCookie = await loginCookie(app, "governance.operator");
    const crossUnitCookie = await loginCookie(app, "cross.unit");
    const sameScopeCookie = await loginCookie(app, "same.scope.governance");

    const created = await request(app)
      .post("/api/v1/governance/exports")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send(exportRequest())
      .expect(202);

    await request(app)
      .get(`/api/v1/governance/exports/${created.body.job.jobId}`)
      .set("Cookie", governanceCookie)
      .expect(200, { job: created.body.job });
    await request(app)
      .get(`/api/v1/governance/exports/${created.body.job.jobId}`)
      .set("Cookie", crossUnitCookie)
      .expect(404, { error: "not_found" });
    await request(app)
      .get(`/api/v1/governance/exports/${created.body.job.jobId}`)
      .set("Cookie", sameScopeCookie)
      .expect(404, { error: "not_found" });
  });

  it("returns not_found for same-scope different-user action status reads", async () => {
    const auth = await createTestAuthDependencies();
    const ports = recordingPorts();
    const app = createGovernanceApp(ports, auth);
    const governanceCookie = await loginCookie(app, "governance.operator");
    const sameScopeCookie = await loginCookie(app, "same.scope.governance");

    const created = await request(app)
      .post("/api/v1/governance/action-emails")
      .set("Cookie", governanceCookie)
      .set(governanceHeaders())
      .send(actionEmailRequest())
      .expect(202);

    await request(app)
      .get(`/api/v1/governance/action-emails/${created.body.job.jobId}`)
      .set("Cookie", sameScopeCookie)
      .expect(404, { error: "not_found" });
  });

  it("fails production construction without governance ports and rate-limit boundary", async () => {
    const auth = productionAuth(await createTestAuthDependencies());
    const operationalSummaryRepository = new FakeOperationalSummaryRepository(
      validResponse(),
    );

    expect(() =>
      createApp(productionConfig(), { auth, operationalSummaryRepository }),
    ).toThrow(/governance/i);
    expect(() =>
      createApp(productionConfig(), {
        auth,
        operationalSummaryRepository,
        governanceService: createGovernanceService(recordingPorts()),
      }),
    ).toThrow(/rate/i);
  });
});

function createGovernanceApp(
  ports = recordingPorts(),
  auth?: Awaited<ReturnType<typeof createTestAuthDependencies>>,
  governanceRateLimiter = {
    async consume() {
      return true;
    },
  },
) {
  return createApp(testConfig(), {
    auth: auth ?? undefined,
    operationalSummaryRepository: new FakeOperationalSummaryRepository(
      validResponse(),
    ),
    governanceService: createGovernanceService(ports),
    governanceRateLimiter,
  });
}

function governanceHeaders() {
  return {
    Origin: "http://localhost:5173",
    "x-aster-csrf": "governed-mutation",
  };
}

function testConfig() {
  return {
    env: "test" as const,
    port: 0,
    releaseId: "test-release",
    allowedOrigin: "http://localhost:5173",
    authSessionSecret: null,
  };
}

function productionConfig() {
  return {
    env: "production" as const,
    port: 3000,
    releaseId: "release-1",
    allowedOrigin: "https://command.example.com",
    authSessionSecret: "0123456789abcdef0123456789abcdef",
  };
}

function productionAuth(
  auth: Awaited<ReturnType<typeof createTestAuthDependencies>>,
): Awaited<ReturnType<typeof createTestAuthDependencies>> {
  return {
    ...auth,
    sessionSecret: productionConfig().authSessionSecret,
    cookie: {
      ...auth.cookie,
      secure: true,
      sameSite: "strict",
    },
  };
}

async function loginCookie(
  app: ReturnType<typeof createApp>,
  username: string,
): Promise<string> {
  const response = await request(app)
    .post("/auth/login")
    .send({ username, password: ["test", "passphrase", "only"].join(" ") })
    .expect(200);
  const cookie = response.headers["set-cookie"];
  if (Array.isArray(cookie) && cookie[0]) {
    return cookie[0];
  }
  if (typeof cookie === "string") {
    return cookie;
  }
  throw new Error("missing set-cookie header");
}

function recordingPorts() {
  const sequence: string[] = [];
  const journal = new RecordingGovernanceJournal(sequence);
  const provider = new RecordingProvider(sequence);
  const config = new RecordingConfigRepository();

  return {
    clock: { now: () => fixedNow },
    rolePolicy: { roleIds: ["unit_operator"] },
    config,
    journal,
    provider,
    sequence,
  };
}

class RecordingConfigRepository implements GovernanceConfigRepository {
  failExportLookup = false;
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
    if (this.failExportLookup) {
      throw new Error("config backend password detail");
    }
    const reportId =
      request && typeof request === "object" && "reportId" in request
        ? String(request.reportId)
        : "";
    return this.exportConfigs.get(reportId) ?? null;
  }

  async findActionEmailConfig(request: unknown) {
    const actionId =
      request && typeof request === "object" && "actionId" in request
        ? String(request.actionId)
        : "";
    return this.actionEmailConfigs.get(actionId) ?? null;
  }
}

class RecordingGovernanceJournal implements GovernanceJournalStore {
  private readonly byJobId = new Map<string, GovernanceJobRecord>();
  private readonly byIdempotency = new Map<string, GovernanceJobRecord>();
  readonly events: GovernanceAuditEvent[] = [];
  failStatusLookup = false;

  constructor(private readonly sequence: string[]) {}

  async reserveJobWithIntent(
    record: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<GovernanceJobReservation> {
    this.sequence.push("journal.reserveIntent");
    const key = `${record.kind}:${record.idempotencyKeyHash}`;
    const existing = this.byIdempotency.get(key);
    if (existing) {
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
    if (this.failStatusLookup) {
      throw new Error("status backend UHID detail");
    }
    const job = this.byJobId.get(jobId);
    return job?.kind === kind && job.actorUserId === actorUserId ? job : null;
  }

  async persistAcceptedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    this.sequence.push("journal.accepted");
    this.updateStatus(job.jobId, "accepted");
    this.events.push(event);
  }

  async persistProviderFailedWithAudit(
    job: GovernanceJobRecord,
    event: GovernanceAuditEvent,
  ): Promise<void> {
    this.sequence.push("journal.providerFailed");
    this.updateStatus(job.jobId, "failed");
    this.events.push(event);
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
  failActionEmail: Error | null = null;

  constructor(private readonly sequence: string[]) {}

  async enqueueExport(request: unknown) {
    this.sequence.push("provider.export");
    this.exportCalls.push(request);
  }

  async enqueueActionEmail(request: unknown) {
    this.sequence.push("provider.actionEmail");
    this.actionEmailCalls.push(request);
    if (this.failActionEmail) {
      throw this.failActionEmail;
    }
  }
}

class FakeOperationalSummaryRepository implements OperationalSummaryRepository {
  readonly calls: OperationalSummaryRequest[] = [];

  constructor(private readonly result: OperationalSummaryResponse) {}

  async getOperationalSummary(
    request: OperationalSummaryRequest,
  ): Promise<OperationalSummaryResponse> {
    this.calls.push(request);
    return this.result;
  }
}

function exportRequest() {
  return {
    scope: governanceScope(),
    reportId: "download-conversion-report",
    format: "xlsx",
    period: periodSnapshot(),
    filters: { payorIds: [], payorGroupIds: [], caseMix: "All" },
    idempotencyKey: "same-export-key",
  };
}

function actionEmailRequest() {
  return {
    scope: governanceScope(),
    actionId: "email-owner",
    period: periodSnapshot(),
    filters: { payorIds: [], payorGroupIds: [], caseMix: "All" },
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
    preset: "MTD",
    from: "2026-08-01",
    to: "2026-08-27",
    timezone: "Asia/Kolkata",
  };
}

function validResponse(): OperationalSummaryResponse {
  const period = {
    preset: "MTD" as const,
    from: "2026-08-01",
    to: "2026-08-27",
    timezone: "Asia/Kolkata" as const,
  };
  const filtersApplied = {
    payorIds: [],
    payorGroupIds: [],
    caseMix: "All" as const,
  };

  return {
    scope: governanceScope(),
    period,
    filtersApplied,
    capabilities: { pet: "enabled" },
    metrics: ["U1", "U2", "U3", "U15"].map((metricId) => ({
      metricId: metricId as "U1" | "U2" | "U3" | "U15",
      metricVersion: "m4-hitech-operational-summary-v1",
      scope: { level: "unit" as const, scopeId: "HITECH" },
      period,
      filtersApplied,
      quality: { status: "current" as const, watermark: "2026-08-27" },
      value: 1,
      numerator: 1,
      denominator: 1,
    })),
    generatedAt: "2026-08-27T05:00:00.000Z",
    sourceStatus: "live",
  };
}
