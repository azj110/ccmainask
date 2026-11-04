import { createHmac, randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import {
  AuthCookieConfigSchema,
  GovernanceIdSchema,
  ConversionSavedViewInputSchema,
  ConversionSavedViewSchema,
  ConversionSavedViewShareUpdateSchema,
  ConversionSavedViewShareStateSchema,
  ConversionRecipientSavedViewListQuerySchema,
  ConversionRecipientSavedViewPageSchema,
  ServiceWindowValueSchema,
  SERVICE_WINDOW_PROVISIONAL_MAX_DAYS,
  PetCapabilityValueSchema,
  OppServiceListValueSchema,
  PetCapabilityAuditPageSchema,
  ServiceWindowAuditPageSchema,
  OperationalSummaryQuerySchema,
  OperationalSummaryResponseSchema,
} from "@aster/contracts";
import {
  authenticate,
  decidePolicy,
  restoreSession,
  revokeSession,
  type AuthenticatedSession,
  type AuthDependencies,
  type PolicyRequest,
} from "@aster/auth";
import {
  assertSupportedFilters,
  UnsupportedOperationalSummaryFilterError,
  type OperationalSummaryRepository,
} from "@aster/data";
import type {
  GovernanceResultCode,
  GovernanceService,
} from "@aster/governance";
import type {
  DynamoGovernanceConfigRepository,
  ReadinessCheck,
} from "@aster/runtime";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_RELEASE_ID: z.string().min(1).optional(),
  ALLOWED_ORIGIN: z.string().url().optional(),
  AUTH_SESSION_SECRET: z.string().optional(),
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
});

export type ApiConfig = {
  env: "development" | "test" | "production";
  port: number;
  releaseId: string;
  allowedOrigin: string;
  authSessionSecret: string | null;
  trustedProxyHops: number;
};

export type ApiDependencies = {
  auth?: AuthDependencies;
  operationalSummaryRepository?: OperationalSummaryRepository;
  governanceService?: GovernanceService;
  governanceRateLimiter?: GovernanceRateLimiter;
  petCapabilityRepository?: Pick<
    DynamoGovernanceConfigRepository,
    "findPetCapabilityConfig"
  > &
    Partial<
      Pick<
        DynamoGovernanceConfigRepository,
        "savePetCapabilityConfig" | "listPetCapabilityAudit"
      >
    >;
  conversionSavedViewRepository?: Pick<
    DynamoGovernanceConfigRepository,
    | "createConversionSavedView"
    | "findConversionSavedView"
    | "findConversionSavedViewShares"
    | "listConversionSavedViews"
    | "updateConversionSavedView"
  > &
    Partial<
      Pick<
        DynamoGovernanceConfigRepository,
        | "updateConversionSavedViewShares"
        | "findConversionRecipientSavedView"
        | "listConversionRecipientSavedViews"
      >
    >;
  oppServiceListRepository?: Pick<
    DynamoGovernanceConfigRepository,
    "findOppServiceListConfig"
  >;
  serviceWindowRepository?: Pick<
    DynamoGovernanceConfigRepository,
    "findServiceWindowConfig"
  > &
    Partial<
      Pick<
        DynamoGovernanceConfigRepository,
        "saveServiceWindowConfig" | "listServiceWindowAudit"
      >
    >;
  diagnostics?: {
    log(event: ApiDiagnosticEvent): void;
  };
  readinessChecks?: ReadinessCheck[];
  readiness?: {
    cacheTtlMs?: number;
    staleTtlMs?: number;
    unhealthyBackoffMs?: number;
    timeoutMs?: number;
    now?: () => number;
    log?: (event: ApiDiagnosticEvent) => void;
  };
};

export type GovernanceRateLimiter = {
  consume(request: {
    principal: AuthenticatedSession["principal"];
    route:
      | "export.create"
      | "action_email.create"
      | "service_window.update"
      | "pet_capability.update"
      | "conversion_view.create"
      | "conversion_view.update"
      | "conversion_view.shares.update";
  }): Promise<boolean>;
};

export type ApiDiagnosticEvent = {
  event:
    | "readiness_check_failed"
    | "operational_summary_failed"
    | "governance_failed";
  routeId: string;
  releaseId: string;
  requestId: string;
  errorClass: string;
};

type DiagnosticLogger = {
  log(event: ApiDiagnosticEvent): void;
};

type RouteRequestIdFactory = () => string;

type ReadinessDiagnosticEvent = {
  event: "readiness_check_failed";
  routeId: "GET /ready";
  requestId: string;
  releaseId: string;
  errorClass: string;
};

export function validateEnv(env: NodeJS.ProcessEnv): ApiConfig {
  const parsed = EnvSchema.parse(env);
  if (parsed.NODE_ENV === "production") {
    if (!parsed.APP_RELEASE_ID) {
      throw new Error("APP_RELEASE_ID is required in production");
    }
    if (!parsed.ALLOWED_ORIGIN) {
      throw new Error("ALLOWED_ORIGIN is required in production");
    }
    if (
      !parsed.AUTH_SESSION_SECRET ||
      Buffer.byteLength(parsed.AUTH_SESSION_SECRET, "utf8") < 32
    ) {
      throw new Error(
        "AUTH_SESSION_SECRET must be at least 32 bytes in production",
      );
    }
  }

  return {
    env: parsed.NODE_ENV,
    port: parsed.PORT,
    releaseId: parsed.APP_RELEASE_ID ?? `local-${parsed.NODE_ENV}`,
    allowedOrigin: parsed.ALLOWED_ORIGIN ?? "http://localhost:5173",
    authSessionSecret: parsed.AUTH_SESSION_SECRET ?? null,
    trustedProxyHops: parsed.TRUSTED_PROXY_HOPS,
  };
}

