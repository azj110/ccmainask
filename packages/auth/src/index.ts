import {
  AuthCookieConfigSchema,
  type AuthCookieConfig,
  type AuthPermission,
  type LoginRateLimitPolicy,
  LoginRateLimitPolicySchema,
  LoginRequestSchema,
  type Principal,
  PrincipalSchema,
  RolePolicySchema,
  type RolePolicy,
  type SessionRecord,
  SessionRecordSchema,
} from "@aster/contracts";
import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHmac,
  type BinaryLike,
  type ScryptOptions,
} from "node:crypto";

function deriveKey(
  passphrase: string,
  salt: BinaryLike,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(passphrase, salt, keylen, options, (error, key) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(key);
    });
  });
}
const passwordHashPrefix = "scrypt:v1";
const scryptCost = 16_384;
const scryptBlockSize = 8;
const scryptParallelization = 1;
const derivedKeyBytes = 64;
const sessionTokenVersion = "v1";
const loginSourceIdPattern = /^[a-f0-9]{64}$/;
const dummyHash =
  "scrypt:v1:16384:8:1:u1RTNAQcy1MvjAWgAZ70Lw:9f2JgmTFOG9__Xz-0uIas0YoVR9WwFnv-bJRas_iYRApURa5HW2rzEOXUL_qUC4lNEqwROCYWNmGjhbUnqH6cQ";

export type UserCredential = {
  username: string;
  passwordHash: string;
  principal: Principal;
};

export type LoginFailureRecord = {
  username: string;
  failureCount: number;
  firstFailedAt: Date;
  lockedUntil: Date | null;
};

export type UserRepository = {
  findByUsername(username: string): Promise<UserCredential | null>;
  findPrincipalByUserId(userId: string): Promise<Principal | null>;
  findLoginFailures(
    username: string,
    loginSourceId?: string,
  ): Promise<LoginFailureRecord | null>;
  recordLoginFailure(
    username: string,
    failedAt: Date,
    policy: LoginRateLimitPolicy,
    loginSourceId?: string,
  ): Promise<void>;
  clearLoginFailures(username: string, loginSourceId?: string): Promise<void>;
};

export type SessionRepository = {
  create(record: SessionRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  updateIdleExpiry(sessionId: string, idleExpiresAt: Date): Promise<void>;
  revoke(sessionId: string, revokedAt: Date): Promise<void>;
};

export type Clock = {
  now(): Date;
};

export type SessionPolicy = {
  absoluteTtlSeconds: number;
  idleTtlSeconds: number;
};

export type AuthDependencies = {
  users: UserRepository;
  sessions: SessionRepository;
  clock: Clock;
  cookie: AuthCookieConfig;
  session: SessionPolicy;
  rolePolicy: RolePolicy;
  loginRateLimit: LoginRateLimitPolicy;
  sessionSecret: string;
};

export type LoginSuccess = {
  status: "authenticated";
  principal: Principal;
  session: SessionRecord;
  sessionToken: string;
};

export type LoginFailure = {
  status: "invalid_credentials" | "locked";
};

export type LoginContext = {
  loginSourceId?: string;
};

export type AuthenticatedSession = {
  principal: Principal;
  session: SessionRecord;
};

export type PolicyRequest = {
  action: AuthPermission;
  orgId: string;
  clusterId: string;
  unitId: string;
  patientDetail: boolean;
  phiExport: boolean;
  reportId: string | null;
  exportId: string | null;
  actionId: string | null;
  admin: boolean;
};

export type PolicyDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | "missing_permission"
        | "unknown_role"
        | "missing_org_scope"
        | "missing_cluster_scope"
        | "missing_unit_scope"
        | "patient_detail_denied"
        | "phi_export_denied"
        | "report_denied"
        | "export_denied"
        | "action_denied"
        | "admin_denied";
    };

export function createDefaultAuthDependencies(
  input: Omit<
    AuthDependencies,
    "clock" | "cookie" | "rolePolicy" | "loginRateLimit"
  > & {
    env: "development" | "test" | "production";
    roleIds: string[];
  },
): AuthDependencies {
  return {
    ...input,
    clock: systemClock,
    cookie: createCookieConfig(input.env),
    rolePolicy: createRolePolicy(input.roleIds),
    loginRateLimit: createLoginRateLimitPolicy(),
  };
}

