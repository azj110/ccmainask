import { randomBytes } from "node:crypto";
import { hashPassword } from "@aster/auth";
import {
  assertNonclinicalPrincipal,
  createDynamoAuthUserWriteContract,
  NONCLINICAL_SCOPE,
} from "@aster/runtime";
import { z } from "zod";
import {
  CLUSTERS,
  UNITS,
  canonicalCluster,
  withLinkedUnits,
} from "../units.js";
import { deps, type Item, type Put } from "./store.js";

export const ROLES = [
  "admin",
  "cxo",
  "cluster-head",
  "unit-head",
  "ops-head",
  "opd-manager",
  "slm-head",
  "finance",
  "slm",
  "coordinator",
  "unit-user",
  "doctor",
  // Action MCP (am-scope, 7 Dec 2026). Added at the end so every stored role keeps its meaning.
  "review-owner",
  "marketing",
  "medical-director",
  "clinical-lead",
] as const;
export type Role = (typeof ROLES)[number];

const unitKey = z.enum(UNITS.map((u) => u.key) as [string, ...string[]]);
// A key saved before the two clusters (2026-12-05) reads as its new cluster (units.ts canonicalCluster).
const clusterKey = z.preprocess(
  canonicalCluster,
  z.enum(CLUSTERS.map((c) => c.key) as [string, ...string[]]),
);
/** Settings value for a unit an admin placed outside every cluster (spec D.11). */
export const NO_CLUSTER = "none";
export const userIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);

/**
 * An Indian mobile number as 10 digits, or null. Accepts +91, 91 or 0 in front and spaces or dashes
 * between digits; anything else is not a phone number.
 */
export const normalizePhone = (value: string): string | null =>
  /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(value.replace(/[\s-]/g, ""))?.[1] ?? null;
const phoneSchema = z.preprocess(
  (v) => (typeof v === "string" ? (normalizePhone(v) ?? v) : v),
  z.string().regex(/^[6-9]\d{9}$/),
);

/** OCTA access record (config table). Auth-layer principal stays nonclinical-viewer/admin. */
export const OctaUserSchema = z
  .object({
    role: z.enum(ROLES),
    displayName: z.string().trim().min(1).max(128),
    email: z.string().email().max(254).optional(),
    /** Sign-in alternative to the user ID; stored as 10 digits. No SMS: resets go to email only. */
    phone: phoneSchema.optional(),
    unitKeys: z.array(unitKey).max(UNITS.length).optional(),
    clusterKey: clusterKey.optional(),
    doctorName: z.string().trim().min(1).max(128).optional(),
    /**
     * SLM persona: the name leads carry in opd_captured.assigned. An SLM without one sees no data
     * (the data lane fails closed), so an existing account keeps signing in until an admin sets it.
     */
    slmName: z.string().trim().min(1).max(128).optional(),
    /** Per-page ticks: the account's pages, whatever its role (owner 2026-12-09). Absent = role default. */
    pages: z
      .array(
        z.enum([
          "command-center",
          "compliance",
          "conversion",
          "advised",
          "pipeline",
          "slm",
          "reports",
          "doctor",
          "settings",
        ]),
      )
      .max(9)
      .optional(),
    disabled: z.boolean().optional(),
    /**
     * Action MCP reporting line (US-0.9): the userId this user reports to. Optional, so every record
     * saved before it stays valid; absent = escalations go to the cluster head, else the Group CEO
     * (action/scope.ts escalationTarget). Migration: none needed.
     */
    reportsTo: userIdSchema.optional(),
    /** How this user wants Action MCP notices. Optional; absent = email. */
    channel: z.enum(["whatsapp", "email", "both"]).optional(),
  })
  .strict()
  .superRefine((u, c) => {
    if (u.role === "cluster-head" && !u.clusterKey)
      c.addIssue({ code: "custom", message: "clusterKey required" });
    if (
      !["admin", "cxo", "cluster-head"].includes(u.role) &&
      !u.unitKeys?.length
    )
      c.addIssue({ code: "custom", message: "unitKeys required" });
    if (u.role === "doctor" && !u.doctorName)
      c.addIssue({ code: "custom", message: "doctorName required" });
  })
  // Owner 2026-12-09: Banjara Hills with COPC, and Vizag's two hospitals, are each one unit for access. Every read and save of a user
  // goes through this schema, so an account given either one (even one saved before) holds both.
  .transform((u) =>
    u.unitKeys ? { ...u, unitKeys: withLinkedUnits(u.unitKeys) } : u,
  );
