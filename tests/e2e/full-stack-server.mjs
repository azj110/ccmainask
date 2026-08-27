import express from "express";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCookieConfig,
  createLoginRateLimitPolicy,
  createRolePolicy,
  hashPassword,
} from "@aster/auth";
import {
  OperationalSummaryResponseSchema,
  SessionRecordSchema,
} from "@aster/contracts";
import { createApp } from "../../apps/api/dist/app.js";

export const E2E_USERNAME = "m4.e2e.operator";
export const E2E_PHRASE = "m4 browser api policy data e2e only";
export const E2E_REPORTS_USERNAME = "m4.e2e.reporter";
export const E2E_REPORTS_PHRASE = "m4 browser reports policy data e2e only";
export const E2E_ADMIN_USERNAME = "m4.e2e.admin";
export const E2E_ADMIN_PHRASE = "m4 browser admin policy data e2e only";

const host = "127.0.0.1";
const port = 4183;
const fixedNow = new Date("2026-08-27T00:00:00.000Z");
const defaultSummaryWindow = getDefaultSummaryWindow(fixedNow);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const webDist = join(repoRoot, "apps", "web", "dist");
const indexHtml = join(webDist, "index.html");

const principal = {
  userId: "m4-e2e-user",
  displayName: "M4 E2E Operator",
  roleId: "m4_e2e_dashboard_reader",
  permissions: ["dashboard.read"],
  scope: {
    authorizedUnits: [
      {
        orgId: "aster-india",
        clusterId: "south",
        unitId: "HITECH",
      },
    ],
    patientDetail: false,
    reportIds: [],
    exportIds: [],
    admin: false,
  },
};

const reportsPrincipal = {
  ...principal,
  userId: "m4-e2e-reports-user",
  displayName: "M4 E2E Reporter",
  permissions: ["dashboard.read", "report.read", "export.run"],
  scope: {
    ...principal.scope,
    reportIds: ["download-conversion-report"],
    exportIds: ["download-conversion-report"],
  },
};

const adminPrincipal = {
  ...reportsPrincipal,
  userId: "m4-e2e-admin-user",
  displayName: "M4 E2E Admin",
  roleId: "m4_e2e_admin",
  permissions: ["dashboard.read", "report.read", "export.run", "admin.write"],
  scope: {
    ...reportsPrincipal.scope,
    admin: true,
  },
};

class E2EUserRepository {
  constructor(users) {
    this.users = users;
    this.failures = new Map();
  }

  async findByUsername(username) {
    return this.users.find((user) => user.username === username) ?? null;
  }

  async findPrincipalByUserId(userId) {
    return (
      this.users.find((user) => user.principal.userId === userId)?.principal ??
      null
    );
  }

  async findLoginFailures(username) {
    return this.failures.get(username) ?? null;
  }

  async recordLoginFailure(username, failedAt, policy) {
    const existing = this.failures.get(username);
    if (
      !existing ||
      failedAt.getTime() - existing.firstFailedAt.getTime() >
        policy.windowSeconds * 1000
    ) {
      this.failures.set(username, {
        username,
        failureCount: 1,
        firstFailedAt: failedAt,
        lockedUntil: null,
      });
      return;
    }

    const failureCount = existing.failureCount + 1;
    this.failures.set(username, {
      username,
      failureCount,
      firstFailedAt: existing.firstFailedAt,
      lockedUntil:
        failureCount >= policy.maxFailures
          ? new Date(failedAt.getTime() + policy.lockoutSeconds * 1000)
          : null,
    });
  }

  async clearLoginFailures(username) {
    this.failures.delete(username);
  }
}

class E2ESessionRepository {
  constructor() {
    this.sessions = new Map();
  }

  async create(record) {
    this.sessions.set(record.sessionId, SessionRecordSchema.parse(record));
  }

  async findByTokenHash(tokenHash) {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return session;
      }
    }
    return null;
  }

  async updateIdleExpiry(sessionId, idleExpiresAt) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    this.sessions.set(sessionId, {
      ...session,
      idleExpiresAt: idleExpiresAt.toISOString(),
    });
  }

  async revoke(sessionId, revokedAt) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    this.sessions.set(sessionId, {
      ...session,
      revokedAt: revokedAt.toISOString(),
    });
  }
}