export function createApp(
  config: ApiConfig,
  dependencies: ApiDependencies = {},
) {
  if (
    (dependencies as ApiDependencies & { profile?: string }).profile ===
    "nonclinical"
  ) {
    throw new Error(
      "nonclinical dependencies require the isolated nonclinical app",
    );
  }
  if (config.env === "production" && !dependencies.auth) {
    throw new Error("auth dependencies are required in production");
  }
  if (config.env === "production" && dependencies.auth) {
    assertProductionAuthBoundary(config, dependencies.auth);
  }
  if (
    config.env === "production" &&
    !dependencies.operationalSummaryRepository
  ) {
    throw new Error(
      "operational summary repository dependencies are required in production",
    );
  }
  if (config.env === "production" && !dependencies.governanceService) {
    throw new Error(
      "governance service dependencies are required in production",
    );
  }
  if (config.env === "production" && !dependencies.governanceRateLimiter) {
    throw new Error("governance rate-limit boundary is required in production");
  }
  if (
    config.env === "production" &&
    (typeof dependencies.petCapabilityRepository?.findPetCapabilityConfig !==
      "function" ||
      typeof dependencies.petCapabilityRepository?.savePetCapabilityConfig !==
        "function" ||
      typeof dependencies.petCapabilityRepository?.listPetCapabilityAudit !==
        "function")
  ) {
    throw new Error(
      "PET capability repository dependency is required in production",
    );
  }
  if (
    config.env === "production" &&
    (typeof dependencies.conversionSavedViewRepository
      ?.createConversionSavedView !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.findConversionSavedView !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.findConversionSavedViewShares !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.listConversionSavedViews !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.updateConversionSavedView !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.updateConversionSavedViewShares !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.findConversionRecipientSavedView !== "function" ||
      typeof dependencies.conversionSavedViewRepository
        ?.listConversionRecipientSavedViews !== "function")
  )
    throw new Error(
      "Conversion saved-view repository dependency is required in production",
    );
  if (
    config.env === "production" &&
    typeof dependencies.oppServiceListRepository?.findOppServiceListConfig !==
      "function"
  ) {
    throw new Error(
      "OPP service list repository dependency is required in production",
    );
  }
  if (
    config.env === "production" &&
    (!dependencies.serviceWindowRepository ||
      typeof dependencies.serviceWindowRepository.saveServiceWindowConfig !==
        "function" ||
      typeof dependencies.serviceWindowRepository.listServiceWindowAudit !==
        "function")
  ) {
    throw new Error(
      "service window repository dependencies are required in production",
    );
  }
  if (
    config.env === "production" &&
    (!dependencies.readinessChecks || dependencies.readinessChecks.length === 0)
  ) {
    throw new Error("readiness dependency checks are required in production");
  }

  const app = express();
  app.disable("x-powered-by");
  if (config.trustedProxyHops > 0) {
    app.set("trust proxy", config.trustedProxyHops);
  }
  app.use(express.json({ limit: "16kb" }));
  const diagnostics = createDiagnosticLogger(
    dependencies.diagnostics?.log ?? dependencies.readiness?.log,
  );
  let routeDiagnosticCounter = 0;
  const nextRouteRequestId = () => `request-${(routeDiagnosticCounter += 1)}`;
  const readiness = createReadinessProbe(
    config.env,
    config.releaseId,
    dependencies.readinessChecks ?? [],
    { ...dependencies.readiness, log: diagnostics.log },
  );

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  app.get("/ready", async (_request, response) => {
    if (!(await readiness.check())) {
      response.status(503).json({ status: "not_ready" });
      return;
    }
    response.status(200).json({ status: "ready" });
  });

  app.get("/version", (_request, response) => {
    response.status(200).json({
      name: "aster-command-center-api",
      releaseId: config.releaseId,
    });
  });

  if (dependencies.auth) {
    mountAuthRoutes(app, dependencies.auth);
  }
  if (dependencies.auth && dependencies.operationalSummaryRepository) {
    mountOperationalSummaryRoutes(
      app,
      config,
      dependencies.auth,
      dependencies.operationalSummaryRepository,
      dependencies.petCapabilityRepository,
      diagnostics,
      nextRouteRequestId,
    );
  }
  if (
    dependencies.auth &&
    dependencies.governanceService &&
    dependencies.governanceRateLimiter
  ) {
    mountGovernanceRoutes(
      app,
      config,
      dependencies.auth,
      dependencies.governanceService,
      dependencies.governanceRateLimiter,
      diagnostics,
      nextRouteRequestId,
    );
  }

  if (dependencies.auth && dependencies.conversionSavedViewRepository)
    mountConversionSavedViewRoutes(
      app,
      config,
      dependencies.auth,
      dependencies.conversionSavedViewRepository,
      dependencies.governanceRateLimiter,
      diagnostics,
      nextRouteRequestId,
    );

  if (dependencies.auth && dependencies.conversionSavedViewRepository)
    mountConversionRecipientSavedViewRoutes(
      app,
      config,
      dependencies.auth,
      dependencies.conversionSavedViewRepository,
      diagnostics,
      nextRouteRequestId,
    );

  const petAuth = dependencies.auth;
  const petRepository = dependencies.petCapabilityRepository;
  if (petAuth && petRepository) {
    const path = "/api/v1/settings/pet-capability/:unitId";
    app.get(
      path,
      governanceRoute(
        config,
        `GET ${path}`,
        diagnostics,
        nextRouteRequestId,
        async (request, response) => {
          const session = await restoreSession(
            readSessionCookie(request, petAuth),
            petAuth,
          );
          if (!session) {
            response.status(401).json({ error: "unauthenticated" });
            return;
          }
          const scope = parseServiceWindowScope(request);
          if (!scope) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (!mayManageServiceWindow(session, scope, petAuth)) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          const value = PetCapabilityValueSchema.parse(
            await petRepository.findPetCapabilityConfig({ scope }),
          );
          response.status(200).json({ scope, ...value });
        },
      ),
    );
    const historyPath = `${path}/history`;
    app.get(
      [historyPath, `${historyPath}/:beforeVersion`],
      governanceRoute(
        config,
        `GET ${historyPath}`,
        diagnostics,
        nextRouteRequestId,
        async (request, response) => {
          const session = await restoreSession(
            readSessionCookie(request, petAuth),
            petAuth,
          );
          if (!session) {
            response.status(401).json({ error: "unauthenticated" });
            return;
          }
          const scope = parseServiceWindowScope(request);
          if (!scope) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (!mayManageServiceWindow(session, scope, petAuth)) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          const beforeText = request.params.beforeVersion;
          if (
            beforeText !== undefined &&
            (typeof beforeText !== "string" ||
              !/^[1-9][0-9]*$/.test(beforeText) ||
              !Number.isSafeInteger(Number(beforeText)))
          ) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (!petRepository.listPetCapabilityAudit) {
            response.status(503).json({ error: "service_unavailable" });
            return;
          }
          const page = PetCapabilityAuditPageSchema.parse(
            await petRepository.listPetCapabilityAudit({
              scope,
              ...(beforeText === undefined
                ? {}
                : { beforeVersion: Number(beforeText) }),
            }),
          );
          response.status(200).json({ scope, ...page });
        },
      ),
    );
    const viewerPath = "/api/v1/capabilities/pet/:unitId";
    app.get(
      viewerPath,
      governanceRoute(
        config,
        `GET ${viewerPath}`,
        diagnostics,
        nextRouteRequestId,
        async (request, response) => {
          const session = await restoreSession(
            readSessionCookie(request, petAuth),
            petAuth,
          );
          if (!session) {
            response.status(401).json({ error: "unauthenticated" });
            return;
          }
          const scope = parseServiceWindowScope(request);
          if (!scope) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (
            !authorize(
              session,
              {
                action: "dashboard.read",
                ...scope,
                patientDetail: false,
                phiExport: false,
                reportId: null,
                exportId: null,
                actionId: null,
                admin: false,
              },
              petAuth,
            ).allowed
          ) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          const value = PetCapabilityValueSchema.parse(
            await petRepository.findPetCapabilityConfig({ scope }),
          );
          response.status(200).json({
            scope,
            enabled: value.source === "configured" && value.enabled === true,
          });
        },
      ),
    );
    app.put(
      path,
      governanceRoute(
        config,
        `PUT ${path}`,
        diagnostics,
        nextRouteRequestId,
        async (request, response) => {
          const session = await restoreSession(
            readSessionCookie(request, petAuth),
            petAuth,
          );
          if (!session) {
            response.status(401).json({ error: "unauthenticated" });
            return;
          }
          if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          const scope = parseServiceWindowScope(request);
          const body = PetCapabilityUpdateRequestSchema.safeParse(request.body);
          if (!scope || !body.success) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (!mayManageServiceWindow(session, scope, petAuth)) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          if (
            !dependencies.governanceRateLimiter ||
            !petRepository.savePetCapabilityConfig
          ) {
            response.status(503).json({ error: "service_unavailable" });
            return;
          }
          if (
            !(await dependencies.governanceRateLimiter.consume({
              principal: session.principal,
              route: "pet_capability.update",
            }))
          ) {
            response.status(429).json({ error: "rate_limited" });
            return;
          }
          const approvedAt = new Date().toISOString();
          const result = await petRepository.savePetCapabilityConfig({
            scope,
            enabled: body.data.enabled,
            expectedVersion: body.data.expectedVersion,
            actorUserId: session.principal.userId,
            approvedAt,
          });
          if (result.status === "conflict") {
            response.status(409).json({ error: "version_conflict" });
            return;
          }
          const value = PetCapabilityValueSchema.parse(result.value);
          if (
            value.source !== "configured" ||
            value.enabled !== body.data.enabled ||
            value.version !== body.data.expectedVersion + 1 ||
            value.approvedByUserId !== session.principal.userId ||
            value.approvedAt !== approvedAt
          ) {
            throw new Error("PET capability approval failed validation");
          }
          response.status(200).json({ scope, ...value });
        },
      ),
    );
  }

  if (dependencies.auth && dependencies.oppServiceListRepository) {
    const auth = dependencies.auth;
    const repository = dependencies.oppServiceListRepository;
    const path = "/api/v1/settings/opp-services/:unitId";
    app.get(
      path,
      governanceRoute(
        config,
        `GET ${path}`,
        diagnostics,
        nextRouteRequestId,
        async (request, response) => {
          const session = await restoreSession(
            readSessionCookie(request, auth),
            auth,
          );
          if (!session) {
            response.status(401).json({ error: "unauthenticated" });
            return;
          }
          const scope = parseServiceWindowScope(request);
          if (!scope) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
          if (!mayManageServiceWindow(session, scope, auth)) {
            response.status(403).json({ error: "forbidden" });
            return;
          }
          const value = OppServiceListValueSchema.parse(
            await repository.findOppServiceListConfig({ scope }),
          );
          response.status(200).json({ scope, ...value });
        },
      ),
    );
  }

  if (dependencies.auth && dependencies.serviceWindowRepository) {
    mountServiceWindowRoutes(
      app,
      config,
      dependencies.auth,
      dependencies.serviceWindowRepository,
      dependencies.governanceRateLimiter,
      diagnostics,
      nextRouteRequestId,
    );
  }

  return app;
}