export type OctaUser = z.infer<typeof OctaUserSchema>;

export const USERS_PK = "OCTA#USERS";
export const userSk = (userId: string) => `USER#${userId}`;

/** One user's Command Center record, or null when missing or no longer valid (callers fail closed). */
export async function getOctaUser(userId: string): Promise<OctaUser | null> {
  if (!userIdSchema.safeParse(userId).success) return null;
  const item = await deps.db.get(deps.tables.config, USERS_PK, userSk(userId));
  const parsed = OctaUserSchema.safeParse(item?.user);
  return parsed.success ? parsed.data : null;
}

export async function listUsers(): Promise<
  (OctaUser & { userId: string; version: number })[]
> {
  const out: (OctaUser & { userId: string; version: number })[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.tables.config, USERS_PK, {
      prefix: "USER#",
      ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items) {
      const parsed = OctaUserSchema.safeParse(item.user);
      if (parsed.success)
        out.push({
          ...parsed.data,
          userId: item.sk.slice(5),
          version: Number(item.version),
        });
    }
    cursor = page.cursor;
  } while (cursor);
  return out;
}

/**
 * Email (any case) and phone each belong to one account, so either can stand for the user ID at
 * sign-in. The error code for the first clash, or null.
 */
export async function contactConflict(
  user: Pick<OctaUser, "email" | "phone">,
  exceptUserId?: string,
): Promise<"email_in_use" | "phone_in_use" | null> {
  const others = (await listUsers()).filter((u) => u.userId !== exceptUserId);
  const email = user.email?.toLowerCase();
  if (email && others.some((u) => u.email?.toLowerCase() === email))
    return "email_in_use";
  if (user.phone && others.some((u) => u.phone === user.phone))
    return "phone_in_use";
  return null;
}

/** Unit -> cluster, honouring the admin "clusters" setting ({unitKey: clusterKey}) when present. */
export async function clusterAssignments(): Promise<Record<string, string>> {
  const base = Object.fromEntries(
    UNITS.map((u) => [u.key, u.cluster as string]),
  );
  const setting = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#clusters",
    "CURRENT",
  );
  const parsed = z
    .partialRecord(unitKey, z.union([clusterKey, z.literal(NO_CLUSTER)]))
    .safeParse(setting?.value);
  if (setting && !parsed.success)
    throw new Error("invalid cluster configuration");
  return parsed.success
    ? ({ ...base, ...parsed.data } as Record<string, string>)
    : base;
}

/**
 * Creates auth credential + principal (same item shapes as first activation) and the OCTA record atomically.
 * false = username already exists.
 */
export async function createOctaUser(
  input: {
    userId: string;
    password: string;
    user: OctaUser;
  },
  auditWrite?: Put,
): Promise<boolean> {
  const user = OctaUserSchema.parse(input.user);
  const userId = userIdSchema.parse(input.userId);
  if (input.password.length < 12 || input.password.length > 1024)
    throw new Error("password too short");
  const admin = user.role === "admin";
  const principal = assertNonclinicalPrincipal({
    userId,
    displayName: user.displayName,
    roleId: admin ? "nonclinical-admin" : "nonclinical-viewer",
    permissions: admin ? ["dashboard.read", "admin.write"] : ["dashboard.read"],
    scope: {
      authorizedUnits: [NONCLINICAL_SCOPE],
      // Stays false: assertNonclinicalPrincipal rejects true here and at every session
      // restore. Patient detail is granted by role in octaProfile, checked in data-routes.
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
      admin,
    },
  });
  const records = createDynamoAuthUserWriteContract({
    username: userId,
    passwordHash: await hashPassword(input.password),
    principal,
  });
  const now = deps.now().toISOString();
  return deps.db.transact([
    ...(auditWrite ? [auditWrite] : []),
    {
      table: deps.tables.auth,
      item: records.credential as unknown as Item,
      ifNew: true,
    },
    {
      table: deps.tables.auth,
      item: records.principal as unknown as Item,
      ifNew: true,
    },
    {
      table: deps.tables.config,
      item: {
        pk: USERS_PK,
        sk: userSk(userId),
        user,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
      ifNew: true,
    },
  ]);
}

export const strongPassword = () => randomBytes(18).toString("base64url");

/** Shared scope resolver for interactive and scheduled actions. */
export async function userUnits(user: OctaUser): Promise<string[]> {
  if (user.disabled) return [];
  if (user.role === "admin" || user.role === "cxo")
    return UNITS.map((u) => u.key);
  if (user.role === "cluster-head")
    return Object.entries(await clusterAssignments())
      .filter(([, cluster]) => cluster === canonicalCluster(user.clusterKey))
      .map(([key]) => key);
  return user.unitKeys ?? [];
}

/**
 * A recipient the sender typed, on an email with no patient list attached. An address outside the
 * staff list is allowed; the caller audits it. A person the staff list knows keeps their own limits.
 */
export async function typedRecipientsAllowed(
  unitKey: string,
  recipients: string[],
): Promise<boolean> {
  if (!recipients.length || recipients.length > 50) return false;
  const users = await listUsers();
  for (const email of recipients) {
    const known = users.find(
      (user) => user.email?.toLowerCase() === email.toLowerCase(),
    );
    if (
      known &&
      (known.disabled || !(await userUnits(known)).includes(unitKey))
    )
      return false;
  }
  return true;
}

export const TYPED_DOMAINS_EMPTY =
  "Typing an email address is off until an Admin adds your company's email domain in Settings.";
export const TYPED_DOMAIN_REFUSED =
  "That email address isn't on an approved company domain. An Admin can add the domain in Settings.";

/** The Admin's approved domains for typed addresses (owner decision). Missing or malformed is none. */
export async function typedEmailDomains(): Promise<Set<string>> {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#typedEmailDomains",
    "CURRENT",
  );
  const domains = (item?.value as { domains?: unknown } | undefined)?.domains;
  return new Set(
    Array.isArray(domains)
      ? domains
          .filter((d): d is string => typeof d === "string")
          .map((d) => d.trim().toLowerCase())
      : [],
  );
}
/** Exact match only: a subdomain counts when it is listed itself. */
export const onApprovedDomain = (email: string, domains: Set<string>) =>
  domains.has(
    email
      .slice(email.lastIndexOf("@") + 1)
      .trim()
      .toLowerCase(),
  );