class E2EOperationalSummaryRepository {
  async getOperationalSummary({ unitId, query }) {
    if (
      unitId !== "HITECH" ||
      query.orgId !== "aster-india" ||
      query.clusterId !== "south" ||
      query.period !== "MTD" ||
      query.from !== defaultSummaryWindow.from ||
      query.to !== defaultSummaryWindow.to ||
      query.payorIds.length !== 0 ||
      query.payorGroupIds.length !== 0 ||
      query.caseMix !== "All"
    ) {
      throw new Error("unexpected e2e operational summary tuple");
    }

    return OperationalSummaryResponseSchema.parse({
      scope: {
        orgId: query.orgId,
        clusterId: query.clusterId,
        unitId,
      },
      period: {
        preset: query.period,
        from: query.from,
        to: query.to,
        timezone: "Asia/Kolkata",
      },
      filtersApplied: {
        payorIds: query.payorIds,
        payorGroupIds: query.payorGroupIds,
        caseMix: query.caseMix,
      },
      capabilities: {
        pet: "enabled",
      },
      metrics: [
        metric("U1", 25, 100, 0.25, unitId, query),
        metric("U2", 42, null, 42, unitId, query),
        metric("U3", 280, null, 280, unitId, query),
        metric("U15", null, null, null, unitId, query, {
          status: "unavailable",
          reason: "TARGET_NOT_CONFIGURED",
        }),
      ],
      generatedAt: "2026-08-27T05:00:00.000Z",
      sourceStatus: "unavailable",
    });
  }
}

function metric(
  metricId,
  numerator,
  denominator,
  value,
  unitId,
  query,
  quality,
) {
  const period = {
    preset: query.period,
    from: query.from,
    to: query.to,
    timezone: "Asia/Kolkata",
  };
  const filtersApplied = {
    payorIds: query.payorIds,
    payorGroupIds: query.payorGroupIds,
    caseMix: query.caseMix,
  };

  return {
    metricId,
    metricVersion: "m4-hitech-operational-summary-v1",
    scope: {
      level: "unit",
      scopeId: unitId,
    },
    period,
    filtersApplied,
    quality: quality ?? {
      status: "current",
      watermark: "2026-08-27",
    },
    value,
    numerator,
    denominator,
  };
}

function getDefaultSummaryWindow(now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      month: "2-digit",
      timeZone: "Asia/Kolkata",
      year: "numeric",
    })
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );

  return {
    from: `${parts.year}-${parts.month}-01`,
    to: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

async function createAuthDependencies() {
  return {
    users: new E2EUserRepository([
      {
        username: E2E_USERNAME,
        passwordHash: await hashPassword(E2E_PHRASE),
        principal,
      },
      {
        username: E2E_REPORTS_USERNAME,
        passwordHash: await hashPassword(E2E_REPORTS_PHRASE),
        principal: reportsPrincipal,
      },
      {
        username: E2E_ADMIN_USERNAME,
        passwordHash: await hashPassword(E2E_ADMIN_PHRASE),
        principal: adminPrincipal,
      },
    ]),
    sessions: new E2ESessionRepository(),
    clock: {
      now() {
        return fixedNow;
      },
    },
    cookie: createCookieConfig("test"),
    session: {
      absoluteTtlSeconds: 60 * 60 * 8,
      idleTtlSeconds: 60 * 30,
    },
    rolePolicy: createRolePolicy([principal.roleId, adminPrincipal.roleId]),
    loginRateLimit: createLoginRateLimitPolicy(),
    sessionSecret: "m4-e2e-session-signing-material-only",
  };
}

function mountSpaFallback(app) {
  app.use(express.static(webDist, { index: false }));
  app.use(async (request, response, next) => {
    if (
      request.method !== "GET" ||
      request.path.startsWith("/api/") ||
      request.path.startsWith("/auth/") ||
      ["/health", "/ready", "/version"].includes(request.path)
    ) {
      next();
      return;
    }

    response.type("html").send(await readFile(indexHtml, "utf8"));
  });
}

let serverState = null;

async function createServer() {
  const auth = await createAuthDependencies();
  const app = createApp(
    {
      env: "test",
      port,
      releaseId: "m4-e2e-test",
      allowedOrigin: `http://${host}:${port}`,
      authSessionSecret: null,
    },
    {
      auth,
      operationalSummaryRepository: new E2EOperationalSummaryRepository(),
    },
  );

  mountSpaFallback(app);

  const server = app.listen(port, host);

  await new Promise((resolve, reject) => {
    const handleListening = () => resolve();
    const handleError = (error) => reject(error);
    server.once("listening", handleListening);
    server.once("error", handleError);
  });

  return server;
}

export async function startFullStackServer() {
  if (serverState) {
    return serverState;
  }

  const server = await createServer();
  let closing = false;
  let closed = false;
  let closePromise;

  const close = async () => {
    if (closed) {
      return;
    }
    if (closePromise) {
      await closePromise;
      return;
    }

    closePromise = (async () => {
      if (closing) {
        return;
      }
      closing = true;
      if (!server.listening) {
        closed = true;
        serverState = null;
        return;
      }

      await new Promise((resolve, reject) => {
        const forceClose = setTimeout(() => {
          server.closeAllConnections?.();
        }, 1_000);

        server.close((error) => {
          clearTimeout(forceClose);
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
        server.closeIdleConnections?.();
      });

      closed = true;
      serverState = null;
    })();

    await closePromise;
  };

  serverState = {
    close,
    port,
  };

  return serverState;
}
