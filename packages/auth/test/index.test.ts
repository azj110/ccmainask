import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  authenticate,
  createCookieConfig,
  createSessionToken,
  decidePolicy,
  hashPassword,
  hashSessionToken,
  revokeSession,
  restoreSession,
  verifyPassword,
  type AuthDependencies,
  type PolicyRequest,
} from "../src/index.js";
import type { Principal, SessionRecord } from "@aster/contracts";

const testSessionSecret = "test-session-secret-32-bytes-value";

describe("package surface", () => {
  it("exports runtime auth APIs only", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { exports: Record<string, unknown> };

    expect(Object.keys(packageJson.exports)).toEqual(["."]);
  });
});

describe("credential and session primitives", () => {
  it("uses strict same-site cookies only for production", () => {
    expect(createCookieConfig("production")).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
    });
    expect(createCookieConfig("test")).toMatchObject({
      secure: false,
      sameSite: "lax",
    });
    expect(createCookieConfig("development")).toMatchObject({
      secure: false,
      sameSite: "lax",
    });
  });

  it("hashes passphrases with random scrypt salts and verifies without storing plaintext", async () => {
    const passphrase = "test passphrase only";
    const first = await hashPassword(passphrase);
    const second = await hashPassword(passphrase);

    expect(first).not.toBe(second);
    expect(first).not.toContain(passphrase);
    await expect(verifyPassword(passphrase, first)).resolves.toBe(true);
    await expect(
      verifyPassword("different test passphrase", first),
    ).resolves.toBe(false);
  });

  it("rejects unsupported scrypt parameters before deriving keys", async () => {
    const passphrase = "test passphrase only";
    const hash = await hashPassword(passphrase);

    await expect(
      verifyPassword(passphrase, mutateHash(hash, 2, "999999999")),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 2, "016384")),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 2, "16384.0")),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 3, "9")),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 4, "2")),
    ).resolves.toBe(false);
  });

  it("rejects malformed scrypt encodings and wrong salt/key lengths without throwing", async () => {
    const passphrase = "test passphrase only";
    const hash = await hashPassword(passphrase);
    const shortSalt = Buffer.alloc(15).toString("base64url");
    const longSalt = Buffer.alloc(17).toString("base64url");
    const oversizedSalt = "A".repeat(23);
    const shortKey = Buffer.alloc(63).toString("base64url");
    const longKey = Buffer.alloc(65).toString("base64url");
    const oversizedKey = "A".repeat(87);

    await expect(
      verifyPassword(passphrase, mutateHash(hash, 5, shortSalt)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 5, longSalt)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 5, oversizedSalt)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 6, shortKey)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 6, longKey)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 6, oversizedKey)),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 5, "not+base64url/")),
    ).resolves.toBe(false);
    await expect(
      verifyPassword(passphrase, mutateHash(hash, 6, "bad=padding")),
    ).resolves.toBe(false);
  });

  it("creates versioned signed tokens and keyed digests before repository storage", () => {
    const token = createSessionToken(testSessionSecret);
    const tokenHash = hashSessionToken(token, testSessionSecret);

    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]+$/);
    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash).not.toBe(token);
  });

  it("rejects malformed and tampered session tokens before repository lookup", async () => {
    const dependencies = dependenciesWithSessionLookupCounter();
    const validToken = createSessionToken(testSessionSecret);
    const tamperedToken = validToken.replace(
      /\.[^.]+$/,
      (signature) =>
        `.${signature[1] === "A" ? "B" : "A"}${signature.slice(2)}`,
    );

    await expect(
      restoreSession("not-a-session-token", dependencies),
    ).resolves.toBe(null);
    await expect(restoreSession(tamperedToken, dependencies)).resolves.toBe(
      null,
    );

    expect(dependencies.lookupCount()).toBe(0);
  });

  it("maps conditional idle renewal failure to a missing session", async () => {
    const token = createSessionToken(testSessionSecret);
    const dependencies = dependenciesWithActiveSession(token, {
      updateIdleError: conditionalFailure(),
    });

    await expect(restoreSession(token, dependencies)).resolves.toBeNull();
  });

  it("fails closed when the canonical principal record is stale for the session userId", async () => {
    const token = createSessionToken(testSessionSecret);
    const dependencies = dependenciesWithActiveSession(token, {
      principal: principal({ userId: "different-user" }),
    });

    await expect(restoreSession(token, dependencies)).resolves.toBeNull();
  });

  it("preserves non-conditional idle renewal failures", async () => {
    const token = createSessionToken(testSessionSecret);
    const dependencies = dependenciesWithActiveSession(token, {
      updateIdleError: new Error("storage unavailable"),
    });

    await expect(restoreSession(token, dependencies)).rejects.toThrow(
      /storage unavailable/,
    );
  });

  it("treats conditional revoke failure as an idempotent logout race", async () => {
    const token = createSessionToken(testSessionSecret);
    const dependencies = dependenciesWithActiveSession(token, {
      revokeError: conditionalFailure(),
    });

    await expect(revokeSession(token, dependencies)).resolves.toBeUndefined();
  });

  it("preserves non-conditional revoke failures", async () => {
    const token = createSessionToken(testSessionSecret);
    const dependencies = dependenciesWithActiveSession(token, {
      revokeError: new Error("storage unavailable"),
    });

    await expect(revokeSession(token, dependencies)).rejects.toThrow(
      /storage unavailable/,
    );
  });
});

