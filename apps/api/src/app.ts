import express from "express";
import { z } from "zod";
import {
  AuthCookieConfigSchema,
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
import type { ReadinessCheck } from "@aster/runtime";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_RELEASE_ID: z.string().min(1).optional(),
  ALLOWED_ORIGIN: z.string().url().optional(),
  AUTH_SESSION_SECRET: z.string().optional(),
});

export type ApiConfig = {
  env: "development" | "test" | "production";
  port: number;
  releaseId: string;
  allowedOrigin: string;
  authSessionSecret: string | null;
};

export type ApiDependencies = {
  auth?: AuthDependencies;
  operationalSummaryRepository?: OperationalSummaryRepository;
  governanceService?: GovernanceService;
  governanceRateLimiter?: GovernanceRateLimiter;
  readinessChecks?: ReadinessCheck[];
  readiness?: {
    cacheTtlMs?: number;
    timeoutMs?: number;
    now?: () => number;
  };
};

export type GovernanceRateLimiter = {
  consume(request: {
    principal: AuthenticatedSession["principal"];
    route: "export.create" | "action_email.create";
  }): Promise<boolean>;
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
  };
}

export function createApp(
  config: ApiConfig,
  dependencies: ApiDependencies = {},
) {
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
    (!dependencies.readinessChecks || dependencies.readinessChecks.length === 0)
  ) {
    throw new Error("readiness dependency checks are required in production");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  const readiness = createReadinessProbe(
    config.env,
    dependencies.readinessChecks ?? [],
    dependencies.readiness,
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
      dependencies.auth,
      dependencies.operationalSummaryRepository,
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
  checks: ReadinessCheck[],
  options: ApiDependencies["readiness"] = {},
) {
  const cacheTtlMs = Math.min(Math.max(options.cacheTtlMs ?? 1000, 100), 5000);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 2000, 100), 5000);
  const now = options.now ?? Date.now;
  let cached: { expiresAt: number; ready: boolean } | null = null;
  let inFlight: Promise<boolean> | null = null;

  return {
    async check(): Promise<boolean> {
      if (env !== "production") {
        return true;
      }
      const current = now();
      if (cached && cached.expiresAt > current) {
        return cached.ready;
      }
      if (inFlight) {
        return inFlight;
      }
      inFlight = runReadinessChecks(checks, timeoutMs).then((ready) => {
        cached = {
          ready,
          expiresAt: now() + cacheTtlMs,
        };
        inFlight = null;
        return ready;
      });
      return inFlight;
    },
  };
}

async function runReadinessChecks(
  checks: ReadinessCheck[],
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  const readinessPromise = Promise.all(
    checks.map((check) => check.check(controller.signal)),
  );
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("readiness timed out"));
      }, timeoutMs);
    });
    await Promise.race([readinessPromise, timeoutPromise]);
    return true;
  } catch {
    if (timedOut) {
      await Promise.allSettled([readinessPromise]);
    }
    return false;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    controller.abort();
  }
}

function mountGovernanceRoutes(
  app: express.Express,
  config: ApiConfig,
  auth: AuthDependencies,
  governance: GovernanceService,
  rateLimiter: GovernanceRateLimiter,
): void {
  app.post(
    "/api/v1/governance/exports",
    governanceRoute(async (request, response) => {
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
    }),
  );

  app.get(
    "/api/v1/governance/exports/:jobId",
    governanceRoute(async (request, response) => {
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

      const result = await governance.getExportStatus(session.principal, jobId);
      sendGovernanceResult(response, result, 200);
    }),
  );

  app.post(
    "/api/v1/governance/action-emails",
    governanceRoute(async (request, response) => {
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
    }),
  );

  app.get(
    "/api/v1/governance/action-emails/:jobId",
    governanceRoute(async (request, response) => {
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
    }),
  );
}

function governanceRoute(
  handler: express.RequestHandler,
): express.RequestHandler {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch {
      if (!response.headersSent) {
        response.status(503).json({ error: "service_unavailable" });
      }
    }
  };
}

function mountOperationalSummaryRoutes(
  app: express.Express,
  auth: AuthDependencies,
  operationalSummaryRepository: OperationalSummaryRepository,
): void {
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
        if (!parsed.success) {
          response.status(503).json({ error: "service_unavailable" });
          return;
        }

        response.status(200).json(parsed.data);
      } catch (error) {
        if (error instanceof UnsupportedOperationalSummaryFilterError) {
          response.status(422).json({ error: "unsupported_filter" });
          return;
        }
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

    const result = await authenticate(body.data, auth);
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
    await revokeSession(readSessionCookie(request, auth), auth);
    response.setHeader("Set-Cookie", expireSessionCookie(auth));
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