function assertProductionAuthBoundary(
  config: ApiConfig,
  auth: AuthDependencies,
): void {
  if (
    !config.authSessionSecret ||
    auth.sessionSecret !== config.authSessionSecret
  ) {
    throw new Error(
      "production auth session secret must match validated config",
    );
  }

  const cookie = AuthCookieConfigSchema.safeParse(auth.cookie);
  if (
    !cookie.success ||
    cookie.data.secure !== true ||
    cookie.data.httpOnly !== true ||
    cookie.data.path !== "/" ||
    cookie.data.sameSite !== "strict"
  ) {
    throw new Error(
      "production auth cookie policy must be secure, httpOnly, strict sameSite, and root path",
    );
  }
}

function createReadinessProbe(
  env: ApiConfig["env"],
  releaseId: string,
  checks: ReadinessCheck[],
  options: ApiDependencies["readiness"] = {},
) {
  const cacheTtlMs = Math.min(Math.max(options.cacheTtlMs ?? 1000, 100), 5000);
  const staleTtlMs = Math.min(
    Math.max(options.staleTtlMs ?? 15_000, cacheTtlMs),
    60_000,
  );
  const unhealthyBackoffMs = Math.min(
    Math.max(options.unhealthyBackoffMs ?? staleTtlMs, cacheTtlMs),
    60_000,
  );
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 2000, 100), 5000);
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultDiagnosticLog;
  let cached: {
    refreshAfter: number;
    staleUntil: number;
    ready: boolean;
  } | null = null;
  let inFlight: Promise<boolean> | null = null;
  let requestCounter = 0;

  return {
    async check(): Promise<boolean> {
      if (env !== "production") {
        return true;
      }
      const current = now();
      if (cached && cached.refreshAfter > current) {
        return cached.ready;
      }
      if (cached?.ready && cached.staleUntil > current) {
        startRefresh();
        return cached.ready;
      }

      return startRefresh();
    },
  };

  function startRefresh(): Promise<boolean> {
    if (inFlight) {
      return inFlight;
    }
    const requestId = `ready-${(requestCounter += 1)}`;
    inFlight = runReadinessChecks(checks, timeoutMs, {
      requestId,
      releaseId,
      log,
    }).then((ready) => {
      const refreshedAt = now();
      const retryAfterMs = ready ? cacheTtlMs : unhealthyBackoffMs;
      cached = {
        ready,
        refreshAfter: refreshedAt + retryAfterMs,
        staleUntil: ready ? refreshedAt + staleTtlMs : refreshedAt + cacheTtlMs,
      };
      inFlight = null;
      return ready;
    });
    return inFlight;
  }
}

async function runReadinessChecks(
  checks: ReadinessCheck[],
  timeoutMs: number,
  diagnostics: {
    requestId: string;
    releaseId: string;
    log(event: ReadinessDiagnosticEvent): void;
  },
): Promise<boolean> {
  const controller = new AbortController();
  const readinessPromise = Promise.all(
    checks.map(async (check) => {
      try {
        await check.check(controller.signal);
      } catch (error) {
        diagnostics.log({
          event: "readiness_check_failed",
          routeId: "GET /ready",
          requestId: diagnostics.requestId,
          releaseId: diagnostics.releaseId,
          errorClass: errorClass(error),
        });
        throw error;
      }
    }),
  );
  readinessPromise.catch(() => undefined);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        diagnostics.log({
          event: "readiness_check_failed",
          routeId: "GET /ready",
          requestId: diagnostics.requestId,
          releaseId: diagnostics.releaseId,
          errorClass: "TimeoutError",
        });
        reject(new Error("readiness timed out"));
      }, timeoutMs);
    });
    await Promise.race([readinessPromise, timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    controller.abort();
  }
}