describe("login rate limit", () => {
  const sourceA = "a".repeat(64);
  const sourceB = "b".repeat(64);
  const sourceC = "c".repeat(64);

  it("locks canonical usernames at the failure boundary and clears failures on success", async () => {
    const dependencies = await dependenciesWithLoginFailures();

    await expect(
      authenticate(
        { username: " Unit.Operator ", password: "wrong" },
        dependencies,
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });
    await expect(
      authenticate(
        { username: "unit.operator", password: "wrong" },
        dependencies,
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });

    await expect(
      authenticate(
        { username: "UNIT.OPERATOR", password: fixturePassphrase() },
        dependencies,
      ),
    ).resolves.toEqual({ status: "locked" });
    expect(dependencies.failureCount("unit.operator")).toBe(2);

    dependencies.advance(60 * 15 * 1000 + 1);
    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
      ),
    ).resolves.toMatchObject({ status: "authenticated" });
    expect(dependencies.failureCount("unit.operator")).toBe(0);
  });

  it("performs dummy scrypt and records generic failures for unknown usernames", async () => {
    const dependencies = await dependenciesWithLoginFailures();

    await expect(
      authenticate(
        { username: "missing.user", password: "wrong" },
        dependencies,
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });

    expect(dependencies.failureCount("missing.user")).toBe(1);
  });

  it("bounds failures by account and trusted source without global victim lock", async () => {
    const dependencies = await dependenciesWithLoginFailures();

    await expect(
      authenticate(
        { username: "unit.operator", password: "wrong" },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });
    await expect(
      authenticate(
        { username: "unit.operator", password: "wrong" },
        dependencies,
        { loginSourceId: sourceB },
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });

    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceC },
      ),
    ).resolves.toMatchObject({ status: "authenticated" });
    expect(dependencies.failureCount("unit.operator")).toBe(0);
    expect(dependencies.failureCount("unit.operator", sourceA)).toBe(1);
    expect(dependencies.failureCount("unit.operator", sourceB)).toBe(1);
  });

  it("fails closed for malformed trusted source ids", async () => {
    const dependencies = await dependenciesWithLoginFailures();

    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: "raw-client-header" },
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });
    expect(dependencies.failureCount("unit.operator")).toBe(0);
  });

  it("locks and clears only the failing account/source bucket", async () => {
    const dependencies = await dependenciesWithLoginFailures();

    await expect(
      authenticate(
        { username: "unit.operator", password: "wrong" },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });
    await expect(
      authenticate(
        { username: "unit.operator", password: "wrong" },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "invalid_credentials" });
    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "locked" });

    dependencies.advance(60 * 15 * 1000 + 1);
    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toMatchObject({ status: "authenticated" });
    expect(dependencies.failureCount("unit.operator", sourceA)).toBe(0);
  });

  it("honors in-horizon username-only legacy locks for sourced logins", async () => {
    const dependencies = await dependenciesWithLoginFailures();
    dependencies.seedFailure("unit.operator", {
      failureCount: 2,
      firstFailedAt: new Date("2026-08-26T23:59:00.000Z"),
      lockedUntil: new Date("2026-08-27T00:14:59.000Z"),
    });

    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "locked" });
    expect(dependencies.failureCount("unit.operator", sourceA)).toBe(0);
  });

  it("ignores corrupt far-future username-only legacy locks without bypassing source bucket locks", async () => {
    const dependencies = await dependenciesWithLoginFailures();
    dependencies.seedFailure("unit.operator", {
      failureCount: 2,
      firstFailedAt: new Date("2026-08-26T23:59:00.000Z"),
      lockedUntil: new Date("2099-01-01T00:00:00.000Z"),
    });
    dependencies.seedFailure(
      "unit.operator",
      {
        failureCount: 2,
        firstFailedAt: new Date("2026-08-26T23:59:00.000Z"),
        lockedUntil: new Date("2026-08-27T01:00:00.000Z"),
      },
      sourceA,
    );

    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceB },
      ),
    ).resolves.toMatchObject({ status: "authenticated" });

    await expect(
      authenticate(
        { username: "unit.operator", password: fixturePassphrase() },
        dependencies,
        { loginSourceId: sourceA },
      ),
    ).resolves.toEqual({ status: "locked" });
  });
});

