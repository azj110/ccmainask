import {
  requestWait,
  withRequestWork,
  invocationDeadline,
} from "@aster/runtime";
import { createHmac } from "node:crypto";
import express from "express";
import { mountOctaData } from "./octa/data-routes.js";
import { mountOctaPlatform } from "./octa/platform-routes.js";
import { mountTalk } from "./talk/index.js";
import { mountAsk, platformAskStore } from "./talk/ask-route.js";
import { analysisConfig } from "./talk/analysis.js";
import { cachedRunner, ccAiConfig, redshiftData } from "./talk/cc-ai.js";
import { platformMemoryStore } from "./talk/memory.js";
// --- am-demo-mcp ---
import { demoConfig } from "./demo/config.js";
import { demoCcAi } from "./demo/data.js";
import { installedDemo } from "./demo/install.js";
import { demoMemory } from "./demo/memory.js";
import { demoTalk } from "./demo/talk.js";
// --- end am-demo-mcp ---
import type { OctaContext } from "./octa/context.js";
import { z } from "zod";
import {
  authenticate,
  decidePolicy,
  restoreSession,
  revokeSession,
  type AuthenticatedSession,
  type PolicyRequest,
} from "@aster/auth";
import {
  OperationalSummaryQuerySchema,
  ServiceWindowAuditPageSchema,
  ServiceWindowValueSchema,
  SERVICE_WINDOW_PROVISIONAL_MAX_DAYS,
} from "@aster/contracts";
import {
  createRedshiftSummarySource,
  type OperationalSummaryData,
  type OperationalSummarySource,
} from "./redshift.js";
import {
  NONCLINICAL_SCOPE,
  validateNonclinicalApiEnv,
  type NonclinicalRuntimeDependencies,
  type NonclinicalApiConfig,
} from "@aster/runtime";

export { validateNonclinicalApiEnv };
export type { NonclinicalApiConfig };

const loginSchema = z
  .object({
    username: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(1024),
  })
  .strict();
const activationSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    password: z.string().min(12).max(1024),
  })
  .strict();
const windowSchema = z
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
/**
 * Optional account hooks the composing entry supplies (OCTA: octaAccountHooks).
 * resolveLoginName maps what was typed at sign-in (user ID, email or phone) to the user ID to
 * authenticate; an unmatched name comes back unchanged and fails like a wrong password.
 * sessionStillValid ends a restored session that predates the account's last password change.
 */
export type NonclinicalAccountHooks = {
  resolveLoginName?: (typed: string) => Promise<string>;
  sessionStillValid?: (
    userId: string,
    sessionCreatedAt: string,
  ) => Promise<boolean>;
};
const cookieName = "aster_sid";
const windowPath = "/api/v1/settings/service-window/:unitId";
const summaryPath = "/api/units/:unitId/operational-summary";