export async function hashPassword(passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, derivedKeyBytes, {
    N: scryptCost,
    r: scryptBlockSize,
    p: scryptParallelization,
  });

  return [
    passwordHashPrefix,
    scryptCost.toString(),
    scryptBlockSize.toString(),
    scryptParallelization.toString(),
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join(":");
}

export async function verifyPassword(
  passphrase: string,
  storedHash: string,
): Promise<boolean> {
  const parsedStoredHash = parsePasswordHash(storedHash);
  const parsed = parsedStoredHash ?? parsePasswordHash(dummyHash);
  if (!parsed) {
    return false;
  }

  const candidate = await deriveKey(
    passphrase,
    parsed.salt,
    parsed.key.length,
    {
      N: parsed.cost,
      r: parsed.blockSize,
      p: parsed.parallelization,
    },
  );

  const equal =
    candidate.length === parsed.key.length &&
    timingSafeEqual(candidate, parsed.key);
  return parsedStoredHash !== null && equal;
}

export async function authenticate(
  loginInput: unknown,
  dependencies: AuthDependencies,
  context: LoginContext = {},
): Promise<LoginSuccess | LoginFailure> {
  const parsed = LoginRequestSchema.safeParse(loginInput);
  if (!parsed.success) {
    return { status: "invalid_credentials" };
  }

  const username = canonicalizeUsername(parsed.data.username);
  const loginSourceId = parseLoginSourceId(context.loginSourceId);
  if (context.loginSourceId !== undefined && !loginSourceId) {
    return { status: "invalid_credentials" };
  }
  const now = dependencies.clock.now();
  const legacyFailures = loginSourceId
    ? await dependencies.users.findLoginFailures(username)
    : null;
  if (
    legacyFailures?.lockedUntil &&
    isActiveLegacyLock(
      legacyFailures.lockedUntil,
      now,
      dependencies.loginRateLimit,
    )
  ) {
    return { status: "locked" };
  }

  const failures = await dependencies.users.findLoginFailures(
    username,
    loginSourceId,
  );
  if (failures?.lockedUntil && failures.lockedUntil.getTime() > now.getTime()) {
    return { status: "locked" };
  }

  const user = await dependencies.users.findByUsername(username);
  const passwordHash = user?.passwordHash ?? dummyHash;
  const passwordMatches = await verifyPassword(
    parsed.data.password,
    passwordHash,
  );

  if (!user || !passwordMatches) {
    await dependencies.users.recordLoginFailure(
      username,
      now,
      dependencies.loginRateLimit,
      loginSourceId,
    );
    return { status: "invalid_credentials" };
  }

  await dependencies.users.clearLoginFailures(username, loginSourceId);

  const sessionToken = createSessionToken(dependencies.sessionSecret);
  const session = SessionRecordSchema.parse({
    sessionId: randomBytes(16).toString("base64url"),
    userId: user.principal.userId,
    tokenHash: hashSessionToken(sessionToken, dependencies.sessionSecret),
    createdAt: now.toISOString(),
    expiresAt: addSeconds(
      now,
      dependencies.session.absoluteTtlSeconds,
    ).toISOString(),
    idleExpiresAt: addSeconds(
      now,
      dependencies.session.idleTtlSeconds,
    ).toISOString(),
    revokedAt: null,
  });

  await dependencies.sessions.create(session);

  return {
    status: "authenticated",
    principal: PrincipalSchema.parse(user.principal),
    session,
    sessionToken,
  };
}

export async function restoreSession(
  sessionToken: string | null,
  dependencies: AuthDependencies,
): Promise<AuthenticatedSession | null> {
  if (!sessionToken) {
    return null;
  }

  if (!verifySessionToken(sessionToken, dependencies.sessionSecret)) {
    return null;
  }

  const tokenHash = hashSessionToken(sessionToken, dependencies.sessionSecret);
  const session = await dependencies.sessions.findByTokenHash(tokenHash);
  if (!session) {
    return null;
  }

  const now = dependencies.clock.now();
  if (
    session.revokedAt ||
    new Date(session.expiresAt).getTime() <= now.getTime() ||
    new Date(session.idleExpiresAt).getTime() <= now.getTime()
  ) {
    return null;
  }

  const principal = await dependencies.users.findPrincipalByUserId(
    session.userId,
  );
  if (!principal || principal.userId !== session.userId) {
    return null;
  }

  const nextIdleExpiry = addSeconds(now, dependencies.session.idleTtlSeconds);
  const boundedIdleExpiry = new Date(
    Math.min(nextIdleExpiry.getTime(), new Date(session.expiresAt).getTime()),
  );
  try {
    await dependencies.sessions.updateIdleExpiry(
      session.sessionId,
      boundedIdleExpiry,
    );
  } catch (error) {
    if (isConditionalFailure(error)) {
      return null;
    }
    throw error;
  }

  return {
    principal: PrincipalSchema.parse(principal),
    session: {
      ...session,
      idleExpiresAt: boundedIdleExpiry.toISOString(),
    },
  };
}