describe("canonical policy decision", () => {
  it("permits explicit action and scope matches", () => {
    expect(decidePolicy(principal(), request(), rolePolicy())).toEqual({
      allowed: true,
    });
  });

  it("fails closed for unknown roles, missing action permission, and report/admin scopes", () => {
    expect(
      decidePolicy(
        { ...principal(), roleId: "unknown_role" },
        request(),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "unknown_role" });

    expect(
      decidePolicy(
        { ...principal(), permissions: [] },
        request({ action: "dashboard.read" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({ permissions: ["dashboard.read", "report.read"] }),
        request({ reportId: "board-report" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "report_denied" });

    expect(
      decidePolicy(
        principal({ permissions: ["dashboard.read", "admin.write"] }),
        request({ admin: true }),
        rolePolicy(),
      ),
    ).toEqual({
      allowed: false,
      reason: "admin_denied",
    });
  });

  it("requires one authorized org-cluster-unit tuple matching the full request path", () => {
    const scopedPrincipal = principal({
      scope: {
        ...principal().scope,
        authorizedUnits: [
          { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
          { orgId: "aster-india", clusterId: "north", unitId: "delhi" },
        ],
      },
    });

    expect(
      decidePolicy(
        scopedPrincipal,
        request({ orgId: "aster-india", clusterId: "north", unitId: "kochi" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_unit_scope" });
  });

  it("requires dashboard plus feature permissions even when feature scope is present", () => {
    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read"],
          scope: { ...principal().scope, patientDetail: true },
        }),
        request({ patientDetail: true }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({ permissions: ["patient_detail.read"] }),
        request({ patientDetail: true }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read"],
          scope: { ...principal().scope, reportIds: ["board-report"] },
        }),
        request({ reportId: "board-report" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read"],
          scope: { ...principal().scope, exportIds: ["m2-export"] },
        }),
        request({ exportId: "m2-export" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read"],
          scope: { ...principal().scope, admin: true },
        }),
        request({ admin: true }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });
  });

  it("keeps report export and action-email permissions distinct from dashboard access", () => {
    expect(
      decidePolicy(
        principal({ permissions: ["dashboard.read"] }),
        request({
          action: "export.run",
          reportId: "report-1",
          exportId: "report-1",
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read", "export.run"],
          scope: {
            ...principal().scope,
            reportIds: ["report-1"],
            exportIds: ["report-1"],
          },
        }),
        request({
          action: "export.run",
          reportId: "report-1",
          exportId: "report-1",
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read", "report.read", "export.run"],
          scope: {
            ...principal().scope,
            reportIds: ["report-1"],
            exportIds: ["report-1"],
          },
        }),
        request({
          action: "export.run",
          reportId: "report-1",
          exportId: "report-1",
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: true });

    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read", "action.send"],
          scope: { ...principal().scope, actionIds: ["email-owner"] },
        }),
        request({ action: "action.send", actionId: "email-owner" }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: true });
  });

  it("requires explicit PHI export permission and separate scope capability", () => {
    expect(
      decidePolicy(
        principal({
          permissions: ["dashboard.read", "report.read", "export.run"],
          scope: {
            ...principal().scope,
            reportIds: ["patient-detail-export"],
            exportIds: ["patient-detail-export"],
            phiExport: false,
          },
        }),
        request({
          action: "export.run",
          reportId: "patient-detail-export",
          exportId: "patient-detail-export",
          phiExport: true,
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "missing_permission" });

    expect(
      decidePolicy(
        principal({
          permissions: [
            "dashboard.read",
            "report.read",
            "export.run",
            "phi_export.run",
          ],
          scope: {
            ...principal().scope,
            reportIds: ["patient-detail-export"],
            exportIds: ["patient-detail-export"],
            phiExport: false,
          },
        }),
        request({
          action: "export.run",
          reportId: "patient-detail-export",
          exportId: "patient-detail-export",
          phiExport: true,
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: false, reason: "phi_export_denied" });

    expect(
      decidePolicy(
        principal({
          permissions: [
            "dashboard.read",
            "report.read",
            "export.run",
            "phi_export.run",
          ],
          scope: {
            ...principal().scope,
            reportIds: ["patient-detail-export"],
            exportIds: ["patient-detail-export"],
            phiExport: true,
          },
        }),
        request({
          action: "export.run",
          reportId: "patient-detail-export",
          exportId: "patient-detail-export",
          phiExport: true,
        }),
        rolePolicy(),
      ),
    ).toEqual({ allowed: true });
  });
});

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    userId: "user-unit",
    displayName: "Test Operator",
    roleId: "unit_operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "kochi" },
      ],
      patientDetail: false,
      phiExport: false,
      reportIds: ["m2-command"],
      exportIds: [],
      actionIds: [],
      admin: false,
    },
    ...overrides,
  };
}

function request(overrides: Partial<PolicyRequest> = {}): PolicyRequest {
  return {
    action: "dashboard.read",
    orgId: "aster-india",
    clusterId: "south",
    unitId: "kochi",
    patientDetail: false,
    reportId: null,
    exportId: null,
    actionId: null,
    phiExport: false,
    admin: false,
    ...overrides,
  };
}

function rolePolicy() {
  return { roleIds: ["unit_operator"] };
}

function mutateHash(hash: string, index: number, value: string): string {
  const parts = hash.split(":");
  parts[index] = value;
  return parts.join(":");
}

function dependenciesWithSessionLookupCounter(): AuthDependencies & {
  lookupCount(): number;
} {
  let lookups = 0;

  return {
    users: {
      async findByUsername() {
        return null;
      },
      async findPrincipalByUserId() {
        return null;
      },
      async findLoginFailures() {
        return null;
      },
      async recordLoginFailure() {},
      async clearLoginFailures() {},
    },
    sessions: {
      async create() {},
      async findByTokenHash(): Promise<SessionRecord | null> {
        lookups += 1;
        return null;
      },
      async updateIdleExpiry() {},
      async revoke() {},
    },
    clock: {
      now() {
        return new Date("2026-08-27T00:00:00.000Z");
      },
    },
    cookie: {
      name: "aster_sid",
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      maxAgeSeconds: 60 * 60 * 8,
      path: "/",
    },
    session: {
      absoluteTtlSeconds: 60 * 60 * 8,
      idleTtlSeconds: 60 * 30,
    },
    rolePolicy: rolePolicy(),
    loginRateLimit: {
      maxFailures: 5,
      windowSeconds: 60 * 5,
      lockoutSeconds: 60 * 15,
      persistence: "repository_required_for_production",
    },
    sessionSecret: testSessionSecret,
    lookupCount() {
      return lookups;
    },
  };
}

function dependenciesWithActiveSession(
  token: string,
  options: {
    updateIdleError?: Error;
    revokeError?: Error;
    principal?: Principal | null;
  } = {},
): AuthDependencies {
  const session: SessionRecord = {
    sessionId: "session-1",
    userId: "user-unit",
    tokenHash: hashSessionToken(token, testSessionSecret),
    createdAt: "2026-08-27T00:00:00.000Z",
    expiresAt: "2026-08-27T08:00:00.000Z",
    idleExpiresAt: "2026-08-27T00:30:00.000Z",
    revokedAt: null,
  };

  return {
    users: {
      async findByUsername() {
        return null;
      },
      async findPrincipalByUserId() {
        return options.principal === undefined
          ? principal()
          : options.principal;
      },
      async findLoginFailures() {
        return null;
      },
      async recordLoginFailure() {},
      async clearLoginFailures() {},
    },
    sessions: {
      async create() {},
      async findByTokenHash(tokenHash) {
        return tokenHash === session.tokenHash ? session : null;
      },
      async updateIdleExpiry() {
        if (options.updateIdleError) {
          throw options.updateIdleError;
        }
      },
      async revoke() {
        if (options.revokeError) {
          throw options.revokeError;
        }
      },
    },
    clock: {
      now() {
        return new Date("2026-08-27T00:00:00.000Z");
      },
    },
    cookie: {
      name: "aster_sid",
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      maxAgeSeconds: 60 * 60 * 8,
      path: "/",
    },
    session: {
      absoluteTtlSeconds: 60 * 60 * 8,
      idleTtlSeconds: 60 * 30,
    },
    rolePolicy: rolePolicy(),
    loginRateLimit: {
      maxFailures: 5,
      windowSeconds: 60 * 5,
      lockoutSeconds: 60 * 15,
      persistence: "repository_required_for_production",
    },
    sessionSecret: testSessionSecret,
  };
}

async function dependenciesWithLoginFailures(): Promise<
  AuthDependencies & {
    advance(milliseconds: number): void;
    failureCount(username: string, loginSourceId?: string): number;
    seedFailure(
      username: string,
      failure: {
        failureCount: number;
        firstFailedAt: Date;
        lockedUntil: Date | null;
      },
      loginSourceId?: string,
    ): void;
  }
> {
  const passwordHash = await hashPassword(fixturePassphrase());
  const failures = new Map<
    string,
    { failureCount: number; firstFailedAt: Date; lockedUntil: Date | null }
  >();
  let now = new Date("2026-08-27T00:00:00.000Z");

  return {
    users: {
      async findByUsername(username) {
        if (username !== "unit.operator") {
          return null;
        }

        return {
          username,
          passwordHash,
          principal: principal(),
        };
      },
      async findPrincipalByUserId() {
        return principal();
      },
      async findLoginFailures(username, loginSourceId) {
        const failure = failures.get(failureKey(username, loginSourceId));
        return !failure
          ? null
          : {
              username,
              ...failure,
            };
      },
      async recordLoginFailure(username, failedAt, policy, loginSourceId) {
        const key = failureKey(username, loginSourceId);
        const existing = failures.get(key);
        if (
          !existing ||
          failedAt.getTime() - existing.firstFailedAt.getTime() >
            policy.windowSeconds * 1000
        ) {
          failures.set(key, {
            failureCount: 1,
            firstFailedAt: failedAt,
            lockedUntil: null,
          });
          return;
        }

        const failureCount = existing.failureCount + 1;
        failures.set(key, {
          failureCount,
          firstFailedAt: existing.firstFailedAt,
          lockedUntil:
            failureCount >= policy.maxFailures
              ? new Date(failedAt.getTime() + policy.lockoutSeconds * 1000)
              : null,
        });
      },
      async clearLoginFailures(username, loginSourceId) {
        failures.delete(failureKey(username, loginSourceId));
      },
    },
    sessions: {
      async create() {},
      async findByTokenHash() {
        return null;
      },
      async updateIdleExpiry() {},
      async revoke() {},
    },
    clock: {
      now() {
        return now;
      },
    },
    cookie: {
      name: "aster_sid",
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      maxAgeSeconds: 60 * 60 * 8,
      path: "/",
    },
    session: {
      absoluteTtlSeconds: 60 * 60 * 8,
      idleTtlSeconds: 60 * 30,
    },
    rolePolicy: rolePolicy(),
    loginRateLimit: {
      maxFailures: 2,
      windowSeconds: 60 * 5,
      lockoutSeconds: 60 * 15,
      persistence: "repository_required_for_production",
    },
    sessionSecret: testSessionSecret,
    advance(milliseconds: number) {
      now = new Date(now.getTime() + milliseconds);
    },
    failureCount(username: string, loginSourceId?: string): number {
      return (
        failures.get(failureKey(username, loginSourceId))?.failureCount ?? 0
      );
    },
    seedFailure(
      username: string,
      failure: {
        failureCount: number;
        firstFailedAt: Date;
        lockedUntil: Date | null;
      },
      loginSourceId?: string,
    ) {
      failures.set(failureKey(username, loginSourceId), failure);
    },
  };
}

function failureKey(username: string, loginSourceId?: string): string {
  return loginSourceId ? `${username}\u0000${loginSourceId}` : username;
}

function fixturePassphrase(): string {
  return ["test", "passphrase", "only"].join(" ");
}

function conditionalFailure(): Error {
  return Object.assign(new Error("conditional"), {
    name: "ConditionalCheckFailedException",
  });
}