/** B2 wraps this allowlisted Express app directly; it must not mount clinical handlers. */
export function createNonclinicalApp(
  config: NonclinicalApiConfig,
  dependencies: NonclinicalRuntimeDependencies,
  summarySource?: OperationalSummarySource,
  hooks: NonclinicalAccountHooks = {},
): express.Express {
  if (
    dependencies.profile !== "nonclinical" ||
    Object.keys(dependencies).some(
      (key) =>
        ![
          "profile",
          "scope",
          "auth",
          "serviceWindowRepository",
          "governanceRateLimiter",
          "readinessChecks",
          "activateFirstUser",
          "limitActivation",
          "limitLogin",
        ].includes(key),
    ) ||
    JSON.stringify(dependencies.scope) !== JSON.stringify(NONCLINICAL_SCOPE) ||
    !dependencies.auth ||
    !dependencies.serviceWindowRepository ||
    !dependencies.governanceRateLimiter ||
    !dependencies.activateFirstUser ||
    !dependencies.limitActivation ||
    !dependencies.limitLogin ||
    dependencies.readinessChecks.length !== 1 ||
    dependencies.readinessChecks[0]?.name !== "nonclinical-dynamodb" ||
    dependencies.auth.cookie.name !== cookieName ||
    !dependencies.auth.cookie.secure ||
    !dependencies.auth.cookie.httpOnly ||
    dependencies.auth.cookie.sameSite !== "strict" ||
    dependencies.auth.cookie.path !== "/" ||
    !dependencies.auth.sessionSecret ||
    config.allowedHost !== new URL(config.allowedOrigin).host
  )
    throw new Error("Nonclinical API dependencies unavailable");
  const {
    auth,
    serviceWindowRepository: repository,
    governanceRateLimiter: limiter,
  } = dependencies;
  const app = express();
  // Outside Lambda (tests, local) the default source fails fast without contacting the source.
  const summary: OperationalSummarySource =
    summarySource ??
    (process.env.AWS_LAMBDA_FUNCTION_NAME
      ? createRedshiftSummarySource()
      : async () => {
          throw new Error("Redshift summary not configured");
        });
  app.disable("x-powered-by");
  // Never enable trust proxy: ALB has no trusted viewer IP; X-Forwarded-For is caller-controlled.
  app.use((request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Pragma", "no-cache");
    if (
      (request.headers.host !== config.allowedHost &&
        request.headers.host !== config.apiGatewayHost &&
        request.headers.host !== config.albOriginHost) ||
      (request.headers.origin &&
        request.headers.origin !== config.allowedOrigin)
    ) {
      response.status(403).json({ error: "forbidden" });
      return;
    }
    next();
  });
  // Parse only allowlisted body routes; clinical paths must stay JSON 404 even
  // when their submitted body is malformed JSON.
  const jsonBody = express.json({ limit: "16kb" });
  const invalidJson: express.ErrorRequestHandler = (
    _error,
    _request,
    response,
    _next,
  ) => {
    void _next;
    response.status(400).json({ error: "invalid_request" });
  };
  const guarded =
    (handler: express.RequestHandler): express.RequestHandler =>
    async (request, response, next) => {
      const controller = new AbortController();
      const disconnect = () => {
        if (!response.writableFinished) controller.abort();
      };
      response.once("close", disconnect);
      try {
        await withRequestWork(
          invocationDeadline.getStore() ?? Infinity,
          () => Promise.resolve(handler(request, response, next)),
          controller.signal,
        );
      } catch (error) {
        // Name and message only: never the request, its body, cookies or the error's own fields.
        console.error(
          JSON.stringify({
            event: "nonclinical_request_failed",
            name: error instanceof Error ? error.name : "unknown",
            message:
              error instanceof Error ? error.message.slice(0, 500) : "unknown",
          }),
        );
        if (!response.headersSent && !response.destroyed)
          response.status(503).json({ error: "service_unavailable" });
      } finally {
        response.off("close", disconnect);
        controller.abort();
      }
    };
  const cookie = (request: express.Request) =>
    request.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1) || null;
  const session = async (
    request: express.Request,
    response: express.Response,
  ) => {
    let restored = await requestWait(() =>
      restoreSession(cookie(request), auth),
    );
    if (
      restored &&
      hooks.sessionStillValid &&
      !(await hooks.sessionStillValid(
        restored.principal.userId,
        restored.session.createdAt,
      ))
    ) {
      await revokeSession(cookie(request), auth);
      restored = null;
    }
    if (!restored) response.status(401).json({ error: "unauthenticated" });
    return restored;
  };
  const protectedMutation = (request: express.Request) =>
    request.headers.origin === config.allowedOrigin &&
    request.headers["x-aster-csrf"] === "governed-mutation";
  /** One sign-in for the web login and the Claude connector: same name resolution and limits. */
  const signIn = async (typed: string, password: string) => {
    // User ID, email or phone: the limit and the check below use the resolved user ID, so all
    // three spellings share one limit. An unmatched name stays as typed and fails as usual.
    const username = hooks.resolveLoginName
      ? (await hooks.resolveLoginName(typed)).trim() || typed
      : typed;
    // ponytail: per-username limits isolate users; edge cost/bot protection needs independent review.
    const loginSourceId = createHmac("sha256", auth.sessionSecret)
      .update("aster-login-username:v1\0")
      .update(username.toLowerCase())
      .digest("hex");
    if (!(await dependencies.limitLogin(loginSourceId, auth.clock.now())))
      return { status: "limited" as const };
    return authenticate({ username, password }, auth, { loginSourceId });
  };
  const sessionCookie = (token: string, maxAge: number) =>
    `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${maxAge}`;
  const authorize = (
    restored: AuthenticatedSession,
    action: "admin.write" | "dashboard.read",
    scope: typeof NONCLINICAL_SCOPE,
  ) => {
    const request: PolicyRequest = {
      action,
      ...scope,
      patientDetail: false,
      phiExport: false,
      reportId: null,
      exportId: null,
      actionId: null,
      admin: action === "admin.write",
    };
    return decidePolicy(restored.principal, request, auth.rolePolicy).allowed;
  };
  const scoped = (request: express.Request) => {
    const keys = Object.keys(request.query);
    if (
      keys.length !== 2 ||
      !keys.includes("orgId") ||
      !keys.includes("clusterId") ||
      typeof request.query.orgId !== "string" ||
      typeof request.query.clusterId !== "string" ||
      typeof request.params.unitId !== "string"
    )
      return null;
    return {
      orgId: request.query.orgId,
      clusterId: request.query.clusterId,
      unitId: request.params.unitId,
    };
  };
  const summaryScope = (request: express.Request) => {
    if (
      Object.keys(request.query).some(
        (key) =>
          ![
            "orgId",
            "clusterId",
            "period",
            "from",
            "to",
            "caseMix",
            "payorIds",
            "payorGroupIds",
          ].includes(key),
      ) ||
      typeof request.params.unitId !== "string"
    )
      return null;
    const scalar = (key: string) =>
      typeof request.query[key] === "string" ? request.query[key] : undefined;
    const repeated = (key: string) => {
      const value = request.query[key];
      return value === undefined
        ? []
        : typeof value === "string"
          ? [value]
          : Array.isArray(value) &&
              value.every((item) => typeof item === "string")
            ? value
            : null;
    };
    const payorIds = repeated("payorIds");
    const payorGroupIds = repeated("payorGroupIds");
    if (!payorIds || !payorGroupIds) return null;
    const parsed = OperationalSummaryQuerySchema.safeParse({
      orgId: scalar("orgId"),
      clusterId: scalar("clusterId"),
      period: scalar("period"),
      from: scalar("from"),
      to: scalar("to"),
      caseMix: scalar("caseMix"),
      payorIds,
      payorGroupIds,
    });
    return parsed.success
      ? { ...parsed.data, unitId: request.params.unitId }
      : null;
  };
  const inScope = (value: {
    orgId: string;
    clusterId: string;
    unitId: string;
  }) =>
    value.orgId === NONCLINICAL_SCOPE.orgId &&
    value.clusterId === NONCLINICAL_SCOPE.clusterId &&
    value.unitId === NONCLINICAL_SCOPE.unitId;
  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });
  app.get("/version", (_request, response) => {
    response
      .status(200)
      .json({ name: "aster-command-center-api", releaseId: config.releaseId });
  });
  let checkedUntil = 0;
  let retryAfter = 0;
  let checkInFlight: Promise<boolean> | undefined;
  const probe = async () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        dependencies.readinessChecks[0]!.check(controller.signal).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve(false);
          }, 2000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  app.get(
    "/ready",
    guarded(async (_request, response) => {
      if (Date.now() >= retryAfter) {
        checkInFlight ??= probe().finally(() => {
          checkInFlight = undefined;
        });
        const ready = await checkInFlight;
        retryAfter = Date.now() + 60_000;
        checkedUntil = ready ? retryAfter : 0;
      }
      response
        .status(checkedUntil > Date.now() ? 200 : 503)
        .json({ status: checkedUntil > Date.now() ? "ready" : "not_ready" });
    }),
  );
  app.post(
    "/auth/activate",
    jsonBody,
    invalidJson,
    guarded(async (request, response) => {
      if (!protectedMutation(request)) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      const body = activationSchema.safeParse(request.body);
      if (!body.success) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      const sourceId = createHmac("sha256", auth.sessionSecret)
        .update("aster-activation-token:v1\0")
        .update(body.data.token)
        .digest("hex");
      if (!(await dependencies.limitActivation(sourceId))) {
        response.status(429).json({ error: "rate_limited" });
        return;
      }
      response
        .status(
          (await dependencies.activateFirstUser(
            body.data.token,
            body.data.password,
          ))
            ? 204
            : 400,
        )
        .send();
    }),
  );
  app.post(
    "/auth/login",
    jsonBody,
    invalidJson,
    guarded(async (request, response) => {
      if (request.headers.origin !== config.allowedOrigin) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      const body = loginSchema.safeParse(request.body);
      if (!body.success) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      const result = await signIn(body.data.username, body.data.password);
      if (result.status === "limited") {
        response.status(423).json({ error: "login_unavailable" });
        return;
      }
      if (result.status === "invalid_credentials") {
        response.status(401).json({ error: "invalid_credentials" });
        return;
      }
      if (result.status === "locked") {
        response.status(423).json({ error: "login_unavailable" });
        return;
      }
      if (result.status !== "authenticated") {
        response.status(503).json({ error: "service_unavailable" });
        return;
      }
      response.setHeader(
        "Set-Cookie",
        sessionCookie(result.sessionToken, auth.cookie.maxAgeSeconds),
      );
      response.status(200).json({ principal: result.principal });
    }),
  );
  app.get(
    "/auth/session",
    guarded(async (request, response) => {
      const restored = await session(request, response);
      if (restored)
        response.status(200).json({ principal: restored.principal });
    }),
  );
  app.post(
    "/auth/logout",
    guarded(async (request, response) => {
      if (!protectedMutation(request)) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      await revokeSession(cookie(request), auth);
      response.setHeader("Set-Cookie", sessionCookie("", 0));
      response.status(204).send();
    }),
  );
  app.get(
    summaryPath,
    guarded(async (request, response) => {
      const restored = await session(request, response);
      if (!restored) return;
      const scope = summaryScope(request);
      if (!scope) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      if (
        !inScope(scope) ||
        !authorize(restored, "dashboard.read", NONCLINICAL_SCOPE)
      ) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      let live: OperationalSummaryData | undefined;
      try {
        live = await requestWait(() =>
          summary({ from: scope.from, to: scope.to }),
        );
      } catch {
        live = undefined; // any source failure is unavailable, never invented metrics
      }
      const metric = (
        metricId: string,
        value: number | null,
        numerator: number | null,
        denominator: number | null,
      ) => ({
        metricId,
        metricVersion: live ? "hitech-redshift-1" : "sandbox-1",
        scope: { level: "unit" as const, scopeId: scope.unitId },
        period: {
          preset: scope.period,
          from: scope.from,
          to: scope.to,
          timezone: "Asia/Kolkata" as const,
        },
        filtersApplied: {
          payorIds: scope.payorIds,
          payorGroupIds: scope.payorGroupIds,
          caseMix: scope.caseMix,
        },
        quality: live
          ? { status: "current" as const }
          : { status: "unavailable" as const, reason: "SOURCE_BLOCKED" },
        value,
        numerator,
        denominator,
      });
      const ratio = (numerator: number, denominator: number) =>
        denominator > 0
          ? Math.round((numerator / denominator) * 10000) / 10000
          : null;
      response.status(200).json({
        scope: {
          orgId: scope.orgId,
          clusterId: scope.clusterId,
          unitId: scope.unitId,
        },
        period: {
          preset: scope.period,
          from: scope.from,
          to: scope.to,
          timezone: "Asia/Kolkata" as const,
        },
        filtersApplied: {
          payorIds: scope.payorIds,
          payorGroupIds: scope.payorGroupIds,
          caseMix: scope.caseMix,
        },
        capabilities: { pet: "not_configured" },
        metrics: live
          ? [
              // U1: OP to IP conversion, U2: IP admissions, U3: OPD billed, U15: advised-to-admitted conversion
              metric(
                "U1",
                ratio(live.admissions, live.opdBilled),
                live.admissions,
                live.opdBilled,
              ),
              metric("U2", live.admissions, live.admissions, null),
              metric("U3", live.opdBilled, live.opdBilled, null),
              metric(
                "U15",
                ratio(live.admittedFromAdvised, live.advised),
                live.admittedFromAdvised,
                live.advised,
              ),
            ]
          : [
              metric("U1", null, null, null),
              metric("U2", null, null, null),
              metric("U3", null, null, null),
              metric("U15", null, null, null),
            ],
        generatedAt: new Date().toISOString(),
        sourceStatus: live ? "live" : "unavailable",
      });
    }),
  );
  app.get(
    windowPath,
    guarded(async (request, response) => {
      const restored = await session(request, response);
      if (!restored) return;
      const scope = scoped(request);
      if (!scope) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      if (
        !inScope(scope) ||
        !authorize(restored, "admin.write", NONCLINICAL_SCOPE)
      ) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      const value = ServiceWindowValueSchema.parse(
        await repository.findServiceWindowConfig({ scope: NONCLINICAL_SCOPE }),
      );
      response.status(200).json({ scope: NONCLINICAL_SCOPE, ...value });
    }),
  );
  app.get(
    [`${windowPath}/history`, `${windowPath}/history/:beforeVersion`],
    guarded(async (request, response) => {
      const restored = await session(request, response);
      if (!restored) return;
      const scope = scoped(request);
      if (!scope) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      if (
        !inScope(scope) ||
        !authorize(restored, "admin.write", NONCLINICAL_SCOPE)
      ) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      const before = request.params.beforeVersion;
      if (
        before !== undefined &&
        (typeof before !== "string" ||
          !/^[1-9][0-9]*$/.test(before) ||
          !Number.isSafeInteger(Number(before)))
      ) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      const page = ServiceWindowAuditPageSchema.parse(
        await repository.listServiceWindowAudit({
          scope: NONCLINICAL_SCOPE,
          ...(before === undefined ? {} : { beforeVersion: Number(before) }),
        }),
      );
      response.status(200).json({ scope: NONCLINICAL_SCOPE, ...page });
    }),
  );
  app.put(
    windowPath,
    jsonBody,
    invalidJson,
    guarded(async (request, response) => {
      const restored = await session(request, response);
      if (!restored) return;
      if (!protectedMutation(request)) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      const scope = scoped(request);
      const body = windowSchema.safeParse(request.body);
      if (!scope || !body.success) {
        response.status(400).json({ error: "invalid_request" });
        return;
      }
      if (
        !inScope(scope) ||
        !authorize(restored, "admin.write", NONCLINICAL_SCOPE)
      ) {
        response.status(403).json({ error: "forbidden" });
        return;
      }
      if (body.data.days > SERVICE_WINDOW_PROVISIONAL_MAX_DAYS) {
        response
          .status(400)
          .json({ error: "service_window_out_of_provisional_bound" });
        return;
      }
      if (
        !(await limiter.consume({
          principal: restored.principal,
          route: "service_window.update",
        }))
      ) {
        response.status(429).json({ error: "rate_limited" });
        return;
      }
      const result = await repository.saveServiceWindowConfig({
        scope: NONCLINICAL_SCOPE,
        days: body.data.days,
        expectedVersion: body.data.expectedVersion,
        ...(body.data.restoreFromVersion === undefined
          ? {}
          : { restoredFromVersion: body.data.restoreFromVersion }),
        actorUserId: restored.principal.userId,
        approvedAt: new Date().toISOString(),
      });
      if (result.status === "conflict") {
        response.status(409).json({ error: "version_conflict" });
        return;
      }
      response.status(200).json({
        scope: NONCLINICAL_SCOPE,
        ...ServiceWindowValueSchema.parse(result.value),
      });
    }),
  );
  const octaContext = {
    session: session as never,
    protectedMutation,
    guarded,
  };
  mountOctaData(app, octaContext);
  mountOctaPlatform(app, octaContext);
  mountAsk(app, octaContext as OctaContext, {
    allowedHost: config.allowedHost,
    cookieName,
  });
  // --- am-demo-mcp --- demo mode is read once here; off (unset) leaves every option as before
  const demo = demoConfig(process.env);
  if (demo && installedDemo() === null)
    throw new Error(
      "Demo mode needs the demo catalogue installed first (import ./demo/install.js before the app).",
    );
  // --- end am-demo-mcp ---
  mountTalk(app, {
    askStore: platformAskStore(),
    analysis: demo ? null : analysisConfig(process.env), // am-demo-mcp
    memory: demo ? demoMemory(platformMemoryStore()) : platformMemoryStore(), // am-demo-mcp
    publicBase: process.env.CONNECTOR_PUBLIC_URL,
    ...(demo ? { demo: demoTalk(demo) } : {}), // am-demo-mcp
    ccAi: demo // am-demo-mcp: cc_demo as the demo user
      ? demoCcAi(process.env)
      : (() => {
          const c = ccAiConfig(process.env);
          if (!c) return null;
          const full = redshiftData(c);
          const masked = redshiftData({
            ...c,
            dbUser: c.maskedDbUser ?? "cc_ai_reader_m",
          });
          return {
            full: { run: cachedRunner(full.run), resume: full.resume },
            masked: { run: cachedRunner(masked.run), resume: masked.resume },
          };
        })(),
    allowedOrigin: config.allowedOrigin,
    allowedHost: config.allowedHost,
    sessionSecret: auth.sessionSecret,
    sessionMaxAgeSeconds: auth.cookie.maxAgeSeconds,
    cookieName,
    guarded,
    signIn: async (typed, password) => {
      const result = await signIn(typed, password);
      if (result.status === "authenticated")
        return { status: "authenticated", sessionToken: result.sessionToken };
      if (result.status === "invalid_credentials")
        return { status: "invalid_credentials" };
      if (result.status === "locked" || result.status === "limited")
        return { status: "locked" };
      return { status: "unavailable" };
    },
  });
  app.use((_request, response) => {
    response.status(404).json({ error: "not_found" });
  });
  return app;
}