function sanitizeDiagnosticValue(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80) || "unknown";
}

function errorClass(error: unknown): string {
  if (error instanceof Error && error.name) {
    return sanitizeDiagnosticValue(error.name);
  }
  return "Error";
}

function createDiagnosticLogger(
  log: ((event: ApiDiagnosticEvent) => void) | undefined,
): DiagnosticLogger {
  return {
    log: log ?? defaultDiagnosticLog,
  };
}

function defaultDiagnosticLog(event: ApiDiagnosticEvent): void {
  console.error(JSON.stringify(event));
}

function mountGovernanceRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  governance: GovernanceService,
  rateLimiter: GovernanceRateLimiter,
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
): void {
  app.post(
    "/api/v1/governance/exports",
    governanceRoute(
      config,
      "POST /api/v1/governance/exports",
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        if (
          !(await rateLimiter.consume({
            principal: session.principal,
            route: "export.create",
          }))
        ) {
          response.status(429).json({ error: "rate_limited" });
          return;
        }

        const result = await governance.requestExport(
          session.principal,
          request.body,
        );
        sendGovernanceResult(response, result, 202);
      },
    ),
  );

  app.get(
    "/api/v1/governance/exports/:jobId",
    governanceRoute(
      config,
      "GET /api/v1/governance/exports/:jobId",
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }

        const jobId = request.params.jobId;
        if (typeof jobId !== "string" || !jobId) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }

        const result = await governance.getExportStatus(
          session.principal,
          jobId,
        );
        sendGovernanceResult(response, result, 200);
      },
    ),
  );

  app.post(
    "/api/v1/governance/action-emails",
    governanceRoute(
      config,
      "POST /api/v1/governance/action-emails",
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        if (
          !(await rateLimiter.consume({
            principal: session.principal,
            route: "action_email.create",
          }))
        ) {
          response.status(429).json({ error: "rate_limited" });
          return;
        }

        const result = await governance.requestActionEmail(
          session.principal,
          request.body,
        );
        sendGovernanceResult(response, result, 202);
      },
    ),
  );

  app.get(
    "/api/v1/governance/action-emails/:jobId",
    governanceRoute(
      config,
      "GET /api/v1/governance/action-emails/:jobId",
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }

        const jobId = request.params.jobId;
        if (typeof jobId !== "string" || !jobId) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }

        const result = await governance.getActionEmailStatus(
          session.principal,
          jobId,
        );
        sendGovernanceResult(response, result, 200);
      },
    ),
  );
}

function governanceRoute(
  config: ApiConfig,
  routeId: string,
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
  handler: express.RequestHandler,
): express.RequestHandler {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch (error) {
      diagnostics.log({
        event: "governance_failed",
        routeId,
        releaseId: config.releaseId,
        requestId: nextRouteRequestId(),
        errorClass: errorClass(error),
      });
      if (!response.headersSent) {
        response.status(503).json({ error: "service_unavailable" });
      }
    }
  };
}

function mountConversionRecipientSavedViewRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  repository: NonNullable<ApiDependencies["conversionSavedViewRepository"]>,
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
) {
  const path = "/api/v1/conversion/shared-views/:unitId";
  const itemPath = `${path}/:ownerUserId/:id`;
  async function context(
    request: express.Request,
    response: express.Response,
    list: boolean,
  ) {
    const session = await restoreSession(
      readSessionCookie(request, auth),
      auth,
    );
    if (!session) {
      response.status(401).json({ error: "unauthenticated" });
      return null;
    }
    if (
      Object.keys(request.query).some(
        (key) =>
          !(
            list ? ["orgId", "clusterId", "cursor"] : ["orgId", "clusterId"]
          ).includes(key),
      )
    ) {
      response.status(400).json({ error: "invalid_request" });
      return null;
    }
    const parsed = ConversionRecipientSavedViewListQuerySchema.safeParse({
      scope: {
        orgId: request.query.orgId,
        clusterId: request.query.clusterId,
        unitId: request.params.unitId,
      },
      ...(list ? { cursor: request.query.cursor } : {}),
    });
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_request" });
      return null;
    }
    const scope = parsed.data.scope;
    if (
      !authorize(
        session,
        {
          action: "dashboard.read",
          ...scope,
          patientDetail: false,
          phiExport: false,
          reportId: null,
          exportId: null,
          actionId: null,
          admin: false,
        },
        auth,
      ).allowed
    ) {
      response.status(403).json({ error: "forbidden" });
      return null;
    }
    return {
      scope,
      recipientUserId: session.principal.userId,
      cursor: parsed.data.cursor,
    };
  }
  app.get(
    path,
    governanceRoute(
      config,
      `GET ${path}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response, true);
        if (!ctx) return;
        if (!repository.listConversionRecipientSavedViews)
          throw new Error("Conversion recipient reader missing");
        const result = await repository.listConversionRecipientSavedViews(ctx);
        const page = ConversionRecipientSavedViewPageSchema.parse({
          scope: ctx.scope,
          ...result,
        });
        if (page.views.some((view) => view.ownerUserId === ctx.recipientUserId))
          throw new Error("Conversion recipient view failed validation");
        response.status(200).json(page);
      },
    ),
  );
  app.get(
    itemPath,
    governanceRoute(
      config,
      `GET ${itemPath}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response, false);
        if (!ctx) return;
        const id = z.uuid().safeParse(request.params.id);
        const owner = z
          .string()
          .min(1)
          .max(128)
          .refine((value) => value === value.trim())
          .safeParse(request.params.ownerUserId);
        if (!id.success || !owner.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        if (!repository.findConversionRecipientSavedView)
          throw new Error("Conversion recipient reader missing");
        const result = await repository.findConversionRecipientSavedView({
          scope: ctx.scope,
          recipientUserId: ctx.recipientUserId,
          ownerUserId: owner.data,
          id: id.data,
        });
        if (!result) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const view = ConversionSavedViewSchema.parse(result);
        if (
          view.id !== id.data ||
          view.ownerUserId !== owner.data ||
          view.ownerUserId === ctx.recipientUserId ||
          view.scope.orgId !== ctx.scope.orgId ||
          view.scope.clusterId !== ctx.scope.clusterId ||
          view.scope.unitId !== ctx.scope.unitId
        )
          throw new Error("Conversion recipient view failed validation");
        response.status(200).json(view);
      },
    ),
  );
}