export async function revokeSession(
  sessionToken: string | null,
  dependencies: AuthDependencies,
): Promise<void> {
  if (!sessionToken) {
    return;
  }

  if (!verifySessionToken(sessionToken, dependencies.sessionSecret)) {
    return;
  }

  const session = await dependencies.sessions.findByTokenHash(
    hashSessionToken(sessionToken, dependencies.sessionSecret),
  );
  if (!session || session.revokedAt) {
    return;
  }

  try {
    await dependencies.sessions.revoke(
      session.sessionId,
      dependencies.clock.now(),
    );
  } catch (error) {
    if (isConditionalFailure(error)) {
      return;
    }
    throw error;
  }
}

export function decidePolicy(
  principal: Principal,
  request: PolicyRequest,
  rolePolicy: RolePolicy,
): PolicyDecision {
  if (!rolePolicy.roleIds.includes(principal.roleId)) {
    return { allowed: false, reason: "unknown_role" };
  }

  const requiredPermissions = new Set<AuthPermission>([
    "dashboard.read",
    request.action,
  ]);
  if (request.patientDetail) {
    requiredPermissions.add("patient_detail.read");
  }
  if (request.phiExport) {
    requiredPermissions.add("phi_export.run");
  }
  if (request.reportId) {
    requiredPermissions.add("report.read");
  }
  if (request.exportId) {
    requiredPermissions.add("export.run");
  }
  if (request.actionId) {
    requiredPermissions.add("action.send");
  }
  if (request.admin) {
    requiredPermissions.add("admin.write");
  }

  for (const permission of requiredPermissions) {
    if (!principal.permissions.includes(permission)) {
      return { allowed: false, reason: "missing_permission" };
    }
  }

  if (
    !principal.scope.authorizedUnits.some(
      (unit) => unit.orgId === request.orgId,
    )
  ) {
    return { allowed: false, reason: "missing_org_scope" };
  }
  if (
    !principal.scope.authorizedUnits.some(
      (unit) =>
        unit.orgId === request.orgId && unit.clusterId === request.clusterId,
    )
  ) {
    return { allowed: false, reason: "missing_cluster_scope" };
  }
  if (
    !principal.scope.authorizedUnits.some(
      (unit) =>
        unit.orgId === request.orgId &&
        unit.clusterId === request.clusterId &&
        unit.unitId === request.unitId,
    )
  ) {
    return { allowed: false, reason: "missing_unit_scope" };
  }

  if (request.patientDetail && !principal.scope.patientDetail) {
    return { allowed: false, reason: "patient_detail_denied" };
  }
  if (request.phiExport && principal.scope.phiExport !== true) {
    return { allowed: false, reason: "phi_export_denied" };
  }
  if (
    request.reportId &&
    !principal.scope.reportIds.includes(request.reportId)
  ) {
    return { allowed: false, reason: "report_denied" };
  }
  if (
    request.exportId &&
    !principal.scope.exportIds.includes(request.exportId)
  ) {
    return { allowed: false, reason: "export_denied" };
  }
  if (
    request.actionId &&
    !(principal.scope.actionIds ?? []).includes(request.actionId)
  ) {
    return { allowed: false, reason: "action_denied" };
  }
  if (request.admin && !principal.scope.admin) {
    return { allowed: false, reason: "admin_denied" };
  }

  return { allowed: true };
}

export function createCookieConfig(
  env: "development" | "test" | "production",
): AuthCookieConfig {
  return AuthCookieConfigSchema.parse({
    name: "aster_sid",
    httpOnly: true,
    secure: env === "production",
    sameSite: env === "production" ? "strict" : "lax",
    maxAgeSeconds: 60 * 60 * 8,
    path: "/",
  });
}

