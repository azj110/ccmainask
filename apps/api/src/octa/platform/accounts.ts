import { createHash, randomBytes } from "node:crypto";
import { hashPassword } from "@aster/auth";
import type express from "express";
import { z } from "zod";
import type { OctaContext } from "../context.js";
import { deps, escapeHtml, type Item, type Put } from "./store.js";
import {
  listUsers,
  normalizePhone,
  OctaUserSchema,
  strongPassword,
  userIdSchema,
  userSk,
  USERS_PK,
  type OctaUser,
} from "./users.js";

/*
 * Account upkeep: sign-in by user ID, email or phone; an admin's password reset and delete; and
 * the Forgot password link. Passwords and reset tokens never reach the audit log or the logs.
 */

/** Mirrors @aster/runtime's auth item keys (createDynamoAuthUserWriteContract). */
export const credentialKey = (userId: string) => ({
  pk: `USER#USERNAME#${userId}`,
  sk: "CREDENTIAL",
});
export const principalKey = (userId: string) => ({
  pk: `USER#ID#${userId}`,
  sk: "PRINCIPAL",
});

/** Reset tokens: one item per token, keyed by the token's SHA-256 (the token itself is never stored). */
export const RESET_PK = "OCTA#RESET";
export const RESET_TTL_MS = 30 * 60_000;
const RESET_PER_HOUR = 3;
export const FORGOT_MESSAGE =
  "If an account matches and has an email, a reset link has been sent. No email on the account? Ask your administrator.";
export const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

type Found = { userId: string; user: OctaUser };

/**
 * The account a typed sign-in name stands for: an email (any case) when it has "@", else a phone
 * number when it reads as one and one account has it, else the user ID. null when nothing matches
 * or more than one account does.
 */
export async function findAccount(typed: string): Promise<Found | null> {
  const name = typed.trim();
  if (!name) return null;
  const users = await listUsers();
  const one = (matches: typeof users) =>
    matches.length === 1
      ? { userId: matches[0]!.userId, user: matches[0]! }
      : null;
  if (name.includes("@")) {
    const email = name.toLowerCase();
    return one(users.filter((u) => u.email?.toLowerCase() === email));
  }
  const phone = normalizePhone(name);
  if (phone) {
    const byPhone = users.filter((u) => u.phone === phone);
    if (byPhone.length) return one(byPhone);
  }
  const userId = name.toLowerCase();
  return one(users.filter((u) => u.userId === userId));
}

/**
 * Login hook: the user ID to authenticate. When nothing usable matches, the typed name goes on
 * unchanged, so it fails exactly like a wrong password (same status, body and password check).
 * A disabled account found by email or phone also goes on unchanged. Without the OCTA config
 * table (a bare auth deployment) there is nothing to look up: the user ID is the only spelling.
 */
export async function resolveLoginName(typed: string): Promise<string> {
  if (!deps.tables.config) return typed;
  const found = await findAccount(typed);
  return found && !found.user.disabled ? found.userId : typed;
}

/** Session hook: a session older than the account's last password change no longer counts. */
export async function sessionStillValid(
  userId: string,
  sessionCreatedAt: string,
): Promise<boolean> {
  if (!deps.tables.config) return true;
  const item = await deps.db.get(deps.tables.config, USERS_PK, userSk(userId));
  const changed = Date.parse(String(item?.credentialsChangedAt ?? ""));
  return Number.isNaN(changed) || Date.parse(sessionCreatedAt) >= changed;
}

export const octaAccountHooks = { resolveLoginName, sessionStillValid };

const CredentialSchema = z
  .object({
    pk: z.string(),
    sk: z.string(),
    username: z.string().min(1),
    passwordHash: z.string().min(1),
  })
  .passthrough();

/**
 * Rewrites the auth credential's password hash and stamps the OCTA record, which ends every
 * session that started before now (sessionStillValid). Atomic with `with`. false = the account
 * changed or went away meanwhile.
 */
export async function setPassword(
  userId: string,
  password: string,
  withWrites: Put[] = [],
): Promise<boolean> {
  if (password.length < 12 || password.length > 1024)
    throw new Error("password too short");
  const key = credentialKey(userId);
  const credential = CredentialSchema.safeParse(
    await deps.db.get(deps.tables.auth, key.pk, key.sk),
  );
  const record = await deps.db.get(
    deps.tables.config,
    USERS_PK,
    userSk(userId),
  );
  if (!credential.success || !record) return false;
  const version = Number(record.version);
  const now = deps.now().toISOString();
  return deps.db.transact([
    ...withWrites,
    {
      table: deps.tables.auth,
      item: {
        ...(credential.data as Item),
        passwordHash: await hashPassword(password),
      },
      ifExists: true,
    },
    {
      table: deps.tables.config,
      item: {
        ...record,
        credentialsChangedAt: now,
        updatedAt: now,
        version: version + 1,
      },
      ifVersion: version,
    },
  ]);
}

