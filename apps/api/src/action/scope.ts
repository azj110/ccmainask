/**
 * Action MCP scope (lane am-scope, US-0.1 – US-0.3, US-0.9).
 *
 * Who is calling and which units they may read, resolved once per request on the server from the
 * Command Center user record. Units come from `userUnits` in users.ts, the same resolver the
 * dashboard uses, so Claude and the dashboard always agree. Nothing here trusts a unit from Claude.
 */
import type {
  ActionRole,
  ChannelPreference,
  Principal,
  ScopeCheck,
} from "./contracts.js";
import {
  canonicalCluster,
  UNIT_BY_KEY,
  UNIT_GROUPS,
  UNITS,
} from "../octa/units.js";
import {
  COMBINED_ACCESS_DEFAULTS,
  combinedAccessKey,
} from "./settings/definitions.js";
import {
  getOctaUser,
  userUnits,
  type OctaUser,
  type Role,
} from "../octa/platform/users.js";

/**
 * Command Center role -> Action MCP role. Staff roles with no process power map to "unit-staff"
 * (contract change C3, integrator 2026-12-07).
 * Patient-ID visibility never follows from this: see `seesRealPatientIds`.
 */
const ROLE_MAP: Record<Role, ActionRole> = {
  admin: "prodigy-admin",
  cxo: "group-ceo",
  "cluster-head": "cluster-head",
  "unit-head": "unit-head",
  "ops-head": "unit-head",
  "review-owner": "review-owner",
  marketing: "marketing",
  "medical-director": "medical-director",
  "clinical-lead": "clinical-lead",
  slm: "slm",
  "slm-head": "slm",
  "opd-manager": "unit-staff",
  finance: "unit-staff",
  coordinator: "unit-staff",
  "unit-user": "unit-staff",
  doctor: "unit-staff",
};
export const toActionRole = (role: Role): ActionRole => ROLE_MAP[role];

export type UserWithId = OctaUser & { userId: string };

/**
 * The caller as the Action MCP sees them. `sessionAdmin` is the auth session's admin flag (an admin
 * record on a non-admin session sees nothing, as octaProfile does). `analyst` is the existing
 * Analyst access tick (admins included): the only way to real patient IDs.
 */
export async function resolvePrincipal(
  user: UserWithId,
  opts: { sessionAdmin: boolean; analyst: boolean },
  policy: ScopePolicy = DEFAULT_SCOPE_POLICY,
): Promise<Principal> {
  const blocked = user.role === "admin" && !opts.sessionAdmin;
  const unitKeys = blocked
    ? []
    : withCombinedUnits(await userUnits(user), policy);
  return {
    userId: user.userId,
    role: toActionRole(user.role),
    unitKeys: unitKeys.filter((k) => UNIT_BY_KEY.has(k)),
    ...(user.reportsTo && user.reportsTo !== user.userId
      ? { reportsTo: user.reportsTo }
      : {}),
    seesRealPatientIds: opts.analyst && !blocked && !user.disabled,
    channel: (user.channel ?? "email") as ChannelPreference,
  };
}

/** The signed-in user's principal, or null when they have no Command Center record (sees nothing). */
export async function loadPrincipal(
  userId: string,
  opts: { sessionAdmin: boolean; analyst: boolean },
  policy?: ScopePolicy,
): Promise<Principal | null> {
  const user = await getOctaUser(userId);
  return user ? resolvePrincipal({ ...user, userId }, opts, policy) : null;
}

/**
 * Which combined units are read together (setting `scope.combined_access.<group>`, owner 2026-12-07).
 * Until the settings store is wired into the connector (am-ledger-tools), the defaults apply.
 */
export type ScopePolicy = { sharedGroups: readonly string[] };
export const DEFAULT_SCOPE_POLICY: ScopePolicy = {
  sharedGroups: UNIT_GROUPS.filter(
    (g) => COMBINED_ACCESS_DEFAULTS[g.key] === "together",
  ).map((g) => g.key),
};

/** Reads the policy from settings (e.g. `SettingsService.get`); a missing value falls back to its default. */
export async function scopePolicyFrom(
  get: (key: string) => Promise<{ value: number | string } | null>,
): Promise<ScopePolicy> {
  const shared: string[] = [];
  for (const g of UNIT_GROUPS) {
    const v =
      (await get(combinedAccessKey(g.key)))?.value ??
      COMBINED_ACCESS_DEFAULTS[g.key] ??
      "separate";
    if (v === "together") shared.push(g.key);
  }
  return { sharedGroups: shared };
}

/** A user holding one member of a shared group also reads the other members. Never adds anything else. */
export function withCombinedUnits(
  unitKeys: readonly string[],
  policy: ScopePolicy,
): string[] {
  const out = new Set(unitKeys);
  for (const g of UNIT_GROUPS) {
    if (!policy.sharedGroups.includes(g.key)) continue;
    if (g.members.some((m) => out.has(m.key)))
      g.members.forEach((m) => out.add(m.key));
  }
  return [...out];
}

/** True when the principal holds every unit: no row filter is needed. */
export const holdsEveryUnit = (p: Principal): boolean =>
  UNITS.every((u) => p.unitKeys.includes(u.key));

/**
 * The one scope check (contract ScopeCheck). "all" or an empty list = the caller's own units.
 * Any unit outside them refuses the whole request with the units allowed. No units = refused.
 */
export const checkScope: ScopeCheck = (principal, requested) => {
  const allowed = [...principal.unitKeys];
  if (!allowed.length) return { ok: false, reason: "no_units", allowed };
  if (requested === "all" || !requested.length)
    return { ok: true, unitKeys: allowed };
  const outside = requested.some((k) => !allowed.includes(k));
  if (outside) return { ok: false, reason: "out_of_scope", allowed };
  return { ok: true, unitKeys: [...new Set(requested)] };
};

/**
 * Who a user's escalations go to (US-0.9): their own reporting line when it names another active
 * user; else the cluster head over their units; else the Group CEO (a CXO). `clusters` is unit ->
 * cluster (clusterAssignments()). Null only when no Group CEO exists.
 */
export function escalationTarget(
  user: UserWithId,
  users: readonly UserWithId[],
  clusters: Record<string, string>,
): string | null {
  const active = users.filter((u) => !u.disabled);
  const byId = new Map(active.map((u) => [u.userId, u]));
  if (
    user.reportsTo &&
    user.reportsTo !== user.userId &&
    byId.has(user.reportsTo)
  )
    return user.reportsTo;
  const ceo = active.find((u) => u.role === "cxo" && u.userId !== user.userId);
  if (user.role === "cxo" || user.role === "admin") return ceo?.userId ?? null;
  if (user.role !== "cluster-head") {
    const mine = new Set((user.unitKeys ?? []).map((k) => clusters[k]));
    const head = active.find(
      (u) =>
        u.role === "cluster-head" &&
        u.userId !== user.userId &&
        mine.has(canonicalCluster(u.clusterKey) as string),
    );
    if (head) return head.userId;
  }
  return ceo?.userId ?? null;
}
