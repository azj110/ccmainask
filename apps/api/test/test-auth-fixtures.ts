import {
  authenticate,
  createCookieConfig,
  createLoginRateLimitPolicy,
  createRolePolicy,
  hashPassword,
  hashSessionToken,
  type AuthDependencies,
  type Clock,
  type LoginFailureRecord,
  type SessionPolicy,
  type SessionRepository,
  type UserCredential,
  type UserRepository,
} from "@aster/auth";
import type { Principal, SessionRecord } from "@aster/contracts";

const fixturePassphrase = "test passphrase only";
const fixtureSessionSecret = "test-session-secret-32-bytes-value";
const fixedNow = new Date("2026-08-27T00:00:00.000Z");

export type TestAuthDependencies = AuthDependencies & {
  fixtures: {
    issueCookie(username: "expired.user" | "revoked.user"): Promise<string>;
  };
};

export async function createTestAuthDependencies(): Promise<TestAuthDependencies> {
  const users = new InMemoryUserRepository(await createUsers());
  users.seedLocked("locked.user", fixedNow, 60 * 15);
  const sessions = new InMemorySessionRepository();
  const clock: Clock = {
    now() {
      return fixedNow;
    },
  };
  const session: SessionPolicy = {
    absoluteTtlSeconds: 60 * 60 * 8,
    idleTtlSeconds: 60 * 30,
  };

  const dependencies: AuthDependencies = {
    users,
    sessions,
    clock,
    cookie: createCookieConfig("test"),
    session,
    rolePolicy: createRolePolicy(["unit_operator"]),
    loginRateLimit: createLoginRateLimitPolicy(),
    sessionSecret: fixtureSessionSecret,
  };

  return {
    ...dependencies,
    fixtures: {
      async issueCookie(
        username: "expired.user" | "revoked.user",
      ): Promise<string> {
        const login = await authenticate(
          { username, password: fixturePassphrase },
          dependencies,
        );
        if (login.status !== "authenticated") {
          throw new Error("fixture session could not be issued");
        }

        const record = await sessions.findByTokenHash(
          hashSessionToken(login.sessionToken, fixtureSessionSecret),
        );
        if (!record) {
          throw new Error("fixture session missing after issue");
        }

        if (username === "expired.user") {
          await sessions.replace({
            ...record,
            expiresAt: "2026-08-26T00:00:00.000Z",
            idleExpiresAt: "2026-08-26T00:00:00.000Z",
          });
        } else {
          await sessions.revoke(record.sessionId, fixedNow);
        }

        return `${dependencies.cookie.name}=${login.sessionToken}`;
      },
    },
  };
}

class InMemoryUserRepository implements UserRepository {
  private readonly failures = new Map<string, LoginFailureRecord>();

  constructor(private readonly users: Map<string, UserCredential>) {}

  async findByUsername(username: string): Promise<UserCredential | null> {
    return this.users.get(username) ?? null;
  }

  async findPrincipalByUserId(userId: string): Promise<Principal | null> {
    for (const user of this.users.values()) {
      if (user.principal.userId === userId) {
        return user.principal;
      }
    }
    return null;
  }

  async findLoginFailures(
    username: string,
    loginSourceId?: string,
  ): Promise<LoginFailureRecord | null> {
    return this.failures.get(failureKey(username, loginSourceId)) ?? null;
  }

  async recordLoginFailure(
    username: string,
    failedAt: Date,
    policy: AuthDependencies["loginRateLimit"],
    loginSourceId?: string,
  ): Promise<void> {
    const key = failureKey(username, loginSourceId);
    const existing = this.failures.get(key);
    if (
      !existing ||
      failedAt.getTime() - existing.firstFailedAt.getTime() >
        policy.windowSeconds * 1000
    ) {
      this.failures.set(key, {
        username,
        failureCount: 1,
        firstFailedAt: failedAt,
        lockedUntil: null,
      });
      return;
    }

    const failureCount = existing.failureCount + 1;
    this.failures.set(key, {
      username,
      failureCount,
      firstFailedAt: existing.firstFailedAt,
      lockedUntil:
        failureCount >= policy.maxFailures
          ? new Date(failedAt.getTime() + policy.lockoutSeconds * 1000)
          : null,
    });
  }

  async clearLoginFailures(
    username: string,
    loginSourceId?: string,
  ): Promise<void> {
    this.failures.delete(failureKey(username, loginSourceId));
  }

  seedLocked(username: string, now: Date, lockoutSeconds: number): void {
    this.failures.set(username, {
      username,
      failureCount: 5,
      firstFailedAt: now,
      lockedUntil: new Date(now.getTime() + lockoutSeconds * 1000),
    });
  }
}

function failureKey(username: string, loginSourceId?: string): string {
  return loginSourceId ? `${username}\u0000${loginSourceId}` : username;
}

class InMemorySessionRepository implements SessionRepository {
  private readonly sessions = new Map<string, SessionRecord>();

  async create(record: SessionRecord): Promise<void> {
    this.sessions.set(record.sessionId, record);
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return session;
      }
    }
    return null;
  }

  async updateIdleExpiry(
    sessionId: string,
    idleExpiresAt: Date,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.set(sessionId, {
        ...session,
        idleExpiresAt: idleExpiresAt.toISOString(),
      });
    }
  }

  async revoke(sessionId: string, revokedAt: Date): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.set(sessionId, {
        ...session,
        revokedAt: revokedAt.toISOString(),
      });
    }
  }

  async replace(record: SessionRecord): Promise<void> {
    this.sessions.set(record.sessionId, record);
  }
}

async function createUsers(): Promise<Map<string, UserCredential>> {
  const passwordHash = await hashPassword(fixturePassphrase);
  const users = new Map<string, UserCredential>();
  const unlockedUsers = [
    "unit.operator",
    "expired.user",
    "revoked.user",
    "no.dashboard",
    "governance.operator",
    "same.scope.governance",
    "cross.unit",
    "config.admin",
  ];

  for (const username of unlockedUsers) {
    users.set(username, {
      username,
      passwordHash,
      principal: createPrincipal(username),
    });
  }

  users.set("locked.user", {
    username: "locked.user",
    passwordHash,
    principal: createPrincipal("locked.user"),
  });

  return users;
}

function createPrincipal(username: string): Principal {
  return {
    userId: username === "unit.operator" ? "user-unit" : username,
    displayName: "Test Operator",
    roleId: "unit_operator",
    permissions:
      username === "no.dashboard"
        ? []
        : username === "config.admin"
          ? ["dashboard.read", "admin.write"]
          : username === "governance.operator"
            ? ["dashboard.read", "report.read", "export.run", "action.send"]
            : username === "same.scope.governance"
              ? ["dashboard.read", "report.read", "export.run", "action.send"]
              : ["dashboard.read"],
    scope: {
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
        ...(username === "cross.unit"
          ? []
          : [{ orgId: "aster-india", clusterId: "south", unitId: "HITECH" }]),
      ],
      patientDetail: false,
      phiExport: false,
      reportIds:
        username === "governance.operator"
          ? ["m2-command", "download-conversion-report", "unknown-report"]
          : username === "same.scope.governance"
            ? ["m2-command", "download-conversion-report", "unknown-report"]
            : ["m2-command"],
      exportIds:
        username === "governance.operator"
          ? ["download-conversion-report", "unknown-report"]
          : username === "same.scope.governance"
            ? ["download-conversion-report", "unknown-report"]
            : [],
      actionIds:
        username === "governance.operator" ||
        username === "same.scope.governance"
          ? ["email-owner"]
          : [],
      admin: username === "config.admin",
    },
  };
}