export function createLoginRateLimitPolicy(): LoginRateLimitPolicy {
  return LoginRateLimitPolicySchema.parse({
    maxFailures: 5,
    windowSeconds: 60 * 5,
    lockoutSeconds: 60 * 15,
    persistence: "repository_required_for_production",
  });
}

export function createRolePolicy(roleIds: string[]): RolePolicy {
  return RolePolicySchema.parse({ roleIds });
}

export function hashSessionToken(
  sessionToken: string,
  sessionSecret: string,
): string {
  return createHmac("sha256", sessionSecret).update(sessionToken).digest("hex");
}

export function createSessionToken(sessionSecret: string): string {
  const nonce = randomBytes(32).toString("base64url");
  const payload = `${sessionTokenVersion}.${nonce}`;
  const signature = signSessionTokenPayload(payload, sessionSecret).toString(
    "base64url",
  );
  return `${payload}.${signature}`;
}

const systemClock: Clock = {
  now() {
    return new Date();
  },
};

function parsePasswordHash(storedHash: string): {
  cost: number;
  blockSize: number;
  parallelization: number;
  salt: Buffer;
  key: Buffer;
} | null {
  const parts = storedHash.split(":");
  if (parts.length !== 7 || parts[0] !== "scrypt" || parts[1] !== "v1") {
    return null;
  }

  const cost = Number.parseInt(parts[2] ?? "", 10);
  const blockSize = Number.parseInt(parts[3] ?? "", 10);
  const parallelization = Number.parseInt(parts[4] ?? "", 10);
  if (
    parts[2] !== scryptCost.toString() ||
    parts[3] !== scryptBlockSize.toString() ||
    parts[4] !== scryptParallelization.toString()
  ) {
    return null;
  }

  const salt = decodeCanonicalBase64Url(parts[5] ?? "", 16);
  const key = decodeCanonicalBase64Url(parts[6] ?? "", derivedKeyBytes);
  if (!salt || !key) {
    return null;
  }

  return {
    cost,
    blockSize,
    parallelization,
    salt,
    key,
  };
}

function decodeCanonicalBase64Url(
  value: string,
  byteLength: number,
): Buffer | null {
  if (value.length !== unpaddedBase64UrlLength(byteLength)) {
    return null;
  }

  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }

  const decoded = Buffer.from(value, "base64url");
  if (
    decoded.length !== byteLength ||
    decoded.toString("base64url") !== value
  ) {
    return null;
  }

  return decoded;
}

function unpaddedBase64UrlLength(byteLength: number): number {
  const paddedLength = Math.ceil(byteLength / 3) * 4;
  const paddingLength = (3 - (byteLength % 3)) % 3;
  return paddedLength - paddingLength;
}

function verifySessionToken(
  sessionToken: string,
  sessionSecret: string,
): boolean {
  const parts = sessionToken.split(".");
  if (parts.length !== 3 || parts[0] !== sessionTokenVersion) {
    return false;
  }

  const [version, nonce, signature] = parts;
  if (
    !version ||
    !nonce ||
    !signature ||
    !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
    !/^[A-Za-z0-9_-]+$/.test(signature)
  ) {
    return false;
  }

  const expectedSignature = signSessionTokenPayload(
    `${version}.${nonce}`,
    sessionSecret,
  );
  const candidateSignature = Buffer.from(signature, "base64url");
  return (
    candidateSignature.length === expectedSignature.length &&
    timingSafeEqual(candidateSignature, expectedSignature)
  );
}

function signSessionTokenPayload(
  payload: string,
  sessionSecret: string,
): Buffer {
  return createHmac("sha256", sessionSecret).update(payload).digest();
}

function canonicalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function parseLoginSourceId(
  loginSourceId: string | undefined,
): string | undefined {
  const trimmed = loginSourceId?.trim();
  return trimmed && loginSourceIdPattern.test(trimmed) ? trimmed : undefined;
}

function isActiveLegacyLock(
  lockedUntil: Date,
  now: Date,
  policy: LoginRateLimitPolicy,
): boolean {
  const lockedUntilTime = lockedUntil.getTime();
  if (!Number.isFinite(lockedUntilTime) || lockedUntilTime <= now.getTime()) {
    return false;
  }

  return lockedUntilTime <= addSeconds(now, policy.lockoutSeconds).getTime();
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

function isConditionalFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    String(error.name).includes("Conditional")
  );
}