const ConversionSavedViewUpdateSchema = ConversionSavedViewInputSchema.extend({
  expectedVersion: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
}).strict();
const ConversionSavedViewPageSchema = z
  .object({
    views: z.array(ConversionSavedViewSchema).max(20),
    nextCursor: z.uuid().nullable(),
  })
  .strict();

function mountConversionSavedViewRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  repository: NonNullable<ApiDependencies["conversionSavedViewRepository"]>,
  rateLimiter: GovernanceRateLimiter | undefined,
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
) {
  const path = "/api/v1/conversion/saved-views/:unitId";
  const itemPath = `${path}/:id`;
  async function context(
    request: express.Request,
    response: express.Response,
    list = false,
  ) {
    const session = await restoreSession(
      readSessionCookie(request, auth),
      auth,
    );
    if (!session) {
      response.status(401).json({ error: "unauthenticated" });
      return null;
    }
    const keys = Object.keys(request.query);
    const allowed = list
      ? ["orgId", "clusterId", "cursor"]
      : ["orgId", "clusterId"];
    if (keys.some((key) => !allowed.includes(key))) {
      response.status(400).json({ error: "invalid_request" });
      return null;
    }
    const parsed = z
      .object({
        orgId: GovernanceIdSchema,
        clusterId: GovernanceIdSchema,
        unitId: GovernanceIdSchema,
        ...(list ? { cursor: z.uuid().optional() } : {}),
      })
      .strict()
      .safeParse({ ...request.query, unitId: request.params.unitId });
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_request" });
      return null;
    }
    const { orgId, clusterId, unitId } = parsed.data;
    const scope = { orgId, clusterId, unitId };
    if (
      !authorize(
        session,
        {
          action: "dashboard.read",
          ...scope,
          patientDetail: false,
          phiExport: false,
          reportId: null,
          exportId: null,
          actionId: null,
          admin: false,
        },
        auth,
      ).allowed
    ) {
      response.status(403).json({ error: "forbidden" });
      return null;
    }
    return {
      session,
      scope,
      cursor:
        list && typeof request.query.cursor === "string"
          ? request.query.cursor
          : undefined,
    };
  }
  function checkedView(
    value: unknown,
    scope: { orgId: string; clusterId: string; unitId: string },
    owner: string,
    id?: string,
  ) {
    const view = ConversionSavedViewSchema.parse(value);
    if (
      view.scope.orgId !== scope.orgId ||
      view.scope.clusterId !== scope.clusterId ||
      view.scope.unitId !== scope.unitId ||
      view.ownerUserId !== owner ||
      (id !== undefined && view.id !== id)
    )
      throw new Error("Conversion view failed validation");
    return view;
  }
  async function limited(
    session: AuthenticatedSession,
    route:
      | "conversion_view.create"
      | "conversion_view.update"
      | "conversion_view.shares.update",
    response: express.Response,
  ) {
    if (!rateLimiter) {
      response.status(503).json({ error: "service_unavailable" });
      return false;
    }
    if (!(await rateLimiter.consume({ principal: session.principal, route }))) {
      response.status(429).json({ error: "rate_limited" });
      return false;
    }
    return true;
  }
  app.get(
    path,
    governanceRoute(
      config,
      `GET ${path}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response, true);
        if (!ctx) return;
        const page = ConversionSavedViewPageSchema.parse(
          await repository.listConversionSavedViews({
            scope: ctx.scope,
            ownerUserId: ctx.session.principal.userId,
            ...(ctx.cursor ? { cursor: ctx.cursor } : {}),
          }),
        );
        const views = page.views
          .map((view) => ConversionSavedViewSchema.parse(view))
          .map((view) =>
            checkedView(view, ctx.scope, ctx.session.principal.userId),
          );
        response.status(200).json({ views, nextCursor: page.nextCursor });
      },
    ),
  );
  app.post(
    path,
    governanceRoute(
      config,
      `POST ${path}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response);
        if (!ctx) return;
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const body = ConversionSavedViewInputSchema.safeParse(request.body);
        if (!body.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        if (!(await limited(ctx.session, "conversion_view.create", response)))
          return;
        const view = ConversionSavedViewSchema.parse({
          ...body.data,
          id: randomUUID(),
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          version: 1,
          updatedAt: new Date().toISOString(),
        });
        const result = await repository.createConversionSavedView(view);
        if ("status" in result)
          throw new Error("Conversion view create failed");
        const saved = checkedView(result, ctx.scope, view.ownerUserId, view.id);
        if (
          saved.version !== 1 ||
          saved.name !== view.name ||
          JSON.stringify(saved.config) !== JSON.stringify(view.config) ||
          saved.updatedAt !== view.updatedAt
        )
          throw new Error("Conversion view create failed validation");
        response.status(201).json(saved);
      },
    ),
  );
  app.get(
    itemPath,
    governanceRoute(
      config,
      `GET ${itemPath}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response);
        if (!ctx) return;
        const parsed = z.uuid().safeParse(request.params.id);
        if (!parsed.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        const result = await repository.findConversionSavedView({
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          id: parsed.data,
        });
        if (!result) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const view = ConversionSavedViewSchema.parse(result);
        if (view.ownerUserId !== ctx.session.principal.userId) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        response
          .status(200)
          .json(
            checkedView(
              view,
              ctx.scope,
              ctx.session.principal.userId,
              parsed.data,
            ),
          );
      },
    ),
  );
  app.get(
    `${itemPath}/shares`,
    governanceRoute(
      config,
      `GET ${itemPath}/shares`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response);
        if (!ctx) return;
        const id = z.uuid().safeParse(request.params.id);
        if (!id.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        const state = await repository.findConversionSavedViewShares({
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          id: id.data,
        });
        if (!state) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const checked = ConversionSavedViewShareStateSchema.parse(state);
        if (checked.ownerUserId !== ctx.session.principal.userId) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        if (
          checked.id !== id.data ||
          checked.scope.orgId !== ctx.scope.orgId ||
          checked.scope.clusterId !== ctx.scope.clusterId ||
          checked.scope.unitId !== ctx.scope.unitId ||
          checked.sharedWithUserIds.includes(checked.ownerUserId)
        )
          throw new Error("Conversion view shares failed validation");
        response.status(200).json(checked);
      },
    ),
  );
  app.put(
    `${itemPath}/shares`,
    governanceRoute(
      config,
      `PUT ${itemPath}/shares`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response);
        if (!ctx) return;
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const id = z.uuid().safeParse(request.params.id);
        const body = ConversionSavedViewShareUpdateSchema.safeParse(
          request.body,
        );
        if (
          !id.success ||
          !body.success ||
          body.data.sharedWithUserIds.includes(ctx.session.principal.userId)
        ) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        const prior = await repository.findConversionSavedView({
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          id: id.data,
        });
        if (!prior) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const current = ConversionSavedViewSchema.parse(prior);
        if (current.ownerUserId !== ctx.session.principal.userId) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        checkedView(current, ctx.scope, ctx.session.principal.userId, id.data);
        if (current.version !== body.data.expectedVersion) {
          response.status(409).json({ error: "version_conflict" });
          return;
        }
        const policyRequest: PolicyRequest = {
          action: "dashboard.read",
          ...ctx.scope,
          patientDetail: false,
          phiExport: false,
          reportId: null,
          exportId: null,
          actionId: null,
          admin: false,
        };
        for (const recipientUserId of body.data.sharedWithUserIds) {
          const principal =
            await auth.users.findPrincipalByUserId(recipientUserId);
          if (
            !principal ||
            principal.userId !== recipientUserId ||
            !decidePolicy(principal, policyRequest, auth.rolePolicy).allowed
          ) {
            response.status(400).json({ error: "invalid_request" });
            return;
          }
        }
        if (
          !(await limited(
            ctx.session,
            "conversion_view.shares.update",
            response,
          ))
        )
          return;
        if (!repository.updateConversionSavedViewShares)
          throw new Error("Conversion view shares writer missing");
        const updatedAt = new Date().toISOString();
        const result = await repository.updateConversionSavedViewShares({
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          id: id.data,
          expectedVersion: body.data.expectedVersion,
          sharedWithUserIds: body.data.sharedWithUserIds,
          updatedAt,
        });
        if ("status" in result) {
          response.status(result.status === "not_found" ? 404 : 409).json({
            error:
              result.status === "not_found" ? "not_found" : "version_conflict",
          });
          return;
        }
        const state = ConversionSavedViewShareStateSchema.parse(result);
        if (
          state.id !== id.data ||
          state.ownerUserId !== ctx.session.principal.userId ||
          state.scope.orgId !== ctx.scope.orgId ||
          state.scope.clusterId !== ctx.scope.clusterId ||
          state.scope.unitId !== ctx.scope.unitId ||
          state.version !== body.data.expectedVersion + 1 ||
          state.updatedAt !== updatedAt ||
          JSON.stringify(state.sharedWithUserIds) !==
            JSON.stringify(body.data.sharedWithUserIds)
        )
          throw new Error("Conversion view shares failed validation");
        response.status(200).json(state);
      },
    ),
  );
  app.put(
    itemPath,
    governanceRoute(
      config,
      `PUT ${itemPath}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const ctx = await context(request, response);
        if (!ctx) return;
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const id = z.uuid().safeParse(request.params.id);
        const body = ConversionSavedViewUpdateSchema.safeParse(request.body);
        if (!id.success || !body.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        const prior = await repository.findConversionSavedView({
          scope: ctx.scope,
          ownerUserId: ctx.session.principal.userId,
          id: id.data,
        });
        if (!prior) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const current = ConversionSavedViewSchema.parse(prior);
        if (current.ownerUserId !== ctx.session.principal.userId) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        checkedView(current, ctx.scope, ctx.session.principal.userId, id.data);
        if (current.version !== body.data.expectedVersion) {
          response.status(409).json({ error: "version_conflict" });
          return;
        }
        if (!(await limited(ctx.session, "conversion_view.update", response)))
          return;
        const { expectedVersion, ...input } = body.data;
        const view = {
          ...current,
          ...input,
          version: expectedVersion + 1,
          updatedAt: new Date().toISOString(),
        };
        const result = await repository.updateConversionSavedView({
          view,
          expectedVersion,
        });
        if ("status" in result) {
          const latest = await repository.findConversionSavedView({
            scope: ctx.scope,
            ownerUserId: ctx.session.principal.userId,
            id: id.data,
          });
          if (!latest) {
            response.status(404).json({ error: "not_found" });
            return;
          }
          const checked = ConversionSavedViewSchema.parse(latest);
          if (checked.ownerUserId !== ctx.session.principal.userId) {
            response.status(404).json({ error: "not_found" });
            return;
          }
          checkedView(
            checked,
            ctx.scope,
            ctx.session.principal.userId,
            id.data,
          );
          if (checked.version !== expectedVersion) {
            response.status(409).json({ error: "version_conflict" });
            return;
          }
          throw new Error("Conversion view conditional update ambiguous");
        }
        const saved = checkedView(
          result,
          ctx.scope,
          ctx.session.principal.userId,
          id.data,
        );
        if (
          saved.version !== view.version ||
          saved.name !== view.name ||
          JSON.stringify(saved.config) !== JSON.stringify(view.config) ||
          saved.updatedAt !== view.updatedAt
        )
          throw new Error("Conversion view update failed validation");
        response.status(200).json(saved);
      },
    ),
  );
}

function mountServiceWindowRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  repository: Pick<
    DynamoGovernanceConfigRepository,
    "findServiceWindowConfig"
  > &
    Partial<
      Pick<
        DynamoGovernanceConfigRepository,
        "saveServiceWindowConfig" | "listServiceWindowAudit"
      >
    >,
  rateLimiter: GovernanceRateLimiter | undefined,
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
): void {
  const path = "/api/v1/settings/service-window/:unitId";
  app.get(
    path,
    governanceRoute(
      config,
      `GET ${path}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }
        const scope = parseServiceWindowScope(request);
        if (!scope) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        if (!mayManageServiceWindow(session, scope, auth)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const value = ServiceWindowValueSchema.parse(
          await repository.findServiceWindowConfig({ scope }),
        );
        response.status(200).json({ scope, ...value });
      },
    ),
  );
  const historyPath = `${path}/history`;
  app.get(
    [historyPath, `${historyPath}/:beforeVersion`],
    governanceRoute(
      config,
      `GET ${historyPath}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }
        const scope = parseServiceWindowScope(request);
        if (!scope) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        if (!mayManageServiceWindow(session, scope, auth)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const beforeText = request.params.beforeVersion;
        if (
          beforeText !== undefined &&
          (typeof beforeText !== "string" ||
            !/^[1-9][0-9]*$/.test(beforeText) ||
            !Number.isSafeInteger(Number(beforeText)))
        ) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        const beforeVersion =
          beforeText === undefined ? undefined : Number(beforeText);
        if (!repository.listServiceWindowAudit) {
          response.status(503).json({ error: "service_unavailable" });
          return;
        }
        const page = ServiceWindowAuditPageSchema.parse(
          await repository.listServiceWindowAudit({
            scope,
            ...(beforeVersion === undefined ? {} : { beforeVersion }),
          }),
        );
        response.status(200).json({ scope, ...page });
      },
    ),
  );
  app.put(
    path,
    governanceRoute(
      config,
      `PUT ${path}`,
      diagnostics,
      nextRouteRequestId,
      async (request, response) => {
        const session = await restoreSession(
          readSessionCookie(request, auth),
          auth,
        );
        if (!session) {
          response.status(401).json({ error: "unauthenticated" });
          return;
        }
        if (!hasGovernedMutationProtection(request, config.allowedOrigin)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        const scope = parseServiceWindowScope(request);
        const body = ServiceWindowUpdateRequestSchema.safeParse(request.body);
        if (!scope || !body.success) {
          response.status(400).json({ error: "invalid_request" });
          return;
        }
        if (!mayManageServiceWindow(session, scope, auth)) {
          response.status(403).json({ error: "forbidden" });
          return;
        }
        if (body.data.days > SERVICE_WINDOW_PROVISIONAL_MAX_DAYS) {
          response
            .status(400)
            .json({ error: "service_window_out_of_provisional_bound" });
          return;
        }
        if (!rateLimiter || !repository.saveServiceWindowConfig) {
          response.status(503).json({ error: "service_unavailable" });
          return;
        }
        if (
          !(await rateLimiter.consume({
            principal: session.principal,
            route: "service_window.update",
          }))
        ) {
          response.status(429).json({ error: "rate_limited" });
          return;
        }
        const result = await repository.saveServiceWindowConfig({
          scope,
          days: body.data.days,
          expectedVersion: body.data.expectedVersion,
          ...(body.data.restoreFromVersion === undefined
            ? {}
            : { restoredFromVersion: body.data.restoreFromVersion }),
          actorUserId: session.principal.userId,
          approvedAt: new Date().toISOString(),
        });
        if (result.status === "conflict") {
          response.status(409).json({ error: "version_conflict" });
          return;
        }
        const value = ServiceWindowValueSchema.parse(result.value);
        response.status(200).json({ scope, ...value });
      },
    ),
  );
}