/** Atomic hourly counter; false once this hour's budget is spent. */
const withinLimit = (key: string) => {
  const hour = Math.floor(deps.now().getTime() / 3_600_000);
  return deps.db.bump(
    deps.tables.config,
    `OCTA#RATE#RESET#${key}`,
    String(hour),
    1,
    RESET_PER_HOUR,
    (hour + 2) * 3600,
  );
};

/** The link a reset email carries: the site address with ?reset=<token>. Empty when no site is known. */
export const resetLink = (token: string) => {
  const site = deps.appUrl.trim();
  if (!site) return "";
  const url = new URL(site);
  url.search = "";
  url.hash = "";
  url.searchParams.set("reset", token);
  return url.toString();
};

/** Creates a single-use token for the account and emails the link. */
async function sendResetLink(
  found: Found & { user: OctaUser & { email: string } },
  audit: Put,
  byAdmin: boolean,
): Promise<"sent" | "no_site"> {
  const token = randomBytes(32).toString("base64url");
  const link = resetLink(token);
  if (!link) return "no_site";
  const now = deps.now();
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS);
  const stored = await deps.db.transact([
    audit,
    {
      table: deps.tables.config,
      item: {
        pk: RESET_PK,
        sk: tokenHash(token),
        userId: found.userId,
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        used: false,
        version: 1,
        ttl: Math.floor(expiresAt.getTime() / 1000) + 86_400,
      },
      ifNew: true,
    },
  ]);
  if (!stored) throw new Error("reset token collision");
  const name = escapeHtml(found.user.displayName);
  await deps.sendMail({
    to: [found.user.email],
    subject: "Reset your Command Center password",
    html:
      `<p>Hello ${name},</p>` +
      (byAdmin
        ? `<p>Your administrator sent you a link to set a new password for your CarePro Command Center account (user ID <b>${escapeHtml(found.userId)}</b>).</p>`
        : `<p>Someone asked to reset the password for your CarePro Command Center account (user ID <b>${escapeHtml(found.userId)}</b>).</p>`) +
      `<p><a href="${escapeHtml(link)}">Set a new password</a></p>` +
      `<p>The link works once and expires in 30 minutes. If you didn't ask for this, ignore this email: your password stays the same.</p>`,
  });
  return "sent";
}

const forgotSchema = z
  .object({ identifier: z.string().trim().min(1).max(254) })
  .strict();
const resetSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    password: z.string().min(12).max(1024),
  })
  .strict();
const adminResetSchema = z
  .object({ mode: z.enum(["email", "temporary"]) })
  .strict();

type Who = (
  req: express.Request,
  res: express.Response,
  need?: { mutation?: boolean; admin?: boolean; page?: string },
) => Promise<{ userId: string } | null>;
type AuditWrite = (event: {
  actor: string;
  action: string;
  detail: Record<string, unknown>;
}) => Put;

const logEvent = (event: string, detail: Record<string, unknown> = {}) =>
  console.error(JSON.stringify({ event, ...detail }));

