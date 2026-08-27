import express from "express";
import { z } from "zod";
import {
  authenticate,
  decidePolicy,
  restoreSession,
  revokeSession,
  type AuthenticatedSession,
  type AuthDependencies,
  type PolicyRequest,
} from "@aster/auth";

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

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  app.get("/ready", (_request, response) => {
    // Dependency checks stay deferred until live downstream dependencies exist.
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

  return app;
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
    reportId: parsed.data.reportId ?? null,
    exportId: parsed.data.exportId ?? null,
    admin: parsed.data.admin === "true",
  };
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