const PetCapabilityUpdateRequestSchema = z
  .object({
    enabled: z.boolean(),
    expectedVersion: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .strict();

const ServiceWindowUpdateRequestSchema = z
  .object({
    days: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedVersion: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    restoreFromVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
  })
  .strict();

function parseServiceWindowScope(request: express.Request) {
  const keys = Object.keys(request.query);
  if (
    keys.length !== 2 ||
    !keys.includes("orgId") ||
    !keys.includes("clusterId")
  ) {
    return null;
  }
  const parsed = z
    .object({
      orgId: GovernanceIdSchema,
      clusterId: GovernanceIdSchema,
      unitId: GovernanceIdSchema,
    })
    .strict()
    .safeParse({ ...request.query, unitId: request.params.unitId });
  return parsed.success ? parsed.data : null;
}

function mayManageServiceWindow(
  session: AuthenticatedSession,
  scope: NonNullable<ReturnType<typeof parseServiceWindowScope>>,
  auth: AuthDependencies,
): boolean {
  return authorize(
    session,
    {
      action: "admin.write",
      ...scope,
      patientDetail: false,
      phiExport: false,
      reportId: null,
      exportId: null,
      actionId: null,
      admin: true,
    },
    auth,
  ).allowed;
}

function mountOperationalSummaryRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  operationalSummaryRepository: OperationalSummaryRepository,
  petCapabilityRepository: ApiDependencies["petCapabilityRepository"],
  diagnostics: DiagnosticLogger,
  nextRouteRequestId: RouteRequestIdFactory,
): void {
  const routeId = "GET /api/units/:unitId/operational-summary";
  app.get(
    "/api/units/:unitId/operational-summary",
    async (request, response) => {
      const session = await restoreSession(
        readSessionCookie(request, auth),
        auth,
      );
      if (!session) {
        response.status(401).json({ error: "unauthenticated" });
        return;
      }

      const query = parseOperationalSummaryQuery(request);
      if (!query) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }

      const unitId = request.params.unitId;
      if (!unitId) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }

      const decision = authorize(
        session,
        {
          action: "dashboard.read",
          orgId: query.orgId,
          clusterId: query.clusterId,
          unitId,
          patientDetail: false,
          phiExport: false,
          reportId: null,
          exportId: null,
          actionId: null,
          admin: false,
        },
        auth,
      );
      if (!decision.allowed || unitId !== "HITECH") {
        response.status(403).json({ error: "forbidden" });
        return;
      }

      try {
        assertSupportedFilters(query);
      } catch (error) {
        if (error instanceof UnsupportedOperationalSummaryFilterError) {
          response.status(422).json({ error: "unsupported_filter" });
          return;
        }
        throw error;
      }

      try {
        const result = await operationalSummaryRepository.getOperationalSummary(
          {
            unitId,
            query,
          },
        );
        const parsed = OperationalSummaryResponseSchema.safeParse(result);
        if (
          !parsed.success ||
          parsed.data.scope.orgId !== query.orgId ||
          parsed.data.scope.clusterId !== query.clusterId ||
          parsed.data.scope.unitId !== unitId
        ) {
          diagnostics.log({
            event: "operational_summary_failed",
            routeId,
            releaseId: config.releaseId,
            requestId: nextRouteRequestId(),
            errorClass: "ContractValidationError",
          });
          response.status(503).json({ error: "service_unavailable" });
          return;
        }

        const petConfig = petCapabilityRepository
          ? PetCapabilityValueSchema.parse(
              await petCapabilityRepository.findPetCapabilityConfig({
                scope: {
                  orgId: query.orgId,
                  clusterId: query.clusterId,
                  unitId,
                },
              }),
            )
          : { source: "unset" as const };
        const approved = petConfig.source === "configured" && petConfig.enabled;
        response.status(200).json(
          approved
            ? parsed.data
            : {
                ...parsed.data,
                capabilities: { pet: "not_eligible" },
                metrics: parsed.data.metrics.map((metric) =>
                  metric.metricId === "U15"
                    ? {
                        ...metric,
                        value: null,
                        numerator: null,
                        denominator: null,
                        quality: {
                          status: "unavailable",
                          reason: "pet_capability_unapproved",
                        },
                      }
                    : metric,
                ),
              },
        );
      } catch (error) {
        if (error instanceof UnsupportedOperationalSummaryFilterError) {
          response.status(422).json({ error: "unsupported_filter" });
          return;
        }
        diagnostics.log({
          event: "operational_summary_failed",
          routeId,
          releaseId: config.releaseId,
          requestId: nextRouteRequestId(),
          errorClass: errorClass(error),
        });
        response.status(503).json({ error: "service_unavailable" });
      }
    },
  );
}