export function mountOctaAccounts(
  app: express.Express,
  ctx: OctaContext,
  tools: {
    who: Who;
    body:
      | express.RequestHandler[]
      | (express.RequestHandler | express.ErrorRequestHandler)[];
    auditWrite: AuditWrite;
  },
): void {
  const { who, auditWrite } = tools;
  const body = tools.body as express.RequestHandler[];
  const bad = (res: express.Response, error = "invalid_request") =>
    void res.status(400).json({ error });
  const adminTarget = async (req: express.Request, res: express.Response) => {
    const w = await who(req, res, {
      mutation: true,
      admin: true,
      page: "settings",
    });
    if (!w) return null;
    const userId = userIdSchema.safeParse(req.params.userId);
    if (!userId.success) return (bad(res), null);
    const item = await deps.db.get(
      deps.tables.config,
      USERS_PK,
      userSk(userId.data),
    );
    const user = OctaUserSchema.safeParse(item?.user);
    if (!item || !user.success)
      return (void res.status(404).json({ error: "not_found" }), null);
    return { actor: w.userId, userId: userId.data, item, user: user.data };
  };

  // Admin: email the user a reset link, or set a temporary password shown once to the admin.
  app.post(
    "/api/octa/users/:userId/password",
    ...body,
    ctx.guarded(async (req, res) => {
      const t = await adminTarget(req, res);
      if (!t) return;
      const input = adminResetSchema.safeParse(req.body);
      if (!input.success) return bad(res);
      if (input.data.mode === "email") {
        if (!t.user.email) return bad(res, "no_email");
        if (t.user.disabled) return bad(res, "user_disabled");
        const outcome = await sendResetLink(
          { userId: t.userId, user: { ...t.user, email: t.user.email } },
          auditWrite({
            actor: t.actor,
            action: "user.password_reset_link",
            detail: { userId: t.userId, to: t.user.email },
          }),
          true,
        );
        if (outcome === "no_site")
          return void res.status(503).json({ error: "no_site_address" });
        return void res.status(202).json({ emailed: t.user.email });
      }
      const temporaryPassword = strongPassword();
      const ok = await setPassword(t.userId, temporaryPassword, [
        auditWrite({
          actor: t.actor,
          action: "user.password_reset",
          detail: { userId: t.userId, mode: "temporary" },
        }),
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.status(200).json({ userId: t.userId, temporaryPassword });
    }),
  );

  // Admin: remove the account entirely (sign-in credential, auth principal, OCTA record).
  app.delete(
    "/api/octa/users/:userId",
    ctx.guarded(async (req, res) => {
      const t = await adminTarget(req, res);
      if (!t) return;
      if (t.userId === t.actor) return bad(res, "cannot_delete_self");
      if (t.user.role === "admin" && !t.user.disabled) {
        const others = (await listUsers()).filter(
          (u) => u.role === "admin" && !u.disabled && u.userId !== t.userId,
        );
        if (!others.length) return bad(res, "last_admin");
      }
      const cKey = credentialKey(t.userId);
      const pKey = principalKey(t.userId);
      const [credential, principal] = await Promise.all([
        deps.db.get(deps.tables.auth, cKey.pk, cKey.sk),
        deps.db.get(deps.tables.auth, pKey.pk, pKey.sk),
      ]);
      const { pk: _pk, sk: _sk, ...record } = t.item;
      void _pk;
      void _sk;
      const ok = await deps.db.transact([
        auditWrite({
          actor: t.actor,
          action: "user.delete",
          detail: { userId: t.userId, before: record },
        }),
        ...(credential
          ? [
              {
                table: deps.tables.auth,
                item: cKey,
                remove: true,
                ifExists: true,
              },
            ]
          : []),
        ...(principal
          ? [
              {
                table: deps.tables.auth,
                item: pKey,
                remove: true,
                ifExists: true,
              },
            ]
          : []),
        {
          table: deps.tables.config,
          item: { pk: USERS_PK, sk: userSk(t.userId) },
          remove: true,
          ifVersion: Number(t.item.version),
        },
      ]);
      if (!ok) return void res.status(409).json({ error: "version_conflict" });
      res.status(200).json({ userId: t.userId, deleted: true });
    }),
  );

  // Signed out: always the same answer, whether or not an account matched.
  app.post(
    "/api/octa/account/forgot",
    ...body,
    ctx.guarded(async (req, res) => {
      if (!ctx.protectedMutation(req))
        return void res.status(403).json({ error: "forbidden" });
      const input = forgotSchema.safeParse(req.body);
      if (!input.success) return bad(res);
      const answer = () =>
        void res.status(202).json({ message: FORGOT_MESSAGE });
      const typed = input.data.identifier.toLowerCase();
      if (!(await withinLimit(`ID#${tokenHash(typed)}`))) return answer();
      const found = await findAccount(typed);
      if (!found || found.user.disabled || !found.user.email) return answer();
      if (!(await withinLimit(`USER#${found.userId}`))) return answer();
      try {
        const outcome = await sendResetLink(
          {
            userId: found.userId,
            user: { ...found.user, email: found.user.email },
          },
          auditWrite({
            actor: found.userId,
            action: "user.password_reset_requested",
            detail: { userId: found.userId, to: found.user.email },
          }),
          false,
        );
        if (outcome === "no_site") logEvent("octa_reset_no_site_address");
      } catch (error) {
        // Name only: never the token, the link or the address.
        logEvent("octa_reset_mail_failed", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
      answer();
    }),
  );

  // Signed out: set a new password with a valid, unused, unexpired link.
  app.post(
    "/api/octa/account/reset",
    ...body,
    ctx.guarded(async (req, res) => {
      if (!ctx.protectedMutation(req))
        return void res.status(403).json({ error: "forbidden" });
      const input = resetSchema.safeParse(req.body);
      if (!input.success) return bad(res);
      const invalid = () =>
        void res.status(400).json({ error: "reset_link_invalid" });
      const token = await deps.db.get(
        deps.tables.config,
        RESET_PK,
        tokenHash(input.data.token),
      );
      const now = deps.now();
      if (
        !token ||
        token.used !== false ||
        Number(token.version) !== 1 ||
        typeof token.userId !== "string" ||
        !(Date.parse(String(token.expiresAt)) > now.getTime())
      )
        return invalid();
      const userId = token.userId;
      const record = await deps.db.get(
        deps.tables.config,
        USERS_PK,
        userSk(userId),
      );
      const user = OctaUserSchema.safeParse(record?.user);
      const issued = Date.parse(String(token.createdAt));
      if (
        !record ||
        !user.success ||
        user.data.disabled ||
        // A link from before the account was (re)created or its password last changed is spent.
        Date.parse(String(record.createdAt)) > issued ||
        Date.parse(String(record.credentialsChangedAt ?? "")) > issued
      )
        return invalid();
      const ok = await setPassword(userId, input.data.password, [
        {
          table: deps.tables.config,
          item: {
            ...token,
            used: true,
            usedAt: now.toISOString(),
            version: 2,
          },
          ifVersion: 1,
        },
        auditWrite({
          actor: userId,
          action: "user.password_reset",
          detail: { userId, mode: "link" },
        }),
      ]);
      if (!ok) return invalid();
      res.status(204).send();
    }),
  );
}