/**
 * Why a typed address may not go, in words for the sender; null when all may. An address on the
 * To line was typed. A CC or BCC is free text, so one that is already authorized staff stays
 * allowed as staff, and any other follows the same rule as a typed To.
 */
export async function typedAddressRefusal(
  unitKey: string,
  typedTo: string[],
  copies: string[],
): Promise<string | null> {
  const others = [];
  for (const email of copies)
    if (!(await authorizedRecipients(unitKey, [email]))) others.push(email);
  const typed = [...typedTo, ...others];
  if (!typed.length) return null;
  const domains = await typedEmailDomains();
  if (!domains.size) return TYPED_DOMAINS_EMPTY;
  return typed.every((email) => onApprovedDomain(email, domains))
    ? null
    : TYPED_DOMAIN_REFUSED;
}

/** Recipients must be active staff authorized for the unit, never a doctor-only account. */
export async function authorizedRecipients(
  unitKey: string,
  recipients: string[],
): Promise<boolean> {
  if (!recipients.length || recipients.length > 50) return false;
  const allowed = new Set<string>();
  for (const user of await listUsers()) {
    if (
      user.email &&
      !user.disabled &&
      user.role !== "doctor" &&
      (await userUnits(user)).includes(unitKey)
    )
      allowed.add(user.email.toLowerCase());
  }
  return recipients.every((email) => allowed.has(email.toLowerCase()));
}

// --- am-actions-ux --- the Action fields an admin sets in the user editor, checked against the directory
/**
 * null when `reportsTo` and `channel` make sense for this user, else an error code: the manager must be
 * another active user and must not report (up the line) to this user; WhatsApp needs a mobile number.
 */
export function actionFieldsProblem(
  userId: string,
  user: Pick<OctaUser, "reportsTo" | "channel" | "phone">,
  directory: readonly (Pick<OctaUser, "reportsTo" | "disabled"> & {
    userId: string;
  })[],
):
  | "reports_to_self"
  | "reports_to_unknown"
  | "reports_to_loop"
  | "whatsapp_needs_phone"
  | null {
  if (user.channel && user.channel !== "email" && !user.phone)
    return "whatsapp_needs_phone";
  if (!user.reportsTo) return null;
  if (user.reportsTo === userId) return "reports_to_self";
  const byId = new Map(directory.map((u) => [u.userId, u]));
  const manager = byId.get(user.reportsTo);
  if (!manager || manager.disabled) return "reports_to_unknown";
  let cur: string | undefined = manager.reportsTo;
  for (let i = 0; cur && i < 50; i += 1) {
    if (cur === userId) return "reports_to_loop";
    cur = byId.get(cur)?.reportsTo;
  }
  return null;
}
// --- end am-actions-ux ---