function mountAuthRoutes(app: express.Express, auth: AuthDependencies): void {
  app.post("/auth/login", async (request, response) => {
    const body = LoginBodySchema.safeParse(request.body);
    if (!body.success) {
      response.status(400).json({ error: "invalid_request" });
      return;
    }

    const loginSourceId = deriveLoginSourceId(request, auth.sessionSecret);
    if (!loginSourceId) {
      response.status(503).json({ error: "service_unavailable" });
      return;
    }

    const result = await authenticate(body.data, auth, { loginSourceId });
    if (result.status !== "authenticated") {
      if (result.status === "invalid_credentials") {
        response.status(401).json({ error: "invalid_credentials" });
        return;
      }
      response.status(423).json({ error: "login_unavailable" });
      return;
    }

    response.setHeader(
      "Set-Cookie",
      serializeSessionCookie(auth, result.sessionToken),
    );
    response.status(200).json({
      principal: publicPrincipal(result.principal),
    });
  });

  app.post("/auth/logout", async (request, response) => {
    response.setHeader("Set-Cookie", expireSessionCookie(auth));
    try {
      await revokeSession(readSessionCookie(request, auth), auth);
    } catch {
      response.status(503).json({ error: "service_unavailable" });
      return;
    }
    response.status(204).send();
  });

  app.get("/auth/session", async (request, response) => {
    const session = await restoreSession(
      readSessionCookie(request, auth),
      auth,
    );
    if (!session) {
      response.status(401).json({ error: "unauthenticated" });
      return;
    }

    response
      .status(200)
      .json({ principal: publicPrincipal(session.principal) });
  });

  app.get("/m2/protected", async (request, response) => {
    const session = await restoreSession(
      readSessionCookie(request, auth),
      auth,
    );
    if (!session) {
      response.status(401).json({ error: "unauthenticated" });
      return;
    }

    const policyRequest = parsePolicyRequest(request);
    if (!policyRequest) {
      response.status(403).json({ error: "forbidden" });
      return;
    }

    const decision = authorize(session, policyRequest, auth);
    if (!decision.allowed) {
      response.status(403).json({ error: "forbidden" });
      return;
    }

    response.status(200).json({ status: "permitted" });
  });
}

const LoginBodySchema = z.object({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
});

const ProtectedQuerySchema = z.object({
  orgId: z.string().trim().min(1),
  clusterId: z.string().trim().min(1),
  unitId: z.string().trim().min(1),
  patientDetail: z.enum(["true", "false"]).optional(),
  reportId: z.string().trim().min(1).optional(),
  exportId: z.string().trim().min(1).optional(),
  admin: z.enum(["true", "false"]).optional(),
});

function authorize(
  session: AuthenticatedSession,
  request: PolicyRequest,
  auth: AuthDependencies,
) {
  return decidePolicy(session.principal, request, auth.rolePolicy);
}

function parsePolicyRequest(request: express.Request): PolicyRequest | null {
  const parsed = ProtectedQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    return null;
  }

  return {
    action: "dashboard.read",
    orgId: parsed.data.orgId,
    clusterId: parsed.data.clusterId,
    unitId: parsed.data.unitId,
    patientDetail: parsed.data.patientDetail === "true",
    phiExport: false,
    reportId: parsed.data.reportId ?? null,
    exportId: parsed.data.exportId ?? null,
    actionId: null,
    admin: parsed.data.admin === "true",
  };
}

function parseOperationalSummaryQuery(request: express.Request) {
  if (!hasOnlyOperationalSummaryQueryKeys(request.query)) {
    return null;
  }

  const payorIds = collectQueryArray(request.query.payorIds);
  const payorGroupIds = collectQueryArray(request.query.payorGroupIds);
  if (!payorIds || !payorGroupIds) {
    return null;
  }

  const parsed = OperationalSummaryQuerySchema.safeParse({
    orgId: singleQueryValue(request.query.orgId),
    clusterId: singleQueryValue(request.query.clusterId),
    period: singleQueryValue(request.query.period),
    from: singleQueryValue(request.query.from),
    to: singleQueryValue(request.query.to),
    payorIds,
    payorGroupIds,
    caseMix: singleQueryValue(request.query.caseMix),
  });

  return parsed.success ? parsed.data : null;
}

const operationalSummaryQueryKeys = new Set([
  "orgId",
  "clusterId",
  "period",
  "from",
  "to",
  "payorIds",
  "payorGroupIds",
  "caseMix",
]);

function hasOnlyOperationalSummaryQueryKeys(
  query: express.Request["query"],
): boolean {
  return Object.keys(query).every((key) =>
    operationalSummaryQueryKeys.has(key),
  );
}

function singleQueryValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function collectQueryArray(value: unknown): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (typeof value === "string") {
    return [value];
  }
  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
  ) {
    return value;
  }
  return null;
}

function hasGovernedMutationProtection(
  request: express.Request,
  allowedOrigin: string,
): boolean {
  return (
    request.header("Origin") === allowedOrigin &&
    request.header("x-aster-csrf") === "governed-mutation"
  );
}

function sendGovernanceResult<TJob>(
  response: express.Response,
  result: { ok: true; job: TJob } | { ok: false; code: GovernanceResultCode },
  successStatus: 200 | 202,
): void {
  if (result.ok) {
    response.status(successStatus).json({ job: result.job });
    return;
  }

  const status = governanceHttpStatus(result.code);
  response.status(status).json({ error: result.code });
}

function governanceHttpStatus(code: GovernanceResultCode): number {
  switch (code) {
    case "invalid_request":
      return 400;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "unsupported_filter":
      return 422;
    case "idempotency_conflict":
      return 409;
    case "service_unavailable":
      return 503;
  }
}

function publicPrincipal(principal: AuthenticatedSession["principal"]) {
  return {
    userId: principal.userId,
    displayName: principal.displayName,
    roleId: principal.roleId,
    permissions: principal.permissions,
    scope: principal.scope,
  };
}

function readSessionCookie(
  request: express.Request,
  auth: AuthDependencies,
): string | null {
  const header = request.headers.cookie;
  if (!header) {
    return null;
  }

  for (const cookie of header.split(";")) {
    const [name, ...valueParts] = cookie.trim().split("=");
    if (name === auth.cookie.name) {
      return valueParts.join("=") || null;
    }
  }

  return null;
}

function deriveLoginSourceId(
  request: express.Request,
  sessionSecret: string,
): string | null {
  if (!request.ip) {
    return null;
  }
  return createHmac("sha256", sessionSecret)
    .update("aster-login-source:v1\0")
    .update(request.ip)
    .digest("hex");
}

function serializeSessionCookie(
  auth: AuthDependencies,
  sessionToken: string,
): string {
  const attributes = [
    `${auth.cookie.name}=${sessionToken}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${capitalizeSameSite(auth.cookie.sameSite)}`,
    `Max-Age=${auth.cookie.maxAgeSeconds}`,
  ];
  if (auth.cookie.secure) {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

function expireSessionCookie(auth: AuthDependencies): string {
  const attributes = [
    `${auth.cookie.name}=`,
    "Path=/",
    "HttpOnly",
    `SameSite=${capitalizeSameSite(auth.cookie.sameSite)}`,
    "Max-Age=0",
  ];
  if (auth.cookie.secure) {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

function capitalizeSameSite(sameSite: "lax" | "strict"): "Lax" | "Strict" {
  return sameSite === "lax" ? "Lax" : "Strict";
}
